'use strict';

const N = require('./ncd');
const Fields = require('./fields');
const Notes = require('./fdl-notes');
const crypto = require('crypto');
const { menu, row } = require('./menu');

const key = (at, width, mask) => at + '/' + width + '/' + mask;
const count = map => map && map.layout ? map.layout.reduce((n, g) => n + g.positions.length, 0) : 0;
const descriptions = {
    listed: 'Listed', unlisted: 'Unlisted', 'no-list': 'No fixed choices', unchecked: 'Unchecked'
};
const caveat = 'Listed means the value occurs in this definition. It does not identify the original setting for this car.';
const seriesNote = 'BMW excludes these codes from automatic selection for G015 (8 Series Coupé). ' +
    'Other codes can still depend on equipment and market.';

// Compare only complete FDL values. A cabin lighting table is a single
// assignment even if a draft changes several of its individual colors.
// Bound the cache to the 256 possible one-byte codes. Never retain arrays.
const scalars = new Map();
function assignmentIndex(f, hex) {
    let digest = scalars.get(hex);
    if (!digest) {
        digest = crypto.createHash('sha256').update(hex).digest('base64');
        if (hex.length === 2) scalars.set(hex, digest);
    }
    return f.checks.indexOf(digest);
}

function status(f, hex) {
    if (!Array.isArray(f.checks) || f.checks.length !== f.assignments || hex.length !== 2 * f.width)
        return 'unchecked';
    if (!f.assignments) return 'no-list';
    return assignmentIndex(f, hex) !== -1 ? 'listed' : 'unlisted';
}

// Only negative evidence is available. Never label a value "applicable"
// just because the CAF lists it or lacks an explicit exclusion.
function excludedG015(f, hex) {
    return typeof f.exclusions === 'string' && f.exclusions.length === f.assignments &&
        Array.isArray(f.checks) && f.checks.length === f.assignments && hex.length === 2 * f.width &&
        f.exclusions[assignmentIndex(f, hex)] === '1';
}

// Use an exact address, width and mask. A large CAF byte array can contain
// several more specific curated fields. Never use one of those subfields as
// the name or meaning of the entire array.
function labelIndex(map) {
    const index = new Map();
    for (const f of map.vectors || []) index.set(key(f.at, f.width, f.mask), f);
    for (const f of map.tables || []) index.set(key(f.at, f.width, f.mask), f);
    for (const f of map.fields) {
        // A CAF array has an FF mask per byte. A curated integer instead
        // has one mask spanning its whole width. Only a full mask matches.
        if (f.width > 1 && f.mask !== 256 ** f.width - 1) continue;
        index.set(key(f.at, f.width, f.width > 1 ? 255 : f.mask), f);
    }
    return { labels: index, cafd: map.cafd };
}

function fields(group, index) {
    return group.positions.map(([start, end, mask, assignments, checks, exclusions]) => {
        const at = group.base + start, width = end - start + 1;
        const coordinate = N.address(at) + (width > 1 ? ' – ' + N.address(at + width - 1) : ' / ' + N.hex(mask));
        const label = index && index.labels.get(key(at, width, mask));
        const f = { at, width, mask, assignments, checks, label, coordinate, title: label ? label.name : coordinate,
            group: group.did, hash: group.hash, exclusions };
        if (index) f.note = Notes.forField(index.cafd, f);
        if (!label && f.note) f.title = f.note.name;
        return f;
    });
}

function *positions(map, at) {
    if (!map || !map.layout || !map.layout.length) return;
    const index = labelIndex(map);
    for (const group of map.layout) {
        if (at !== undefined && group.base !== (at >>> 8) * 256) continue;
        yield* fields(group, index);
    }
}

// A named field can represent just one slot in a longer FDL table. Show
// the assignment check for the whole table, without implying the subfield
// itself is a factory assignment. Imported definitions stay independent.
function locationRow(inspect, image, map, field, other) {
    if (!map || !map.builtin || !map.fields.includes(field)) return null;
    for (const f of positions(map, field.at)) {
        if (f.label !== field && !(f.width > 1 && f.at <= field.at && f.at + f.width >= field.at + field.width)) continue;
        const state = descriptions[status(f, read(image, f))];
        const comparison = other ? ' → ' + descriptions[status(f, read(other, f))] : '';
        return row('Inspect FDL field', state + comparison, () => details(inspect, image, f, other, map, true));
    }
    return null;
}

function read(image, f, projected) {
    const data = N.read(image, f.at, f.width);
    if (data.some(n => n === null)) throw new Error('This coding block is incomplete.');
    if (projected) for (let i = 0; i < data.length; i++) {
        const b = projected.get(f.at + i);
        if (b) data[i] = b.proposed;
    }
    // All multi-byte positions in the index are unmasked byte arrays.
    // Retain their order and leading zeros, including values wider than JS numbers.
    if (f.width > 1) return Buffer.from(data).toString('hex').toUpperCase();
    return N.hex((data[0] & f.mask) / (f.mask & -f.mask));
}

function projection(image, changed) {
    if (!changed.length) return undefined;
    if (!require('./definitions').identified(image)) return undefined;
    let groups;
    try { groups = require('./function-index').groups(image); }
    catch (error) { return undefined; }
    if (!groups.length) return undefined;
    const projected = new Map(changed.map(b => [Number(b.address), b]));
    const pending = new Map(changed.map(b => [Number(b.address), b.before ^ b.proposed]));
    const locations = [];
    const touched = new Set(Array.from(projected.keys(), at => at >>> 8));
    for (const group of groups) {
        if (!touched.has(group.base >>> 8) || !group.positions) continue;
        for (const f of fields(group)) {
            let affected = false;
            for (let i = f.at; i < f.at + f.width; i++) {
                const bits = pending.get(i);
                if (!(bits & f.mask)) continue;
                affected = true;
                if (bits & ~f.mask) pending.set(i, bits & ~f.mask);
                else pending.delete(i);
            }
            if (!affected) continue;
            const before = read(image, f), proposed = read(image, f, projected);
            const l = { address: N.address(f.at), width: f.width, mask: '0x' + N.hex(f.mask),
                before: status(f, before), proposed: status(f, proposed) };
            if (excludedG015(f, before)) l.beforeExcludedG015 = true;
            if (excludedG015(f, proposed)) l.proposedExcludedG015 = true;
            locations.push(l);
        }
    }
    return { complete: !pending.size && locations.every(l => l.proposed !== 'unchecked'), locations };
}

function checkRow(nav, checks) {
    if (!checks) return null;
    if (!checks.locations.length) return row('Check assignments', 'No matching positions');
    const rows = checks.locations.map(l => {
        const end = Number(l.address) + l.width - 1;
        const label = l.address + (l.width > 1 ? ' – ' + N.address(end) : ' / ' + l.mask);
        const original = l.beforeExcludedG015 ? 'Excluded G015' : descriptions[l.before];
        const proposed = l.proposedExcludedG015 ? 'Excluded G015' : descriptions[l.proposed];
        return row(label, original + ' → ' + proposed);
    });
    const unlisted = checks.locations.filter(l => l.proposed === 'unlisted').length;
    const excluded = checks.locations.filter(l => l.proposedExcludedG015).length;
    const warnings = [unlisted && unlisted + ' unlisted', excluded && excluded + ' excluded G015'].filter(Boolean);
    const summary = (checks.complete ? '' : 'Partial · ') + (warnings.join(' · ') || rows.length + ' checked');
    const note = excluded || checks.locations.some(l => l.beforeExcludedG015) ? seriesNote : caveat;
    return row('Check assignments', summary, () => nav.push(() => menu('Check assignments',
        'Original → proposed · Whole fields after combining edits.\n' + note, rows)));
}

function summary(hex) {
    return '0x' + hex.slice(0, 16) + (hex.length > 16 ? '…' : '');
}

function changedBytes(at, before, after) {
    const rows = [];
    for (let i = 0; i < before.length; i += 2) {
        const a = before.slice(i, i + 2), b = after.slice(i, i + 2);
        if (a !== b) rows.push(row(N.address(at + i / 2), '0x' + a + ' → 0x' + b));
    }
    return rows;
}

function value(image, f) {
    const actual = read(image, f), meaning = Notes.describe(f.note, actual);
    if (meaning) return meaning + (actual.length <= 6 ? ' · 0x' + actual : '');
    return f.width === 1 && f.label ? Fields.value(image, f.label).text : summary(actual);
}

function changes(before, after, map, other) {
    if (!count(map) || !count(other) || before.cafd !== after.cafd ||
        map.cafd !== before.cafd || other.cafd !== after.cafd) return [];
    const index = labelIndex(map), result = [];
    for (const group of map.layout) {
        if (!other.layout.some(g => g.did === group.did && g.hash === group.hash)) continue;
        for (const f of fields(group, index)) {
            const a = read(before, f), b = read(after, f);
            if (a !== b) result.push({ field: f, before: a, after: b,
                beforeStatus: status(f, a), afterStatus: status(f, b) });
        }
    }
    return result;
}

function overlap(map, other) {
    if (!count(map) || !count(other) || map.cafd !== other.cafd) return null;
    const common = (a, b) => a.layout.filter(g => b.layout.some(h => g.did === h.did && g.hash === h.hash));
    const groups = common(map, other);
    return { shared: groups.reduce((n, group) => n + group.positions.length, 0),
        beforeOnly: map.layout.filter(g => !groups.includes(g)).map(g => g.did),
        afterOnly: other.layout.filter(g => !groups.some(h => g.did === h.did && g.hash === h.hash)).map(g => g.did) };
}

function entry(f) {
    const note = f.note && { title: f.note.title, function: f.note.name, origin: f.note.origin,
        meaning: f.note.meaning, limit: f.note.limit, references: f.note.references };
    return { group: f.group, address: N.address(f.at), width: f.width, mask: '0x' + N.hex(f.mask),
        name: f.label && f.label.name, basis: f.label && (f.label.community || f.label.hash ? 'community' : 'curated'),
        assignments: f.assignments, interpretation: note };
}

function selectedLabel(field, hex) {
    const explicit = Notes.describe(field.note, hex);
    if (explicit) return explicit;
    // Single-byte values are already right-shifted. Multi-byte records can use
    // per-field endianness or encode several different components.
    if (field.width === 1 && field.label && field.label.values)
        return field.label.values[parseInt(hex, 16)];
}

// Only single-byte masks have a complete, bounded numeric domain. Test
// each possible code against the existing membership check on demand.
// Never synthesize alternatives for an array or feed this into a planner.
function scalarCodes(f) {
    if (f.width !== 1 || !f.assignments || !f.mask || f.mask > 255) return [];
    const codes = [], max = f.mask / (f.mask & -f.mask);
    if (max & (max + 1)) return [];
    for (let n = 0; n <= max; n++) if (status(f, N.hex(n)) === 'listed') codes.push(n);
    return codes.length === f.assignments ? codes : [];
}

function openCodes(nav, image, f, other) {
    const codes = scalarCodes(f);
    if (!codes.length) { nav.message('Cannot verify the list of codes.'); return; }
    const current = Number('0x' + read(image, f)), byte = N.read(image, f.at, 1)[0];
    const comparison = other && Number('0x' + read(other, f));
    const asByte = n => (byte & ~f.mask) | (n * (f.mask & -f.mask));
    const rows = codes.map(n => {
        const code = '0x' + N.hex(n), selected = n === current ? (other ? 'Baseline' : 'Selected') : '';
        const label = selectedLabel(f, N.hex(n));
        const part = [selected, n === comparison && 'Comparison', label].filter(Boolean);
        const value = (f.mask === 255 ? 'Decimal ' + n : 'Byte 0x' + N.hex(asByte(n))) +
            (excludedG015(f, N.hex(n)) ? ' · Excluded G015' : '');
        return Object.assign(row([code].concat(part).join(' · '), value), { id: String(n),
            help: 'Code ' + n + ' · 0x' + N.hex(asByte(n)) + ' · ' + asByte(n).toString(2).padStart(8, '0')
        });
    });
    const source = (other ? 'Baseline' : 'Stored') + ' byte 0x' + N.hex(byte) + ' · Mask 0x' + N.hex(f.mask);
    const missing = !codes.includes(current) ? ' · Code 0x' + N.hex(current) + ' is unlisted' : '';
    const info = [source + missing, 'Read-only · Codes across configurations. Other bits retain their ' +
        (other ? 'baseline' : 'stored') + ' values.'];
    if (f.exclusions) info.push(seriesNote);
    if ((f.note && f.note.origin === 'Related layouts and reports') || (f.label && f.label.community))
        info.push('Community labels · Check their meaning on this revision.');
    if (other) info.push('Comparison code 0x' + N.hex(comparison) + (codes.includes(comparison) ? '' : ' · Unlisted'));
    nav.push(() => menu('Listed codes', info.join('\n'), rows),
        { selectedId: codes.includes(current) ? String(current) : null });
}

function comparisonEntry({ field, before, after, beforeStatus, afterStatus }) {
    return Object.assign(entry(field), { before, after, beforeStatus, afterStatus,
        beforeExcludedG015: excludedG015(field, before) || undefined, afterExcludedG015: excludedG015(field, after) || undefined,
        beforeLabel: selectedLabel(field, before), afterLabel: selectedLabel(field, after) });
}

function *report(image, map) {
    const index = labelIndex(map);
    const head = { schema: 1, kind: 'fdl-inspection', created: new Date().toISOString(),
        cafd: image.cafd, source: image.info.sha256,
        encoding: 'Unshifted hex for a single byte. Longer values retain file byte order. Assignment counts span configurations.',
        excludedG015Meaning: seriesNote };
    yield JSON.stringify(head, null, 2).slice(0, -2) + ',\n  "fields": [\n';
    let first = true;
    for (const g of map.layout) {
        const rows = fields(g, index).map(f => {
            const hex = read(image, f);
            return JSON.stringify(Object.assign(entry(f), { hex, status: status(f, hex),
                excludedG015: excludedG015(f, hex) || undefined, selectedLabel: selectedLabel(f, hex) }));
        });
        yield (first ? '' : ',\n') + rows.join(',\n');
        first = false;
    }
    yield '\n]}\n';
}

function explanation(note) {
    return [note.meaning, note.limit].filter(Boolean).map(paragraph =>
        paragraph.replace(/(.{1,112})(?:\s+|$)/g, '$1\n').trim()).join('\n');
}

function details(inspect, image, f, other, map, fromNamed) {
    const nav = inspect.nav;
    const rows = [];
    const note = f.note;
    if (note) rows.push(Object.assign(row('Interpretation', note.title, () =>
        nav.push(() => menu(note.title, explanation(note), [
            row('Function', note.name), row('Basis', note.origin), row('Position', f.coordinate),
            row('Sources in FDL export', String((note.references || []).length))
        ]))), { help: note.meaning }));
    const inspectValue = (source, label) => {
        const span = { start: f.at, bytes: Buffer.from(N.read(source, f.at, f.width)) };
        if (f.label && f.label.cabin) {
            const table = require('./lighting').cabinRow(nav, source, f.label.cabin, other ? label : '');
            if (table) rows.push(table);
        }
        rows.push(row(label, value(source, f), () => inspect.range(source, span)));
        const hex = read(source, f);
        rows.push(row(label + ' in definition', descriptions[status(f, hex)]));
        if (excludedG015(f, hex)) rows.push(Object.assign(row('G015 automatic selection', 'Excluded'), { help: seriesNote }));
    };
    inspectValue(image, other ? 'Baseline' : 'Selected value');
    if (other) inspectValue(other, 'Comparison');
    if (other && f.width > 1) {
        const delta = changedBytes(f.at, read(image, f), read(other, f));
        if (delta.length) rows.unshift(row('Changed bytes', String(delta.length),
            () => nav.push(() => menu('Changed bytes', f.coordinate + ' · Baseline → comparison', delta))));
    }
    if (f.width === 1 && f.assignments) rows.push(row('Listed codes', String(f.assignments),
        () => openCodes(nav, image, f, other)));
    else rows.push(row('Assignments across configurations', String(f.assignments)));
    if (!fromNamed && f.label && f.label.values) rows.push(row('Named function', f.label.name,
        () => inspect.fieldDetails(f.label, image, map, other)));
    rows.push(row('Position', f.coordinate), row('Group', f.group),
        row('Width', f.width + (f.width === 1 ? ' byte' : ' bytes')), row('Group layout', f.hash));
    nav.push(() => menu(f.title, [
        !f.label && note ? 'Reference name · Confirm the meaning on this revision.' :
            !f.label ? 'BMW omitted this name. The location is known.' :
            f.label.community || f.label.hash ? 'Community label · Verify the meaning on this revision.' : 'Curated field',
        f.width > 1 ? 'Byte array in file order. Open a value for all bytes.' :
            'The value is shifted to bit zero. Open it for the complete source byte.',
        caveat
    ].join('\n'), rows));
}

function checkAssignments(inspect, image, map, index) {
    const buckets = { unlisted: [], 'no-list': [], unchecked: [], listed: [] };
    const excluded = [];
    for (const group of map.layout) {
        for (const f of fields(group, index)) {
            const hex = read(image, f);
            buckets[status(f, hex)].push(f);
            if (excludedG015(f, hex)) excluded.push(f);
        }
    }
    if (excluded.length) buckets.excluded = excluded;
    const nav = inspect.nav, rows = [];
    for (const id of Object.keys(buckets)) {
        const list = buckets[id], title = id === 'excluded' ? 'Listed but excluded for G015' : descriptions[id];
        if (!list.length && id === 'unchecked') continue;
        const select = () => nav.push(() => ({ title, info: id === 'excluded' ? seriesNote : image.cafd + ' · ' + caveat,
            count: list.length,
            at: i => {
                const f = list[i];
                return Object.assign(row(f.title, value(image, f), () => details(inspect, image, f, null, map)),
                    { help: f.label && f.coordinate });
            } }));
        rows.push(row(title, String(list.length), list.length ? select : undefined));
    }
    nav.push(() => menu('Check assignments', caveat +
        '\nUnlisted values can be valid custom data. A field with no fixed choices may be calculated.', rows));
}

function open(inspect, image, map) {
    const nav = inspect.nav, index = labelIndex(map);
    const rows = map.layout.map(group => row(group.title, String(group.positions.length), () => {
        const entries = fields(group, index);
        nav.push(() => ({ title: group.title, info: image.cafd + ' · Unnamed entries show address and mask or range.',
            count: entries.length, at: i => {
                const f = entries[i];
                return Object.assign(row(f.title, value(image, f), () => details(inspect, image, f, null, map)),
                    { help: f.label && f.coordinate });
            } }));
    }));
    rows.unshift(row('Export FDL list', 'JSON', () => inspect.output('fdl-list', () => report(image, map))),
        row('Check assignments', 'Whole fields', () => checkAssignments(inspect, image, map, index)));
    nav.push(() => menu('All FDL fields', image.cafd + ' · ' + count(map) + ' locations in complete coding blocks.' +
        '\nIncludes unnamed fields and arrays. Values come from this read.', rows));
}

function comparison(inspect, run) {
    inspect.nav.push(() => ({ title: 'Changed FDL locations',
        info: 'Compared complete groups with matching layouts. Some names come from community tables.',
        count: run.locations.length, at: i => {
            const { field: f, before, after } = run.locations[i];
            const delta = f.width > 8 && changedBytes(f.at, before, after);
            const value = delta && delta.length ? delta[0].label + ' · ' + delta[0].value +
                (delta.length > 1 ? ' +' + (delta.length - 1) : '') : summary(before) + ' → ' + summary(after);
            return Object.assign(row(f.title, value,
                () => details(inspect, run.before, f, run.after, run.map)),
            { help: [f.coordinate, f.note && f.note.title].filter(Boolean).join(' · ') });
        } }));
}

module.exports = { count, open, changes, comparison, entry, comparisonEntry, report, overlap, projection, checkRow,
    positions, value, details, locationRow, scalarCodes, excludedG015 };
