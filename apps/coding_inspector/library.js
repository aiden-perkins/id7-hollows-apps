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
const faultName = /^fault-scan-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-[0-9a-f]{6}\.json$/;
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

// Node 8's writeFileSync(fd, ...) restarts at byte zero on every call.
// Use the descriptor's current offset and finish short writes before the
// next report chunk, including when a UTF-8 character straddles a write.
function writeChunk(fd, piece) {
    const bytes = Buffer.isBuffer(piece) ? piece : Buffer.from(piece);
    let offset = 0;
    while (offset < bytes.length) {
        const count = fs.writeSync(fd, bytes, offset, bytes.length - offset, null);
        if (!count) throw new Error('Could not finish writing the file.');
        offset += count;
    }
}

function writeFile(file, pieces) {
    const fd = fs.openSync(file, 'wx', 0o600);
    try {
        for (const piece of pieces) writeChunk(fd, piece);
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

function replaceFile(file, bytes) {
    const dir = directory(path.dirname(file));
    const tmp = path.join(dir, '.save-' + token());
    let previous;
    try { previous = readFile(file, 1024 * 1024); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const replace = data => {
        if (data === undefined) {
            fs.unlinkSync(file);
            return;
        }
        writeFile(tmp, [data]);
        fs.renameSync(tmp, file);
    };
    try {
        if (bytes === undefined && !previous) return;
        replace(bytes);
        try { syncDirectory(dir); }
        catch (error) {
            // rename (or removal) is already visible. Restore the prior
            // contents before reporting failure to the draft on screen.
            replace(previous);
            syncDirectory(dir);
            throw error;
        }
    } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
}

function replaceJson(file, doc) {
    replaceFile(file, doc === null ? undefined : JSON.stringify(doc));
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
            /^draft-[0-9a-f]{64}\.json$/.test(name) || /^\.(?:draft|save)-[0-9a-f]{16}$/.test(name))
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
            replaceFile(destination, raw);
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
            try { syncDirectory(this.library); }
            catch (error) {
                fs.renameSync(destination, tmp);
                syncDirectory(this.library);
                throw error;
            }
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

    suppliedMap(image) {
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

    mapFor(image) {
        return this.suppliedMap(image) || require('./definitions').builtInMap(image);
    }

    mappedReads(files) {
        const names = new Set(fs.readdirSync(this.maps));
        return files.filter(f => f.format === 'srecord' && f.cafd &&
            (names.has(f.cafd + '.json') || require('./definitions').revisions.has(f.cafd)));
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
        replaceJson(this.draftPath(id, hash), selections.size ?
            { schema: 1, baseline: id, fieldMap: hash, selections: Array.from(selections) } : null);
    }

    vehicleReports() {
        return fs.readdirSync(directory(this.reports)).filter(name => inventoryName.test(name)).sort().reverse();
    }

    faultReports() {
        return fs.readdirSync(directory(this.reports)).filter(name => faultName.test(name)).sort().reverse();
    }

    faultReport(name) {
        if (!faultName.test(name)) throw new Error('Invalid diagnostic report name.');
        const doc = JSON.parse(readFile(path.join(directory(this.reports), name), 8 * 1024 * 1024).toString('utf8'));
        if (!require('./fault-report').isReport(doc)) throw new Error('Damaged diagnostic report.');
        return doc;
    }

    rememberUnits(identification) {
        replaceJson(path.join(this.dataDir, 'control-units.json'), identification);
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
        const source = path.join(this.library, id);
        fs.renameSync(source, tmp);
        try { syncDirectory(this.library); }
        catch (error) {
            fs.renameSync(tmp, source);
            syncDirectory(this.library);
            throw error;
        }
        // Once the rename is durable, callers must retire the archived
        // source even when cleanup of the hidden directory is incomplete.
        try { cleanDirectory(tmp); syncDirectory(this.library); }
        catch (error) { return 'Archived copy removed. Some temporary files may remain.'; }
        return 'Archived copy removed.';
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
                    writeChunk(fd, piece);
                    await new Promise((resolve) => setImmediate(resolve));
                }
                if (!active()) throw new Error('Export cancelled.');
                fs.fsyncSync(fd);
            } finally { fs.closeSync(fd); }
            const published = path.join(dest, filename);
            fs.renameSync(tmp, published);
            try { syncDirectory(dest); }
            catch (error) {
                // The rename is visible even when directory sync fails.
                // Avoid a phantom History result and a duplicate on retry.
                fs.unlinkSync(published);
                syncDirectory(dest);
                throw error;
            }
        } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
        return path.join(dest, filename);
    }
}

module.exports = { Library, isMap, digest, replaceJson };
