'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = process.env.CODING_INSPECTOR_JS || __dirname;
const Cluster = require(path.join(root, 'cluster-map'));
const Fields = require(path.join(root, 'fields'));
const { Draft } = require(path.join(root, 'planner'));
const { resolveOptions } = require(path.join(root, 'options'));
const { OwnerDraft } = require(path.join(root, 'owner-draft'));
const { moduleFor, profileForCafd } = require(path.join(root, 'coding-profiles'));
const catalog = require(path.join(root, 'catalog')).concat(Cluster.extras);
const [source] = Cluster, map = Fields.parseMap(JSON.stringify(source));
const field = id => source.fields.find(f => f.id === id);
const lookup = (draft, id) => draft.choices.find(c => c.field.name === field(id).name);

// No cluster read was available. Build sparse data with deliberate neighbor
// bits and unused codes, without embedding any owner data or hardware calls.
function draftFor(start, values) {
    const image = { format: 'srecord', cafd: source.cafd, spans: [{ start, bytes: Buffer.from(values) }] };
    return new Draft(image, map, new Map());
}

function clusterRead() {
    const spans = profileForCafd(source.cafd).blocks.map(([block, size]) => ({ start: block * 256, bytes: Buffer.alloc(size) }));
    const bytes = start => spans.find(s => s.start === start).bytes;
    bytes(0x300000)[0x11] = 2;
    bytes(0x300100)[0x45] = 3;
    bytes(0x300100)[0x46] = 0x41;
    bytes(0x37F000).write('050000450807000a', 'hex');
    return { fresh: true, addr: 0x60, image: { format: 'srecord', cafd: source.cafd, headerCafd: source.cafd, spans } };
}

test('the owner view needs all four fields, the exact cluster address and cruise display mode', () => {
    const read = clusterRead(), base = read.image.spans[0].bytes;
    const view = () => resolveOptions([read]).get('ASSISTED_DRIVING_VIEW');
    const options = resolveOptions([read]), draft = new OwnerDraft(options, [], () => {});
    const item = options.get('ASSISTED_DRIVING_VIEW');
    assert.equal(item.original, 'Off');
    draft.set(item, 'On');
    const [p] = draft.projections(draft.edits);
    assert.equal(p.fields.length, 4);
    assert.deepEqual(p.changedBytes.map(b => b.mask), [0x20, 0x60, 0x01]);
    assert.equal(base[0x61], 0);
    base[0x61] = 0x20;
    assert.equal(view().original, 'Partly enabled');
    base[0x70] = 0x60;
    read.image.spans.find(s => s.start === 0x300700).bytes[0x1D] = 1;
    assert.equal(view().original, 'On');
    assert.equal(view().ready, false);
    base[0x61] = 0;
    assert.equal(view().ready, true);
    base[0x11] = 1;
    assert.equal(view().ready, false);
    base[0x11] = 2;
    read.addr = 0x61;
    assert.equal(view().ready, false);
    read.addr = 0x60;
    read.image.spans = read.image.spans.filter(s => s.start !== 0x300700);
    assert.equal(view().ready, false);
});

test('staging a design family cannot leave incompatible BMW markings in the same draft', () => {
    const items = resolveOptions([clusterRead()]), draft = new OwnerDraft(items, [], () => {});
    const family = items.get('GLOBAL_LAYOUT_VARIANTE'), band = items.get('DZM_VARIANTE'), layout = items.get('LAYOUT');
    assert.deepEqual(band.choices, ['5,000 RPM', '6,000 RPM', '6,500 RPM']);
    draft.set(family, 'M');
    assert.throws(() => draft.set(band, '5,000 RPM'));
    assert.throws(() => draft.set(layout, 'M Sport'));
    draft.set(family, null);
    draft.set(band, '5,000 RPM');
    draft.set(layout, 'M Sport');
    assert.throws(() => draft.set(family, 'ALPINA'));
    draft.set(family, 'ALPINA', true);
    assert.deepEqual(draft.edits.map(e => e.id), [family.id]);
});

test('DKOMBI4 choices are unique, in bounds, and preserve every unassigned bit', () => {
    assert.equal(source.cafd, 'CAFD_00004508_007_000_010');
    assert.equal(moduleFor(source.cafd), 'DKOMBI4');
    const blocks = new Map(profileForCafd(source.cafd).blocks), occupied = new Map();
    assert.equal(new Set(source.fields.map(f => f.id)).size, source.fields.length);
    for (const [i, f] of source.fields.entries()) {
        const part = Cluster.assistedParts.some(p => p.id === f.id);
        const feature = catalog.find(o => o.id === (part ? 'ASSISTED_DRIVING_VIEW' : f.id));
        assert.deepEqual(feature.modules, ['DKOMBI4']);
        assert.ok(f.basis && f.limit && f.evidence.length >= 2);
        assert.ok((f.address & 255) < blocks.get(f.address >>> 8));
        const bits = occupied.get(f.address) || 0;
        assert.equal(bits & f.mask, 0);
        occupied.set(f.address, bits | f.mask);
        const labels = Object.values(f.values);
        assert.equal(new Set(labels).size, labels.length);
        if (part) assert.deepEqual(feature.choices, ['On']);
        else assert.ok(labels.every(label => feature.choices.includes(label)), f.id);
        for (const raw of Object.keys(f.values).map(Number)) {
            const encoded = raw * map.fields[i].divisor, before = (encoded ^ f.mask) | (0xA5 & ~f.mask);
            const draft = draftFor(f.address, [before]), choice = lookup(draft, f.id);
            draft.select(choice, raw);
            assert.deepEqual(draft.report().changedBytes.map(b => [Number(b.address), b.mask, b.before, b.proposed]),
                [[f.address, f.mask, before, encoded | (before & ~f.mask)]]);
            assert.equal(draft.image.spans[0].bytes[0], before);
            draft.select(choice, choice.before.number);
            assert.equal(draft.selections.size, 0);
        }
    }
    const other = { ...draftFor(0x300001, [0]).image, cafd: 'CAFD_00004508_007_000_011' };
    assert.throws(() => new Draft(other, map, new Map()), /exact CAFD/);
});

test('Assisted Driving View projects four flags into three bytes without changing cruise mode or profile transfer', () => {
    const spans = [{ start: 0x300000, bytes: Buffer.alloc(160, 0x99) }, { start: 0x300700, bytes: Buffer.alloc(64, 0xAA) }];
    spans[0].bytes[0x11] = 0xFE;
    const draft = new Draft({ format: 'srecord', cafd: map.cafd, spans }, map, new Map());
    assert.equal(Cluster.assistedParts.length, 4);
    for (const part of Cluster.assistedParts) {
        const f = field(part.id), gate = f.availableWhen;
        assert.equal(part.module, 'DKOMBI4');
        assert.deepEqual([gate.address, gate.mask, gate.values], [0x300011, 3, [2]]);
        assert.equal(f.values[1], 'On');
        draft.select(lookup(draft, part.id), 1);
    }
    assert.deepEqual(draft.report().changedBytes, [
        { address: '0x300061', mask: 0x20, before: 0x99, proposed: 0xB9 },
        { address: '0x300070', mask: 0x60, before: 0x99, proposed: 0xF9 },
        { address: '0x30071D', mask: 0x01, before: 0xAA, proposed: 0xAB }
    ]);
});

test('speed units and fuel gauge share a byte without changing each other', () => {
    const draft = draftFor(0x30003F, [0x15]);
    const speed = lookup(draft, 'DIGIT_GESCHW_ENABLE'), fuel = lookup(draft, 'DIG_KVA_BEREICH');
    assert.equal(speed.before.number, 5);
    assert.equal(fuel.before.number, 1);
    draft.select(speed, 2);
    draft.select(fuel, 2);
    assert.deepEqual(draft.report().changedBytes, [{ address: '0x30003F', mask: 255, before: 0x15, proposed: 0x22 }]);
    draft.select(speed, 5);
    assert.deepEqual(draft.report().changedBytes, [{ address: '0x30003F', mask: 240, before: 0x15, proposed: 0x25 }]);
    assert.throws(() => draft.select(speed, 9));
    assert.deepEqual(field('DIGITAL_SPEED_REFRESH_RATE').values, { 1: '10 Hz', 2: '5 Hz', 5: '2 Hz' });
    assert.deepEqual(field('DIGITAL_SPEED_REFRESH_RATE').factoryValues, [2, 5]);
});

test('the five graphics presets and four independent warning thresholds have distinct encodings', () => {
    const layout = field('LAYOUT'), band = field('DZM_VARIANTE');
    assert.equal(layout.address, 0x3001F9);
    assert.equal(layout.availableWhen.address, field('GLOBAL_LAYOUT_VARIANTE').address);
    assert.deepEqual(layout.availableWhen.values, [0]);
    assert.equal(layout.values[3], 'M Performance up to 200 mph');
    assert.equal(band.name, 'DZM_VARIANTE');
    assert.equal(band.address, 0x300145);
    assert.deepEqual(band.values, { 1: '5,000 RPM', 2: '6,000 RPM', 3: '6,500 RPM', 4: '7,500 RPM', 5: '7,200 RPM' });
    assert.deepEqual(band.choiceAvailableWhen['6,500 RPM'].values, [0]);
    assert.deepEqual(band.choiceAvailableWhen['7,200 RPM'].values, [1]);
    const draft = draftFor(0x300145, [3, 0x41]);
    const m = clusterRead();
    m.image.spans.find(s => s.start === 0x300000).bytes[0x35] = 0x10;
    assert.deepEqual(resolveOptions([m]).get('DZM_VARIANTE').choices, ['7,200 RPM', '7,500 RPM']);
    const graphics = lookup(draft, 'DZM_VARIANTE');
    draft.select(graphics, 4);
    assert.deepEqual(draft.report().changedBytes, [{ address: '0x300145', mask: 255, before: 3, proposed: 4 }]);
    draft.select(graphics, 3);
    const choice = lookup(draft, 'DZM_VORWARNBEREICH_ANFANG');
    assert.throws(() => draft.select(choice, 0x4B));
    draft.select(choice, 0x48);
    assert.deepEqual(draft.report().changedBytes, [{ address: '0x300146', mask: 255, before: 0x41, proposed: 0x48 }]);
});

test('unconfirmed badges remain recoverable and the two range warnings keep their order', () => {
    const draft = draftFor(0x300112, [0x6A]), logo = lookup(draft, 'LOGO_SCHRIFTZUG');
    assert.equal(Object.keys(logo.field.values).length, 67);
    assert.equal(logo.field.values[0x3E], 'M850i');
    assert.equal(logo.field.values[0x6A], undefined);
    draft.select(logo, 0x3E);
    draft.select(logo, 0x6A);
    assert.deepEqual(draft.report().changes, []);
    const warnings = draftFor(0x300566, [0x30, 0x50]);
    const persistent = lookup(warnings, 'CC_RW_WARNUNG'), brief = lookup(warnings, 'CC_RW_WARNUNG_2');
    assert.match(persistent.before.text, /^30 miles/);
    assert.match(brief.before.text, /^50 miles/);
    assert.throws(() => warnings.select(persistent, 0));
    warnings.select(persistent, 0x32);
    warnings.select(brief, 0x5A);
    assert.deepEqual(warnings.report().changedBytes.map(b => b.proposed), [50, 90]);
});

test('fuel presets compare stored distances, keep unit aliases unambiguous and allow a disabled brief alert', () => {
    const read = clusterRead(), fuel = read.image.spans.find(s => s.start === 0x300500).bytes;
    fuel[0x66] = 50; fuel[0x67] = 80;
    const items = resolveOptions([read]), draft = new OwnerDraft(items, [], () => {});
    const lasting = items.get('CC_RW_WARNUNG'), brief = items.get('CC_RW_WARNUNG_2');
    assert.equal(brief.original, '50 miles');
    assert(!brief.choices.includes('80 km'));
    assert.equal(brief.choiceAliases['80 km'], '50 miles');
    const { coverage } = require(path.join(root, 'options'));
    const report = coverage(items);
    const row = id => report.rows.find(r => r.id === id);
    assert.equal(row(brief.id).status, 'mapped');
    assert.deepEqual(row(brief.id).missingChoices, []);
    assert.deepEqual(row(lasting.id).missingChoices, ['Off']);
    assert.equal(row(brief.id).choiceEvidence.find(c => c.value === '80 km').numbers[0], 80);
    assert.equal(row(lasting.id).choiceEvidence.find(c => c.value === '10 miles').basis, 'custom');
    assert.throws(() => draft.set(brief, '50 km'), /above the persistent/);
    draft.set(lasting, '20 miles');
    draft.set(brief, '50 km');
    assert.deepEqual(draft.projections(draft.edits)[0].changedBytes.map(b => b.proposed), [32, 50]);
    assert.throws(() => draft.set(lasting, null), /Another change/);
    draft.set(lasting, null, true);
    assert.deepEqual(draft.edits, []);
    draft.set(brief, 'Off');
    assert.equal(draft.projections(draft.edits)[0].changedBytes[0].proposed, 0);
    assert.throws(() => draft.set(lasting, 'Off'), /unavailable/);
});

test('off-list low fuel thresholds cannot invert the order of the alerts', () => {
    const read = clusterRead(), fuel = read.image.spans.find(s => s.start === 0x300500).bytes;
    fuel[0x66] = 75; fuel[0x67] = 80;
    const items = resolveOptions([read]), draft = new OwnerDraft(items, [], () => {});
    const brief = items.get('CC_RW_WARNUNG_2');
    assert.throws(() => draft.set(brief, '60 km'), /above the persistent/);
    draft.set(brief, '90 km');
    assert.deepEqual(draft.projections(draft.edits)[0].changedBytes.map(b => b.proposed), [90]);
    draft.set(brief, 'Off');
    assert.deepEqual(draft.projections(draft.edits)[0].changedBytes.map(b => b.proposed), [0]);
});

test('Expert cannot export a tachometer graphic for a different selected design family', () => {
    const read = clusterRead();
    const file = new Draft(read.image, require(path.join(root, 'definitions')).builtInMap(read.image, true), new Map());
    const find = id => file.choices.find(c => c.field.owner.id === id);
    file.select(find('DZM_VARIANTE'), 2);
    assert.throws(() => file.select(find('GLOBAL_LAYOUT_VARIANTE'), 1), /DZM_VARIANTE/);
    assert.equal(file.report().changes.length, 1);
});
