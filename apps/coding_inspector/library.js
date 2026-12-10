'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const N = require('./ncd');
const { directory, readFile } = require('./local-files');
const Fields = require('./fields');

const digest = (data) => crypto.createHash('sha256').update(data).digest('hex');
const token = () => crypto.randomBytes(8).toString('hex');
const archiveId = /^[0-9a-f]{64}$/;
const MAP_LIMIT = 256 * 1024;
const inventoryName = /^vehicle-inventory-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-[0-9a-f]{6}\.json$/;
const isMap = (name) => /\.coding-map\.json$/i.test(name);
const eligible = (name) => /\.ncd$/i.test(name) || isMap(name);
const safeName = (name) => typeof name === 'string' && name.length > 0 && name !== '.' &&
    name !== '..' && !/[\/\\\x00-\x1f\x7f]/.test(name);

function captureOrigin(capture) {
    if (!capture || !Number.isInteger(capture.addr) || capture.addr < 0 || capture.addr > 255 ||
        typeof capture.sgbd !== 'string' || !/^[0-9A-F]{6}$/.test(capture.sgbd) ||
        typeof capture.at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(capture.at) ||
        !Number.isFinite(Date.parse(capture.at))) throw new Error('Invalid vehicle capture identity.');
    return 'Vehicle 0x' + N.hex(capture.addr) + ' · ' + capture.sgbd + ' · ' + capture.at;
}

function writeFile(file, pieces) {
    const fd = fs.openSync(file, 'wx', 0o600);
    try {
        for (const piece of pieces) fs.writeFileSync(fd, piece);
        fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
}

// A file fsync alone does not commit the directory entry that names it.
function syncDirectory(dir) {
    const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
    try { fs.fsyncSync(fd); }
    catch (error) {
        if (error.code !== 'EINVAL' && error.code !== 'ENOTSUP' && error.code !== 'EOPNOTSUPP') throw error;
    } finally { fs.closeSync(fd); }
}

function inputPath(inbox, entry) {
    let dir = directory(inbox);
    if (entry.folder) {
        if (!safeName(entry.folder)) throw new Error('Unsupported import folder.');
        dir = directory(path.join(dir, entry.folder));
    }
    if (!safeName(entry.name) || !eligible(entry.name)) throw new Error('Unsupported import name.');
    return path.join(dir, entry.name);
}

function cleanDirectory(dir) {
    for (const name of fs.readdirSync(dir)) {
        if (name === 'original.ncd' || name === 'info.json' ||
            /^draft-[0-9a-f]{64}\.json$/.test(name) || /^\.draft-[0-9a-f]{16}$/.test(name))
            fs.unlinkSync(path.join(dir, name));
    }
    fs.rmdirSync(dir);
}

class Library {
    constructor(dataDir) {
        this.dataDir = dataDir;
        this.inbox = path.join(dataDir, 'inbox');
        this.library = path.join(dataDir, 'library');
        this.maps = path.join(dataDir, 'maps');
        this.reports = path.join(dataDir, 'reports');
        for (const dir of [this.inbox, this.library, this.maps, this.reports]) directory(dir, true);
    }

    inputs() {
        const files = [], warnings = [];
        const scan = (folder) => {
            const dir = directory(path.join(this.inbox, folder));
            for (const name of fs.readdirSync(dir).sort()) {
                if (name[0] === '.' || !safeName(name)) continue;
                try {
                    const stat = fs.lstatSync(path.join(dir, name));
                    if (!folder && stat.isDirectory()) scan(name);
                    else if (stat.isFile() && eligible(name)) files.push({ folder, name });
                } catch (error) { warnings.push(path.join(folder, name) + ' · ' + error.message); }
            }
        };
        try { scan(''); } catch (error) { warnings.push(error.message); }
        return { files, warnings };
    }

    import(entry, approval) {
        const file = inputPath(this.inbox, entry);
        const raw = readFile(file, isMap(entry.name) ? MAP_LIMIT : N.MAX_FILE);
        if (isMap(entry.name)) {
            const map = Fields.parseMap(raw);
            const destination = path.join(this.maps, map.cafd + '.json');
            if (fs.existsSync(destination)) {
                const oldHash = digest(readFile(destination, MAP_LIMIT)), newHash = digest(raw);
                if (oldHash === newHash) return { map, duplicate: true };
                if (!approval || approval.oldHash !== oldHash || approval.newHash !== newHash)
                    return { replacement: { oldHash, newHash, cafd: map.cafd, fields: map.fields.length } };
            }
            const tmp = path.join(this.maps, '.' + token());
            try {
                writeFile(tmp, [raw]);
                fs.renameSync(tmp, destination);
                syncDirectory(this.maps);
            } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
            return { map };
        }
        const origin = ['App inbox', entry.folder].filter(Boolean).join(' / ');
        return this.archive(entry.name, raw, origin);
    }

    capture(unit, cafd, bytes) {
        const capture = { addr: unit.addr, sgbd: unit.sgbd, at: new Date().toISOString() };
        return this.archive(cafd + '.ncd', bytes, captureOrigin(capture), capture).info;
    }

    archive(name, raw, origin, capture) {
        const image = N.decode(raw), sha256 = digest(raw), cafd = N.identity(name);
        if (capture && (!cafd || image.headerCafd !== cafd)) throw new Error('Vehicle NCD header mismatch.');
        const id = digest(JSON.stringify([origin, name, sha256]));
        const destination = path.join(this.library, id);
        if (fs.existsSync(destination)) return { info: this.open(id).info, duplicate: true };
        const info = { id, name, origin, sha256, cafd,
            imported: new Date().toISOString(), bytes: raw.length, format: image.format, payloadBytes: image.size };
        if (capture) info.capture = capture;
        const tmp = directory(path.join(this.library, '.import-' + token()), true);
        try {
            writeFile(path.join(tmp, 'original.ncd'), [raw]);
            writeFile(path.join(tmp, 'info.json'), [JSON.stringify(info)]);
            syncDirectory(tmp);
            try { fs.renameSync(tmp, destination); }
            catch (error) {
                if (error.code !== 'EEXIST' && error.code !== 'ENOTEMPTY') throw error;
                return { info: this.open(id).info, duplicate: true };
            }
            syncDirectory(this.library);
        } finally { if (fs.existsSync(tmp)) cleanDirectory(tmp); }
        return { info, duplicate: false };
    }

    info(id) {
        if (!archiveId.test(id)) throw new Error('Invalid library ID.');
        const dir = directory(path.join(this.library, id));
        const info = JSON.parse(readFile(path.join(dir, 'info.json'), 8192).toString('utf8'));
        if (!info || !safeName(info.name) || typeof info.origin !== 'string' || !archiveId.test(info.sha256) ||
            info.id !== id || digest(JSON.stringify([info.origin, info.name, info.sha256])) !== id ||
            (info.capture !== undefined && (captureOrigin(info.capture) !== info.origin || !info.cafd || info.format !== 'srecord')) ||
            info.cafd !== N.identity(info.name) || !['srecord', 'opaque'].includes(info.format) ||
            !Number.isInteger(info.bytes) || info.bytes < 1 || info.bytes > N.MAX_FILE ||
            !Number.isInteger(info.payloadBytes) || info.payloadBytes < 1 || info.payloadBytes > info.bytes ||
            typeof info.imported !== 'string' || !Number.isFinite(Date.parse(info.imported)))
            throw new Error('Damaged snapshot metadata.');
        return info;
    }

    list() {
        const files = [], warnings = [];
        for (const id of fs.readdirSync(this.library)) {
            if (!archiveId.test(id)) continue;
            try { files.push(this.info(id)); } catch (error) { warnings.push(id.slice(0, 8) + ': ' + error.message); }
        }
        files.sort((a, b) => String(b.imported).localeCompare(String(a.imported)) || a.id.localeCompare(b.id));
        return { files, warnings };
    }

    original(id, info) {
        if (!info) info = this.info(id);
        const raw = readFile(path.join(this.library, id, 'original.ncd'), N.MAX_FILE);
        if (digest(raw) !== info.sha256) throw new Error('Archived NCD failed its SHA-256 check.');
        return raw;
    }

    open(id) {
        const info = this.info(id);
        const raw = this.original(id, info);
        return Object.assign(N.decode(raw), { info, cafd: N.identity(info.name) });
    }

    mapFor(image) {
        if (!image.cafd || image.format !== 'srecord') return null;
        if (image.headerCafd && image.headerCafd !== image.cafd)
            throw new Error('NCD header and filename identify different CAFDs.');
        try {
            const raw = readFile(path.join(this.maps, image.cafd + '.json'), MAP_LIMIT);
            const map = Fields.parseMap(raw);
            if (map.cafd !== image.cafd) throw new Error('Stored map identifies a different CAFD.');
            map.sha256 = digest(raw);
            return map;
        } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    }

    mappedReads(files) {
        const names = new Set(fs.readdirSync(this.maps));
        return files.filter(f => f.format === 'srecord' && f.cafd && names.has(f.cafd + '.json'));
    }

    draftPath(id, hash) {
        if (!archiveId.test(id) || !archiveId.test(hash)) throw new Error('Invalid draft identity.');
        return path.join(directory(path.join(this.library, id)), 'draft-' + hash + '.json');
    }

    loadDraft(id, hash) {
        const file = this.draftPath(id, hash);
        let raw;
        try { raw = readFile(file, 64 * 1024); }
        catch (error) { if (error.code === 'ENOENT') return []; throw error; }
        const doc = JSON.parse(raw.toString('utf8'));
        if (!doc || doc.schema !== 1 || doc.baseline !== id || doc.fieldMap !== hash ||
            !Array.isArray(doc.selections) || doc.selections.length > 1024) throw new Error('Invalid saved draft.');
        return doc.selections;
    }

    saveDraft(id, hash, selections) {
        const file = this.draftPath(id, hash), dir = path.dirname(file);
        if (!selections.size) {
            try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        } else {
            const doc = { schema: 1, baseline: id, fieldMap: hash, selections: Array.from(selections) };
            const tmp = path.join(dir, '.draft-' + token());
            try {
                writeFile(tmp, [JSON.stringify(doc)]);
                fs.renameSync(tmp, file);
            } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
        }
        syncDirectory(dir);
    }

    vehicleReports() {
        return fs.readdirSync(directory(this.reports)).filter(name => inventoryName.test(name)).sort().reverse();
    }

    rememberUnits(identification) {
        const file = path.join(this.dataDir, 'control-units.json');
        const tmp = path.join(this.dataDir, '.units-' + token());
        try {
            writeFile(tmp, [JSON.stringify(identification)]);
            fs.renameSync(tmp, file);
            syncDirectory(this.dataDir);
        } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
    }

    lastUnits() {
        try { return JSON.parse(readFile(path.join(this.dataDir, 'control-units.json'), 256 * 1024).toString('utf8')); }
        catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    }

    vehicleReport(name) {
        if (!inventoryName.test(name)) throw new Error('Invalid vehicle report name.');
        return JSON.parse(readFile(path.join(directory(this.reports), name), 256 * 1024).toString('utf8'));
    }

    remove(id) {
        this.info(id);
        const tmp = path.join(this.library, '.removed-' + token());
        fs.renameSync(path.join(this.library, id), tmp);
        cleanDirectory(tmp);
        syncDirectory(this.library);
    }

    async export(name, pieces, extension, active) {
        if (!safeName(name) || !['.json', '.ncd'].includes(extension || '.json')) throw new Error('Invalid export name.');
        const dest = directory(this.reports);
        const suffix = token();
        const filename = name + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + suffix.slice(0, 6) + (extension || '.json');
        const tmp = path.join(dest, '.' + suffix + '.tmp');
        try {
            const fd = fs.openSync(tmp, 'wx', 0o600);
            try {
                for (const piece of pieces) {
                    if (!active()) throw new Error('Export cancelled.');
                    fs.writeFileSync(fd, piece);
                    await new Promise((resolve) => setImmediate(resolve));
                }
                if (!active()) throw new Error('Export cancelled.');
                fs.fsyncSync(fd);
            } finally { fs.closeSync(fd); }
            fs.renameSync(tmp, path.join(dest, filename));
            syncDirectory(dest);
        } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
        return path.join(dest, filename);
    }
}

module.exports = { Library, isMap, digest };
