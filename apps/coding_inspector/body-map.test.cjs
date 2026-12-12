'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = process.env.CODING_INSPECTOR_JS || __dirname;
const Body = require(path.join(root, 'body-map'));
const Fields = require(path.join(root, 'fields'));
const { Draft } = require(path.join(root, 'planner'));
const { moduleFor, profileForCafd } = require(path.join(root, 'coding-profiles'));
const { identityBytes } = require(path.join(root, 'coding-read'));
const { resolveOptions } = require(path.join(root, 'options'));
const { OwnerDraft } = require(path.join(root, 'owner-draft'));
const main = Body.find(m => m.cafd === 'CAFD_00007083_029_060_008');
const parse = map => Fields.parseMap(JSON.stringify(map));
const byId = id => main.fields.find(f => f.id === id);

// Synthetic data only. Each test changes an in-memory draft, never a source.
function imageFor(map, spans) {
    return { format: 'srecord', cafd: map.cafd, headerCafd: map.cafd, spans };
}

function read(cafd, ...dids) {
    const profile = profileForCafd(cafd), addr = profile.addresses[0];
    const spans = profile.blocks.filter(([did]) => dids.includes(did))
        .map(([did, size]) => ({ start: did * 256, bytes: Buffer.alloc(size) }));
    const identity = Buffer.concat([Buffer.from([5]), identityBytes(profile)]);
    spans.push({ start: profile.identityDid * 256, bytes: identity });
    return { addr, fresh: false, image: { ...imageFor({ cafd }, spans), info: { addr } } };
}

function block(reading, did) {
    return reading.image.spans.find(s => s.start === did * 256).bytes;
}

test('each BDC choice uses only its assigned bits on its own revision', () => {
    const ids = new Set();
    for (const doc of Body) {
        assert.equal(moduleFor(doc.cafd), 'BDC_BODY3');
        const map = parse(doc), occupied = new Map(), blocks = new Map(profileForCafd(doc.cafd).blocks);
        const fits = slot => assert((slot.address & 255) < blocks.get(slot.address >>> 8));
        doc.fields.forEach((item, i) => {
            const f = map.fields[i];
            assert(!ids.has(item.id), item.id);
            ids.add(item.id);
            assert(item.basis && item.evidence.length > 1);
            fits(item);
            for (const gate of [].concat(item.availableWhen || [], Object.values(item.choiceAvailableWhen || {}))) {
                fits(gate);
                assert(gate.values.length && gate.reason);
                for (const value of gate.values) assert(value <= gate.mask / (gate.mask & -gate.mask));
            }
            const other = occupied.get(f.at) || 0;
            assert.equal(f.mask & other, 0, f.name);
            occupied.set(f.at, other | f.mask);
            assert.equal(f.width, 1);
            for (const raw of Object.keys(f.values).map(Number)) {
                const before = ((raw * f.divisor) ^ f.mask) | (0xa5 & ~f.mask);
                const bytes = Buffer.from([before]);
                const draft = new Draft(imageFor(doc, [{ start: f.at, bytes }]), map, new Map());
                const choice = draft.choices.find(c => c.index === i);
                draft.select(choice, raw);
                const report = draft.report();
                assert.equal(report.changedBytes.length, 1);
                const update = report.changedBytes[0];
                assert.equal(update.before, before);
                assert.equal(update.proposed & ~f.mask, before & ~f.mask);
                assert.equal(update.proposed & f.mask, raw * f.divisor);
                assert.equal(bytes[0], before);
                draft.select(choice, choice.before.number);
                assert.deepEqual(draft.report().changedBytes, []);
            }
        });
    }
    for (const extra of Body.extras) assert(ids.has(extra.id));
});

test('the reading light button link changes one bit without changing ambient colors or brightness', () => {
    const input = read(main.cafd, 0x3073), data = block(input, 0x3073);
    data.fill(0x35);
    const items = resolveOptions([input]);
    const item = items.get('KOPPLUNG_LESELICHT_AN_INNENLICHTTASTER');
    assert.equal(item.original, 'On');
    assert.equal(item.category, 'interior');
    const draft = new OwnerDraft(items, [], () => {});
    draft.set(item, 'Off');
    assert.deepEqual(draft.projections(draft.edits)[0].changedBytes, [
        { address: '0x30733B', before: 0x35, proposed: 0x34, mask: 1 }
    ]);
    assert.ok(data.every(b => b === 0x35));
});

test('mirror dip is a discrete travel setting independent of activation and folding', () => {
    const map = parse(main), bytes = Buffer.from([0xfe, 80]);
    const image = imageFor(main, [{ start: 0x311000, bytes }]);
    const draft = new Draft(image, map, new Map());
    const tilt = draft.choices.find(c => c.field.name === 'ASP_BORDSTEINAUTOMATIK_DELTA');
    const folded = draft.choices.find(c => c.field.name === 'ASP_BEIKLAPPEN_BEI_KOMFORTSCHLIESSEN');
    assert.equal(tilt.before.number, 80);
    assert.deepEqual(Object.keys(tilt.field.values).map(Number),
        [10, 20, 30, 40, 50, 59, 60, 63, 70, 71, 72, 80, 90, 91, 93, 100]);
    assert.throws(() => draft.select(tilt, 61));
    draft.select(tilt, 60);
    assert.deepEqual(draft.report().changedBytes,
        [{ address: '0x311001', before: 80, proposed: 60, mask: 255 }]);
    draft.select(folded, 0);
    draft.select(tilt, 80);
    assert.deepEqual(draft.report().changedBytes,
        [{ address: '0x311000', before: 0xfe, proposed: 0xf6, mask: 8 }]);
    assert.throws(() => new Draft({ ...image, cafd: 'CAFD_00007083_029_060_006' }, map, new Map()));
});

test('mirror controls require complete equipment evidence and a consistent draft', () => {
    const body = read(main.cafd, 0x3110, 0x3210), bytes = block(body, 0x3110);
    block(body, 0x3210)[0] = 0x57;
    const tilt = 'ASP_BORDSTEINAUTOMATIK', amount = tilt + '_DELTA';
    const fold = 'ASP_BEIKLAPPEN_BEI_KOMFORTSCHLIESSEN';
    bytes[1] = 90;
    for (const [flags, memory] of [[0, 0], [0, 1], [4, 0]]) {
        bytes[0] = flags;
        bytes[5] = memory;
        const items = resolveOptions([body]);
        assert.equal(items.get(tilt).ready, false);
        assert.equal(items.get(amount).ready, false);
        assert.equal(items.get(fold).ready, flags === 4);
    }
    bytes[5] = 1;
    const items = resolveOptions([body]), draft = new OwnerDraft(items, [], () => {});
    assert.equal(items.get(amount).original, '90%');
    assert.throws(() => draft.set(items.get(amount), '60%'));
    draft.set(items.get(tilt), 'On');
    draft.set(items.get(amount), '60%');
    assert.throws(() => draft.set(items.get(tilt), 'Off'));
    assert.deepEqual(draft.projections(draft.edits)[0].changedBytes.map(b => [b.address, b.proposed]),
        [['0x311000', 0x14], ['0x311001', 60]]);
    draft.set(items.get(tilt), 'Off', true);
    assert.deepEqual(draft.edits, []);
    body.image.spans[0].bytes = bytes.subarray(0, bytes.length - 1);
    assert.equal(resolveOptions([body]).get(amount).ready, false);
});

test('automatic heating preserves ventilation and checks rear and wheel hardware', () => {
    const body = read(main.cafd, 0x3090, 0x3142, 0x3450);
    const hu = read('CAFD_00003E52_008_010_064', 0x3000);
    const seat = 'AUTO_SEAT_HEATING_2_2', wheel = 'AUTO_HEATED_STEERING_WHEEL_1_2';
    block(hu, 0x3000)[0x31] = 2;
    block(hu, 0x3000)[0x2f] = 0x10;
    const absent = resolveOptions([body, hu]);
    assert.equal(absent.get(wheel).ready, false);
    assert(!absent.get(seat).choices.includes('All seats'));
    assert.equal(absent.get('TEMP_SITZ_STUFE_1_FOND').ready, false);
    block(body, 0x3090)[2] = 0x20;
    block(body, 0x3142)[2] = 0x81;
    block(hu, 0x3000)[0x23] = 6;
    const items = resolveOptions([body, hu]), draft = new OwnerDraft(items, [], () => {});
    assert.equal(items.get(seat).original, 'Off');
    assert.equal(items.get('TEMP_SITZ_STUFE_1_FOND').ready, true);
    assert.throws(() => draft.set(items.get(wheel), 'On'));
    draft.set(items.get(seat), 'All seats');
    draft.set(items.get(wheel), 'On');
    const edits = draft.projections(draft.edits).flatMap(file => file.changedBytes);
    assert.deepEqual(Object.fromEntries(edits.map(b => [b.address, b.proposed])), {
        '0x30002F': 0x1c, '0x300031': 3, '0x314202': 0xa1, '0x345000': 6
    });
    assert.throws(() => draft.set(items.get(seat), 'Off'));
});

test('a known startup code alone cannot establish drive mode availability', () => {
    const body = read(main.cafd, 0x3221), modes = block(body, 0x3221);
    modes[7] = 4;
    modes[8] = 1;
    modes[11] = 4;
    modes[12] = 18;
    modes[17] = 10;
    const start = resolveOptions([body]).get('FES_DEFAULT_MODE');
    assert.equal(start.original, 'COMFORT');
    assert.deepEqual(start.choices.slice().sort(), ['ADAPTIVE', 'COMFORT', 'SPORT']);
    assert(start.choiceIssues['COMFORT+']);
    modes[7] = 17;
    const hybrid = resolveOptions([body]).get('FES_DEFAULT_MODE');
    assert.equal(hybrid.original, 'HYBRID');
    assert.equal(hybrid.known, false);
    assert(!hybrid.choices.includes('HYBRID'));
});

test('a COMFORT+ startup and a disabled COMFORT+ mode cannot both be projected', () => {
    const body = read(main.cafd, 0x3221), modes = block(body, 0x3221);
    const hu = read('CAFD_00003E52_008_010_064', 0x3008);
    block(hu, 0x3008)[0] = 0x20;
    modes[7] = modes[11] = 4;
    modes[12] = 5;
    const start = 'FES_DEFAULT_MODE', offer = 'FES_COMFORT_PLUS';
    const draftForReads = () => new OwnerDraft(resolveOptions([body, hu]), [], () => {});
    const first = draftForReads();
    first.set(first.items.get(offer), 'Off');
    assert.throws(() => first.set(first.items.get(start), 'COMFORT+'));
    assert.equal(first.edits.length, 1);
    const second = draftForReads();
    second.set(second.items.get(start), 'COMFORT+');
    assert.throws(() => second.set(second.items.get(offer), 'Off'));
    second.set(second.items.get(offer), 'Off', true);
    assert.equal(second.get(start), undefined);
    assert.equal(second.projections(second.edits).length, 2);
    modes[7] = 5;
    const original = draftForReads();
    assert.throws(() => original.set(original.items.get(offer), 'Off'));
    original.set(original.items.get(start), 'COMFORT');
    original.set(original.items.get(offer), 'Off');
    assert.throws(() => original.set(original.items.get(start), null));
    original.remove(start);
    assert.equal(original.status(original.get(offer)), 'blocked');
    assert.deepEqual(original.projections(original.edits), []);
});

test('a paired COMFORT PLUS decision supplies startup without opening up hybrid or unconfirmed slots', () => {
    const body = read(main.cafd, 0x3221), modes = block(body, 0x3221);
    const hu = read('CAFD_00003E52_008_010_064', 0x3008);
    const start = 'FES_DEFAULT_MODE', offer = 'FES_COMFORT_PLUS';
    modes[7] = modes[11] = 4;
    modes[12] = 18;
    const blocked = resolveOptions([body, hu]);
    assert(!blocked.get(offer).ready);
    assert.match(blocked.get(offer).reason, /another driving mode/);
    modes[12] = 0;
    const readings = resolveOptions([body, hu]);
    const draft = new OwnerDraft(readings, [], () => {});
    assert(!draft.items.get(start).choices.includes('COMFORT+'));
    draft.set(draft.items.get(offer), 'On');
    assert(draft.items.get(start).choices.includes('COMFORT+'));
    assert(!readings.get(start).choices.includes('COMFORT+'));
    draft.set(draft.items.get(start), 'COMFORT+');
    const restored = new OwnerDraft(readings, draft.edits, () => {});
    const bytes = restored.projections(restored.edits).flatMap(file => file.changedBytes);
    assert.deepEqual(Object.fromEntries(bytes.map(b => [b.address, b.proposed])),
        { '0x300800': 0x20, '0x32210C': 5, '0x322107': 5 });
    assert.equal(modes[12], 0);
    assert.equal(modes[7], 4);
    const partial = new OwnerDraft(resolveOptions([body]), draft.edits, () => {});
    assert.deepEqual(partial.projections(partial.edits), []);
    assert.throws(() => draft.set(draft.items.get(offer), 'Off'), /needs this setting/);
    draft.set(draft.items.get(offer), 'Off', true);
    assert.equal(draft.edits.length, 0);
    assert(!draft.items.get(start).choices.includes('COMFORT+'));
    const { builtInMap } = require(path.join(root, 'definitions'));
    const file = new Draft(body.image, builtInMap(body.image, true), new Map());
    assert(!file.choices.some(c => c.field.owner.id === start));
});

test('shifted locks, physical switches and remote delay stay on their own fields', () => {
    for (const [id, address, mask] of [
        ['CLM_HORN_AT_SECURE', 0x304004, 0x02],
        ['DISABLE_OPEN_LID_AT_NOT_UNLOCKED', 0x304007, 0x20],
        ['CLM_TIME_PIA_LOCK_AT_TIMEOUT', 0x30400d, 0xff],
        ['RC_TIME_DELAY_BOOTLID', 0x30d006, 0xff]
    ]) {
        const f = byId(id);
        assert.deepEqual([f.address, f.mask], [address, mask]);
    }
    assert.equal(byId('CLM_TIME_PIA_LOCK_AT_TIMEOUT').values[6], '1 minute');
    assert.equal(byId('RC_TIME_DELAY_BOOTLID').values[50], '5 seconds');
    const controls = Body.find(m => m.cafd === 'CAFD_000017BD_203_068_172');
    const rotary = controls.fields.find(f => f.id === 'FLC_AKTIV').availableWhen;
    assert.deepEqual([rotary.address, rotary.mask, rotary.values], [0x350103, 0x20, [0]]);
});

test('temperature targets, timers and automatic rules retain distinct encodings', () => {
    const temperatures = main.fields.filter(f => f.name.startsWith('TEMP_'));
    assert.equal(temperatures.length, 18);
    for (const f of temperatures) {
        for (const [code, label] of Object.entries({ ...f.values, ...f.observed }))
            assert.equal(label, (Number(code) / 2 - 40) + ' °C');
        for (const n of Object.keys(f.observed || {})) assert.equal(f.values[n], undefined);
        if (f.name.endsWith('_FOND')) assert.deepEqual(f.availableWhen.values, [1, 2, 5, 6]);
        if ((f.address >>> 8) === 0x3091) {
            assert.equal(f.availableWhen.address, 0x309100);
            assert.deepEqual(f.factoryValues, Object.keys(f.values).map(Number));
        }
    }
    assert.equal(byId('TEMP_SITZ_STUFE_1_FRONT').observed[0x86], '27 °C');
    assert.equal(byId('NACHLAUFZEIT_LENKRADHEIZUNG').values[2], '24 hours');
    assert.equal(byId('IKF_MONITORING_TIME').values[255], 'No time limit');
    const scope = byId('AUTO_SEAT_HEATING_2_2');
    assert.equal(scope.values[2], 'Front seats');
    assert.deepEqual(scope.choiceAvailableWhen['All seats'].values, [1, 2, 5, 6]);
    assert.equal(byId('AUTO_HEATED_STEERING_WHEEL_2_2').needsClimateRules, true);
});

test('profile defaults are separate from menu switches and use unshifted values', () => {
    const defaults = byId('PIA_DEFAULT_TIPPBLINKEN_AB_2018');
    assert.equal(defaults.values[2], '5 flashes');
    assert.equal(byId('CLI_DEFAULT_UNLOCK_AFTER_END_OF_DRIVING').values[2], 'After drive-away locking only');
    assert.equal(byId('WW_ANZAHL_NACHWISCHZ_FRONT').values[4], '4 wipes');
    assert.equal(byId('FES_DEFAULT_MODE').choiceAvailableWhen['COMFORT+'].address, byId('FES_COMFORT_PLUS').address);
    for (const item of Body.extras) {
        assert.deepEqual(item.sources, []);
        assert.deepEqual(item.choices, Object.values(Body.flatMap(m => m.fields).find(f => f.id === item.id).values));
    }
});

test('Expert validates the final selector and startup together in either order and on restore', () => {
    const body = read(main.cafd, 0x3221), modes = block(body, 0x3221);
    modes[7] = modes[11] = 4;
    modes[12] = 5;
    const map = require(path.join(root, 'definitions')).builtInMap(body.image, true);
    for (const first of [true, false]) {
        const file = new Draft(body.image, map, new Map());
        const start = file.choices.find(c => c.field.owner.id === 'FES_DEFAULT_MODE');
        const offer = file.choices.find(c => c.field.owner.id === 'FES_COMFORT_PLUS');
        file.select(first ? start : offer, first ? 5 : 0);
        assert.throws(() => file.select(first ? offer : start, first ? 0 : 5), /COMFORT/);
        assert.equal(file.report().changes.length, 1);
        assert.throws(() => file.restore([[start.index, 5], [offer.index, 0]]), /COMFORT/);
        assert.equal(file.report().changes.length, 1);
    }
    assert.deepEqual([modes[7], modes[12]], [4, 5]);
});

test('a conflicted or missing COMFORT PLUS edit withholds the dependent startup proposal', () => {
    const body = read(main.cafd, 0x3221), modes = block(body, 0x3221);
    const hu = read('CAFD_00003E52_008_010_064', 0x3008);
    const start = 'FES_DEFAULT_MODE', offer = 'FES_COMFORT_PLUS';
    modes[7] = modes[11] = 4;
    modes[12] = 0;
    const draft = new OwnerDraft(resolveOptions([body, hu]), [], () => {});
    draft.set(draft.items.get(offer), 'On');
    draft.set(draft.items.get(start), 'COMFORT+');
    modes[12] = 5;
    for (const available of [[body], [body, hu]]) {
        const resumed = new OwnerDraft(resolveOptions(available), draft.edits, () => {});
        assert.equal(resumed.status(resumed.get(start)), 'blocked');
        assert.deepEqual(resumed.projections(resumed.edits), []);
    }
});
