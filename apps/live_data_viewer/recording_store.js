'use strict';
const fs = require('fs');
const path = require('path');
const { promisify } = require('util');
const execFile = promisify(require('child_process').execFile);
const readdir = promisify(fs.readdir), lstat = promisify(fs.lstat);

const MIB = 1024 * 1024, GIB = 1024 * MIB;
const HDD = '/var/opt/hdshare';
const HDD_LIMIT = 10 * GIB, FLASH_LIMIT = 96 * MIB;
const FREE_RESERVE = GIB;
const SESSION = /^\d{4}-\d\d-\d\dt\d\d-\d\d-\d\d\.\d{3}z-[A-Za-z0-9]{6}$/;
const FILES = new Set(['samples.csv.gz', 'min-max.csv', 'min-max.csv.tmp', 'min-max.csv.final']);
const allocated = (st) => Math.max(st.size, (st.blocks || 0) * 512);
const owned = (st) => !process.getuid || st.uid === process.getuid();

// Node 8 has no fs.statfs. Use the same POSIX df output as mgu-deploy.
async function available() {
    const { stdout } = await execFile('/bin/df', ['-Pk', HDD], { timeout: 2000 });
    const cols = stdout.trim().split('\n').pop().trim().split(/\s+/);
    const bytes = Number(cols[3]) * 1024;
    if (cols[5] !== HDD || !Number.isSafeInteger(bytes)) throw new Error('Cannot verify HDD space');
    return bytes;
}

async function hddRoot(id) {
    if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(id)) throw new Error('Invalid recorder app ID');
    const disk = await lstat(HDD), base = await lstat(path.join(HDD, 'oap'));
    if (!disk.isDirectory() || !base.isDirectory() || disk.dev === fs.statSync('/var/opt').dev ||
        base.dev !== disk.dev || base.uid !== 0) throw new Error('HDD app storage is not mounted');
    return { dir: path.join(HDD, 'oap', id + '-channel-logs'), dev: disk.dev };
}

// The OAP parent is group writable. Pin our private directory for the entire
// recording so a rename or an unmount cannot redirect writes or pruning.
function pin(root, expectedDevice) {
    try { fs.mkdirSync(root, 0o700); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (expectedDevice === undefined && process.platform !== 'linux') {
        const st = fs.lstatSync(root);
        if (!st.isDirectory() || !owned(st)) throw new Error('Unsafe recording directory');
        return { dir: root, dev: st.dev };
    }
    const fd = fs.openSync(root, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    try {
        const st = fs.fstatSync(fd);
        if (!st.isDirectory() || !owned(st) || (expectedDevice !== undefined &&
            ((st.mode & 0o077) || st.dev !== expectedDevice))) throw new Error('Unsafe recording directory');
        const dir = '/proc/self/fd/' + fd;
        fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK);
        return { fd, dir, dev: st.dev };
    } catch (e) { fs.closeSync(fd); throw e; }
}

function sessionInfo(dir, stat, files, dev) {
    let bytes = allocated(stat);
    let signature = stat.ino + '/' + stat.ctime.getTime();
    for (const file of files) {
        if (!file.isFile() || file.dev !== dev || file.uid !== stat.uid || file.nlink !== 1) return null;
        bytes += allocated(file);
        signature += '/' + file.ino + '/' + file.size + '/' + file.ctime.getTime();
    }
    return { dir, dev, bytes, signature };
}

// Only timestamped folders containing the recorder's own regular files
// qualify. An extra file, subdirectory or link protects the entire folder.
function recognized(names) {
    return names.includes('samples.csv.gz') && names.every((name) => FILES.has(name));
}

async function inspect(dir, dev) {
    const st = await lstat(dir);
    if (!st.isDirectory() || st.dev !== dev || !owned(st)) return null;
    const names = (await readdir(dir)).sort();
    if (!recognized(names)) return null;
    return sessionInfo(dir, st, await Promise.all(names.map((name) => lstat(path.join(dir, name)))), dev);
}

function current(dir, dev) {
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || st.dev !== dev || !owned(st)) return null;
    const names = fs.readdirSync(dir).sort();
    if (!recognized(names)) return null;
    const entry = sessionInfo(dir, st, names.map((name) => fs.lstatSync(path.join(dir, name))), dev);
    if (entry) entry.names = names;
    return entry;
}

async function scan({ dir, dev }, stopWaiting) {
    const names = (await readdir(dir)).filter((name) => SESSION.test(name));
    const entries = [];
    // Bound work in libuv's shared pool even with years of drives.
    for (let i = 0; i < names.length; i += 4) {
        if (stopWaiting && stopWaiting()) throw new Error('HDD scan took too long');
        const group = await Promise.all(names.slice(i, i + 4).map(async (name) => {
            try { return await inspect(path.join(dir, name), dev); }
            catch (e) { return e; }
        }));
        for (const entry of group) {
            if (entry instanceof Error) {
                if (entry.code !== 'ENOENT') throw entry;
            } else if (entry) entries.push(entry);
        }
    }
    return entries;
}

function remove(entry) {
    for (const name of entry.names) fs.unlinkSync(path.join(entry.dir, name));
    fs.rmdirSync(entry.dir);
}

class RecordingStore {
    constructor(dataDir) {
        this.flash = pin(path.join(dataDir, 'channel-logs'));
        this.disk = null;
        this.free = Infinity;
        this.archive = [];
        this.used = 0;
    }
    get pin() { return this.disk || this.flash; }
    get partLimit() { return this.disk ? 128 * MIB : 24 * MIB; }
    index(entries) {
        this.archive = entries.sort((a, b) => path.basename(a.dir).localeCompare(path.basename(b.dir)));
        this.used = entries.reduce((sum, entry) => sum + entry.bytes, 0);
    }
    useFlash() {
        if (!this.disk) return;
        fs.closeSync(this.disk.fd);
        this.disk = null;
        this.free = Infinity;
        this.index(this.archive.filter((entry) => entry.dev === this.flash.dev));
    }
    begin() {
        const stamp = new Date().toISOString().toLowerCase().replace(/:/g, '-');
        return fs.mkdtempSync(path.join(this.pin.dir, stamp + '-'));
    }
    finish(dir) {
        const entry = current(dir, this.pin.dev);
        if (!entry) throw new Error('Channel recording changed while saving');
        this.archive.push(entry);
        this.used += entry.bytes;
    }
    async refresh() {
        if (this.disk && process.uptime() - this.checkedAt >= 120) {
            this.free = await available();
            this.checkedAt = process.uptime();
        }
        if (this.free < FREE_RESERVE + 4 * MIB) throw new Error('Low HDD space');
    }
    reserve(position, length, finishing = false) {
        // Allow for directory blocks and two copies of the summary during rename.
        const projected = position + length + 128 * 1024;
        const limit = this.disk ? HDD_LIMIT : FLASH_LIMIT;
        // Only the bounded tail already in memory can use the safety margin
        // when another writer consumes space and we have to switch to flash.
        if (this.free - length < (finishing ? 128 * 1024 : FREE_RESERVE)) throw new Error('Low HDD space');
        while (this.used + projected > limit) {
            const oldest = this.archive[0];
            if (!oldest) throw new Error('No completed channel recording can be removed');
            let entry;
            try { entry = current(oldest.dir, oldest.dev); }
            catch (e) { if (e.code !== 'ENOENT') throw e; }
            if (entry && entry.signature === oldest.signature && entry.bytes === oldest.bytes) {
                remove(entry);
                if (entry.dev === this.pin.dev) this.free += entry.bytes;
            } else if (entry) {
                // A changed recording is protected for the rest of this session.
                this.used += entry.bytes;
            }
            this.archive.shift();
            this.used -= oldest.bytes;
        }
        this.free -= length;
    }
    close() {
        if (this.disk) fs.closeSync(this.disk.fd);
        if (this.flash.fd !== undefined) fs.closeSync(this.flash.fd);
    }
}

async function openStore(dataDir, id, stopWaiting) {
    const store = new RecordingStore(dataDir);
    try {
        // Include existing and fallback recordings in the same oldest-first budget.
        let entries = await scan(store.flash);
        if (id) {
            try {
                const root = await hddRoot(id);
                if (root.dev === store.flash.dev) throw new Error('HDD and flash share the same device');
                const free = await available();
                if (free < FREE_RESERVE + 4 * MIB) throw new Error('Low HDD space');
                store.disk = pin(root.dir, root.dev);
                store.free = free;
                store.checkedAt = process.uptime();
                entries = entries.concat(await scan(store.disk, stopWaiting));
            } catch (err) {
                store.useFlash();
                store.fallback = err.message;
            }
        }
        store.index(entries);
        return store;
    } catch (err) { store.close(); throw err; }
}

// A shutdown can preempt the asynchronous HDD probe. Only the small local
// archive is scanned synchronously, and only to save that very short drive.
function emergencyStore(dataDir) {
    const store = new RecordingStore(dataDir);
    try {
        const { dir, dev } = store.pin;
        store.index(fs.readdirSync(dir).filter((n) => SESSION.test(n)).map((name) =>
            current(path.join(dir, name), dev)).filter(Boolean));
        return store;
    } catch (e) { store.close(); throw e; }
}

module.exports = { openStore, emergencyStore };
