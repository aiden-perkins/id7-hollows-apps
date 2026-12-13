'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { root } = require('./test-ui.cjs');
const { mockRead } = require('./synthetic.cjs');
const maps = require(path.join(root, 'comfort-map'));
const { builtins, builtInMap } = require(path.join(root, 'definitions'));
const { parseMap } = require(path.join(root, 'fields'));
const { Draft } = require(path.join(root, 'planner'));
const { profileForCafd, moduleFor } = require(path.join(root, 'coding-profiles'));
const { resolveOptions, describeChoice } = require(path.join(root, 'options'));
const { OwnerDraft } = require(path.join(root, 'owner-draft'));

const body = () => mockRead('7083', { 0x300000: 0x20, 0x303022: 0x9f, 0x303024: 0xa6,
    0x30700a: 0xbf, 0x30750a: 0xdf, 0x30750c: 1, 0x307512: 0xc0, 0x307513: 0xea });
const head = () => mockRead('3E52', { 0x300000: 1, 0x30001e: 0xd6 });
const read = (...units) => resolveOptions(units.map(unit => unit.read()));
const plan = (...units) => new OwnerDraft(read(...units), [], () => {});
const set = (draft, id, value, cascade) => draft.set(draft.items.get(id), value, cascade);
const result = draft => draft.projections(draft.edits).flatMap(file =>
    file.changedBytes.map(b => [b.address, b.before, b.proposed, b.mask]));

test('comfort controls have exact, non-overlapping fields and documented assignments', () => {
    const ids = new Set();
    for (const map of maps) {
        assert.equal(moduleFor(map.cafd), map.module);
        const blocks = new Map(profileForCafd(map.cafd).blocks);
        const all = builtins.filter(m => m.cafd === map.cafd).flatMap(m => m.fields);
        for (const f of map.fields) {
            assert.deepEqual(all.filter(o => o.address === f.address && (o.mask & f.mask)), [f]);
            assert(f.limit && f.basis && f.evidence.length >= 3, f.id);
            for (const source of f.evidence) assert.equal(new URL(source).protocol, 'https:');
            for (const slot of [f].concat(f.availableWhen || []))
                assert((slot.address & 255) < blocks.get(slot.address >>> 8), f.id);
            assert(!ids.has(f.id));
            ids.add(f.id);
        }
    }
    assert.deepEqual(new Set(maps.extras.map(d => d.id)), ids);
    const offline = read();
    for (const d of maps.extras) {
        assert.equal(offline.get(d.id).ready, false);
        for (const choice of d.choices) assert.equal(describeChoice(offline.get(d.id), choice).basis, 'conditional');
    }
});

test('profile, approach, unlock and exit lighting are independently reversible', () => {
    const b = body(), draft = plan(b);
    set(draft, 'PIA_DEFAULT_WL', 'Off');
    set(draft, 'WL_CKT_KONFIG', 'Always · day pattern');
    set(draft, 'WL_BASIS_KONFIG', 'Always · night pattern');
    set(draft, 'GBL_AKTIV', 'Off');
    assert.deepEqual(result(draft), [
        ['0x30700A', 0xbf, 0xbd, 0x02], ['0x307512', 0xc0, 0x8a, 0x7f]
    ]);
    assert.equal(b.blocks.get(0x3075)[18], 0xc0);
    assert.equal(b.blocks.get(0x3075)[19], 0xea);
    b.set(0x307512, 0x8a);
    const undo = plan(b);
    set(undo, 'GBL_AKTIV', 'On');
    set(undo, 'WL_BASIS_KONFIG', 'Only after dark');
    set(undo, 'WL_CKT_KONFIG', 'Only after dark');
    assert.deepEqual(result(undo), [['0x307512', 0x8a, 0xc0, 0x7f]]);
    b.set(0x307513, 0xe5);
    assert.equal(read(b).get('GBL_AKTIV').ready, false);
    assert.equal(read(b).get('WL_CKT_KONFIG').ready, true);
});

test('approach lighting requires key detection and preserves other pattern codes', () => {
    const b = body();
    for (const mode of [0, 1, 2, 12, 14, 15]) {
        b.set(0x303022, (mode << 1) | 1);
        const rows = read(b);
        for (const id of ['WL_CKT_KONFIG', 'CKT_TIME_LIGHT_POLLING'])
            assert.equal(rows.get(id).ready, [2, 14, 15].includes(mode), id);
    }
    b.set(0x303022, 0x1e);
    assert.equal(read(b).get('WL_CKT_KONFIG').ready, false);
    b.set(0x303022, 0x1f);
    for (const code of [2, 3, 4, 5, 6, 7]) {
        b.set(0x307512, (code << 3) | 0x40);
        assert.equal(read(b).get('WL_CKT_KONFIG').ready, false);
        const draft = plan(b);
        set(draft, 'GBL_AKTIV', 'Off');
        assert.deepEqual(result(draft), [['0x307512', (code << 3) | 0x40, code << 3, 0x40]]);
    }
    b.set(0x307512, 0);
    b.set(0x30750c, 0);
    for (const id of ['WL_CKT_KONFIG', 'CKT_TIME_LIGHT_POLLING', 'PIA_DEFAULT_WL'])
        assert.equal(read(b).get(id).ready, false);
});

test('parked key detection changes only the lighting timer, including the minute-to-day boundary', () => {
    const id = 'CKT_TIME_LIGHT_POLLING', b = body();
    const values = ['10 minutes', '20 minutes', '30 minutes', '1 day', '2 days', '3 days', '4 days', '5 days',
        '6 days', '7 days', '8 days', '9 days', '10 days', '11 days', '12 days'];
    assert.equal(read(b).get(id).original, '3 days');
    for (let code = 1; code <= values.length; code++) {
        const draft = plan(b);
        set(draft, id, values[code - 1]);
        assert.deepEqual(result(draft), code === 6 ? [] : [['0x303024', 0xa6, 0xa0 | code, 0x0f]]);
        b.set(0x303024, 0xa0 | code);
        assert.equal(read(b).get(id).original, values[code - 1]);
        b.set(0x303024, 0xa6);
    }
    b.set(0x303024, 0xa0);
    assert.equal(read(b).get(id).ready, false);
});

test('door area preferences follow the parent across files and can be removed together', () => {
    const master = 'OVT_AKTIV', menu = 'DOOR_HANDLE_LIGHTS', dark = 'OVT_ABHAENGIG_VOM_RLS';
    const b = body(), h = head(), draft = plan(b, h);
    set(draft, dark, 'On');
    set(draft, menu, 'Off');
    assert.deepEqual(result(draft), [['0x30750A', 0xdf, 0xff, 0x20], ['0x30001E', 0xd6, 0x56, 0x80]]);
    assert.throws(() => set(draft, master, 'Off'), /Another change needs/);
    set(draft, master, 'Off', true);
    assert.deepEqual(result(draft), [['0x30750A', 0xdf, 0xcf, 0x10]]);
    for (const [id, choice] of [[dark, 'On'], [menu, 'Off']])
        assert.throws(() => set(draft, id, choice), /required setting/);
    b.set(0x30750a, 0xcf);
    const enabled = plan(b, h);
    set(enabled, master, 'On');
    set(enabled, dark, 'On');
    set(enabled, menu, 'Off');
    assert.deepEqual(result(enabled), [['0x30750A', 0xcf, 0xff, 0x30], ['0x30001E', 0xd6, 0x56, 0x80]]);
    assert.equal(h.blocks.get(0x3000)[30], 0xd6);
});

test('Expert checks the final door lighting and window functions even when a draft enables the parent', () => {
    for (const [unit, address, parent, child] of [
        [body(), 0x30750a, 'OVT_AKTIV', 'OVT_ABHAENGIG_VOM_RLS'],
        [mockRead('44ED', { 0x351013: 4 }), 0x351000, 'FH_MAUT_ZU_VORNE', 'FH_TUERAUF_STOP_MAUT']
    ]) {
        unit.set(address, 0);
        const image = unit.image(), draft = new Draft(image, builtInMap(image), new Map());
        const byId = id => draft.choices.find(c => c.field.owner && c.field.owner.id === id);
        const p = byId(parent), c = byId(child);
        assert(p && c);
        assert.throws(() => draft.select(c, 1), /required/);
        draft.select(p, 1);
        draft.select(c, 1);
        assert.equal(draft.report(false).changes.length, 2);
        assert.throws(() => draft.select(p, 0), /required/);
        assert.equal(draft.report(false).changes.length, 2);
        draft.select(c, 0);
        draft.select(p, 0);
        assert.equal(draft.selections.size, 0);
    }
});

test('imported aliases cannot disable retained requirements or equipment in a different controller', () => {
    for (const [id, address, mask, initial, choice, problem] of [
        ['DOOR_HANDLE_LIGHTS', 0x30750a, 16, 0x10, 'Off', /conflicts with OVT_AKTIV/],
        ['WCA', 0x30d300, 1, 1, 'On', /Wireless charging tray/]
    ]) {
        const b = body(), h = head(), alias = 'C_CLC_REV_ENA';
        b.set(address, initial);
        const supplied = parseMap(JSON.stringify({ schema: 1, cafd: b.cafd, fields: [{
            owner: { module: 'BDC_BODY3', id: alias }, name: 'Additional setting', address, mask, values: { 0: 'Off', 1: 'On' }
        }] }));
        for (const order of [false, true]) {
            const d = new OwnerDraft(resolveOptions([{ ...b.read(), supplied }, h.read()]), [], () => {});
            if (order) set(d, id, choice);
            else set(d, alias, 'Off');
            assert.throws(() => order ? set(d, alias, 'Off') : set(d, id, choice), problem);
            assert.equal(d.edits.length, 1);
        }
    }
});

test('missing or ambiguous hardware cannot qualify a door light menu', () => {
    const b = body(), h = head(), id = 'DOOR_HANDLE_LIGHTS';
    for (const units of [[h], [b], [b, b, h], [b, h, h], [b, mockRead('3E52', {}, 0x40)]])
        assert.equal(read(...units).get(id).ready, false);
    h.set(0x300000, 0);
    assert.equal(read(b, h).get(id).ready, false);
    h.set(0x300000, 1);
    b.set(0x300000, 0);
    const rows = read(b, h);
    for (const extra of maps.extras.filter(d => d.category === 'exterior'))
        assert.equal(rows.get(extra.id).ready, false, extra.id);
    b.blocks.set(0x3000, Buffer.from([0x20]));
    assert.equal(read(b, h).get(id).ready, false);
});

test('front window closing and interruption follow each other in a combined draft', () => {
    const id = 'FH_MAUT_ZU_VORNE', stop = 'FH_TUERAUF_STOP_MAUT';
    const w = mockRead('44ED', { 0x351000: 0xe6, 0x351013: 0x04 });
    const draft = plan(w);
    assert.equal(draft.items.get(id).original, 'Off');
    assert.throws(() => set(draft, stop, 'On'), /required setting/);
    set(draft, id, 'On');
    set(draft, stop, 'On');
    assert.deepEqual(result(draft), [['0x351000', 0xe6, 0xf7, 0x11]]);
    assert.throws(() => set(draft, id, 'Off'), /Another change needs/);
    set(draft, id, 'Off', true);
    assert.deepEqual(result(draft), []);
    assert.equal(w.blocks.get(0x3510)[0], 0xe6);
    w.set(0x351000, 0xf7);
    const off = plan(w);
    set(off, id, 'Off');
    assert.deepEqual(result(off), [['0x351000', 0xf7, 0xe7, 0x10]]);
    w.set(0x351013, 0x08);
    for (const key of [id, stop]) assert.equal(read(w).get(key).ready, false);
});

test('seat ventilation requires equipment and shares its byte with independent iDrive controls', () => {
    const id = 'HVAC_SEATVENTILATION_FRONT', b = body(), h = head();
    h.set(0x300037, 0x57);
    assert.equal(read(h).get(id).ready, false);
    h.set(0x300022, 0x80);
    h.set(0x300038, 0x01);
    b.set(0x30d300, 0x01);
    assert.equal(read(h).get(id).original, 'On');
    const draft = plan(b, h);
    set(draft, id, 'Off');
    assert.deepEqual(result(draft), [['0x300037', 0x57, 0x55, 0x02]]);
    set(draft, 'WCA', 'On');
    assert.deepEqual(result(draft), [['0x300037', 0x57, 0x75, 0x22]]);
    assert.equal(h.blocks.get(0x3000)[0x22], 0x80);
    assert.equal(h.blocks.get(0x3000)[0x37], 0x57);
    h.set(0x300037, 0x55);
    const undo = plan(h);
    set(undo, id, 'On');
    assert.deepEqual(result(undo), [['0x300037', 0x55, 0x57, 0x02]]);
});
