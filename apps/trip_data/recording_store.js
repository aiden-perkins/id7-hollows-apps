'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { promisify } = require('util');
const execFile = promisify(require('child_process').execFile);
const readdir = promisify(fs.readdir), lstat = promisify(fs.lstat), readFile = promisify(fs.readFile);

const MIB = 1024 * 1024, GIB = 1024 * MIB;
const HDD = '/var/opt/hdshare', BASE = path.join(HDD, 'oap');
const ROOT = path.join(BASE, 'trip_data-trips');
// Leave room under the app's 128 MiB quota for settings, the index, the
// emergency summary reserve, atomic replacements and other app data.
const FLASH_LIMIT = 96 * MIB, HDD_LIMIT = 10 * GIB, FREE_RESERVE = GIB;
const validId = (id) => typeof id === 'string' && /^trip-[a-z0-9]+-[a-f0-9]{12}$/.test(id);
const deletedDirectory = /^\.deleted-trip-[a-z0-9]+-[a-f0-9]{12}-[a-f0-9]{12}$/;
const sampleFile = /^samples-[0-9]{9}\.jsonl(?:\.gz)?$/;
const allocated = (st) => Math.max(st.size, (st.blocks || 0) * 512);
const owned = (st) => !process.getuid || st.uid === process.getuid();
const stamp = (st) => [st.ino, st.size, st.ctime.getTime()].join('/');

function checkDirectory(st, dev) {
    if (!st.isDirectory() || !owned(st) || st.dev !== dev) throw new Error('Unsafe trip storage path');
}

// Node 8 has no statfs. Never accept df reporting the flash parent instead.
async function available() {
    const { stdout } = await execFile('/bin/df', ['-Pk', HDD], { timeout: 2000 });
    const cols = stdout.trim().split('\n').pop().trim().split(/\s+/);
    const bytes = Number(cols[3]) * 1024;
    if (cols[5] !== HDD || !Number.isSafeInteger(bytes) || bytes < 0) throw new Error('Cannot verify HDD space');
    return bytes;
}

function entry(st) {
    return { bytes: allocated(st), directoryBytes: allocated(st), directory: stamp(st), summaryBytes: 0, samples: '' };
}
function count(item, name, st) {
    item.bytes += allocated(st);
    if (name === 'summary.json') {
        item.summary = stamp(st);
        item.summaryBytes = allocated(st);
    } else if (sampleFile.test(name)) {
        // Samples are immutable and appended in filename order. Keep a single
        // fingerprint per drive, including changes that don't alter block use.
        item.samples = crypto.createHash('sha256').update(item.samples + name + stamp(st)).digest('hex');
    }
}

class Volume {
    constructor(dir, dev, fd) {
        this.dir = dir;
        this.dev = dev;
        this.fd = fd;
        this.disk = fd !== undefined;
        this.limit = this.disk ? HDD_LIMIT : FLASH_LIMIT;
        this.free = this.disk ? 0 : Infinity;
        this.entries = new Map();
        this.used = 0;
    }
    check() {
        if (this.closed) throw new Error('Trip storage closed');
        if (!this.disk) return checkDirectory(fs.lstatSync(this.dir), this.dev);
        // The HDD parent is group writable. All operations use the pinned
        // descriptor, and a replacement/unmount stops recording to this pin.
        const st = fs.fstatSync(this.fd), visible = fs.lstatSync(ROOT);
        checkDirectory(st, this.dev);
        checkDirectory(visible, this.dev);
        if (visible.ino !== st.ino || (st.mode & 0o077)) throw new Error('HDD recording directory changed');
    }
    async refresh() {
        const bytes = await available();
        this.check();
        this.free = bytes;
        this.checkedAt = process.uptime();
    }
    hasSpace(bytes) {
        return !this.disk || (process.uptime() - this.checkedAt < 120 && this.free >= FREE_RESERVE + Math.max(4 * MIB, bytes));
    }
    add(id, info) {
        this.entries.set(id, info);
        this.used += info.bytes;
    }
    // Scan a cold HDD in bounded batches off the recording loop. Account
    // for protected drives and incomplete cleanups even though they can't roll.
    async scan(describe) {
        for (const id of await readdir(this.dir)) {
            if (this.closed) return;
            if (!validId(id) && !deletedDirectory.test(id)) continue;
            const dir = path.join(this.dir, id), st = await lstat(dir);
            if (!st.isDirectory() || !owned(st) || st.dev !== this.dev) { this.used += allocated(st); continue; }
            const info = entry(st), names = (await readdir(dir)).sort();
            if (validId(id) && names.includes('summary.json')) {
                const file = path.join(dir, 'summary.json'), meta = await lstat(file);
                if (meta.isFile() && owned(meta) && meta.size <= MIB && meta.dev === this.dev && meta.nlink === 1) {
                    const text = await readFile(file, 'utf8');
                    try {
                        const s = JSON.parse(text);
                        info.overview = describe(s, id);
                        // A full HDD can contain hundreds of thousands of
                        // immutable chunks. Reuse the allocation measured at
                        // finish. Before deletion inspect() re-stats every file.
                        const usage = s.sampleUsage;
                        if (s.status === 'finished' && usage && names.length === s.sequence + 1 &&
                            names.every((n) => n === 'summary.json' || sampleFile.test(n)) &&
                            Number.isSafeInteger(usage.bytes) && usage.bytes >= s.sequence &&
                            usage.bytes <= s.sequence * MIB && /^[a-f0-9]{64}$/.test(usage.signature)) {
                            count(info, 'summary.json', meta);
                            info.bytes += usage.bytes;
                            info.samples = usage.signature;
                            this.add(id, info);
                            continue;
                        }
                    } catch (e) { /* Count malformed recordings in full, but never prune them. */ }
                }
            }
            for (let i = 0; i < names.length; i += 8) {
                if (this.closed) return;
                const files = names.slice(i, i + 8);
                const stats = await Promise.all(files.map((name) => lstat(path.join(dir, name))));
                files.forEach((name, j) => count(info, name, stats[j]));
            }
            this.add(id, info);
        }
    }
    created(id) {
        this.add(id, entry(fs.lstatSync(path.join(this.dir, id))));
        this.free -= this.entries.get(id).bytes;
    }
    written(id, name) {
        const dir = path.join(this.dir, id), item = this.entries.get(id);
        const st = fs.lstatSync(dir), file = fs.lstatSync(path.join(dir, name)), before = item.bytes;
        item.bytes += allocated(st) - item.directoryBytes;
        item.directoryBytes = allocated(st);
        item.directory = stamp(st);
        if (name === 'summary.json') item.bytes -= item.summaryBytes;
        count(item, name, file);
        this.used += item.bytes - before;
        this.free -= Math.max(0, item.bytes - before);
    }
    // Recheck the actual files before a rename. A symlink, unknown file,
    // different owner/device, extra link or changed summary protects the trip.
    inspect(id, rolling) {
        this.check();
        if (!validId(id)) throw new Error('Invalid trip ID');
        const dir = path.join(this.dir, id), st = fs.lstatSync(dir);
        checkDirectory(st, this.dev);
        const names = fs.readdirSync(dir).sort(), info = entry(st);
        for (const name of names) {
            const base = rolling ? name : name.replace(/\.[a-f0-9]{12}\.tmp$/, '');
            if (base !== 'summary.json' && !sampleFile.test(base)) throw new Error('Unknown file in trip directory; nothing deleted');
            const file = fs.lstatSync(path.join(dir, name));
            if (!file.isFile() || !owned(file) || file.dev !== this.dev || file.nlink !== 1)
                throw new Error('Unexpected trip entry; nothing deleted');
            count(info, name, file);
        }
        const original = this.entries.get(id);
        if (!original || info.directory !== original.directory || info.summary !== original.summary ||
            info.samples !== original.samples || info.bytes !== original.bytes)
            throw new Error('Trip changed; nothing deleted');
        return { volume: this, dir, names, info };
    }
    forget(id, removed) {
        const info = this.entries.get(id);
        this.entries.delete(id);
        if (removed) this.used -= info.bytes;
    }
    close() {
        if (this.disk && !this.closed) fs.closeSync(this.fd);
        this.closed = true;
    }
}

function openFlash(dir) {
    const st = fs.lstatSync(dir);
    checkDirectory(st, st.dev);
    const volume = new Volume(dir, st.dev);
    for (const id of fs.readdirSync(dir)) {
        if (!validId(id) && !deletedDirectory.test(id)) continue;
        const folder = path.join(dir, id), stat = fs.lstatSync(folder);
        if (!stat.isDirectory() || !owned(stat) || stat.dev !== st.dev) { volume.used += allocated(stat); continue; }
        const info = entry(stat);
        for (const name of fs.readdirSync(folder).sort()) count(info, name, fs.lstatSync(path.join(folder, name)));
        volume.add(id, info);
    }
    return volume;
}

async function openDisk(dataDir) {
    const disk = await lstat(HDD), base = await lstat(BASE);
    if (!disk.isDirectory() || !base.isDirectory() || disk.dev === fs.statSync('/var/opt').dev ||
        disk.dev === fs.statSync(dataDir).dev || base.dev !== disk.dev || base.uid !== 0)
        throw new Error('HDD app storage is not mounted');
    // Existing recordings stay readable even if df fails. Creating a new
    // directory or recording anything requires verified space first.
    try { await lstat(ROOT); }
    catch (error) {
        if (error.code !== 'ENOENT') throw error;
        if (await available() < FREE_RESERVE + 4 * MIB) throw new Error('Low HDD space');
        try { fs.mkdirSync(ROOT, 0o700); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    const fd = fs.openSync(ROOT, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    try {
        const volume = new Volume('/proc/self/fd/' + fd, disk.dev, fd);
        volume.check();
        return volume;
    } catch (e) { fs.closeSync(fd); throw e; }
}

module.exports = { validId, sampleFile, openFlash, openDisk };
