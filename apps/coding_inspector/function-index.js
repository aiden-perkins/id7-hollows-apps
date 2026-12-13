'use strict';

const path = require('path');
const N = require('./ncd');
const Fields = require('./fields');
const Fdl = require('./fdl');
const { menu, row } = require('./menu');
const { profileForCafd } = require('./coding-profiles');

let names;
const notice = 'Community label · Matched group layout. Check the function on this software version.';
const spare = /^(?:UNBELEGT|FREI|RESERV|UNUSED|DUMMY|KEINE|SPARE)/i;

// Lookup only the selected revision. The pack contains name candidates,
// never a saved vehicle image. Don't treat byte arrays as native integers
// or infer their order from the size of the mask.
function definition(cafd) {
    if (!names) names = require('./kit/pack').open(path.join(__dirname, 'expert-names'));
    const data = names.json(cafd + '.json');
    if (!Array.isArray(data)) throw new Error('Missing Expert layout.');
    return data;
}

// A guide entry can have no read yet. Use only the exact definition,
// width and mask for a whole field. Never compare a byte within an array.
function definitionField(f) {
    if (!profileForCafd(f.cafd) || f.basis === 'Imported field map') return;
    const at = Number(f.address), mask = Number(f.mask);
    if (f.width > 1 && mask !== (f.width > 4 ? 255 : 256 ** f.width - 1)) return;
    let group;
    try { group = definition(f.cafd).find(g => parseInt(g[0], 16) === (at >>> 8)); }
    catch (e) { return; }
    if (!group || !group[4]) return;
    const found = group[4].find(([start, end, m]) => start === (at & 255) && end - start + 1 === f.width &&
        m === (f.width === 1 ? mask : 255));
    if (found) return { width: f.width, assignments: found[3], checks: found[4], exclusions: found[5] };
}

function groups(image) {
    const profile = profileForCafd(image.cafd);
    if (!profile) return [];
    const data = definition(image.cafd);
    const groups = [];
    for (const [did, group, hash, rows, positions] of data) {
        const base = parseInt(did, 16) * 256;
        const size = profile.blocks.find(([n]) => n * 256 === base);
        if (!size || !image.spans.some(s => s.start === base && s.bytes.length === size[1])) continue;
        groups.push({ did, title: did + ' · ' + (group || 'Functions'), base, hash, rows, positions, length: size[1] });
    }
    return groups;
}

function lookup(image, curated) {
    const fields = [], vectors = [], layout = [];
    const occupied = new Map();
    for (const f of curated) {
        const at = Number(f.address);
        for (let i = 0; i < (f.width || 1); i++)
            occupied.set(at + i, (occupied.get(at + i) || 0) | (f.width > 1 ? 255 : f.mask || 255));
    }
    for (const { did, title, hash, base, rows, positions, length } of groups(image)) {
        if (positions && positions.length) layout.push({ did, title, base, hash, positions });
        const seen = new Set();
        for (const [start, end, mask, name, values] of rows) {
            if (spare.test(name) || end >= length || start < 0 || start > end) continue;
            const address = base + start;
            if (start !== end) {
                vectors.push({ name, group: title, at: address, width: end - start + 1, mask, hash });
                continue;
            }
            if (occupied.get(address) & mask) continue;
            const key = seen.has(name) ? name + ' · ' + N.hex(start) + '/' + N.hex(mask) : name;
            seen.add(key);
            fields.push({ group: title, subgroups: ['Community names'], name: key, address, mask, values,
                community: hash });
        }
    }
    return { fields, vectors, layout };
}

// Build one directory at a time, with no hidden keyboard or text input.
// A result can be reached from any of its words, but never appears twice
// for the same prefix. The result page itself uses the Expert page size.
function browse(nav, title, info, instruction, entries, wordsFor, asRow, onResume) {
    const show = (prefix, subset) => nav.push(() => ({ title: prefix ? title + ' · ' + prefix : title,
        info, count: subset.length, at: i => asRow(subset[i]) }), { onResume: !prefix && onResume });
    function narrow(prefix, subset) {
        if (subset.length <= 12) return show(prefix, subset);
        const letters = new Map();
        for (const e of subset) {
            const words = wordsFor(e).toUpperCase().match(/[A-Z0-9]+/g) || [];
            for (const word of words) {
                if (!word.startsWith(prefix) || word.length === prefix.length) continue;
                const next = word.slice(0, prefix.length + 1);
                if (!letters.has(next)) letters.set(next, new Set());
                letters.get(next).add(e);
            }
        }
        if (!letters.size) return show(prefix, subset);
        const rows = [row('All matches', String(subset.length), () => show(prefix, subset))];
        for (const letter of Array.from(letters.keys()).sort()) {
            const hits = Array.from(letters.get(letter));
            rows.push(row(letter, String(hits.length), () => narrow(letter, hits)));
        }
        const heading = prefix ? title + ' · ' + prefix : title;
        nav.push(() => menu(heading, [info, instruction].filter(Boolean).join('\n'), rows),
            { continuous: true, onResume: !prefix && onResume });
    }
    narrow('', entries);
}

function add(entries, image, map, source) {
    // Prefer an exact FDL match. Keep narrower, named subfields and user
    // definitions alongside it. A separate vector name for that same
    // position is a search alias, not a second result.
    const found = new Set(), arrays = new Map();
    const key = f => [f.at, f.width, f.mask].join('/');
    for (const position of Fdl.positions(map)) {
        const label = position.label, field = label && label.values ? label : undefined;
        const entry = { image, map, source, position, field, name: position.title, at: position.at };
        if (field) found.add(field);
        if (position.width > 1) arrays.set(key(position), entry);
        entries.push(entry);
    }
    for (const field of map.fields) if (!found.has(field))
        entries.push({ image, map, source, field, name: field.name, at: field.at });
    for (const vector of map.vectors || []) {
        const target = arrays.get(key(vector));
        if (target) {
            if (target.name !== vector.name) target.alias = (target.alias || '') + ' ' + vector.name;
        } else entries.push({ image, map, source, vector, name: vector.name, at: vector.at });
    }
}

function searchWords({ name, field, vector, position, at, alias }) {
    const note = position && position.note;
    let words = position && !position.label && !note ? '' : name;
    if (note) words += ' ' + note.name + ' ' + note.title;
    if (alias) words += alias;
    // Entering the address of, for example, the blue channel of a color
    // record also finds the complete byte array containing that channel.
    const end = at + (position || field || vector).width;
    for (let addr = at; addr < end; addr++) words += ' ' + N.address(addr).slice(2);
    return words;
}

function functions(nav, inspect, entries, info, onResume) {
    entries.sort((a, b) => a.name.localeCompare(b.name) || a.at - b.at);
    const asRow = ({ source, image, map, name, field, vector, at, position }) => {
        const group = (field || vector || position).group;
        const open = () => {
            if (field) { inspect.fieldDetails(field, image, map); return; }
            if (position) { Fdl.details(inspect, image, position, null, map); return; }
            const { width, mask, hash } = vector;
            const bytes = Buffer.from(N.read(image, at, width));
            nav.push(() => menu(name, [image.cafd, group, notice].join('\n'), [
                row('Record address', N.address(at)), row('Width', width + ' bytes'),
                row('Mask', '0x' + N.hex(mask)), row('Group layout', hash),
                row('Inspect bytes', N.byteText(Array.from(bytes.slice(0, 6))) + (width > 6 ? '…' : ''),
                    () => inspect.range(image, { start: at, bytes }))
            ]));
        };
        const value = field ? Fields.value(image, field).text : position ? Fdl.value(image, position) : vector.width + ' bytes';
        const location = position ? position.coordinate : N.address(at);
        return Object.assign(row(name, source ? source + ' · ' + value : value, open),
            { help: [source && image.cafd, group, location, position && position.note && position.note.title]
                .filter(Boolean).join(' · ') });
    };
    browse(nav, 'Find function', info, 'Choose the start of a word or any byte address without 0x.', entries,
        searchWords, asRow, onResume);
}

function directory(nav, inspect, image, map) {
    const entries = [];
    add(entries, image, map);
    functions(nav, inspect, entries, image.cafd);
}

function across(nav, inspect, session) {
    const { source, reads } = session;
    const { builtInMap } = require('./definitions');
    const { moduleFor } = require('./coding-profiles');
    // Only the selected source participates. Keep imported definitions
    // distinct from the built-in index and plan against the original map.
    nav.work('Indexing selected reads…', async active => {
        const entries = [];
        let missing = 0;
        for (const read of reads.values()) {
            if (!active()) return;
            const { image, addr, supplied } = read;
            const unit = (moduleFor(image.cafd) || image.cafd.slice(5, 13)) +
                (addr == null ? '' : ' 0x' + N.hex(addr));
            const n = entries.length;
            const builtin = builtInMap(image);
            if (builtin) add(entries, image, builtin, unit);
            if (supplied) add(entries, image, supplied, unit + ' · Imported map');
            if (entries.length === n || read.warning || (builtin && builtin.namesWarning)) missing++;
            await new Promise(resolve => setImmediate(resolve));
        }
        return { entries, missing };
    }, ({ entries, missing }) => {
        if (!entries.length) { nav.message('No indexed fields in these readings.'); return; }
        const info = source.title + ' · ' + reads.size + ' reads' + (missing ? ' · Some names unavailable' : '');
        functions(nav, inspect, entries, info, () => (session.reads !== reads || session.source.files !== source.files) &&
            'The selected readings changed. Open the search again.');
    });
}

module.exports = { groups, lookup, directory, across, browse, notice, definitionField };
