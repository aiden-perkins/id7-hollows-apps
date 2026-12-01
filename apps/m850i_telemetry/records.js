'use strict';

const { fault } = require('./link');

const AMBIENT = 'Ambient Pressure';
const word = (n) => [Math.floor(n / 256) & 255, n & 255];
const address = (n) => [Math.floor(n / 0x1000000), Math.floor(n / 0x10000) & 255].concat(word(n));
const sizeOf = (field) => field.bytes * (field.count || 1);

function record(did, fields, aggregate) {
    const layout = [];
    let length = 0, ambient = null;
    for (const field of fields) {
        for (let i = 0; i < (field.count || 1); i++) {
            const name = field.count > 1 ? field.name + ' ' + (i + 1) : field.name;
            const item = { field, name, offset: length, ram: name.startsWith('(RAM) ') };
            if (name === AMBIENT && field.unit === 'hPa') ambient = item;
            layout.push(item);
            length += field.bytes;
        }
    }
    return { did, fields, length, aggregate, layout, ambient };
}

// Multiple direct DIDs may be returned as an ordered subset. A missing or a
// short record must never shift the byte offsets used for the following bank values.
function unpack(reply, records) {
    const samples = [];
    let pos = 1, index = 0;
    while (pos + 2 <= reply.length) {
        const did = reply[pos] * 256 + reply[pos + 1];
        while (index < records.length && records[index].did !== did) index++;
        if (index === records.length) break;
        const entry = records[index++];
        pos += 2;
        if (pos + entry.length > reply.length) throw fault('Short measurement record', 'layout');
        samples.push({ entry, bytes: reply.slice(pos, pos + entry.length) });
        pos += entry.length;
    }
    if (pos !== reply.length || !samples.length) throw fault('Unexpected measurement layout', 'layout');
    return samples;
}

function scalar(bytes, pos, f) {
    let n = 0;
    for (let i = 0; i < f.bytes; i++) n = n * 256 + bytes[pos + (f.little ? f.bytes - 1 - i : i)];
    if (f.signed && n >= Math.pow(2, f.bytes * 8 - 1)) n -= Math.pow(2, f.bytes * 8);
    return n * f.scale + f.offset;
}

function displayUnits(raw, field, unit, ambient) {
    if (unit === 'psig') {
        if (!Number.isFinite(ambient)) return NaN;
        // BM3 3.28.002 0x1810DC2FD and 0x1810DC43E, including its gauge
        // display of the already differential boost-deviation measurement.
        if (field.unit === 'hPa') return (raw - ambient) * 0.0145;
        if (field.unit === 'MPa') return (raw - ambient / 10000) * 145;
        return NaN;
    }
    if (unit === 'F' && field.unit === 'C') return raw * 1.8 + 32;
    if (unit === 'mph' && field.unit === 'km/h') return raw * 0.621371;
    if (unit === 'AFR' && field.unit === 'lambda') return raw * 14.7;
    if (unit === field.unit || (unit === '-' && ['ratio', 'lambda', 'count', 'status', 'index'].includes(field.unit))) return raw;
    return NaN;
}

function publish(records, bank, time, roundTrip) {
    // Resolve the shared pressure reference first, regardless of the ECU's
    // record order. All byte offsets and array element names were prepared once.
    for (const sample of records) {
        const ref = sample.entry.ambient;
        if (ref) {
            const raw = scalar(sample.bytes, ref.offset, ref.field);
            bank.session.ambient = raw > 0 ? raw : null;
        }
    }
    const updates = [];
    for (const sample of records) {
        for (const item of sample.entry.layout) {
            const c = bank.channels.get(item.name);
            if (!c) continue;
            const raw = scalar(sample.bytes, item.offset, item.field);
            const value = displayUnits(raw, item.field, c.unit, bank.session.ambient);
            if (Number.isFinite(value)) {
                updates.push({ id: c.id, bank: bank.index, value, time });
                if (item.ram && bank.ramSeen.size < bank.ramCount) bank.ramSeen.add(c.id);
            }
        }
    }
    if (updates.length) bank.session.values(updates, bank.index, roundTrip);
}

module.exports = { word, address, sizeOf, record, unpack, publish };
