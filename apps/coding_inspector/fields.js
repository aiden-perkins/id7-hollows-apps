'use strict';
const N = require('./ncd');

function integer(value, max, what) {
    if (typeof value === 'string' && /^(?:0x[0-9a-f]+|[0-9]+)$/i.test(value)) value = Number(value);
    if (!Number.isSafeInteger(value) || value < 0 || value > max) throw new Error('Invalid ' + what);
    return value;
}

function label(value, what) {
    if (typeof value !== 'string' || !value.trim() || value.length > 96 || /[\x00-\x1f\x7f]/.test(value))
        throw new Error('Invalid ' + what);
    return value.trim();
}

// A map describes only explicitly supplied fields of one exact CAFD revision.
// Addresses refer to S-record addresses. Unknown container offsets have no field semantics.
function parseMap(data) {
    const doc = JSON.parse(data.toString('utf8').replace(/^\uFEFF/, ''));
    if (!doc || doc.schema !== 1 || typeof doc.cafd !== 'string' ||
        !/^CAFD_[0-9a-f]{8}_\d{3}_\d{3}_\d{3}$/i.test(doc.cafd))
        throw new Error('Map needs schema 1 and an exact CAFD identifier and revision.');
    if (!Array.isArray(doc.fields) || !doc.fields.length || doc.fields.length > 1024)
        throw new Error('A map must define 1 to 1,024 fields.');
    const names = new Set();
    const fields = doc.fields.map((item, index) => {
        if (!item || typeof item !== 'object') throw new Error('Invalid field ' + (index + 1));
        const name = label(item.name, 'field name'), group = item.group === undefined ? '' : label(item.group, 'group');
        // Flat schema-1 maps remain valid. Subgroups preserve deeper FDL folders
        // without parsing separators out of literal E-Sys group names.
        const nested = item.subgroups === undefined ? [] : item.subgroups;
        if (!Array.isArray(nested) || nested.length > 16) throw new Error('Invalid subgroups for ' + name);
        const path = (group ? [group] : []).concat(nested.map(s => label(s, 'subgroup')));
        const key = JSON.stringify([path, name]);
        if (names.has(key)) throw new Error('Duplicate field ' + name);
        names.add(key);
        const width = integer(item.width === undefined ? 1 : item.width, 4, name + ' width');
        if (!width) throw new Error('Zero width for ' + name);
        const at = integer(item.address, 0x100000000 - width, name + ' address');
        const max = Math.pow(256, width) - 1;
        const mask = integer(item.mask === undefined ? max : item.mask, max, name + ' mask');
        if (!mask) throw new Error('Empty mask for ' + name);
        let divisor = 1;
        while ((mask / divisor) % 2 === 0) divisor *= 2;
        const maxValue = mask / divisor;
        if (!Number.isInteger(Math.log2(maxValue + 1))) throw new Error('A field mask must be contiguous: ' + name);
        const order = item.order === undefined ? 'big' : item.order;
        if (order !== 'big' && order !== 'little') throw new Error('Invalid byte order for ' + name);
        const values = Object.create(null);
        if (item.values !== undefined) {
            if (!item.values || Array.isArray(item.values) || typeof item.values !== 'object') throw new Error('Invalid value labels for ' + name);
            Object.keys(item.values).forEach((k) => {
                const n = integer(k, maxValue, name + ' value');
                if (values[n] !== undefined) throw new Error('Duplicate value for ' + name);
                values[n] = label(item.values[k], 'value label');
            });
        }
        const field = { name, group: path.join(' / '), path, at, width, order, mask, divisor, values };
        // A user-supplied exact map may explicitly associate a catalog part
        // with an ECU. A matching display name alone never opts a field in.
        if (item.owner !== undefined) {
            const o = item.owner;
            if (!o || !/^[A-Z0-9_]{1,96}$/.test(o.id) || !/^[A-Z0-9_]{1,32}$/.test(o.module) ||
                typeof o.id !== 'string' || typeof o.module !== 'string')
                throw new Error('Invalid owner setting for ' + name);
            field.owner = { id: o.id, module: o.module, basis: 'Imported field map' };
        }
        return field;
    });
    return { cafd: doc.cafd.toUpperCase(), fields };
}

function describe(field, number) {
    const raw = '0x' + N.hex(number);
    return field.values[number] === undefined ? raw : field.values[number] + ' (' + raw + ')';
}

// Two named 31-byte aiming tables have been checked against the complete
// FDL assignments. Keep the entire ordered string, including leading zeros.
// This codec is restricted to built-in profiles. A schema-1 import still
// has the same 1..4 byte integer limits and cannot create a table editor.
function profileTable(f) {
    const keys = Object.keys(f.values);
    if (!f.profileOnly || f.width !== 31 || f.mask !== 255 || !keys.length ||
        keys.some(hex => !/^[0-9A-F]{62}$/.test(hex) || !f.factoryValues.includes(hex)))
        throw new Error('Invalid profile table ' + f.name);
    return { name: f.name, group: f.group, path: [f.group], at: f.address, width: f.width, mask: 255,
        order: 'big', values: f.values, table: true, owner: f };
}

const codes = field => field.table ? Object.keys(field.values) : Object.keys(field.values).map(Number);

function value(image, field) {
    const bytes = N.read(image, field.at, field.width);
    if (bytes.every((v) => v === null)) return { number: null, text: 'Absent' };
    if (bytes.some((v) => v === null)) return { number: null, text: 'Incomplete' };
    if (field.table) {
        const number = Buffer.from(bytes).toString('hex').toUpperCase();
        return { number, text: describe(field, number) };
    }
    if (field.order === 'little') bytes.reverse();
    const word = bytes.reduce((n, b) => n * 256 + b, 0);
    const number = ((word & field.mask) >>> 0) / field.divisor;
    return { number, text: describe(field, number) };
}

function comparison(map, a, b, secondMap) {
    const result = [];
    let shared = 0;
    if (!map || a.format !== 'srecord' || b.format !== 'srecord' || a.cafd !== b.cafd || a.cafd !== map.cafd ||
        (secondMap && secondMap.cafd !== map.cafd)) return { shared, changes: result };
    const key = f => JSON.stringify([f.at, f.width, f.order, f.mask, f.name, f.path]);
    const other = secondMap && secondMap.cafd === map.cafd && new Map(secondMap.fields.map(f => [key(f), f]));
    for (const field of map.fields) {
        const comparison = other ? other.get(key(field)) : field;
        // Palette indexes are local to each read. If its layout no longer
        // matches, leave this difference to the raw-byte comparison.
        if (!comparison) continue;
        const before = value(a, field), after = value(b, comparison);
        if (before.number === null || after.number === null) continue;
        shared++;
        if (before.number !== after.number || before.text !== after.text) result.push({ field, before, after, comparison });
    }
    return { shared, changes: result };
}

function changes(map, a, b, secondMap) { return comparison(map, a, b, secondMap).changes; }

module.exports = { parseMap, describe, value, changes, comparison, profileTable, codes };
