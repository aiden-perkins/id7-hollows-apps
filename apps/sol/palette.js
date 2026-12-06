'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Ncd = require('./ncd');
const { directory, readFile } = require('./local-files');
const { PRESETS } = require('./presets');

const INDEX = 0x360a00, LIBRARY = 0x360a20, PROFILES = 0x360d00;
const RECORD_WIDTH = 5, DASH_STRIP = 0x01;
const CACHE_KEY = 'solBdcPalette';

function block(image, address, length) {
    const values = Ncd.read(image, address, length);
    if (values.includes(null)) throw new Error('Missing BDC coding at ' + Ncd.address(address));
    return Buffer.from(values);
}

// Index entries locate groups of five-byte [lamp type, R, G, B, control] records.
// Type 01 supplies the dash/door strips. Other lamp types can differ by a channel.
function stripColor(records, first, count) {
    if (first + count > records.length / RECORD_WIDTH) return null;
    let rgb = null;
    for (let i = first; i < first + count; i++) {
        const at = i * RECORD_WIDTH;
        if (records[at] !== DASH_STRIP) continue;
        if (rgb !== null) return null;
        rgb = '#' + records.toString('hex', at + 1, at + 4).toUpperCase();
    }
    return rgb;
}

function decodePalette(raw, name) {
    const image = Ncd.decode(raw);
    if (image.format !== 'srecord') throw new Error('Expected an addressed E-Sys NCD');
    if (!bdcExport(name) || image.headerCafd !== Ncd.identity(name))
        throw new Error('BDC 51DD export header and filename must match');
    const header = block(image, PROFILES, 3);
    // Recognize the 51DD eleven-profile, two-zone layout before interpreting any rows.
    if (header[0] !== PRESETS.length || header[1] !== 2 || header[2] !== 3)
        throw new Error('Unsupported BDC preset layout');
    const slots = block(image, PROFILES + 3, header[0] * 2);
    const entries = block(image, INDEX, 2).readUInt16BE(0);
    const count = block(image, LIBRARY, 2).readUInt16BE(0);
    if (!entries || INDEX + 2 + entries * 2 > LIBRARY || !count || LIBRARY + 2 + count * RECORD_WIDTH > 0x360b00)
        throw new Error('Unsupported BDC color library size');
    const index = block(image, INDEX + 2, entries * 2);
    const records = block(image, LIBRARY + 2, count * RECORD_WIDTH);
    const strips = [];
    for (let i = 0; i < index.length; i += 2) strips.push(stripColor(records, index[i], index[i + 1]));
    const rows = [];
    for (let i = 0; i < slots.length; i += 2)
        rows.push({ lower: strips[slots[i]] || null, upper: strips[slots[i + 1]] || null });
    return rows;
}

function bdcExport(name) {
    return typeof name === 'string' && name[0] !== '.' && !/[/\\\x00-\x1f]/.test(name) && /\.ncd$/i.test(name) &&
        /^CAFD_000051DD_/.test(Ncd.identity(name));
}

// Restoring Sol's settings on another head unit must not restore that car's swatches.
function headUnitKey() {
    try {
        const id = fs.readFileSync('/etc/machine-id', 'utf8').trim().toLowerCase();
        if (/^[0-9a-f]{32}$/.test(id) && !/^0+$/.test(id))
            return crypto.createHash('sha256').update('sol-palette/' + id).digest('hex');
    } catch (error) { /* The inbox still works when the platform identity is unavailable. */ }
    return null;
}

const isColor = (value) => value === null || typeof value === 'string' && /^#[0-9A-F]{6}$/.test(value);
function validCache(value, unit) {
    return unit && value && value.version === 1 && value.unit === unit && bdcExport(value.name) && /^[0-9a-f]{64}$/.test(value.hash) &&
        Array.isArray(value.rows) && value.rows.length === PRESETS.length &&
        value.rows.every((row) => row && isColor(row.lower) && isColor(row.upper));
}

class PresetPalette {
    constructor(ctx) {
        this.inbox = path.join(ctx.dataDir, 'inbox');
        this.settings = ctx.settings;
        this.unit = headUnitKey();
        const saved = ctx.settings.get(CACHE_KEY);
        this.saved = validCache(saved, this.unit) ? saved : null;
        this.current = this.saved;
        this.files = [];
        this.notice = '';
    }

    // Only called on screen entry or explicit import. The inbox and settings belong to
    // this installation of Sol. A saved import is bound to the local head unit.
    refresh(name) {
        this.current = null;
        this.files = [];
        try {
            const dir = directory(this.inbox, true);
            this.files = fs.readdirSync(dir).filter(bdcExport).sort();
            if (!name && !this.files.length) {
                this.current = this.saved;
                this.notice = this.saved ? 'Using the last import' : 'Copy this car’s BDC 51DD .ncd to Sol’s data/inbox';
                return;
            }
            if (!name) name = this.files.length === 1 ? this.files[0] : this.saved && this.saved.name;
            if (!this.files.includes(name)) {
                this.notice = 'Choose this car’s current export below';
                return;
            }
            const raw = readFile(path.join(dir, name), Ncd.MAX_FILE);
            const hash = crypto.createHash('sha256').update(raw).digest('hex');
            if (!this.saved || name !== this.saved.name || hash !== this.saved.hash) {
                const rows = decodePalette(raw, name);
                if (!rows.some((row) => row.lower || row.upper)) throw new Error('No dash-strip colors in this export');
                const palette = { version: 1, unit: this.unit, name, hash, rows };
                if (this.unit) this.settings.set(CACHE_KEY, palette);
                this.saved = palette;
            }
            this.current = this.saved;
            this.notice = 'Using ' + name;
        } catch (error) { this.notice = error.message; }
    }

    colors(preset) { return this.current && preset ? this.current.rows[preset.id - 1] : null; }
}

module.exports = { PresetPalette, decodePalette };
