'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { root } = require('./test-ui.cjs');
const { mockRead } = require('./synthetic.cjs');
const maps = require(path.join(root, 'retrofit-map'));
const { builtins } = require(path.join(root, 'definitions'));
const { profileForCafd, moduleFor } = require(path.join(root, 'coding-profiles'));
const { resolveOptions, describeChoice } = require(path.join(root, 'options'));
const { OwnerDraft } = require(path.join(root, 'owner-draft'));

const read = (...units) => resolveOptions(units.map(unit => unit.read()));
function preview(items, choices) {
    const draft = new OwnerDraft(items, [], () => {});
    for (const [id, choice] of choices) draft.set(items.get(id), choice);
    return draft.projections(draft.edits).flatMap(file =>
        file.changedBytes.map(b => [b.address, b.before, b.proposed, b.mask]));
}

test('retrofit names, masks and sources belong to distinct exact fields', () => {
    const all = new Set();
    for (const map of maps) {
        assert.equal(moduleFor(map.cafd), map.module);
        const blocks = new Map(profileForCafd(map.cafd).blocks);
        const same = builtins.filter(m => m.cafd === map.cafd).flatMap(m => m.fields);
        for (const f of map.fields) {
            assert.deepEqual(same.filter(other => f.address === other.address && (f.mask & other.mask)), [f]);
            assert(f.limit && f.basis && f.evidence.length >= 3, f.id);
            for (const url of f.evidence) assert.equal(new URL(url).protocol, 'https:');
            for (const t of [f].concat(f.availableWhen || []))
                assert((t.address & 255) < blocks.get(t.address >>> 8), f.id);
            all.add(f.id);
        }
    }
    assert.deepEqual(new Set(maps.extras.flatMap(d => d.parts.map(p => p.id))), all);
    const offline = resolveOptions([]);
    for (const d of maps.extras) {
        assert.equal(offline.get(d.id).ready, false);
        for (const choice of d.choices) assert.equal(describeChoice(offline.get(d.id), choice).basis, 'conditional');
    }
});

test('rear daytime lighting pairs the menu with the inverse BDC restriction and leaves both files intact', () => {
    const h = mockRead('3E52', { 0x30001f: 0xe3, 0x300020: 0x7d });
    const b = mockRead('5665', { 0x370200: 0xbf });
    const id = 'DAYDRIVING_LIGHT_REAR', rows = read(h, b), item = rows.get(id);
    assert.equal(item.original, 'Off');
    assert.deepEqual(describeChoice(item, 'On').numbers, [1, 0]);
    assert.deepEqual(describeChoice(item, 'Off').numbers, [0, 1]);
    const restriction = item.bindings[1].field;
    assert.equal(restriction.name, 'LIC_FEATURE_4');
    assert.deepEqual(Object.values(restriction.values), ['Disabled', 'Enabled']);
    assert.deepEqual(preview(rows, [[id, 'On']]), [
        ['0x300020', 0x7d, 0x7f, 0x02], ['0x370200', 0xbf, 0xaf, 0x10]
    ]);
    assert.equal(h.blocks.get(0x3000)[32], 0x7d);
    assert.equal(b.blocks.get(0x3702)[0], 0xbf);
    h.set(0x300020, 0x7f);
    assert.equal(read(h, b).get(id).mixed, true);
    assert.deepEqual(preview(read(h, b), [[id, 'On']]), [['0x370200', 0xbf, 0xaf, 0x10]]);
    b.set(0x370200, 0xaf);
    assert.equal(read(h, b).get(id).original, 'On');
    assert.deepEqual(preview(read(h, b), [[id, 'Off']]), [
        ['0x300020', 0x7f, 0x7d, 0x02], ['0x370200', 0xaf, 0xbf, 0x10]
    ]);
    h.set(0x300020, 0x7d);
    assert.equal(read(h, b).get(id).mixed, true);
});

test('rear DRL drafts require both identities and preserve the regional front setting', () => {
    const h = mockRead('3E52', { 0x30001f: 0x20 }), b = mockRead('5665');
    const id = 'DAYDRIVING_LIGHT_REAR';
    for (const units of [[h], [b], [h, mockRead('7083')], [h, b, b],
        [h, mockRead('5665', {}, 0x63)]]) assert.equal(read(...units).get(id).ready, false);
    h.set(0x300020, 2);
    for (const raw of [0, 0x20]) {
        h.set(0x30001f, raw);
        const items = read(h, b);
        assert.equal(items.get(id).original, 'On');
        assert.deepEqual(preview(items, [[id, 'Off']]), [
            ['0x300020', 2, 0, 2], ['0x370200', 0, 0x10, 0x10]
        ]);
        assert.equal(h.blocks.get(0x3000)[31], raw);
    }
    for (const raw of [0x10, 0x30]) {
        h.set(0x30001f, raw);
        assert.equal(read(h, b).get(id).ready, false);
    }
    h.set(0x30001f, 0x20);
    b.blocks.set(0x3702, Buffer.from([0]));
    assert.equal(read(h, b).get(id).ready, false);
});

test('the rear lamp policy is independent of menu visibility and preserves the lower six bits', () => {
    const b = mockRead('7083', { 0x30750b: 0x90, 0x307511: 0x35 });
    const id = 'STL_BEI_TFL';
    assert.equal(read(b).get(id).original, 'Off');
    for (const [choice, after] of [['Always with front DRLs', 0x75], ['Follow iDrive', 0xb5]]) {
        assert.deepEqual(preview(read(b), [[id, choice]]), [['0x307511', 0x35, after, 0xc0]]);
        b.set(0x307511, after);
        assert.equal(read(b).get(id).original, choice);
        assert.deepEqual(preview(read(b), [[id, 'Off']]), [['0x307511', after, 0x35, 0xc0]]);
        b.set(0x307511, 0x35);
    }
    const h = mockRead('3E52', { 0x30001f: 0x20 }), l = mockRead('5665', { 0x370200: 0x10 });
    const rows = read(h, b, l);
    assert.deepEqual(preview(rows, [['DAYDRIVING_LIGHT_REAR', 'On'], [id, 'Follow iDrive']]), [
        ['0x300020', 0, 2, 2], ['0x370200', 0x10, 0, 0x10], ['0x307511', 0x35, 0xb5, 0xc0]
    ]);
    b.set(0x307511, 0xf5);
    assert.equal(read(b).get(id).ready, false);
    b.set(0x307511, 0x35);
    b.set(0x30750b, 0x80);
    assert.equal(read(b).get(id).ready, false);
});

test('trailer zoom keeps the camera type, selector and parking functions unchanged', () => {
    const h = mockRead('3E52', { 0x300b00: 0xeb, 0x300b02: 0x57 });
    const id = 'MACRO_TRAILER_COUPLING';
    assert.deepEqual(preview(read(h), [[id, 'On']]), [['0x300B02', 0x57, 0xd7, 0x80]]);
    for (const [system, view] of [[0, 3], [8, 3], [12, 3], [10, 2], [10, 1]]) {
        h.set(0x300b00, system);
        h.set(0x300b02, view);
        assert.equal(read(h).get(id).ready, false);
    }
});

test('the wireless tray is a required equipment read, never a target of the reminder edit', () => {
    const h = mockRead('3E52', { 0x300037: 0x57, 0x300038: 0x81 });
    const b = mockRead('7083', { 0x30d300: 0x81 });
    const item = read(h, b).get('WCA');
    assert.equal(item.confirmation.image.cafd, b.cafd);
    assert.equal(item.bindings.length, 1);
    assert.deepEqual(preview(read(h, b), [['WCA', 'On']]), [['0x300037', 0x57, 0x77, 0x20]]);
    for (const units of [[h], [h, b, b], [h, mockRead('7083')]])
        assert.equal(read(...units).get('WCA').ready, false);
    h.set(0x300038, 2);
    assert.equal(read(h, b).get('WCA').ready, false);
});

test('the illuminated grille menu requires the lighting hardware flag even on a body with a default lighting policy', () => {
    const h = mockRead('3E52', { 0x30000e: 0x2b }), b = mockRead('7083', { 0x30700e: 8, 0x307504: 0x28 });
    const id = 'BELEUCHTETE_NIERE';
    for (const units of [[h], [b], [h, b]]) assert(!read(...units).get(id).ready);
    b.set(0x307504, 0x68);
    assert.deepEqual(preview(read(h, b), [[id, 'On']]), [['0x30000E', 0x2b, 0xab, 0x80]]);
    h.set(0x30000e, 0xab);
    assert.deepEqual(preview(read(h, b), [[id, 'Off']]), [['0x30000E', 0xab, 0x2b, 0x80]]);
    assert.equal(b.blocks.get(0x3075)[4], 0x68);
});

test('HUD distance settings keep iDrive and cluster controls separate and protect driver preferences', () => {
    const h = mockRead('3E52', { 0x300017: 0x40, 0x300a10: 1, 0x300019: 0xc5, 0x30001d: 0xbc });
    const c = mockRead('4508', { 0x300011: 2, 0x300001: 0xe6, 0x30006d: 0xef });
    const menu = 'HUD_DISTANCE_INFO', symbol = 'CB_HUD_ABSTANDSINFO';
    assert.equal(read(h).get(symbol).ready, false);
    assert.equal(read(c).get(symbol).ready, false);
    assert.deepEqual(preview(read(h), [[menu, 'On']]), [
        ['0x300019', 0xc5, 0xe5, 0x20], ['0x30001D', 0xbc, 0xbd, 0x01]
    ]);
    assert.deepEqual(preview(read(h, c), [[symbol, 'On']]), [
        ['0x300001', 0xe6, 0xe7, 0x01], ['0x30006D', 0xef, 0xff, 0x10]
    ]);
    h.set(0x300017, 0);
    for (const id of [menu, symbol]) assert.equal(read(h, c).get(id).ready, false);
    h.set(0x300017, 0x40);
    h.set(0x300a10, 0);
    c.set(0x300011, 1);
    assert.equal(read(h, c).get(menu).ready, false);
    assert.equal(read(h, c).get(symbol).ready, false);
});

test('Sport tachometer requires a fitted HUD and preserves gear, shift lights and menu choices', () => {
    const id = 'HUD_SPORTANZEIGE_ENABLE';
    const children = ['HUD_SPORTANZEIGE_GANG_ENABLE', 'HUD_SPORTANZEIGE_SHIFTLIGHTS_ENABLE'];
    const h = mockRead('3E52', { 0x300017: 0x40 });
    const c = mockRead('4508', { 0x30006a: 0xdf, 0x30006d: 0x20, 0x30006e: 0xc0, 0x30006f: 4 });
    for (const units of [[h], [c], [c, mockRead('3E52')], [h, h, c], [h, c, c]])
        assert.equal(read(...units).get(id).ready, false);
    const rows = read(h, c);
    assert.equal(rows.get(id).original, 'Off');
    assert.equal(rows.get(id).targets.length, 1);
    assert.match(rows.get(id).bindings[0].field.owner.limit, /opposite values/);
    assert.deepEqual(preview(rows, [[id, 'On']]), [['0x30006A', 0xdf, 0xff, 0x20]]);
    for (const child of children) assert.equal(rows.get(child).ready, false);
    c.set(0x30006a, 0xff);
    const enabled = read(h, c);
    assert.equal(enabled.get(id).original, 'On');
    for (const child of children) assert.equal(enabled.get(child).ready, true);
    assert.deepEqual(preview(enabled, [[id, 'Off']]), [['0x30006A', 0xff, 0xdf, 0x20]]);
});

test('Always in Sport HUD requires both other menu choices and leaves all unrelated bits alone', () => {
    const h = mockRead('3E52', { 0x300017: 0x40 }), c = mockRead('4508', { 0x30006a: 0x20, 0x30006f: 0xb3 });
    const id = 'CB_HUD_LIST_SPORT_PERMANENT';
    for (const n of [0, 0x40, 0x80]) {
        c.set(0x30006e, n);
        assert(!read(h, c).get(id).ready);
    }
    c.set(0x30006e, 0xc0);
    assert.deepEqual(preview(read(h, c), [[id, 'On']]), [['0x30006F', 0xb3, 0xb7, 0x04]]);
    assert.throws(() => preview(read(h, c), [[id, 'On'], ['HUD_SPORTANZEIGE_ENABLE', 'Off']]), /Sport displays/);
    c.set(0x30006f, 0xb7);
    assert.deepEqual(preview(read(h, c), [[id, 'Off']]), [['0x30006F', 0xb7, 0xb3, 0x04]]);
    c.set(0x30006a, 0);
    assert(!read(h, c).get(id).ready);
});

test('rear heat balance requires rear equipment and can share a byte with the phone setting', () => {
    const h = mockRead('3E52', { 0x300023: 6, 0x300037: 0x46 });
    const b = mockRead('7083', { 0x30d300: 1, 0x309002: 0x4c });
    const id = 'HVAC_SEATHEAT_DISTR_FOND';
    assert.deepEqual(preview(read(h, b), [[id, 'On'], ['WCA', 'On']]), [
        ['0x300037', 0x46, 0x67, 0x21], ['0x309002', 0x4c, 0x5c, 0x10]
    ]);
    h.set(0x300023, 2);
    assert.equal(read(h, b).get(id).ready, false);
    h.set(0x300023, 6);
    for (const type of [0, 3, 4, 7]) {
        b.set(0x309002, type << 5);
        assert.equal(read(h, b).get(id).ready, false);
    }
});
