'use strict';

const fs = require('fs');
const crypto = require('crypto');
const EventEmitter = require('events');
const { hex, NRC, replyTo } = require('./kit/diag');
const { BDC } = require('./lin');
const { PRESETS } = require('./presets');

const PROFILES = 0x360d, COLOR_LIBRARY = 0x360a;
const RECORD_COUNT_OFFSET = 0x20, RECORD_WIDTH = 5, DASH_STRIP = 0x01;
const CACHE_KEY = 'solBdcPalette';
const FIRST_RETRY_MS = 2000, MAX_RETRY_MS = 60000;

// Both 51DD groups are read individually on Sol's existing diagnostic connection.
async function readGroup(diag, did) {
    const id = [did >> 8, did & 0xff];
    const reply = await diag.physical(BDC, 0x22, id, 2000, replyTo(0x22, id),
        { maxRetries: 0, callTimeoutMs: 2000, pendingTimeoutMs: 2000, hardTimeoutMs: 4000 });
    if (!reply) throw new Error('No reply to BDC ' + hex(did));
    if (reply[0] === 0x7f) {
        const reason = reply.length > 2 ? hex(reply[2]) + ' ' + (NRC[reply[2]] || 'refused') : 'incomplete refusal';
        throw new Error('BDC ' + hex(did) + ': ' + reason);
    }
    return Buffer.from(reply.slice(3));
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

function decodePalette(profiles, library) {
    // 360D has a three-byte header followed by a lower/upper index pair per iDrive slot.
    if (profiles.length < 3 + 2 * PRESETS.length || profiles[0] !== PRESETS.length || profiles[1] !== 2 || profiles[2] !== 3)
        throw new Error('Unsupported BDC preset layout');
    if (library.length < RECORD_COUNT_OFFSET + 2) throw new Error('Incomplete BDC color library');
    const entries = library.readUInt16BE(0);
    const count = library.readUInt16BE(RECORD_COUNT_OFFSET);
    const end = RECORD_COUNT_OFFSET + 2 + count * RECORD_WIDTH;
    if (!entries || 2 + entries * 2 > RECORD_COUNT_OFFSET || !count || end > library.length || end > 0x100)
        throw new Error('Unsupported BDC color library size');
    const records = library.slice(RECORD_COUNT_OFFSET + 2, end);
    const strips = [];
    for (let i = 2; i < 2 + entries * 2; i += 2) strips.push(stripColor(records, library[i], library[i + 1]));
    return PRESETS.map((preset) => {
        const at = 3 + (preset.id - 1) * 2;
        const lower = strips[profiles[at]], upper = strips[profiles[at + 1]];
        if (!lower || !upper) throw new Error('Missing BDC strip color for ' + preset.label);
        return { lower, upper };
    });
}

// Restoring Sol's settings on another head unit must not restore that car's swatches.
function headUnitKey() {
    try {
        const id = fs.readFileSync('/etc/machine-id', 'utf8').trim().toLowerCase();
        if (/^[0-9a-f]{32}$/.test(id) && !/^0+$/.test(id))
            return crypto.createHash('sha256').update('sol-palette/' + id).digest('hex');
    } catch (error) { /* Live colors still work without a persistent identity. */ }
    return null;
}

const isColor = (value) => typeof value === 'string' && /^#[0-9A-F]{6}$/.test(value);
function validCache(value, unit) {
    // Version 1 stored file imports. Only reuse a complete palette read from this unit.
    return unit && value && value.version === 2 && value.unit === unit &&
        Array.isArray(value.rows) && value.rows.length === PRESETS.length &&
        value.rows.every((row) => row && isColor(row.lower) && isColor(row.upper));
}

class PresetPalette extends EventEmitter {
    constructor(ctx, diag, canRead) {
        super();
        this.diag = diag;
        this.canRead = canRead;
        this.log = ctx.log;
        this.settings = ctx.settings;
        this.unit = headUnitKey();
        const saved = ctx.settings.get(CACHE_KEY);
        this.rows = validCache(saved, this.unit) ? saved.rows : null;
        this.session = null;
        this.reading = false;
        this.notice = 'Waiting for vehicle colors';
    }

    // One refresh per screen visit or reconnect. Sol's existing tick handles wake-up retries.
    update(active) {
        if (!active) {
            this.session = null;
            this.notice = 'Waiting for vehicle colors';
            return;
        }
        if (!this.session) this.session = { next: 0, delay: FIRST_RETRY_MS };
        if (!this.reading && Date.now() >= this.session.next && this.canRead()) this.read(this.session);
    }

    async read(session) {
        this.reading = true;
        this.notice = 'Reading vehicle colors…';
        this.emit('change');
        try {
            const profiles = await readGroup(this.diag, PROFILES);
            if (session !== this.session || !this.canRead()) return;
            const library = await readGroup(this.diag, COLOR_LIBRARY);
            if (session !== this.session) return;
            const rows = decodePalette(profiles, library);
            const changed = !this.rows || rows.some((row, i) => row.lower !== this.rows[i].lower || row.upper !== this.rows[i].upper);
            this.rows = rows;
            this.notice = '';
            session.next = Infinity;
            if (changed && this.unit) this.settings.set(CACHE_KEY, { version: 2, unit: this.unit, rows });
            this.log.info('Sol preset colors: read all ' + rows.length + ' slots from BDC');
        } catch (error) {
            if (session === this.session) {
                this.notice = 'Vehicle colors unavailable';
                session.next = Date.now() + session.delay;
                session.delay = Math.min(session.delay * 2, MAX_RETRY_MS);
                this.log.warn('Sol preset colors: ' + error.message);
            }
        } finally {
            this.reading = false;
            this.emit('change');
        }
    }

    colors(preset) { return this.rows && preset ? this.rows[preset.id - 1] : null; }
}

module.exports = { PresetPalette, decodePalette };
