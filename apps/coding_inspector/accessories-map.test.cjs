'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = process.env.CODING_INSPECTOR_JS || __dirname;
const accessories = require(path.join(root, 'accessories-map'));
const { parseMap } = require(path.join(root, 'fields'));
const { resolveOptions, permits, describeChoice, coverage } = require(path.join(root, 'options'));
const { OwnerDraft } = require(path.join(root, 'owner-draft'));
const { profileForCafd, moduleFor } = require(path.join(root, 'coding-profiles'));
const { identityBytes } = require(path.join(root, 'coding-read'));
const catalog = require(path.join(root, 'catalog')).concat(accessories.extras);
const driver = 'CAFD_00002259_022_001_016', passenger = 'CAFD_0000225A_022_001_017';
const alarm = 'CAFD_00001D92_005_028_010', roof = 'CAFD_00001D93_007_000_000';
const trunk = 'CAFD_0000570E_003_002_011', head = 'CAFD_00003E52_008_010_064';

// Invent only the blocks needed for each case. No backup or radio is used.
function read(cafd, values) {
    const profile = profileForCafd(cafd), blocks = new Map(profile.blocks);
    const data = new Map([[profile.identityDid, Buffer.concat([Buffer.from([5]), identityBytes(profile)])]]);
    for (const [address, byte] of Object.entries(values)) {
        const did = address >>> 8;
        if (!data.has(did)) data.set(did, Buffer.alloc(blocks.get(did)));
        data.get(did)[address & 255] = byte;
    }
    const spans = Array.from(data, ([did, bytes]) => ({ start: did * 256, bytes })).sort((a, b) => a.start - b.start);
    return { addr: profile.addresses[0], image: { format: 'srecord', cafd, headerCafd: cafd, spans } };
}

function preview(options, edits) {
    const draft = new OwnerDraft(options, [], () => {});
    for (const [id, value] of edits) draft.set(options.get(id), value);
    return draft.projections(draft.edits).map(p => p.changedBytes);
}

test('accessory definitions fit each exact revision and preserve the owner vocabulary', () => {
    for (const map of accessories) {
        assert.equal(moduleFor(map.cafd), map.module);
        const blocks = new Map(profileForCafd(map.cafd).blocks), occupied = new Map();
        const parsed = parseMap(JSON.stringify(map));
        for (const [i, raw] of map.fields.entries()) {
            const field = parsed.fields[i], other = occupied.get(field.at) || 0;
            assert.equal(other & field.mask, 0, raw.id);
            occupied.set(field.at, other | field.mask);
            assert.ok(raw.basis && raw.limit && raw.evidence.length > 1, raw.id);
            for (const entry of [raw].concat(raw.availableWhen)) {
                assert.ok((entry.address & 255) < blocks.get(entry.address >>> 8), raw.id);
            }
            const owner = catalog.find(o => o.id === raw.id);
            assert.ok(owner, raw.id);
            assert.deepEqual(Object.values(field.values).sort(), raw.inspectOnly ? [] : [...owner.choices].sort(), raw.id);
            if (owner.requiresChoice) {
                const parent = catalog.find(o => o.id === owner.requires);
                assert.ok(parent.choices.includes(owner.requiresChoice), raw.id);
            }
        }
    }
});

test('seat climate memory needs the right address, seat position, equipment and full blocks', () => {
    const left = read(driver, { 0x300000: 0xaa, 0x301100: 0xe9 });
    const right = read(passenger, { 0x300000: 0x99, 0x301100: 0xe2 });
    const fa = 'SA_MEMORY_ZEIT_DRIVER', bf = 'SA_MEMORY_ZEIT_PASSENGER';
    const rows = resolveOptions([left, right]);
    assert.equal(rows.get(fa).original, '15 minutes');
    assert.equal(rows.get(bf).original, 'Do not save');
    assert.deepEqual(preview(rows, [[fa, '24 hours'], [bf, 'Unlimited']]), [
        [{ address: '0x301100', before: 0xe9, proposed: 0xf1, mask: 0x18 }],
        [{ address: '0x301100', before: 0xe2, proposed: 0xfa, mask: 0x18 }]
    ]);
    assert.equal(left.image.spans[1].bytes[0], 0xe9);
    const short = read(driver, { 0x300000: 0xaa, 0x301100: 1 });
    short.image.spans[0].bytes = Buffer.from([0xaa]);
    for (const invalid of [
        short, { ...left, addr: 0x6e }, read(driver, { 0x300000: 0x99, 0x301100: 3 }),
        read(driver, { 0x300000: 0xaa, 0x301100: 0x1c }), read(driver, { 0x301100: 1 })
    ]) {
        const pair = resolveOptions([invalid, right]);
        assert.equal(pair.get(fa).ready, false);
        assert.equal(pair.get(bf).ready, true);
    }
});

test('alarm status gates siren levels and separate lock and unlock signals sharing one byte', () => {
    const values = { 0x300121: 4, 0x300122: 9, 0x300200: 0x31, 0x300205: 0x89, 0x300206: 0x18 };
    const rows = resolveOptions([read(alarm, values)]);
    assert.equal(rows.get('FZD_CHIRP_LEVEL_LOW').original, 'Level 4');
    assert.equal(rows.get('FZD_CHIRP_LEVEL_HIGH').original, 'Level 9');
    assert.equal(rows.get('BUZZER_LEVEL_LOW').ready, false);
    assert.equal(rows.get('ACOUSTICAL_LOCK_CONFIRMATION').original, 'Off');
    assert.deepEqual(preview(rows, [
        ['FZD_LOCK_CHIRP', 'Only when fully closed'], ['FZD_UNLOCK_CHIRP', 'On'],
        ['FZD_UNLOCK_FLASH', 'On'], ['INTERIOR_MOTION_DETECTION', 'Off'], ['OBD_ALARM', 'Off']
    ]), [[
        { address: '0x300200', before: 0x31, proposed: 0x21, mask: 0x10 },
        { address: '0x300205', before: 0x89, proposed: 0xdd, mask: 0x74 },
        { address: '0x300206', before: 0x18, proposed: 0x10, mask: 0x08 }
    ]]);
    const missing = resolveOptions([read(alarm, { ...values, 0x300200: 0x30 })]);
    for (const id of ['FZD_CHIRP_LEVEL_LOW', 'FZD_LOCK_CHIRP', 'ACOUSTICAL_LOCK_CONFIRMATION', 'OBD_ALARM', 'INTERIOR_MOTION_DETECTION'])
        assert.equal(missing.get(id).ready, false);
});

test('one confirmation preset covers both chirps while separate edits and open-lid rules stay independent', () => {
    const combo = 'ACOUSTICAL_LOCK_CONFIRMATION', lock = 'FZD_LOCK_CHIRP', unlock = 'FZD_UNLOCK_CHIRP';
    for (const [bits, original] of [[0, 'Off'], [0x10, 'Partly enabled'], [0x40, 'Partly enabled'], [0x50, 'On'],
        [0x20], [0x60], [0x30], [0x70]]) {
        const options = resolveOptions([read(alarm, { 0x300200: 1, 0x300205: 0x8d | bits })]);
        const item = options.get(combo);
        assert.equal(item.original, original);
        assert.equal(item.ready, !!original);
        assert(options.get(lock).ready && options.get(unlock).ready);
        if (!original) continue;
        const draft = new OwnerDraft(options, [], () => {}), choice = original === 'On' ? 'Off' : 'On';
        draft.set(item, choice);
        assert.equal(draft.edits.length, 1);
        const result = draft.projections(draft.edits)[0];
        assert.equal(result.fields.length, 2);
        assert.equal(result.changedBytes[0].proposed, choice === 'On' ? 0xdd : 0x8d);
        assert.equal(draft.alternative(options.get(lock)).id, combo);
        assert.throws(() => draft.set(options.get(lock), 'Even with a lid open'), /required setting/);
        draft.set(item, original);
        draft.set(options.get(lock), 'Even with a lid open');
        assert.equal(draft.alternative(item).id, lock);
        assert.throws(() => draft.set(item, choice), /required setting/);
        draft.set(options.get(unlock), bits & 0x40 ? 'Off' : 'On');
        assert.equal(draft.edits.length, 2);
    }
});

test('only the recorded siren pitch and duration are listed assignments, other presets are explicitly custom', () => {
    const values = { 0x300200: 1, 0x300123: 0x8f, 0x300124: 0x0a };
    const items = resolveOptions([read(alarm, values)]);
    for (const [id, at, codes] of [['BUZZER_DURATION', 0x300124, [5, 10, 15, 20]],
        ['BUZZER_FREQUENCY', 0x300123, [0x7d, 0x8f, 0xaf]]]) {
        const item = items.get(id);
        assert.equal(item.original, 'Normal');
        for (const [i, value] of item.choices.entries()) {
            const desc = describeChoice(item, value);
            assert.equal(desc.basis, value === 'Normal' ? 'conditional' : 'custom');
            assert.deepEqual(desc.numbers, [codes[i]]);
            if (value !== 'Normal') assert.equal(preview(items, [[id, value]])[0][0].proposed, codes[i]);
        }
        for (const change of [{ 0x300200: 0 }, { [at]: 0x42 }])
            assert(!resolveOptions([read(alarm, { ...values, ...change })]).get(id).ready);
    }
});

test('Expert and Customize exports distinguish a proposed custom value from a listed assignment', () => {
    const source = read(alarm, { 0x300200: 1, 0x300123: 0x8f, 0x300124: 0x0a });
    const items = resolveOptions([source]), draft = new OwnerDraft(items, [], () => {});
    draft.set(items.get('BUZZER_FREQUENCY'), 'High');
    const owner = draft.report({ title: 'Alarm' });
    assert.equal(owner.changes[0].evidence.basis, 'custom');
    assert.deepEqual(owner.changes[0].evidence.numbers, [0xaf]);
    const field = owner.projections[0].fields[0];
    assert.equal(field.source, 'custom');
    assert.ok(field.references.length > 1);
    const { Draft } = require(path.join(root, 'planner'));
    const map = require(path.join(root, 'definitions')).builtInMap(source.image, true);
    const file = new Draft(source.image, map, new Map());
    file.select(file.choices.find(c => c.field.owner.id === 'BUZZER_DURATION'), 5);
    const change = file.report().changes[0];
    assert.equal(change.proposed.source, 'custom');
    assert.ok(change.references.length > 1);
    assert.equal(change.before.number, 10);
    assert.equal(change.proposed.number, 5);
});

test('rain closing needs a recognized moving roof, the rain flag and the separate head unit', () => {
    const id = 'SUNROOF_RAIN_CLOSING_1_OF_2';
    const screen = read(head, { 0x300006: 2, 0x300033: 0x35 });
    const glass = (type, state) => read(roof, { 0x300903: type, 0x300910: state });
    const open = glass(3, 0x4a);
    for (const reads of [[screen], [open], [read(head, { 0x300006: 0 }), open],
        [screen, glass(0, 0x40)], [screen, glass(7, 0x40)],
        [screen, glass(10, 0x40)], [screen, glass(3, 0)]])
        assert.equal(resolveOptions(reads).get(id).ready, false);
    const options = resolveOptions([screen, open]);
    assert.deepEqual(preview(options, [[id, 'Closed']]), [
        [{ address: '0x300910', before: 0x4a, proposed: 0xca, mask: 0x80 }],
        [{ address: '0x300033', before: 0x35, proposed: 0xb5, mask: 0x80 }]
    ]);
    assert.equal(resolveOptions([read(head, { 0x300006: 2, 0x300033: 0x80 }), open]).get(id).original, 'Tilted');
});

test('key and door strokes use separate controls, inverse hold bits and untouched timers', () => {
    const key = 'HKL_REMOTECONTROLLIFTGATEBUTTON', push = 'HKL_ROCKERSWITCHPOS1', pull = 'HKL_ROCKERSWITCHPOS2';
    const values = { 0x300000: 1, 0x300100: 1, 0x300102: 3, 0x300800: 2, 0x300801: 2,
        0x300900: 0x0a, 0x300901: 1, 0x300b00: 0xaa, 0x300b01: 2, 0x300b02: 5, 0x300b03: 0x14 };
    const current = read(trunk, values), options = resolveOptions([current]);
    for (const [name, state] of [[push, 'On'], [pull, 'Off'], [key, 'Off']]) {
        const press = options.get(name + '_LONGPRESS_CLOSE');
        assert.equal(press.original, state);
        assert.equal(permits(press, 'Open'), false);
    }
    assert.deepEqual(preview(options, [[key + '_BUTTON_TYPE', 'Open and close'],
        [key + '_LONGPRESS_CLOSE', 'On'], [key + '_BEEPER_ACTIVE', 'On'],
        [pull + '_LONGPRESS_CLOSE', 'On'], ['HKL_BEEPER_CTRLSWITCH_TONE_COUNT', '4 beeps']]), [[
        { address: '0x300102', before: 3, proposed: 4, mask: 0xff },
        { address: '0x300900', before: 0x0a, proposed: 0x02, mask: 0x08 },
        { address: '0x300B00', before: 0xaa, proposed: 0xa3, mask: 0x09 },
        { address: '0x300B01', before: 2, proposed: 5, mask: 0xff }
    ]]);
    const muted = resolveOptions([read(trunk, { ...values, 0x300100: 2 })]);
    assert.equal(muted.get(key + '_BEEPER_ACTIVE').ready, false);
    assert.equal(muted.get(key + '_BUTTON_TYPE').ready, true);
    assert.equal(resolveOptions([read(trunk, { ...values, 0x300000: 0 })]).get(key + '_BUTTON_TYPE').ready, false);
});

test('parking view thresholds leave the rear camera and all other ACSM coding untouched', () => {
    const pkm = 'CAFD_00001B2D_002_011_168';
    const speed = 'V_SCHWELLE_1_G', distance = 'D_SCHWELLE_1_G';
    const values = { 0x330006: 0x7e, 0x330007: 35, 0x330008: 14, 0x330009: 50, 0x33000a: 10 };
    const options = resolveOptions([read(pkm, values)]);
    assert.equal(options.get(speed).original, '35 km/h');
    assert.equal(options.get(distance).original, '50 m');
    assert.deepEqual(preview(options, [[speed, '20 km/h'], [distance, '30 m']]), [[
        { address: '0x330007', before: 35, proposed: 20, mask: 0xff },
        { address: '0x330009', before: 50, proposed: 30, mask: 0xff }
    ]]);
    const noSensors = resolveOptions([read(pkm, { ...values, 0x330006: 0x06 })]);
    assert.equal(noSensors.get(speed).ready, false);
    assert.equal(noSensors.get(distance).ready, false);
    const sensorsOnly = resolveOptions([read(pkm, { ...values, 0x330006: 0x20 })]);
    assert.equal(sensorsOnly.get(speed).ready, true);
    assert.equal(sensorsOnly.get(distance).ready, true);
    assert.equal(options.get('D_SCHWELLE_2').ready, false);
    assert.equal(options.get('V_SCHWELLE_2').ready, false);
    assert.throws(() => preview(options, [[distance, '255 m']]));
});

test('siren volume choices preserve the level order and handle unsafe undo as a related change', () => {
    const source = read(alarm, { 0x300121: 4, 0x300122: 9, 0x300200: 1 });
    const items = resolveOptions([source]), draft = new OwnerDraft(items, [], () => {});
    const lower = items.get('FZD_CHIRP_LEVEL_LOW'), upper = items.get('FZD_CHIRP_LEVEL_HIGH');
    assert.throws(() => draft.set(lower, 'Level 10'), /quieter/);
    assert.throws(() => draft.set(upper, 'Level 3'), /quieter/);
    draft.set(upper, 'Level 10');
    draft.set(lower, 'Level 10');
    assert.throws(() => draft.set(upper, null), /Another change/);
    draft.set(upper, null, true);
    assert.deepEqual(draft.edits, []);
    draft.set(lower, 'Level 5');
    draft.set(upper, 'Level 7');
    assert.deepEqual(draft.projections(draft.edits)[0].changedBytes.map(b => b.proposed), [5, 7]);
});

test('a custom siren level still limits its companion, including after a draft resumes', () => {
    const options = high => resolveOptions([read(alarm, { 0x300121: 1, 0x300122: high, 0x300200: 1 })]);
    const old = options(9), changed = options(1);
    const first = new OwnerDraft(old, [], () => {}), low = 'FZD_CHIRP_LEVEL_LOW';
    first.set(old.get(low), 'Level 8');
    const resumed = new OwnerDraft(changed, first.edits, () => {});
    assert.equal(resumed.status(resumed.edits[0]), 'blocked');
    assert.equal(resumed.proposed(changed.get(low)), 'Custom value');
    assert.deepEqual(resumed.report({}).projections, []);
    resumed.remove(low);
    assert.throws(() => resumed.set(changed.get(low), 'Level 8'), /quieter/);
    resumed.set(changed.get('FZD_CHIRP_LEVEL_HIGH'), 'Level 9');
    resumed.set(changed.get(low), 'Level 8');
    assert.deepEqual(resumed.projections(resumed.edits)[0].changedBytes.map(q => q.proposed), [8, 9]);
});

test('a preset shortcut does not double count changes to its underlying settings', () => {
    const { compareSettings } = require(path.join(root, 'options'));
    const image = n => read(alarm, { 0x300200: 1, 0x300205: n }).image;
    assert.deepEqual(compareSettings(image(0), image(0x40)).changes.map(e => e.id), ['FZD_UNLOCK_CHIRP']);
    assert.deepEqual(compareSettings(image(0), image(0x50)).changes.map(e => e.id).sort(), ['FZD_LOCK_CHIRP', 'FZD_UNLOCK_CHIRP']);
});

test('unresolved camera and alarm codes remain visible without becoming owner choices', () => {
    const camera = read('CAFD_00001B2D_002_011_168', { 0x330006: 4, 0x330008: 14, 0x33000a: 10 });
    const siren = read(alarm, { 0x300200: 1, 0x300111: 8 });
    const ids = ['D_SCHWELLE_2', 'V_SCHWELLE_2', 'ALARM_TYPE'];
    const options = resolveOptions([camera, siren]);
    for (const [reads, key] of [[[], 'candidates'], [[camera, siren], 'evidence']]) {
        const rows = coverage(resolveOptions(reads)).rows;
        for (const [i, id] of ids.entries()) {
            const f = rows.find(row => row.id === id);
            assert.equal(f.status, 'unresolved');
            assert.equal(f.original, undefined);
            assert.equal(f.editable, false);
            assert.ok(f.choiceEvidence.every(c => !c.mapped && !c.available && c.basis === 'unresolved'));
            const evidence = f[key][0];
            assert.equal(evidence.inspectOnly, true);
            assert.deepEqual(evidence.factoryValues, [[10], [14], [8, 10]][i]);
            assert.equal(evidence.selected, reads.length ? [10, 14, 8][i] : undefined);
            assert.throws(() => preview(options, [[id, f.missingChoices[0]]]));
        }
    }
    camera.image.spans.find(s => s.start === 0x330000).bytes[6] = 0x22;
    assert.match(resolveOptions([camera]).get(ids[0]).bindings[0].issue, /camera/i);
});
