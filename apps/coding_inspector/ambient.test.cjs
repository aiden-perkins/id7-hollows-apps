'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = process.env.CODING_INSPECTOR_JS || __dirname;
const Ambient = require(path.join(root, 'ambient'));
const Fields = require(path.join(root, 'fields'));
const { Draft } = require(path.join(root, 'planner'));
const { OwnerDraft } = require(path.join(root, 'owner-draft'));
const { resolveOptions } = require(path.join(root, 'options'));
const { Menus, menu } = require(path.join(root, 'menu'));
const { openPalette } = require(path.join(root, 'palette-editor'));
const SpeakerEditor = require(path.join(root, 'speaker-editor'));
const { HeadUnitUI, kit } = require('./test-ui.cjs');
const parse = map => Fields.parseMap(JSON.stringify(map));

// Construct the supported index shapes with invented assignments. No real
// vehicle file, credentials, app storage or diagnostic connection is needed.
function bdc(extended = false) {
    const lib = Buffer.alloc(184, 255);
    const first = [3, 0, 6, 9, 12, 15, 18, 19, 21, 23, 26, 28];
    const colors = [0x90E090, 0xD76E14, 0x931A01, 0x0020FE, 0x10FE32, 0x783CFE,
        0, 0x960000, 0x00B060, 0x040506, 0xFEFE00, 0x6600FE];
    const slotCount = extended ? 12 : 10;
    lib.writeUInt16BE(slotCount, 0);
    lib.writeUInt16BE(extended ? 30 : 26, 32);
    for (let i = 0; i < slotCount; i++) {
        const types = i === 6 ? [2] : (i < 6 || i === 9) ? [1, 2, 3] : [1, 2];
        lib.set([first[i], types.length], 2 + 2 * i);
        types.forEach((type, j) => {
            const at = 34 + 5 * (first[i] + j);
            lib[at] = type;
            lib.writeUIntBE(i === 2 && type === 3 ? 0x931A00 : colors[i], at + 1, 3);
            lib[at + 4] = i === 6 ? 254 : type === 2 ? 0 : 255;
        });
    }
    const profiles = Buffer.from([11, 2, 3, 1, 1, 1, 0, 2, 2, 2, 0, 0, 0, 3, 3,
        extended ? 10 : 3, extended ? 11 : 0, 4, 4, 4, 0, 5, 5, 5, 0]);
    return { format: 'srecord', cafd: Ambient.BDC, headerCafd: Ambient.BDC,
        spans: [{ start: 0x360A00, bytes: lib }, { start: 0x360D00, bytes: profiles },
            { start: 0x362100, bytes: Buffer.from('05000051DD114804', 'hex') }] };
}

test('ambient drafts require an exact BDC identity and intact, recognized lamp and profile tables', () => {
    for (const change of [
        image => { image.format = 'opaque'; },
        image => { image.cafd = 'CAFD_000051DD_017_072_005'; },
        image => { image.headerCafd = null; },
        image => { image.spans[2].bytes[7]++; },
        image => { image.spans[0].bytes[1] = 11; },
        image => { image.spans[0].bytes[2] = 0; },
        image => { image.spans[0].bytes[33] = 24; },
        image => { image.spans[0].bytes[34] = 2; },
        image => { image.spans[0].bytes[38] = 0; },
        image => { image.spans[1].bytes[0] = 9; },
        image => { image.spans[1].bytes = image.spans[1].bytes.subarray(0, 24); },
        image => { image.spans[0].bytes = Buffer.concat([image.spans[0].bytes, Buffer.alloc(1)]); }
    ]) {
        const image = bdc();
        change(image);
        assert.equal(Ambient.mapFor(image), null);
        assert.equal(Ambient.paletteMapFor(image), null);
        assert.deepEqual(Ambient.featuresFor(image), []);
    }
});

test('eleven preset pairs use each read’s palette and keep stable feature identities', () => {
    const image = bdc(), extended = bdc(true);
    const rows = Ambient.featuresFor(image), more = Ambient.featuresFor(extended);
    assert.equal(rows.length, 22);
    assert.equal(new Set(rows.map(r => r.id)).size, 22);
    assert.deepEqual(rows.map(r => r.id), more.map(r => r.id));
    assert.deepEqual(rows[0].choices, ['White', 'Bronze', 'Orange', 'Blue', 'Green', 'Lilac']);
    assert.deepEqual(more[0].choices.slice(6), ['Yellow', 'Violet']);
    assert.equal(rows[0].rgb.White, '#90E090');
    assert.match(rows[0].swatches.White, /^#[0-9A-F]{6}$/);
    const map = parse(Ambient.mapFor(extended));
    more.forEach((feature, offset) => {
        const field = map.fields.find(f => f.name === feature.field);
        assert.equal(field.at, 0x360D03 + offset);
        assert.deepEqual(Object.values(field.values), feature.choices);
        assert.match(feature.title, offset % 2 ? /^Upper/ : /^Lower/);
    });
    assert.equal(Fields.value(extended, map.fields[12]).text, 'Yellow (0x0A)');
    const raw = extended.spans[0].bytes;
    for (const at of [35, 40, 45]) raw.writeUIntBE(0xFE0000, at, 3);
    assert.equal(Ambient.featuresFor(extended)[0].choices[1], 'Red');
    assert.equal(Ambient.mapFor(extended).fields[0].values[1], 'Red');
    assert.equal(Ambient.mapFor(image).fields[0].values[1], 'Bronze');
    const difference = Fields.changes(parse(Ambient.mapFor(image)), image, extended, parse(Ambient.mapFor(extended)));
    assert.equal(difference[0].before.text, 'Bronze (0x01)');
    assert.equal(difference[0].after.text, 'Red (0x01)');
});

test('an owner choice follows the intended color when a later library moves it to another index', () => {
    const before = bdc(), after = bdc(), id = 'AMBIENT_PROFILE_1_LOWER';
    const options = (image, fresh) => resolveOptions([{ image, fresh }]);
    const items = options(before, true);
    const draft = new OwnerDraft(items, [], () => {});
    draft.set(items.get(id), 'Blue');
    const [edit] = draft.edits;
    assert.deepEqual(draft.projections(draft.edits)[0].changedBytes, [
        { address: '0x360D03', mask: 255, before: 1, proposed: 3 }
    ]);
    const library = after.spans[0].bytes, assignments = after.spans[1].bytes;
    for (let i = 0; i < 3; i++) {
        library.writeUIntBE(0x10FE32, 35 + (9 + i) * 5, 3);
        library.writeUIntBE(0x0020FE, 35 + (12 + i) * 5, 3);
    }
    const reopened = fresh => new OwnerDraft(options(after, fresh), [edit], () => {});
    assignments[3] = 3;
    const sameIndex = reopened(true);
    assert.equal(sameIndex.status(edit), 'conflict');
    assert.deepEqual(sameIndex.projections(sameIndex.edits), []);
    assignments[3] = 4;
    assert.equal(reopened(false).status(edit), 'unconfirmed');
    const sameColor = reopened(true);
    assert.equal(sameColor.status(edit), 'matched');
    sameColor.reconcile();
    assert.deepEqual(sameColor.edits, []);
});

// Exercise the actual menu stack and controller. Only the display, confirmation
// sheet and filesystem are stand-ins. No app settings or inbox are touched.
function editor(t, pairs = [], image = bdc(), enter = openPalette) {
    const data = { pairs, writes: 0 };
    image.info = { id: 'a'.repeat(64), sha256: 'b'.repeat(64) };
    const store = {
        loadDraft(id, key) { data.key = key; return data.pairs; },
        saveDraft(id, key, entries) {
            assert.equal(id, image.info.id);
            assert.equal(key, data.key);
            if (data.fail) throw new Error('disk full');
            data.pairs = Array.from(entries);
            data.writes++;
        }
    };
    const ui = new HeadUnitUI(true);
    const nav = Object.assign(Object.create(Menus.prototype), {
        ctx: { display: { canSheet: () => true }, ui: { isVisible: () => true }, settings: { get: () => 24 } },
        stacks: [[], [], [], []], activeTab: 1, serial: 0, revision: 0, listeners: [],
        kit: { ...require(path.join(kit, 'sheet')), cardSheet: s => ({ actions: s.actions, focus: 0, back: () => 'close',
            move(d) { this.focus += d; }, press() { return s.actions[this.focus].run(); } }) }
    });
    t.after(() => clearTimeout(nav.notice));
    nav.push(() => menu('File', '', []));
    const open = () => enter(nav, image, () => store, (name, pieces) => { data.report = JSON.parse(pieces().join('')); });
    const view = () => {
        nav.draw(ui.canvas(), ui.theme);
        return nav.view(nav.current());
    };
    const select = label => {
        const i = view().rows.findIndex(r => r.label === label || r.id === label);
        assert.ok(i >= 0, label + ' missing on ' + view().title);
        nav.move(i - nav.current().focus);
        nav.press();
    };
    const action = () => {
        assert.ok(view().action, 'no action on ' + view().title);
        nav.move(-1 - nav.current().focus);
        nav.press();
    };
    open();
    return { image, data, nav, view, select, action, open };
}

test('palette UI stages named and exact channel values, then saves all lamps atomically', t => {
    const { image, data, nav, view, select, action, open } = editor(t);
    const original = Buffer.from(image.spans[0].bytes), key = data.key;
    assert.equal(view().rows.length, 6);
    assert.equal(view().rows[0].swatch, '#FFFFFF');
    select('Bronze slot');
    select('Linked preset zones');
    assert.equal(view().rows.length, 3);
    nav.back();
    select('Set all three lamps');
    select('Choose a color'); select(0xFE0000);
    assert.equal(view().rows[0].swatch, '#FE0000');
    nav.back();
    assert.equal(data.writes, 0);
    select('Set all three lamps');
    select('Green'); select(240);
    assert.equal(view().rows.length, 15);
    assert.equal(view().rows[14].id, 254);
    select(254);
    select('Red'); select(0); select(0);
    select('Blue'); select(16); select(17);
    assert.equal(view().rows[0].value, '#00FE11');
    assert.equal(data.writes, 0);
    data.fail = true;
    action();
    assert.match(nav.current().note, /Couldn’t save/);
    assert.equal(data.writes, 0);
    data.fail = false;
    action();
    assert.equal(data.writes, 1);
    assert.deepEqual(data.pairs, [[3, 0x00FE11], [4, 0x00FE11], [5, 0x00FE11]]);
    nav.back(); nav.back(); open();
    assert.equal(data.key, key);
    assert.equal(view().action.label, 'Review palette (3)');
    action(); select('Field and byte details'); select('Projected bytes');
    assert.equal(view().rows.length, 9);
    nav.back(); nav.back();
    select('Export palette draft');
    assert.equal(data.report.lamps[2].proposed, '#00FE11');
    assert.equal(data.report.lamps[2].slotReferences.length, 3);
    assert.equal(data.report.changedBytes.length, 9);
    assert.equal(data.report.changedBytes[0].address, '0x360A23');
    assert.match(data.report.scope, /separate/);
    assert.deepEqual(image.spans[0].bytes, original);
});

test('palette review can undo one lamp, cancel on tab change, or discard only after confirmation', t => {
    const { data, nav, view, select, action } = editor(t, [[3, 0x00FEFE], [4, 0x00FEFE]]);
    action();
    select('Bronze · Footwells'); select('Use original file values'); action();
    assert.deepEqual(data.pairs, [[3, 0x00FEFE]]);
    assert.equal(view().rows[nav.current().focus].label, 'Bronze · Contour strips');
    select('Bronze · Contour strips'); select('Red'); select(32);
    nav.switchTab(0); nav.switchTab(1);
    assert.equal(view().title, 'Review palette');
    assert.equal(data.writes, 1);
    select('Discard palette draft');
    nav.press();
    assert.equal(data.writes, 1);
    select('Discard palette draft');
    nav.move(1); nav.press();
    assert.deepEqual(data.pairs, []);
    assert.equal(view().action, undefined);
});

test('palette rejects damaged entries, and restoring the final edit returns to the palette', t => {
    for (const invalid of [[[0, 255]], [[0, 9], [0, 10]], [[18, 0]]]) {
        const { data, nav, view } = editor(t, invalid);
        assert.equal(nav.current().sheet.actions[0].label, 'Keep draft');
        nav.back();
        assert.equal(data.writes, 0);
        assert.equal(view().title, 'File');
    }
    const { data, view, select, action } = editor(t, [[8, 0x123456]]);
    action(); select('Orange · Overhead accent'); select('Use G15 reference values');
    assert.equal(view().rows[0].value, '#931A00');
    action();
    assert.equal(view().title, 'Cabin color palette');
    assert.deepEqual(data.pairs, []);
});

test('unknown, mixed and duplicate colors stay recoverable without ambiguous preset choices', () => {
    const image = bdc(), raw = image.spans[0].bytes;
    image.spans[1].bytes[3] = 255;
    raw.writeUIntBE(0xFE0000, 35, 3);
    for (const at of [50, 55, 60]) raw.writeUIntBE(0x0020FE, at, 3);
    const map = parse(Ambient.mapFor(image));
    assert.deepEqual(Object.values(map.fields[0].values), ['Orange', 'Green', 'Lilac']);
    const draft = new Draft(image, map, new Map());
    assert.equal(draft.choices.length, 22);
    const choice = draft.choices[0];
    assert.equal(choice.before.number, 255);
    draft.select(choice, 4);
    assert.deepEqual(draft.report().changedBytes, [{ address: '0x360D03', before: 255, proposed: 4, mask: 255 }]);
    draft.select(choice, 255);
    assert.equal(draft.report().changes.length, 0);
});

test('Expert palette scopes edits to six cabin colors and the three RGB bytes per lamp', () => {
    const image = bdc(true), raw = Ambient.paletteMapFor(image);
    assert.equal(raw.palette.length, 6);
    assert.equal(raw.maxChannel, 254);
    assert.equal(raw.fields.length, 18);
    assert.deepEqual(raw.palette[1].uses, ['Bronze · Lower', 'Bronze · Upper', 'Bronze and white · Lower']);
    assert.equal(raw.palette[2].lamps[2].factory, '#931A00');
    assert.equal(raw.palette[2].lamps[2].rgb, '#931A00');
    const map = parse(raw), draft = new Draft(image, map, new Map());
    const untouched = Buffer.from(image.spans[0].bytes);
    for (const choice of draft.choices)
        draft.select(choice, Ambient.allowColor(choice.field, 0x010203));
    const changes = draft.report().changedBytes;
    assert.equal(changes.length, 54);
    for (let i = 0; i < changes.length; i++) {
        const byte = changes[i];
        assert.equal(Number(byte.address), 0x360A23 + Math.floor(i / 3) * 5 + i % 3);
        assert.equal(byte.proposed, 1 + i % 3);
        assert.equal(byte.mask, 255);
    }
    assert.deepEqual(image.spans[0].bytes, untouched);
    assert.deepEqual(Ambient.paletteMapFor(image), raw);
});

test('custom colors cannot cross a channel limit or be attached to an unrelated field', () => {
    const image = bdc(), palette = parse(Ambient.paletteMapFor(image));
    const field = palette.fields[0];
    for (const n of [0, 0x123456, 0xFEFEFE]) {
        assert.equal(Ambient.validColor(n), true);
        assert.equal(Ambient.allowColor(field, n), n);
    }
    for (const n of [0xFF0000, 0x01FF01, 0x0000FF, 0x1000000, -1, 1.5, NaN, '0']) {
        assert.equal(Ambient.validColor(n), false);
        assert.throws(() => Ambient.allowColor(field, n), /0 to 254/);
    }
    const map = parse(Ambient.mapFor(image));
    for (const other of [map.fields[0], map.fields[22], { ...field, at: field.at + 1 }, null])
        assert.throws(() => Ambient.allowColor(other, 0x123456), /Expert palette/);
});

test('RAM ensemble words cross into 3005 at preset eight and remain inspection-only', () => {
    const image = { format: 'srecord', cafd: Ambient.RAM, headerCafd: Ambient.RAM,
        spans: [{ start: 0x300400, bytes: Buffer.alloc(252) }, { start: 0x300500, bytes: Buffer.alloc(252) },
            { start: 0x300700, bytes: Buffer.from('05000042241202A1', 'hex') }] };
    image.spans[1].bytes.writeUInt16BE(0x0710);
    const map = parse(Ambient.mapFor(image));
    assert.equal(map.fields.length, 11 * 6 * 3);
    assert.equal(map.fields[125].at, 0x3004FA);
    assert.equal(map.fields[126].at, 0x300500);
    assert.equal(Fields.value(image, map.fields[126]).number, 0x0710);
    assert.equal(map.fields[197].at, 0x30058E);
    assert.deepEqual(new Draft(image, map, new Map()).choices, []);
    assert.deepEqual(Ambient.featuresFor(image), []);
    assert.equal(Ambient.paletteMapFor(image), null);
    image.spans[1].bytes = image.spans[1].bytes.subarray(0, 251);
    assert.equal(Ambient.mapFor(image), null);
});

const { mockRead, submit, body } = require('./synthetic.cjs');

function speakers() {
    const r = mockRead('4224', { 0x300001: 0x16, 0x300002: 0x42, 0x300003: 0x32, 0x300315: 1, 0x300383: 7, 0x300590: 1 });
    for (const [i, group] of [2, 2, 1, 2, 2, 1, 1].entries()) {
        r.set(0x30031b + i * 4, 5 + i);
        r.set(0x30031c + i * 4, group);
        r.set(0x30031d + i * 4, 5 + i);
    }
    for (const [i, bits] of [0x70000024, 0x7000001b, 0x70000040].entries())
        r.blocks.get(0x3005).writeUInt32BE(bits, 0x97 + i * 4);
    r.blocks.get(0x3004).set(Buffer.from('017801d20190001001fe0032', 'hex'));
    return r;
}

test('a different body style suppresses G15 speaker role guesses while preserving all read-only words', () => {
    const ram = speakers(), bdc = body(), id = 'ALEV4_REDUCED_ON_DRIVE';
    assert.equal(resolveOptions([ram.read(), bdc.read()]).get(id).ready, true);
    for (const code of [0x54, 0x55]) {
        bdc.set(0x321000, code);
        const item = resolveOptions([ram.read(), bdc.read()]).get(id);
        assert.equal(item.ready, false);
        assert.equal(item.excluded, true);
        const table = Ambient.speakers(ram.image(), item.variant);
        assert.equal(table.known, false);
        assert.equal(table.presets.flatMap(p => p.layers).flatMap(l => l.words).length, 198);
        assert.ok(table.presets.every(p => p.layers.every(l => !l.role)));
    }
});

test('G15 speaker role hints require all seven nodes, exact routing, derivative and complete blocks', () => {
    const r = speakers(), table = Ambient.speakers(r.image());
    assert.equal(table.known, true);
    assert.equal(table.presets.length, 11);
    assert.equal(table.presets.flatMap(p => p.layers).length, 66);
    const layers = table.presets[0].layers;
    assert.equal(layers[0].role, 'Likely tweeters');
    assert.equal(layers[0].swatch, '#FFFFFF');
    assert.deepEqual(layers[1].words, ['0010', '01FE', '0032']);
    assert.equal(layers[1].rgb, '#10FE32');
    assert.equal(layers[2].role, 'Likely center logo');
    assert.equal(layers[3].role, 'No assigned nodes');
    r.set(0x300300, 0x82);
    const id = 'ALEV4_REDUCED_ON_DRIVE', items = resolveOptions([r.read()]);
    assert.equal(items.get(id).original, 'On');
    const draft = new OwnerDraft(items, [], () => {});
    draft.set(items.get(id), 'Off');
    assert.deepEqual(draft.projections(draft.edits)[0].changedBytes, [
        { address: '0x300300', before: 0x82, proposed: 0x83, mask: 1 }
    ]);
    for (let variant = 0; variant < 8; variant++) {
        r.set(0x300002, variant * 32 + 2);
        assert.equal(Ambient.speakers(r.image()).known, [2, 3].includes(variant));
    }
    r.set(0x300002, 0x42);
    const addresses = [0x300000, 0x300001, 0x300003, 0x300315, 0x300383, 0x300590];
    for (let i = 0; i < 26; i++) for (let off = 0; off < 3; off++) addresses.push(0x30031b + 4 * i + off);
    for (let i = 0; i < 11; i++) addresses.push(0x30059a + 4 * i);
    for (const at of addresses) {
        const old = r.blocks.get(at >>> 8)[at & 255];
        r.set(at, old ^ 1);
        const check = Ambient.speakers(r.image());
        assert.equal(check.known, false, at.toString(16));
        assert.equal(resolveOptions([r.read()]).get(id).ready, false, at.toString(16));
        assert(check.presets.every(p => p.layers.every(layer => !layer.role)));
        assert.deepEqual(check.presets[0].layers[1].words, layers[1].words);
        r.set(at, old);
    }
    r.set(0x30033a, 100);
    r.set(0x300382, 100);
    assert.equal(Ambient.speakers(r.image()).known, true);
    r.blocks.delete(0x3005);
    assert.equal(Ambient.speakers(r.image()), null);
});

test('an unrelated RGB change does not invalidate a pending zone and a missing target remains unresolved', () => {
    const raw = bdc(), id = 'AMBIENT_PROFILE_1_UPPER';
    const items = () => resolveOptions([{ image: raw, fresh: true }]);
    const draft = new OwnerDraft(items(), [], () => {});
    draft.set(draft.items.get(id), 'Green');
    const [edit] = draft.edits;
    const recolor = n => {
        const library = raw.spans[0].bytes;
        for (let i = n; i < n + 3; i++) library.writeUIntBE(0x161322, 35 + 5 * i, 3);
        return new OwnerDraft(items(), [edit], () => {});
    };
    const valid = recolor(15);
    assert.equal(valid.status(edit), 'pending');
    assert.deepEqual(valid.projections([edit])[0].changedBytes, [
        { address: '0x360D04', mask: 255, before: 1, proposed: 4 }]);
    const missing = recolor(12);
    assert.equal(missing.status(edit), 'unavailable');
    assert.deepEqual(missing.projections([edit]), []);
});

test('lighting preview edits one cabin zone and only inspects the separate speaker layers', async t => {
    const fs = require('node:fs'), { boot } = require('./test-ui.cjs');
    const dataDir = fs.mkdtempSync(path.resolve(__dirname, '../../out/coding-inspector-lighting-'));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const r = speakers(), b = mockRead('51DD');
    for (const { start, bytes } of bdc(true).spans) b.blocks.set(start >>> 8, bytes);
    await submit(dataDir, [r, b]);
    const { ui } = await boot(t, { dataDir });
    await ui.expect('Imported folder · Test');
    await ui.choose('Interior & Ambient Lighting');
    await ui.choose('Lighting preview');
    assert.equal(ui.findRow('Bronze').detail, 'Bronze / Bronze');
    assert.match(ui.info(), /Saved · /);
    await ui.choose('Bronze');
    assert.match(ui.info(), /Saved · /);
    await ui.choose('Layer 1 · Likely tweeters');
    assert.match(ui.info(), /read-only/);
    assert.equal(ui.findRow('Green').detail, '0x01D2');
    assert.match(ui.findRow('Saved speaker reading').detail, /AM|PM/);
    await ui.hardwareBack();
    await ui.choose('Upper cabin lights');
    assert.match(ui.info(), /Lower · Bronze/);
    await ui.choose('Orange · #931A01');
    assert.equal(ui.findRow('Upper cabin lights').detail, 'Bronze → Orange');
    assert.equal(ui.findRow('Lower cabin lights').detail, 'Bronze · #D76E14');
    assert.equal(ui.findRow('Layer 2 · Likely midrange speakers').detail, '#10FE32');
    await ui.hardwareBack();
    assert.equal(ui.findRow('Bronze · Edited').detail, 'Orange / Bronze');
    await ui.action('Review changes (1)');
    assert.deepEqual(ui.rows().map(r => r.title), ['Upper lights · Bronze', 'Discard changes']);
    assert.match(ui.info(), /Custom color combination/);
});

const blueRecord = '0300032003FE', greenRecord = '071007FE0732', whiteRecord = '017801D20190';

function speakerPalette() {
    const r = speakers();
    const set = (did, at, word) => r.blocks.get(did).set(Buffer.from(word, 'hex'), at);
    set(0x3004, 0, greenRecord + blueRecord + whiteRecord);
    set(0x3004, 18, '05D7056E0514'); // Bronze appears only on an unrouted layer.
    set(0x3004, 42, '05D7056E0414'); // Same visible channels with a different tag.
    set(0x3004, 192, whiteRecord);
    set(0x3005, 108, whiteRecord + '0678063C06FE' + whiteRecord);
    return r;
}

test('speaker proposals require the exact route, a full local record and target-specific assignments', () => {
    const r = speakerPalette(), image = r.image(), plan = SpeakerEditor.planFor(image, 'G15');
    assert.equal(plan.targets.length, 5);
    assert.deepEqual(plan.targets[0].options.map(c => c.name), ['Blue', 'Green', 'Lilac']);
    assert.deepEqual(plan.targets[2].options.map(c => c.name), ['White', 'Blue', 'Green', 'Lilac']);
    assert.deepEqual(plan.targets[3].options.map(c => c.name), ['White', 'Green', 'Lilac']);
    assert.ok(plan.presets[1].layers[1].reason && plan.presets[5].layers[2].reason && plan.presets[10].layers[2].reason);
    assert.equal(plan.sources.has('05D7056E0514'), false);
    for (const [at, value] of [[0x300400, '05D7056E0414'], [0x300400, '05D7056E0514'],
        [0x300400, '#0020FE'], [0x300400, 0x0020fe], [0x300400, greenRecord], [0x300400, whiteRecord],
        [0x300402, blueRecord], [0x300412, greenRecord], [0x30042a, blueRecord], [0x3004c0, greenRecord],
        [0x30056c, blueRecord], [0x300578, blueRecord], [0x300590, blueRecord]])
        assert.throws(() => plan.report([[at, value]]), /unavailable/);
    assert.throws(() => plan.validate([[0x300400, blueRecord], [0x300400, blueRecord]]), /Invalid/);
    assert.equal(SpeakerEditor.planFor(image, 'G16'), null);
    r.set(0x30059a, 0x23);
    assert.equal(SpeakerEditor.planFor(r.image()), null);
    assert.equal(SpeakerEditor.planFor(speakers().image()), null);
});

test('a speaker copy transfers all tags and channels from the original, even when swapping layers', () => {
    const image = speakerPalette().image(), plan = SpeakerEditor.planFor(image);
    const raw = image.spans.map(s => Buffer.from(s.bytes));
    const proposed = [[0x300406, greenRecord], [0x300400, blueRecord]];
    const report = plan.report(proposed);
    assert.equal(report.kind, 'speaker-color-draft');
    assert.equal(report.localOnly, true);
    assert.deepEqual(report.layers.map(l => l.copiedFrom.address), ['0x300406', '0x300400']);
    assert.equal(report.layers[0].proposedWords.join(''), blueRecord);
    assert.equal(report.layers[1].proposedWords.join(''), greenRecord);
    assert.equal(report.changes.length, 6);
    assert.equal(report.changedBytes.length, 12);
    assert.equal(report.fieldMap.sha256, plan.report([proposed[1]]).fieldMap.sha256);
    const all = Buffer.from(report.changedBytes.map(b => b.proposed));
    assert.equal(all.toString('hex').toUpperCase(), blueRecord + greenRecord);
    assert.deepEqual(report.changedBytes.map(b => Number(b.address)), Array.from({ length: 12 }, (_, i) => 0x300400 + i));
    assert.deepEqual(image.spans.map(s => s.bytes), raw);
    assert.deepEqual(new Draft(image, parse(Ambient.mapFor(image)), new Map()).choices, []);
});

test('speaker colors UI saves atomic records, reopens, exports and undoes the last change', t => {
    const { nav, data, view, select, action, open } = editor(t, [], speakerPalette().image(), SpeakerEditor.openSpeakerEditor);
    assert.equal(view().rows.length, 11);
    assert.deepEqual(view().rows[0].bands, ['#10FE32', '#0020FE', '#FFFFFF']);
    select('Bronze');
    select(0x300400);
    assert.equal(view().rows[nav.current().focus].id, greenRecord);
    nav.move(-1); nav.back();
    assert.equal(data.writes, 0);
    select(0x300400); select(blueRecord);
    assert.deepEqual(data.pairs, [[0x300400, blueRecord]]);
    assert.match(view().rows[0].value, /Green → Blue/);
    nav.back();
    assert.deepEqual(view().rows[0].bands, ['#0020FE', '#0020FE', '#FFFFFF']);
    const key = data.key;
    nav.back(); open();
    assert.equal(data.key, key);
    assert.equal(view().action.label, 'Review speakers (1)');
    action(); select('Field and byte details'); select('Projected bytes');
    assert.equal(view().rows.length, 6);
    nav.back(); nav.back();
    select('Export speaker draft');
    assert.equal(data.report.layers[0].route, '0x70000024');
    assert.equal(data.report.layers[0].copiedFrom.layer, 2);
    assert.equal(data.report.layers[0].proposedWords.join(''), blueRecord);
    select(0x300400); select(greenRecord);
    assert.deepEqual(data.pairs, []);
    assert.equal(view().title, 'Plan speaker colors');
    assert.equal(view().action, undefined);
});

test('speaker colors preserve a failed or damaged draft and require confirmation to discard it', t => {
    const open = pairs => editor(t, pairs, speakerPalette().image(), SpeakerEditor.openSpeakerEditor);
    const bad = open([[0x30042a, blueRecord]]);
    assert.equal(bad.nav.current().sheet.actions[0].label, 'Keep draft');
    bad.nav.press();
    assert.equal(bad.data.writes, 0);
    assert.equal(bad.view().title, 'File');
    const { nav, data, view, action, select } = open([[0x300400, blueRecord]]);
    data.fail = true;
    action(); select(0x300400); select(greenRecord);
    assert.deepEqual(data.pairs, [[0x300400, blueRecord]]);
    assert.equal(data.writes, 0);
    nav.back();
    data.fail = false;
    select('Discard speaker draft'); nav.press();
    assert.equal(data.writes, 0);
    select('Discard speaker draft'); nav.move(1); nav.press();
    assert.deepEqual(data.pairs, []);
    assert.equal(view().action, undefined);
});

test('review keeps the nearest layer selected after undoing the thirtieth edit with 24-row Expert pages', t => {
    const r = speakerPalette();
    for (let p = 0; p < 11; p++) {
        const group = r.blocks.get(p < 7 ? 0x3004 : 0x3005), at = (p % 7) * 36;
        group.set(Buffer.from(greenRecord + blueRecord + whiteRecord, 'hex'), at);
    }
    const image = r.image(), plan = SpeakerEditor.planFor(image);
    const edits = plan.targets.map(e => [e.at, e.options.find(c => c.value !== e.original).value]);
    assert.equal(edits.length, 30);
    const { nav, data, view, action, select } = editor(t, edits, image, SpeakerEditor.openSpeakerEditor);
    action();
    assert.equal(view().rows.length, 33);
    select(edits[29][0]); select(plan.targets[29].original);
    assert.equal(data.pairs.length, 29);
    assert.equal(view().rows[nav.current().focus].id, edits[28][0]);
    select('Export speaker draft');
    assert.equal(data.report.layers.length, 29);
    assert.equal(data.report.changedBytes.length, 29 * 6);
});

test('lamp comparisons separate data records from assignment changes and preserve added slots', () => {
    const a = bdc(), b = bdc(true);
    b.spans[0].bytes.writeUIntBE(0x123456, 35 + 5 * 3, 3);
    const result = Ambient.compareColors(a, b);
    assert.equal(result.kind, 'cabin');
    assert.equal(result.shared, 26);
    assert.equal(result.changes.length, 5);
    const [one, ...extra] = result.changes;
    assert.equal(one.address, '0x360A32');
    assert.equal(one.before.rgb, '#90E090');
    assert.equal(one.after.rgb, '#123456');
    assert.equal(one.before.swatch, '#FFFFFF');
    assert(one.before.references.length);
    assert(extra.every(d => !d.before && d.after));
    assert.equal(Ambient.compareColors(b, a).changes.filter(c => !c.after).length, 4);
    const profiles = bdc();
    profiles.spans[1].bytes[3] = 3;
    assert.equal(Ambient.compareColors(a, profiles).changes.length, 0);
    profiles.headerCafd = Ambient.RAM;
    assert.equal(Ambient.compareColors(a, profiles), null);
    assert.equal(Ambient.compareColors(a, speakers().image()), null);
});

test('speaker comparisons retain tag-only and unassigned changes, with no routing guess across variants', () => {
    const a = speakerPalette(), b = speakerPalette();
    b.set(0x300400, 0x06);
    b.set(0x300414, 0x09);
    const diff = Ambient.compareColors(a.image(), b.image());
    assert.equal(diff.shared, 66);
    assert.equal(diff.routingConfirmed, true);
    assert.deepEqual(diff.changes.map(d => d.routed), [true, false]);
    assert.equal(diff.changes[0].before.rgb, diff.changes[0].after.rgb);
    assert.notDeepEqual(diff.changes[0].before.words, diff.changes[0].after.words);
    const cross = Ambient.compareColors(a.image(), b.image(), 'G14', 'G15');
    assert.equal(cross.routingConfirmed, false);
    assert.ok(cross.changes.every(c => c.routed === undefined));
    b.blocks.delete(0x3005);
    assert.equal(Ambient.compareColors(a.image(), b.image()), null);
});

test('the saved comparison and individual RAM file both expose the same tagged layer changes', async t => {
    const fs = require('node:fs'), { boot } = require('./test-ui.cjs');
    const dataDir = fs.mkdtempSync(path.resolve(__dirname, '../../out/coding-inspector-lamp-pair-'));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    for (const name of ['Before', 'After']) {
        const r = speakerPalette(), b = mockRead('51DD');
        for (const { start, bytes } of bdc().spans) b.blocks.set(start >>> 8, bytes);
        if (name === 'After') {
            r.set(0x300400, 0x06);
            r.set(0x300412, 0x08);
            b.set(0x360a32, 0x32);
        }
        await submit(dataDir, [r, b], name);
    }
    const { ui } = await boot(t, { dataDir });
    await ui.switchTo(1);
    await ui.choose('Coding files');
    await ui.choose('Saved settings');
    await ui.choose('Compare saved settings');
    for (const name of ['Before', 'After'])
        await ui.choose(ui.rows().find(r => r.title.startsWith('Imported folder · ' + name)).title);
    await ui.expect('Setting changes');
    assert.equal(ui.findRow('Cabin lamp records').detail, '1 changed');
    await ui.choose('Cabin lamp records');
    await ui.choose('White slot · Contour strips');
    assert.equal(ui.findRow('Baseline').detail, '#90E090');
    assert.equal(ui.findRow('Comparison').detail, '#32E090');
    await ui.choose('Baseline zones');
    assert(ui.rows().length > 0);
    for (let i = 0; i < 3; i++) await ui.hardwareBack();
    const check = async () => {
        assert.equal(ui.findRow('Speaker color records').detail, '2 changed');
        await ui.choose('Speaker color records');
        assert.equal(ui.findRow('Bronze · Layer 1').detail, 'Tags changed');
        assert.match(ui.info(), /1 routed · 1 with no assigned/);
        await ui.choose('Bronze · Layer 1');
        assert.equal(ui.findRow('Baseline words').detail, '0710  07FE  0732');
        assert.equal(ui.findRow('Comparison words').detail, '0610  07FE  0732');
    };
    await check();
    await ui.switchTo(1);
    await ui.choose('Coding files');
    await ui.choose('RAM');
    await ui.choose('Compare Before and After');
    await ui.expect('Comparison');
    await check();
});

test('Expert traces both complete lighting tables through slot indexes to the individual stored bytes', async t => {
    const { boot } = require('./test-ui.cjs');
    await boot(t, { expert: true });
    const Fdl = require(path.join(root, 'fdl'));
    const { builtInMap } = require(path.join(root, 'definitions'));
    const image = Object.assign(bdc(true), { info: {} });
    const original = image.spans.map(s => Buffer.from(s.bytes));
    const map = builtInMap(image);
    const report = JSON.parse([...Fdl.report(image, map)].join(''));
    assert.deepEqual(report.fields.filter(f => f.status === 'unlisted').map(f => f.name),
        ['Cabin color index', 'Cabin lamp records', 'Cabin preset zones']);
    let page;
    const inspect = { nav: { push(fn) { page = fn(); } } };
    function find(label) {
        const result = Array.from({ length: page.count }, (_, i) => page.at(i)).find(r => r.label === label);
        assert(result, 'Missing ' + label + ' on ' + page.title);
        return result;
    }
    const open = label => find(label).select();
    const Functions = require(path.join(root, 'function-index'));
    Functions.directory(inspect.nav, inspect, image, map);
    let prefix = '';
    for (const c of '360AAA') {
        if (page.at(0).label !== 'All matches') break;
        prefix += c;
        open(prefix);
    }
    if (page.at(0).label === 'All matches') open('All matches');
    open('Cabin lamp records');
    open('Stored color slots');
    assert.equal(page.count, 12);
    function unlisted() {
        Fdl.open(inspect, image, map);
        open('Check assignments');
        open('Unlisted');
    }
    unlisted();
    open('Cabin preset zones');
    assert.equal(find('Selected value in definition').value, 'Unlisted');
    open('Stored preset zones');
    assert.equal(page.count, 22);
    assert.equal(find('Blue and white · Lower').value, 'Slot 10 · Yellow');
    open('Blue and white · Lower');
    assert.equal(find('Zone address').value, '0x360D0F');
    assert.equal(find('Lamp record 2').value, '#FEFE00');
    open('Lamp record 2');
    assert.equal(find('RGB address').value, '0x360AAA');
    assert.equal(find('Red').value, '254 · 0xFE');
    assert.equal(find('Blue').value, '0 · 0x00');
    unlisted();
    open('Cabin lamp records');
    open('Stored color slots');
    assert.equal(page.count, 12);
    assert.equal(find('Slot 2').value, 'Mixed RGB');
    open('Slot 2');
    assert.equal(find('Contour strips').value, '#931A01');
    assert.equal(find('Overhead accent').value, '#931A00');
    open('Linked zones');
    assert(find('Orange · Upper'));
    assert.deepEqual(image.spans.map(s => s.bytes), original);
    image.spans[1].bytes[3] = 255;
    unlisted();
    open('Cabin preset zones');
    open('Stored preset zones');
    assert.equal(find('Bronze · Lower').value, 'Unknown slot 255');
    assert.equal(find('Bronze · Lower').select, undefined);
});

test('a complete color table can match a listed assignment only after both zone edits are merged', async t => {
    const { boot } = require('./test-ui.cjs');
    await boot(t, { expert: true });
    const Fdl = require(path.join(root, 'fdl'));
    const image = bdc(true), old = Buffer.from(image.spans[1].bytes);
    const patch = [{ address: '0x360D0F', before: 10, proposed: 3, mask: 255 },
        { address: '0x360D10', before: 11, proposed: 0, mask: 255 }];
    const single = Fdl.projection(image, patch.slice(0, 1));
    assert.equal(Ambient.tableHint(single), 'Custom color combination');
    assert.equal(Ambient.tableHint(single, true), '');
    const both = Fdl.projection(image, patch);
    assert(both.complete);
    assert.deepEqual(both.locations, [{ address: '0x360D03', width: 22, mask: '0xFF', before: 'unlisted', proposed: 'listed' }]);
    assert.equal(Ambient.tableHint(both), 'Listed color combination');
    const incomplete = Fdl.projection(image, patch.concat({ address: '0x360D19', before: 0, proposed: 1, mask: 255 }));
    assert.equal(incomplete.complete, false);
    assert.deepEqual(image.spans[1].bytes, old);
    image.headerCafd = null;
    assert.equal(Fdl.projection(image, patch), undefined);
});

test('the lighting master is read-only, independent of the palette, and requires a complete 3073 block', async t => {
    const { boot } = require('./test-ui.cjs');
    const { mockRead } = require('./synthetic.cjs');
    await boot(t, { expert: true });
    const { setupRow } = require(path.join(root, 'lighting'));
    const { builtInMap } = require(path.join(root, 'definitions'));
    const Fdl = require(path.join(root, 'fdl'));
    const sample = mockRead('7083', { 0x307301: 5, 0x307332: 0x2a, 0x307336: 90 });
    const image = sample.image(), data = Ambient.master(image);
    assert.equal(data.mode, 5);
    assert.equal(data.door, 0);
    assert.equal(data.nonzero, 0);
    assert.equal(data.events.length, 8);
    assert.equal(Ambient.cabin(image), null);
    assert.equal(Ambient.master(bdc(true)), null);
    const report = JSON.parse([...Fdl.report(image, builtInMap(image))].join(''));
    const modeFields = report.fields.filter(f => Number(f.address) >= 0x307302 && Number(f.address) <= 0x307331);
    assert.equal(modeFields.length, 48);
    assert(modeFields.every(f => f.assignments === 1 && f.interpretation && /temporary/.test(f.interpretation.meaning)));
    let page;
    const inspect = { nav: { push(fn) { page = fn(); } } };
    const find = label => Array.from({ length: page.count }, (_, i) => page.at(i)).find(r => r.label === label);
    const open = label => find(label).select();
    const entry = setupRow(inspect, image);
    assert.equal(entry.value, 'Layered RGB');
    entry.select();
    assert.match(page.info, /51DD.*4224/);
    assert.equal(find('Drive mode lighting layer').value, 'None · 0x00');
    assert.equal(find('Drive mode indications').value, 'All channels zero');
    assert.equal(find('Door-opening color sweep').value, 'Off · 0x00');
    assert.equal(find('Lighting brightness control').value, 'iDrive slider · 0x5A');
    open('Drive mode indications');
    open('Comfort');
    assert.equal(find('Group 0 · Blue').help, '0x307313');
    open('Ambient · Red');
    assert(!find('Named function'));
    assert(!find('Plan this setting'));
    open('Interpretation');
    assert.match(page.info, /51DD/);
    sample.set(0x307301, 0xff);
    sample.set(0x307303, 42);
    sample.set(0x307332, 0x2b);
    sample.set(0x307333, 3);
    const custom = setupRow(inspect, image);
    assert.equal(custom.value, '0xFF');
    custom.select();
    assert.equal(find('Drive mode lighting layer').value, '0x03');
    assert.equal(find('Drive mode indications').value, '1 with data');
    assert.equal(find('Door-opening color sweep').value, 'On · 0x01');
    open('Drive mode indications');
    open('Base');
    assert.equal(find('Ambient · Green').value, '0x2A');
    open('Ambient · Green');
    assert.equal(find('Selected value in definition').value, 'Unlisted');
    const partial = sample.image();
    partial.spans = partial.spans.map(s => s.start === 0x307300 ? { ...s, bytes: s.bytes.slice(0, -1) } : s);
    assert.equal(setupRow(inspect, partial), null);
    const invalid = sample.image();
    invalid.spans.find(s => s.start === sample.profile.identityDid * 256).bytes[0] = 0;
    assert.equal(setupRow(inspect, invalid), null);
});


test('one save can match all routed speakers, preserve unrelated layers and restore the original mix', async t => {
    await require('./test-ui.cjs').boot(t, { expert: true });
    const image = speakerPalette().image();
    const plan = SpeakerEditor.planFor(image, 'G15');
    const p = plan.presets[0];
    assert.deepEqual(p.common.map(c => c.name), ['Blue', 'Green', 'Lilac']);
    assert.deepEqual(plan.presets[1].common, []);
    assert.throws(() => plan.matchLayers([], p, whiteRecord), /unavailable/);
    assert.throws(() => plan.matchLayers([], plan.presets[1], blueRecord), /unavailable/);
    const prior = [[0x30056c, greenRecord]];
    const { nav, data, view, select, action } = editor(t, prior, image, SpeakerEditor.openSpeakerEditor);
    select('Bronze');
    select('Match all three layers');
    assert.equal(view().rows[nav.current().focus].id, 'original');
    assert.deepEqual(view().rows.map(r => r.id), ['original', blueRecord, greenRecord, '0678063C06FE']);
    nav.move(1);
    nav.back();
    assert.equal(data.writes, 0);
    select('match');
    select(blueRecord);
    assert.equal(data.writes, 1);
    assert.deepEqual(data.pairs, prior.concat([[0x300400, blueRecord], [0x30040c, blueRecord]]));
    assert.deepEqual(view().rows[3].bands, ['#0020FE', '#0020FE', '#0020FE']);
    action();
    select('Export speaker draft');
    assert.equal(data.report.layers.length, 3);
    assert(data.report.assignmentChecks.locations.every(l => l.proposed === 'listed'));
    nav.back();
    select(0x300406);
    select(greenRecord);
    select('match');
    assert.equal(view().rows[nav.current().focus].id, 'mixed');
    select('mixed');
    assert.equal(data.writes, 2);
    data.fail = true;
    select('match');
    select('original');
    assert.equal(data.writes, 2);
    assert.equal(data.pairs.length, 4);
    data.fail = false;
    select('original');
    assert.equal(data.writes, 3);
    assert.deepEqual(data.pairs, prior);
    assert.deepEqual(view().rows[3].bands, ['#10FE32', '#0020FE', '#FFFFFF']);
    nav.back();
    select('Bronze and white');
    assert(!view().rows.some(r => r.id === 'match'));
});

test('a preset originally using one speaker color can restore all layers with the original radio choice', t => {
    const r = speakerPalette();
    r.blocks.get(0x3004).set(Buffer.from(greenRecord.repeat(3), 'hex'), 0);
    // Keep a separate eligible blue source after replacing preset one.
    r.blocks.get(0x3004).set(Buffer.from(blueRecord, 'hex'), 72);
    const { data, view, nav, select } = editor(t, [], r.image(), SpeakerEditor.openSpeakerEditor);
    select('Bronze'); select('match');
    assert.equal(view().rows[nav.current().focus].id, greenRecord);
    assert.equal(view().rows[nav.current().focus].value, 'Original');
    assert(!view().rows.some(r => r.id === 'original'));
    select(blueRecord);
    assert.equal(data.writes, 1);
    assert.equal(data.pairs.length, 3);
    select('match'); select(greenRecord);
    assert.deepEqual(data.pairs, []);
    assert.equal(view().action, undefined);
});

