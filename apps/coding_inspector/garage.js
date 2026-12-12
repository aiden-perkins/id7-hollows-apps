'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { directory, readFile } = require('./local-files');
const { digest, replaceJson } = require('./library');
const { identified } = require('./definitions');
const { profilesFor, moduleFor } = require('./coding-profiles');

const hash = /^[a-f0-9]{64}$/;
const keyPattern = /^(car|files|session)-[a-f0-9]{64}$/;
const isTime = at => typeof at === 'string' && Number.isFinite(Date.parse(at));
const text = (s, max) => typeof s === 'string' && s.length > 0 && s.length <= max && !/[\x00-\x1f\x7f]/.test(s);
const now = () => new Date().toISOString();
const folderKey = files => 'files-' + digest(JSON.stringify(files.map(f => f.id).sort()));
const importFolder = info => info && /^App inbox \/ /.test(info.origin) ?
    info.origin.slice('App inbox / '.length).replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 32) : '';

function check(doc, key) {
    if (!doc || !keyPattern.test(key) || doc.key !== key || doc.schema !== 1 || !text(doc.title, 160) ||
        !isTime(doc.at) || !isTime(doc.saved) || !Array.isArray(doc.files) || doc.files.length > 128 ||
        !doc.files.every(f => f && hash.test(f.id) && isTime(f.at) && typeof f.cafd === 'string' &&
            /^CAFD_[\dA-F]{8}_\d{3}_\d{3}_\d{3}$/.test(f.cafd)) ||
        !Array.isArray(doc.edits) || doc.edits.length > 512 || !doc.edits.every(e => e && text(e.id, 128) &&
            text(e.title, 160) && text(e.signature, 2048) && text(e.original, 128) && text(e.choice, 128)) ||
        new Set(doc.edits.map(e => e.id)).size !== doc.edits.length)
        throw new Error('This saved draft could not be verified.');
    const local = key.startsWith('files-');
    if ((local && (!doc.files.length || folderKey(doc.files) !== key)) ||
        new Set(doc.files.map(f => f.id)).size !== doc.files.length ||
        new Set(doc.files.map(f => f.cafd + '/' + f.addr)).size !== doc.files.length ||
        doc.files.some(f => local ? f.addr !== undefined : !Number.isInteger(f.addr) || f.addr < 0 || f.addr > 255))
        throw new Error('Saved readings do not match the selected source.');
    return doc;
}

class Garage {
    constructor(library) {
        this.library = library;
        this.dir = directory(path.join(library.dataDir, 'customize'), true);
    }

    // Store a local, keyed digest only. Neither a list of modules nor an
    // SGBD match proves that the same car has returned.
    vehicleKey(bytes) {
        if (!bytes || bytes.length !== 17 || !Array.from(bytes).every(n => n >= 48 && n <= 90)) return null;
        const vin = Buffer.from(bytes).toString('ascii');
        if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin) || /^(.)\1+$/.test(vin)) return null;
        const file = path.join(this.dir, '.identity');
        let salt;
        try { salt = JSON.parse(readFile(file, 80).toString('utf8')); }
        catch (error) {
            if (error.code !== 'ENOENT') throw error;
            salt = crypto.randomBytes(32).toString('hex');
            replaceJson(file, salt);
        }
        if (typeof salt !== 'string' || !hash.test(salt)) throw new Error('Vehicle identity unavailable.');
        return 'car-' + crypto.createHmac('sha256', salt).update(vin).digest('hex');
    }

    load(key) {
        if (!keyPattern.test(key)) throw new Error('Invalid draft identity.');
        try {
            const raw = readFile(path.join(this.dir, key + '.json'), 1024 * 1024);
            return check(JSON.parse(raw.toString('utf8')), key);
        } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    }

    list() {
        const sources = [], warnings = [];
        for (const name of fs.readdirSync(directory(this.dir))) {
            if (!name.endsWith('.json') || !keyPattern.test(name.slice(0, -5))) continue;
            try { sources.push(this.load(name.slice(0, -5))); }
            catch (error) { warnings.push(error.message); }
        }
        sources.sort((a, b) => b.saved.localeCompare(a.saved));
        return { sources, warnings };
    }

    describe(source) {
        if (source.files.length !== 1 || !source.key.startsWith('files-')) return source.title;
        const file = source.files[0];
        let info;
        try { info = this.library.info(file.id); } catch (_) { /* Retain the missing source's identity. */ }
        return [importFolder(info) || source.title, moduleFor(file.cafd) || file.cafd.slice(5, 13),
            (info ? info.sha256 : file.id).slice(0, 8).toUpperCase()].join(' · ');
    }

    save(source) {
        const doc = check(Object.assign({}, source, { saved: now() }), source.key);
        replaceJson(path.join(this.dir, doc.key + '.json'), doc);
        return doc;
    }

    // A file or an explicitly chosen folder is its own source. Adding a file,
    // changing a read or choosing a different folder cannot inherit its edits.
    fromFiles(files) {
        if (!files.length || files.length > 128) throw new Error('Choose up to 128 coding files.');
        if (files.length > 1 && (files.some(f => f.capture || f.origin !== files[0].origin) ||
            new Set(files.map(f => f.cafd)).size !== files.length))
            throw new Error('Choose a folder with only one read per coding revision.');
        const key = folderKey(files);
        const title = files.length === 1 ? (files[0].capture ? 'Archived vehicle read' : 'Imported file') :
            'Imported folder · ' + files[0].origin.replace(/^App inbox \/ /, '').slice(0, 120);
        const inputs = files.map(f => ({ id: f.id, cafd: f.cafd, at: f.capture ? f.capture.at : f.imported }));
        return this.load(key) || { key, title, schema: 1, at: inputs.map(f => f.at).sort().pop(), files: inputs, edits: [] };
    }

    vehicle(key) {
        const id = key || 'session-' + crypto.randomBytes(32).toString('hex');
        return this.load(id) || { key: id, title: key ? 'Vehicle settings' : 'Unconfirmed vehicle',
            schema: 1, at: now(), files: [], edits: [] };
    }

    // Resolve the exact archived copies without selecting or re-saving them.
    // Comparisons must never make an old source current or reconcile a draft.
    observations(source, requireFiles) {
        const reads = [], missing = [];
        for (const file of source.files) {
            try {
                const read = this.open(file, false, !source.key.startsWith('files-'));
                if (file.addr != null && read.addr !== file.addr) throw new Error('Source does not match this read.');
                reads.push({ file, read });
            } catch (error) {
                if (requireFiles) throw error;
                missing.push({ cafd: file.cafd, addr: file.addr, at: file.at });
            }
        }
        return { reads, missing };
    }

    open(file, fresh, fromCar) {
        const image = this.library.open(file.id);
        if (image.cafd !== file.cafd || !identified(image)) throw new Error('Coding revision could not be confirmed.');
        const capture = image.info.capture;
        if ((fromCar && !capture) || (capture && !profilesFor(capture).some(p => p.cafd === file.cafd)))
            throw new Error('Control unit could not be confirmed.');
        const read = { image, addr: capture && capture.addr, at: file.at, fresh: !!fresh };
        try { read.supplied = this.library.suppliedMap(image); }
        catch (error) { read.warning = 'Imported definitions unavailable. Using built-in settings.'; }
        return read;
    }
}

module.exports = { Garage, importFolder };
