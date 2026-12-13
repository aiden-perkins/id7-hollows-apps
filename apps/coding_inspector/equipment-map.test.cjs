'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { root } = require('./test-ui.cjs');
const { mockRead, body, hu } = require('./synthetic.cjs');
const { resolveOptions, coverage, groups } = require(path.join(root, 'options'));
const { OwnerDraft } = require(path.join(root, 'owner-draft'));
const { variant } = require(path.join(root, 'option-evidence'));
const itemsFor = (...modules) => resolveOptions(modules.map(m => m.read()));
function project(items, edits) {
    const draft = new OwnerDraft(items, [], () => {});
    for (const [name, value] of edits) draft.set(items.get(name), value);
    return draft.projections(draft.edits).map(p => p.changedBytes.map(b => [b.address, b.before, b.proposed]));
}

test('body exclusions require a single exact BDC, matching address and a full derivative block', () => {
    const b = body(), roof = mockRead('1d93', { 0x300903: 1, 0x300910: 0x40 });
    const h = hu(); h.set(0x300006, 2); h.set(0x300033, 0x80);
    for (const [code, name, folding, closing] of [[0x54, 'G14', false, false], [0x55, 'G16', true, true],
        [0x57, 'G15', true, false], [0x69, 'F91', false, false], [0x6a, 'F92', true, false], [0x6b, 'F93', true, true]]) {
        b.set(0x321000, code);
        const items = itemsFor(b, roof, h), report = coverage(items);
        assert.equal(report.variant, name);
        assert.equal(report.excluded, Number(!folding) + Number(!closing));
        assert.equal(items.get('ASP_BEIKLAPPEN_BEI_KOMFORTSCHLIESSEN').ready, folding, name);
        const position = items.get('SUNROOF_RAIN_CLOSING_1_OF_2');
        assert.equal(position.ready, closing);
        assert.equal(position.excluded, !closing);
        if (!closing) assert.deepEqual(position.choices, []);
    }
    assert.equal(variant([b.read(), body().read()]), null);
    assert.equal(variant([{ ...b.read(), addr: 0x63 }]), null);
    b.set(0x321000, 0xff);
    assert.equal(variant([b.read()]), null);
    b.set(0x321000, 0x57);
    b.blocks.set(0x3210, Buffer.from([0x57, 0x02]));
    assert.equal(variant([b.read()]), null);
    assert.equal(coverage(itemsFor(b)).excluded, 0);
});

test('RDC, USB, Night Vision and the speaker menu require independent equipment indications', () => {
    const h = hu(), speaker = 'LAUTSPRECHERBELEUCHTUNG_WEISS_ODER_FARBE';
    h.set(0x300a0c, 6); // The only published alternative to the timed notice is Off.
    const checks = [
        [speaker, [[0x300007, 0x60, 0x40], [0x300200, 0x83, 0x82]]],
        ['LEGAL_DISCLAIMER_NIGHTVISION', [[0x300a0b, 8, 0], [0x300a01, 1, 2]]],
        ['API_USB_VIDEO', [[0x300701, 0x40, 0x10], [0x300702, 3, 0]]],
        ['RDC_DRUCK_TEMP', [[0x300014, 0x86, 0x82], [0x300014, 0x86, 0x46]]],
        ['TIRE_WIDGET', [[0x300014, 0x86, 0x82], [0x300014, 0x86, 0x46]]]
    ];
    for (const [id, guards] of checks) {
        for (const [address, value] of guards) h.set(address, value);
        assert.equal(itemsFor(h).get(id).ready, true, id);
        for (const [address, ok, bad] of guards) {
            h.set(address, bad);
            assert.equal(itemsFor(h).get(id).ready, false, id);
            h.set(address, ok);
        }
    }
    h.set(0x300222, 0x36); h.set(0x301004, 0xb4); h.set(0x300702, 3);
    assert.deepEqual(project(itemsFor(h), [[speaker, 'On'], ['TIRE_WIDGET', 'Off'], ['API_USB_VIDEO', 'On']]),
        [[['0x300222', 0x36, 0xb6], ['0x300702', 3, 7], ['0x301004', 0xb4, 0xf4]]]);
    assert.equal(h.blocks.get(0x3002)[0x22], 0x36);
});

test('IHKA4 climate choices leave the regional program and adjacent flags unchanged', () => {
    const a = mockRead('51C9', { 0x30000b: 0xe1, 0x300300: 0x3c, 0x300301: 0xa4, 0x300302: 0xa5, 0x300303: 0x44 });
    const items = itemsFor(a), offset = items.get('TEMPERATUR_OFFSET');
    assert.equal(offset.original, '−1 °C');
    assert.equal(offset.choices.length, 7);
    const edits = [['MEMORY_UMLUFT', 'On'], ['UMLUFT_AUTO_AUS', 'On'], ['AC_AN_MIT_UL', 'On'],
        ['TEMPERATUR_OFFSET', '−3 °C'], ['LAST_FCT_AUTO_MAN', 'On']];
    assert.deepEqual(project(items, edits), [[['0x300300', 0x3c, 0xbd], ['0x300301', 0xa4, 0xa6],
        ['0x300302', 0xa5, 0xb5], ['0x300303', 0x44, 0x46]]]);
    assert.equal(a.blocks.get(0x3000)[11], 0xe1);
});

test('driver and passenger temperature targets remain independent from each other and from memory', () => {
    const d = mockRead('2259', { 0x300000: 0xaa, 0x301100: 1, 0x300d00: 1, 0x300d05: 25 });
    const p = mockRead('225a', { 0x300000: 0x99, 0x301100: 1, 0x300d00: 2, 0x300d05: 30 });
    const items = itemsFor(d, p), first = 'SHZ_TEMP_SOLL_ST1_KI_DRIVER', second = 'SHZ_TEMP_SOLL_ST1_KI_PASSENGER';
    assert.equal(items.get(first).original, '25 °C');
    assert.equal(items.get(second).original, '30 °C');
    assert.deepEqual(project(items, [[first, '29 °C'], [second, '28 °C']]),
        [[['0x300D05', 25, 29]], [['0x300D05', 30, 28]]]);
    p.set(0x300d00, 0);
    assert.equal(itemsFor(d, p).get(second).ready, false);
    assert.equal(itemsFor(d, p).get('SA_MEMORY_ZEIT_PASSENGER').ready, true);
    assert.equal(itemsFor(d, p).get(first).ready, true);
    assert.deepEqual(groups(itemsFor(d, p, hu(), body())).find(g => g.id === 'seats').modules, ['SM2', 'BDC_BODY3', 'HU_MGU']);
});

test('a frameless door needs both window flags and the complete two-byte calibration', () => {
    const b = mockRead('44ed', { 0x351000: 2, 0x351007: 2, 0x351008: 0x3a, 0x351013: 0x84 });
    const id = 'FH_EINSTIEGSHILFE_AKTIV', dflt = 'FH_EINSTIEGSHILFE_PIA_DEFAULT';
    assert.deepEqual(project(itemsFor(b), [[id, 'Vehicle key'], [dflt, 'On']]), [[['0x351013', 0x84, 0xa6]]]);
    for (const [at, original] of [[0x351000, 2], [0x351007, 2], [0x351008, 0x3a], [0x351013, 0x84]]) {
        b.set(at, 0);
        assert.equal(itemsFor(b).get(id).ready, false);
        assert.equal(itemsFor(b).get(dflt).ready, false);
        b.set(at, original);
    }
});

test('remote trunk time and note use big-endian pairs and an independent beeper check', () => {
    const delay = 'HKL_REMOTECONTROLLIFTGATEBUTTON_DELAY_CLOSE', tone = 'HKL_BEEPER_NOTE_TONE_FREQUENCY';
    const h = mockRead('570e', { 0x300000: 1, 0x300100: 1, 0x300107: 2, 0x300108: 0x8a,
        0x300b01: 5, 0x300b02: 1, 0x300b03: 0xf4 });
    const items = itemsFor(h);
    assert.equal(items.get(delay).original, 'Shorter');
    assert.equal(items.get(tone).original, 'Lower');
    assert.deepEqual(project(items, [[delay, 'Longer'], [tone, 'Higher']]), [[['0x300107', 2, 3],
        ['0x300108', 0x8a, 0x20], ['0x300B02', 1, 5], ['0x300B03', 0xf4, 0x14]]]);
    h.set(0x300100, 0);
    assert.equal(itemsFor(h).get(tone).ready, false);
    assert.equal(itemsFor(h).get(delay).ready, true);
});

test('Sport HUD controls require the matching view and preserve all other display flags', () => {
    const c = mockRead('4508', { 0x30006a: 0x3f });
    const gear = 'HUD_SPORTANZEIGE_GANG_ENABLE', shift = 'HUD_SPORTANZEIGE_SHIFTLIGHTS_ENABLE';
    assert.deepEqual(project(itemsFor(c), [[gear, 'On'], [shift, 'On']]), [[['0x30006A', 0x3f, 0xff]]]);
    c.set(0x30006a, 0x1f);
    assert(!itemsFor(c).get(gear).ready && !itemsFor(c).get(shift).ready);
});

test('touchpad, lighting and phone menus require their own features and leave adjacent preferences intact', () => {
    const spelling = 'ZBE_TOUCH_SPELLER', map = 'ZBE_TOUCH_INTERACTIVE_MAP';
    const ring = 'RINGTONE_AVAILABLE_FOR_CUSTOMER_SELECTION', dim = 'REDUZIERT_BEI_FAHRT';
    const light = 'DEAKTIVIERUNGSMOEGLICHKEIT_AMBILIGHT';
    const h = mockRead('3e52', { 0x300000: 0xd9, 0x300004: 0x23, 0x300006: 0x50, 0x300007: 0x6a,
        0x300008: 0x63, 0x30030a: 0x79, 0x30030c: 0xe9 });
    const items = itemsFor(h);
    for (const id of [spelling, map, ring, light, dim]) {
        assert.equal(items.get(id).original, 'On', id);
        assert.deepEqual(items.get(id).choices, ['Off', 'On'], id);
    }
    assert.deepEqual(project(items, [spelling, map, ring, light, dim].map(id => [id, 'Off'])), [[
        ['0x300000', 0xd9, 0x19], ['0x300006', 0x50, 0x10], ['0x300007', 0x6a, 0x62], ['0x30030C', 0xe9, 0xe8]
    ]]);
    assert.deepEqual(project(items, [[spelling, 'Off']]), [[['0x300000', 0xd9, 0x59]]]);
    h.set(0x300004, 3);
    h.set(0x30030a, 0x69);
    h.set(0x300007, 0x72);
    const limited = itemsFor(h);
    for (const id of [spelling, map, ring, light]) assert.equal(limited.get(id).ready, false, id);
    assert(limited.get(dim).ready);
    h.set(0x300008, 0x65);
    assert(!itemsFor(h).get(dim).ready);
});

test('AM radio changes both units while preserving the region, traffic program and HD Radio state', () => {
    const head = mockRead('3e52', { 0x30021e: 0xb8, 0x30021f: 0xc5 });
    const ram = mockRead('4224', { 0x300204: 0x12, 0x300205: 4, 0x300206: 0x30 });
    const id = 'TUNER_AM_AVAILABILITY';
    const pair = () => itemsFor(head, ram);
    assert(!itemsFor(head).get(id).ready && !itemsFor(ram).get(id).ready);
    assert.equal(pair().get(id).original, 'On');
    assert.deepEqual(project(pair(), [[id, 'Off']]), [[['0x30021F', 0xc5, 0xc4]], [['0x300204', 0x12, 2]]]);
    ram.set(0x300204, 2);
    assert.equal(pair().get(id).original, 'Partly enabled');
    ram.set(0x300204, 0x32);
    assert(!pair().get(id).ready);
    ram.set(0x300204, 0x13);
    assert(!pair().get(id).ready);
    ram.set(0x300204, 0x12);
    head.set(0x30021f, 0xc6);
    assert(!pair().get(id).ready);
    head.set(0x30021f, 0xc5);
    head.set(0x30021e, 0x78);
    assert(!pair().get(id).ready);
});

test('Expert checks the traffic mode and speaker layout in the selected file before offering a draft', () => {
    const { builtInMap } = require(path.join(root, 'definitions'));
    const { Draft } = require(path.join(root, 'planner'));
    const head = mockRead('3e52', { 0x30021e: 0xb8, 0x30021f: 0xc5 });
    const ram = mockRead('4224', { 0x300204: 0x12, 0x300205: 4, 0x300206: 0x30 });
    const offers = (r, id) => {
        const image = r.image(), map = builtInMap(image, true);
        assert.ok(map.fields.find(f => f.owner && f.owner.id === id));
        return new Draft(image, map, new Map()).choices.some(c => c.field.owner && c.field.owner.id === id);
    };
    const id = 'TUNER_AM_AVAILABILITY';
    assert.ok(offers(head, id) && offers(ram, id));
    assert.equal(offers(ram, 'ALEV4_REDUCED_ON_DRIVE'), false);
    head.set(0x30021f, 0xc7);
    ram.set(0x300204, 0x32);
    assert.equal(offers(head, id), false);
    assert.equal(offers(ram, id), false);
});

test('iDrive heat rules use the actual field choice and preserve independent ventilation in both planners', () => {
    const { builtInMap } = require(path.join(root, 'definitions'));
    const { alternatives } = require(path.join(root, 'planner'));
    const head = hu(), seats = body();
    const choices = () => {
        const image = head.image(), map = builtInMap(image, true);
        const field = map.fields.find(f => f.name === 'AKT_AUTO_SITZE_FRONT');
        return alternatives(image, field, 2);
    };
    const mode = () => itemsFor(head, seats).get('AUTO_SEAT_HEATING_2_2');
    head.set(0x300031, 2);
    head.set(0x300023, 0);
    assert.deepEqual(choices(), []);
    assert(!mode().choices.includes('Front seats'));
    head.set(0x300023, 2);
    assert.deepEqual(choices(), [3]);
    assert(mode().choices.includes('Front seats'));
    assert(!mode().choices.includes('All seats'));
    head.set(0x300031, 7);
    assert.deepEqual(choices(), []);
    assert(!mode().ready);
});

test('the warm climate preset records two originals, keeps adjacent bits and yields to individual choices', () => {
    const id = 'IHKA_COOLING_PRESET', choice = 'Rest of world · −3 °C';
    const a = mockRead('51C9', { 0x300000: 0xf5, 0x30000b: 0xa1, 0x300301: 0xb2 });
    const items = itemsFor(a), preset = items.get(id);
    assert.equal(preset.original, 'United States · +2 °C');
    assert.equal(preset.mixed, false);
    assert.equal(preset.known, true);
    const draft = new OwnerDraft(items, [], () => {});
    draft.set(preset, choice);
    const report = draft.report({});
    assert.equal(report.changes.length, 1);
    assert.deepEqual(report.projections[0].fields.map(f => [f.before, f.proposed]), [[1, 2], [2, 6]]);
    assert.deepEqual(report.projections[0].changedBytes.map(b => b.proposed), [0xa2, 0xb6]);
    assert.throws(() => draft.set(items.get('TEMPERATUR_OFFSET'), 'No offset'));
    draft.set(preset, preset.original);
    assert.equal(draft.edits.length, 0);
    assert.equal(a.blocks.get(0x3000)[11], 0xa1);
    assert.equal(a.blocks.get(0x3003)[1], 0xb2);
    a.set(0x30000b, 0xa2);
    a.set(0x300301, 0xb6);
    assert.equal(itemsFor(a).get(id).reason, 'Already set');
    for (const [address, n] of [[0x300000, 2], [0x30000b, 0x82], [0x30000b, 0xa7], [0x300301, 0xbf]]) {
        const bytes = a.blocks.get(address >>> 8), previous = bytes[address & 255];
        a.set(address, n);
        assert(!itemsFor(a).get(id).ready);
        a.set(address, previous);
    }
});

test('ECO PRO menu choices require the base and individual modes and preserve the selected profile', () => {
    const cabin = 'ECO_CONF_CLIMATE', seats = 'ECO_CONF_SEATHEATING', glass = 'ECO_CONF_LIGHT_SIGHT';
    const h = mockRead('3E52', { 0x300800: 0x7f, 0x300801: 0x5f, 0x300802: 0xbf, 0x300023: 2 });
    assert.deepEqual(project(itemsFor(h), [[seats, 'Off'], [cabin, 'Off']]), [[['0x300802', 0xbf, 0xa7]]]);
    assert.deepEqual(project(itemsFor(h), [[glass, 'Off'], [seats, 'Off'], [cabin, 'Off']]), [[['0x300802', 0xbf, 0x87]]]);
    for (const [at, mask] of [[0x300800, 1], [0x300800, 0x40], [0x300801, 1], [0x300023, 2]]) {
        const before = h.blocks.get(at >>> 8)[at & 255];
        h.set(at, before ^ mask);
        const items = itemsFor(h);
        assert(!items.get(seats).ready);
        assert.equal(items.get(cabin).ready, at === 0x300023);
        assert.equal(items.get(glass).ready, at === 0x300023);
        h.set(at, before);
    }
    for (const n of [0x40, 0x60]) {
        h.set(0x300802, n);
        assert(!itemsFor(h).get(glass).ready);
    }
    h.set(0x300802, 0x90);
    assert.deepEqual(project(itemsFor(h), [[glass, 'On']]), [[['0x300802', 0x90, 0xb0]]]);
});

test('telephone and audio connection counts are separate three-bit fields with separate equipment checks', () => {
    const h = mockRead('3E52', { 0x300103: 0x35, 0x300037: 0x26, 0x30021e: 0xb8, 0x300701: 0x7f, 0x30030d: 0xd2 });
    const calls = 'MAX_NUMBER_OF_CONNECTED_HFP_DEVICES', audio = 'MAX_NUMBER_OF_CONNECTED_BTAS_DEVICES';
    const items = itemsFor(h);
    assert.equal(items.get(calls).original, 'Two phones');
    assert.equal(items.get(audio).original, 'Two devices');
    assert.deepEqual(project(items, [[calls, 'One phone']]), [[['0x30030D', 0xd2, 0xd1]]]);
    assert.deepEqual(project(items, [[calls, 'One phone'], [audio, 'One device']]), [[['0x30030D', 0xd2, 0xc9]]]);
    for (let value = 0; value <= 7; value++) {
        h.set(0x30030d, value * 9);
        const options = itemsFor(h);
        for (const id of [calls, audio]) assert.equal(options.get(id).ready, value === 1 || value === 2);
    }
    h.set(0x30030d, 0x12);
    h.set(0x300701, 0);
    assert(!itemsFor(h).get(audio).ready && itemsFor(h).get(calls).ready);
    h.set(0x300037, 6);
    assert(itemsFor(h).get(calls).ready, 'The wireless tray menu is independent of Bluetooth equipment');
    h.set(0x30021e, 0xb0);
    assert(!itemsFor(h).get(calls).ready);
});

test('voice control needs independent heated-wheel evidence without projecting a body edit', () => {
    const h = mockRead('3E52', { 0x300029: 0xd8, 0x30002d: 0xf5, 0x30002e: 0x82 });
    const b = body(), id = 'SVS_CONTROL_LENKRADHEIZUNG';
    assert(!itemsFor(h).get(id).ready);
    const items = itemsFor(h, b);
    assert.deepEqual(items.get(id).modules, ['HU_MGU', 'BDC_BODY3']);
    assert.equal(items.get(id).original, 'On');
    assert.deepEqual(project(items, [[id, 'Off']]), [[['0x30002D', 0xf5, 0x75]]]);
    const huRead = h.read(true), bdcRead = b.read(true);
    bdcRead.observation = {};
    assert(!resolveOptions([huRead, bdcRead]).get(id).fresh);
    huRead.observation = bdcRead.observation;
    assert(resolveOptions([huRead, bdcRead]).get(id).fresh);
    b.set(0x314202, 0);
    assert(!itemsFor(h, b).get(id).ready);
    b.set(0x314202, 0x80);
    assert(!itemsFor(h, b, b).get(id).ready);
    h.set(0x300029, 0x98);
    assert(!itemsFor(h, b).get(id).ready);
});

test('iDrive paint uses the illustration byte and keeps trim and other screens separate', () => {
    const b = body(), h = mockRead('3E52', { 0x300004: 0x23, 0x300005: 0x27, 0x30003c: 4, 0x30003d: 1 });
    const id = 'VEHICLE_COLOUR', items = itemsFor(h, b), item = items.get(id);
    assert.equal(item.original, 'Black Sapphire');
    assert.equal(item.choices.length, 9);
    for (const value of item.choices) {
        assert.match(item.swatches[value], /^#[A-F0-9]{6}$/);
        assert.match(item.choiceConditions[value], /BMW paint/);
    }
    assert.deepEqual(project(items, [[id, 'Dravit Grey']]), [[['0x30003C', 4, 0x2c]]]);
    b.set(0x321000, 0x6a);
    assert(!itemsFor(h, b).get(id).ready);
    for (const [at, code] of [[0x300004, 0x24], [0x300005, 0x17], [0x30003d, 2], [0x30003c, 0xff]]) {
        const old = h.blocks.get(0x3000)[at & 255];
        h.set(at, code);
        assert(!itemsFor(h).get(id).ready);
        h.set(at, old);
    }
});

test('RDS uses two fixed modes without changing AM, HD, traffic or frequency following', () => {
    const h = mockRead('3E52', { 0x30021e: 0xb8, 0x30021f: 0xc5 });
    const r = mockRead('4224', { 0x300204: 0x12, 0x300205: 4, 0x300206: 0x30 });
    const id = 'TUNER_FM_RDS_SWITCH', items = itemsFor(h, r);
    assert.equal(items.get(id).original, 'On');
    assert.deepEqual(project(items, [[id, 'Off']]), [[['0x30021F', 0xc5, 0xc1]], [['0x300205', 4, 0]]]);
    assert.deepEqual(project(items, [[id, 'Off'], ['TUNER_AM_AVAILABILITY', 'Off']]),
        [[['0x30021F', 0xc5, 0xc0]], [['0x300204', 0x12, 2], ['0x300205', 4, 0]]]);
    for (const [read, at, code] of [[h, 0x30021f, 0xc9], [h, 0x30021f, 0xd5], [r, 0x300205, 8],
        [r, 0x300205, 5], [r, 0x300206, 0x32], [r, 0x300204, 0x11]]) {
        const old = read.blocks.get(0x3002)[at & 255];
        read.set(at, code);
        assert(!itemsFor(h, r).get(id).ready);
        read.set(at, old);
    }
});

test('night dimming selects a single contour layer and keeps the dimming factor untouched', () => {
    const b = mockRead('7083', { 0x307301: 5, 0x30733f: 3, 0x307340: 1 });
    const id = 'AMBIENTE_REDUZIERT_LAYER';
    assert.deepEqual(project(itemsFor(b), [[id, 'Off']]), [[['0x307340', 1, 0]]]);
    for (const [address, value] of [[0x307301, 6], [0x30733f, 0], [0x307340, 2]]) {
        const old = b.blocks.get(0x3073)[address & 255];
        b.set(address, value);
        assert(!itemsFor(b).get(id).ready);
        b.set(address, old);
    }
});


test('iDrive startup presentation, emblem and nearby access menu keep separate fields', () => {
    const h = hu();
    h.set(0x30000b, 0x83);
    h.set(0x30000c, 0xf6);
    h.set(0x30041e, 80);
    const items = itemsFor(h), type = items.get('STARTUP_TYPE'), logo = items.get('STARTUP_EMBLEM');
    assert.deepEqual(type.choices, ['Animation', 'Welcome screen']);
    assert.equal(type.original, 'Animation');
    assert.equal(logo.original, 'M variant 1');
    assert.deepEqual(project(items, [[type.id, 'Welcome screen']]), [[['0x30000C', 0xf6, 0xf7]]]);
    assert.deepEqual(project(items, [[logo.id, 'BMW'], [type.id, 'Welcome screen']]),
        [[['0x30000B', 0x83, 0x81], ['0x30000C', 0xf6, 0xf7]]]);
    assert.throws(() => project(items, [[type.id, 'Black screen']]));
    h.set(0x30000c, 0xf5);
    const alt = itemsFor(h).get('STARTUP_TYPE');
    assert.equal(alt.original, 'Splash screen');
    assert.equal(alt.known, false);
    assert.equal(alt.recognized, true);
});

test('the quick resume limit is an Expert-only field and never offers suspend or testing codes', () => {
    const { builtInMap } = require(path.join(root, 'definitions'));
    const { Draft } = require(path.join(root, 'planner'));
    const h = hu(), id = 'INSTANT_ON_MAX_LIFECYCLES';
    h.set(0x30041e, 0x50);
    h.set(0x300416, 0x04);
    assert.equal(itemsFor(h).has(id), false);
    const image = h.image(), map = builtInMap(image), draft = new Draft(image, map, new Map());
    const matches = draft.choices.filter(c => c.field.name === id);
    assert.equal(matches.length, 1);
    const choice = matches[0];
    assert.equal(choice.field.at, 0x30041e);
    assert.equal(choice.before.number, 80);
    assert.deepEqual(Object.keys(choice.field.values).map(Number), [16, 32, 48, 64, 80, 96, 128, 160, 192, 224, 253]);
    for (const code of [0, 15, 17, 254, 255]) assert.throws(() => draft.select(choice, code));
    draft.select(choice, 32);
    assert.deepEqual(draft.report().changedBytes, [{ address: '0x30041E', before: 80, proposed: 32, mask: 255 }]);
});
