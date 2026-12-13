'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { root } = require('./test-ui.cjs');
const { mockRead } = require('./synthetic.cjs');
const maps = require(path.join(root, 'infotainment-map'));
const { builtins } = require(path.join(root, 'definitions'));
const { resolveOptions, describeChoice } = require(path.join(root, 'options'));
const { OwnerDraft } = require(path.join(root, 'owner-draft'));

const sample = () => mockRead('3E52', {
    0x300000: 0xcb, 0x300014: 0x86, 0x300015: 0x80, 0x300303: 0x40,
    0x300103: 0xd7, 0x300104: 0xb3, 0x300106: 0x9f,
    0x30030a: 0xdf, 0x30030b: 0xbf, 0x300600: 0x3f, 0x300601: 0x5f, 0x300701: 0xfe
});
const read = h => resolveOptions([h.read()]);
function preview(h, choices) {
    const items = read(h), draft = new OwnerDraft(items, [], () => {});
    for (const [id, choice] of choices) draft.set(items.get(id), choice);
    const files = draft.projections(draft.edits);
    assert.equal(files.length, 1);
    return files[0].changedBytes.map(b => [b.address, b.before, b.proposed, b.mask]);
}

test('infotainment options use only their exact saved head-unit layout and documented masks', () => {
    const h = sample(), blank = resolveOptions([]), valid = read(h);
    const same = builtins.filter(m => m.cafd === h.cafd).flatMap(m => m.fields);
    const invalid = h.read();
    invalid.image.headerCafd = 'CAFD_00003E52_008_010_065';
    const blocked = [blank, resolveOptions([invalid]), resolveOptions([h.read(), h.read()]),
        resolveOptions([{ ...h.read(), addr: 0x40 }])];
    assert.deepEqual(maps.extras.map(d => d.id), maps[0].fields.map(f => f.id));
    for (const f of maps[0].fields) {
        assert.deepEqual(same.filter(g => g.address === f.address && (g.mask & f.mask)), [f]);
        assert.ok(f.basis && f.limit && f.evidence.length >= 2, f.name);
        for (const url of f.evidence) assert.equal(new URL(url).protocol, 'https:');
        const item = valid.get(f.id);
        assert.equal(item.ready, true, f.id);
        for (const options of blocked) assert.equal(options.get(f.id).ready, false, f.id);
        for (const n of Object.keys(f.values).map(Number)) {
            assert.ok(f.factoryValues.includes(n));
            assert.deepEqual(describeChoice(item, f.values[n]).numbers, [n]);
            assert.equal(describeChoice(blank.get(f.id), f.values[n]).basis, 'conditional');
        }
    }
});

test('conference calling and contact display order are independent of the tray and connection limits', () => {
    const h = sample(), calls = 'PHONE_CONFERENCE_CALL', order = 'PHONEBOOK_NAME_DISPL_ORD';
    assert.equal(read(h).get(order).original, 'Last name first');
    assert.deepEqual(preview(h, [[calls, 'On'], [order, 'First name first']]), [
        ['0x300103', 0xd7, 0xf7, 0x20], ['0x30030A', 0xdf, 0xff, 0x20]
    ]);
    assert.equal(h.blocks.get(0x3003)[10], 0xdf);
    h.set(0x30030a, 0xff);
    assert.deepEqual(preview(h, [[order, 'Last name first']]), [['0x30030A', 0xff, 0xdf, 0x20]]);
    h.set(0x30030b, 0x9f);
    assert.equal(read(h).get(order).ready, false);
    assert.equal(read(h).get(calls).ready, true);
    h.set(0x30030b, 0xbf);
    h.set(0x300103, 0xc7);
    for (const id of [order, calls]) assert.equal(read(h).get(id).ready, false);
});

test('screen mirroring changes only the Miracast bit and requires the supported Wi-Fi configuration', () => {
    const h = sample(), id = 'ENT_MIRACAST_SUPPORT';
    assert.deepEqual(preview(h, [[id, 'On']]), [['0x300701', 0xfe, 0xff, 1]]);
    h.set(0x300701, 0xff);
    assert.deepEqual(preview(h, [[id, 'Off']]), [['0x300701', 0xff, 0xfe, 1]]);
    for (const bad of [0x00, 0x40, 0xc0]) {
        h.set(0x300104, bad);
        assert.equal(read(h).get(id).ready, false);
    }
    h.set(0x300104, 0x80);
    for (const bad of [0x20, 0x40, 0x60]) {
        h.set(0x300106, bad);
        assert.equal(read(h).get(id).ready, false);
    }
    h.blocks.delete(0x3001);
    assert.match(read(h).get(id).reason, /Incomplete equipment/);
});

test('native navigation options preserve map data flags and keep fuel suggestions conditional', () => {
    const h = sample(), quick = 'NAVI_FREE_TEXT_SEARCH', gps = 'NAVI_GEO_COORDINATE_INPUT';
    const fuel = 'NAVI_FUELSTOP_PROPOSAL';
    assert.deepEqual(preview(h, [[quick, 'On'], [gps, 'On'], [fuel, 'On']]), [
        ['0x300600', 0x3f, 0xff, 0xc0], ['0x300601', 0x5f, 0x7f, 0x20]
    ]);
    assert.deepEqual(preview(h, [[gps, 'On']]), [['0x300600', 0x3f, 0xbf, 0x80]]);
    for (const value of [0x00, 0x80, 0xc0]) {
        h.set(0x300601, value);
        assert.equal(read(h).get(fuel).ready, false);
        assert.equal(read(h).get(quick).ready, true);
    }
    h.set(0x300601, 0x40);
    h.set(0x300015, 0x7f);
    for (const id of [quick, gps, fuel]) assert.equal(read(h).get(id).ready, false);
});

test('only the online clock is offered and alternate clock sources are left untouched', () => {
    const h = sample(), id = 'SETTINGS_TIME_AUTOMATIC';
    assert.deepEqual(preview(h, [[id, 'On'], ['5_FACH_TIPPBLINKEN', 'On']]),
        [['0x300000', 0xcb, 0xdf, 0x34]]);
    h.set(0x300000, 0xdb);
    assert.deepEqual(preview(h, [[id, 'Off']]), [['0x300000', 0xdb, 0xcb, 0x30]]);
    for (const alternate of [0x20, 0x30]) {
        h.set(0x300000, alternate);
        assert.equal(read(h).get(id).ready, false);
    }
    h.set(0x300000, 0);
    h.set(0x300303, 0xbf);
    assert.equal(read(h).get(id).ready, false);
});

test('reset progress and tire values share a byte but preserve the monitoring configuration', () => {
    const h = sample(), id = 'RDC_FORTSCHRITTSANZEIGE';
    assert.deepEqual(preview(h, [[id, 'On']]), [['0x300014', 0x86, 0xa6, 0x20]]);
    assert.deepEqual(preview(h, [[id, 'On'], ['RDC_DRUCK_TEMP', 'Pressure only']]),
        [['0x300014', 0x86, 0xa5, 0x23]]);
    for (const value of [0x82, 0x06, 0x46, 0xc6]) {
        h.set(0x300014, value);
        assert.equal(read(h).get(id).ready, false);
    }
});
