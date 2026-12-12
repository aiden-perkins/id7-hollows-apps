'use strict';

// Sources: idrive7-apps/kit/runtime/diag.js (functional reply map),
// apps/dtc_scanner/main.js and context.js (status and local table lookup).
// The upstream pack is already bundled by the build. No link, jobs, scan
// files, vehicle identifiers or other app's private data are opened here.
// UDS 19 02 response layout and status definitions:
// https://uds.readthedocs.io/en/stable/pages/knowledge_base/service.html
// https://www.autosar.org/fileadmin/standards/R23-11/CP/AUTOSAR_CP_SWS_DiagnosticEventManager.pdf#page=305
const path = require('path');
const { hex } = require('./ncd');
const byte = n => Number.isInteger(n) && n >= 0 && n <= 255;
const maskOK = mask => mask === 0xFF || mask === 0x0C;
const codeOK = code => typeof code === 'string' && /^[0-9A-F]{6}$/.test(code);
const variantOK = v => typeof v === 'string' && /^[a-zA-Z0-9_]+$/.test(v);
const clean = text => typeof text === 'string' ? text.replace(/[\x00-\x1f\x7f]/g, ' ').trim() : '';
const statusBits = [
    'Last test failed', 'Failed this cycle', 'Pending', 'Confirmed',
    'Not tested since clearing', 'Failed since clearing', 'Not tested this cycle', 'Warning indicator requested'
];
const nrcLabels = {
    0x10: 'Request refused', 0x11: 'Service unsupported', 0x12: 'Scan unsupported', 0x13: 'Invalid request length',
    0x21: 'Control unit busy', 0x22: 'Conditions not met', 0x31: 'Request out of range', 0x33: 'Access denied',
    0x78: 'No final response', 0x7E: 'Unavailable in this session', 0x7F: 'Unavailable in this session'
};
const refusal = nrc => (nrcLabels[nrc] || 'Request refused') + ' (NRC 0x' + hex(nrc) + ')';
const missing = 'No response', malformed = 'Invalid fault reply', wrong = 'Unexpected reply';
const unsupported = 'Requested status unavailable', partial = 'Incomplete fault record';
const errors = [missing, malformed, wrong, unsupported, partial];

function statusInfo(status) {
    const label = status & 1 ? 'Active' : status & 0x80 ? 'Warning requested' : status & 4 ? 'Pending' :
        status & 8 ? 'Stored' : status & 0x22 ? 'History' : 'Not tested';
    return { label, details: statusBits.filter((_, bit) => status & (1 << bit)) };
}

// The third byte is the ECU's supported status mask, not the request mask.
// Require whole four-byte records. A partial frame can never be a clean scan.
function parseReply(uds, mask = 0xFF) {
    if (!maskOK(mask)) throw new Error('Unsupported fault status mask.');
    const failed = (error, nrc = null) => ({ ok: false, error, nrc, availableMask: null, dtcs: [] });
    if (uds == null) return failed(missing);
    if ((!Array.isArray(uds) && !(uds instanceof Uint8Array)) || !uds.length) return failed(malformed);
    for (const value of uds) if (!byte(value)) return failed(malformed);
    if (uds[0] === 0x7F && uds[1] === 0x19)
        return uds.length === 3 ? failed(refusal(uds[2]), uds[2]) : failed(malformed);
    if (uds[0] !== 0x59 || uds[1] !== 0x02) return failed(wrong);
    if (uds.length < 3 || (uds.length - 3) % 4) return failed(partial);
    const availableMask = uds[2];
    if (!(availableMask & mask)) return failed(unsupported);
    const dtcs = [], seen = new Set();
    for (let i = 3; i < uds.length; i += 4) {
        const code = hex((uds[i] << 16) | (uds[i + 1] << 8) | uds[i + 2], 6);
        const status = uds[i + 3];
        if (!(status & mask & availableMask) || seen.has(code)) return failed(malformed);
        seen.add(code);
        // Preserve the full byte for inspection. Describe only bits the
        // reporting ECU actually advertises as supported.
        dtcs.push(Object.assign({ code, status }, statusInfo(status & availableMask)));
    }
    return { ok: true, error: '', nrc: null, availableMask, dtcs };
}

let pack;
function localPack() {
    if (pack === undefined) {
        try { pack = require('./kit/pack').open(path.join(__dirname, 'dtc_db')); }
        catch (error) { pack = null; }
    }
    return pack;
}

// Resolve the type only by the address plus its reported SGBD index.
// Never use the coding catalog's expected type as proof of the fitted ECU.
function read(db, table, key) {
    try { return db && db.get(table, key); } catch (error) { return null; }
}

function variantFor(db, addr, sgbd) {
    const v = codeOK(sgbd) && read(db, 'sgbd_index.json', hex(addr) + ' ' + sgbd);
    return variantOK(v) ? v : '';
}

const exact = 'Control unit type', address = 'Control unit address', possible = 'Code only',
    ambiguous = 'Multiple meanings', unknown = 'No local match';

function describe(db, addr, code, variant) {
    const at = hex(addr);
    const specific = variant && (clean(read(db, 'tables/variant/' + variant.toLowerCase() + '.json', code)) ||
        clean(read(db, 'texts/' + variant + '.json', code)));
    if (specific) return { text: specific, source: exact };
    const list = read(db, 'code_texts.json', code);
    const shared = clean(read(db, 'dtc_texts.json', at + ':' + code)) ||
        clean(read(db, 'tables/addr/' + at + '.json', code)) || clean(list && typeof list === 'object' && list[at]);
    if (shared) return { text: shared, source: address };
    const count = read(db, 'tables/ambiguous.json', code);
    if (Number.isInteger(count) && count > 1)
        return { text: count + ' possible meanings. No match for this control unit.', source: ambiguous };
    // A code-only match may describe a different ECU, even with an SGBD.
    // Example from upstream issue 234: 440021 at the right headlight.
    const generic = clean(list) || clean(read(db, 'tables/codes.json', code));
    if (generic) return { text: 'Possible meaning only · ' + generic, source: possible };
    return { text: 'No description available for this code.', source: unknown };
}

function lookup(addr, code, sgbd, db = localPack()) {
    if (!byte(addr) || !codeOK(code)) throw new Error('Invalid fault identity.');
    const variant = variantFor(db, addr, sgbd);
    return Object.assign({ variant }, describe(db, addr, code, variant));
}

function totals(units) {
    const expected = units.length, checked = units.filter(u => u.ok).length;
    let faultCount = 0, activeCount = 0;
    for (const u of units) for (const d of u.dtcs) {
        faultCount++;
        if (d.status & u.availableMask & 1) activeCount++;
    }
    return { complete: checked === expected && units.some(u => u.discovered), expected, checked,
        answered: units.filter(u => u.error !== missing).length, unavailable: expected - checked,
        faultCount, activeCount };
}

function buildReport(units, replies, options = {}) {
    const { mask = 0xFF, db = localPack() } = options;
    if (!Array.isArray(units) || !(replies instanceof Map) || !maskOK(mask)) throw new Error('Invalid scan input.');
    const inventory = new Map(), result = [];
    for (const u of units) {
        if (!u || !byte(u.addr) || inventory.has(u.addr)) throw new Error('Invalid control unit inventory.');
        inventory.set(u.addr, u);
    }
    const addresses = new Set([...inventory.keys(), ...replies.keys()]);
    for (const addr of addresses) {
        if (!byte(addr)) throw new Error('Invalid fault reply address.');
        const unit = inventory.get(addr) || {}, sgbd = codeOK(unit.sgbd) ? unit.sgbd : '';
        const variant = variantFor(db, addr, sgbd);
        const name = (variant && clean(read(db, 'unit_names.json', variant))) || clean(unit.name) || 'Control unit 0x' + hex(addr);
        const parsed = parseReply(replies.get(addr), mask);
        for (const d of parsed.dtcs) Object.assign(d, describe(db, addr, d.code, variant));
        result.push(Object.assign({ addr, name, sgbd, variant, discovered: inventory.has(addr) }, parsed));
    }
    result.sort((a, b) => b.dtcs.length - a.dtcs.length || a.addr - b.addr);
    return Object.assign({ mask, units: result }, totals(result));
}

// Confirm the stored status descriptions and counters without reinterpreting
// an older scan with the current database or inventory.
function isReport(r) {
    if (!r || r.schema !== 1 || r.kind !== 'fault-scan' || r.source !== 'Vehicle' || !maskOK(r.mask) ||
        typeof r.at !== 'string' || !Number.isFinite(Date.parse(r.at)) || new Date(r.at).toISOString() !== r.at ||
        !Array.isArray(r.units) || r.units.length > 256) return false;
    const seen = new Set();
    for (const u of r.units) {
        if (!u || !byte(u.addr) || seen.has(u.addr) || !u.name || clean(u.name) !== u.name ||
            typeof u.discovered !== 'boolean' || (u.sgbd !== '' && !codeOK(u.sgbd)) ||
            (u.variant !== '' && (!variantOK(u.variant) || !u.sgbd)) || !Array.isArray(u.dtcs)) return false;
        seen.add(u.addr);
        if (u.ok === false) {
            if (u.dtcs.length || u.availableMask !== null || (u.nrc === null ? !errors.includes(u.error) :
                !byte(u.nrc) || u.error !== refusal(u.nrc))) return false;
            continue;
        }
        if (u.ok !== true || u.error !== '' || u.nrc !== null || !byte(u.availableMask) || !(u.availableMask & r.mask))
            return false;
        const codes = new Set();
        for (const d of u.dtcs) {
            if (!d || !codeOK(d.code) || codes.has(d.code) || !byte(d.status) || !(d.status & r.mask & u.availableMask) ||
                !d.text || clean(d.text) !== d.text || ![exact, address, possible, ambiguous, unknown].includes(d.source) ||
                (d.source === exact && !u.variant)) return false;
            codes.add(d.code);
            const info = statusInfo(d.status & u.availableMask);
            if (info.label !== d.label || !Array.isArray(d.details) || info.details.length !== d.details.length ||
                !info.details.every((value, i) => value === d.details[i])) return false;
        }
    }
    const counts = totals(r.units);
    return Object.keys(counts).every(k => counts[k] === r[k]);
}

module.exports = { parseReply, lookup, buildReport, isReport };
