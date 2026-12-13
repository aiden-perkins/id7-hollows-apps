'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { boot, root, waitFor } = require('./test-ui.cjs');
const { mockRead, submit } = require('./synthetic.cjs');
const { groups, resolveOptions, coverage, compareItems, describeChoice } = require(path.join(root, 'options'));
const { OwnerDraft } = require(path.join(root, 'owner-draft'));
const { builtInMap } = require(path.join(root, 'definitions'));
const { parseMap } = require(path.join(root, 'fields'));
const { readProfile } = require(path.join(root, 'setting-profile'));
const { read } = require(path.join(root, 'ncd'));
const lamp = 'AMBER_SIDE_MARKERS', beam = 'ANTI_DAZZLE';
const us = 'US reference', selective = 'F92 reference';
const draftFor = reads => new OwnerDraft(resolveOptions(reads), [], () => {});
const level = [200, 188, 178, 172, 166];

function headlight(addr, off, electrical) {
    const h = mockRead('43AF', { 0x300001: 0x2d, 0x300e6a: 0x38, 0x30100c: electrical ? 0 : 1,
        0x300f23: electrical ? 0 : 8, 0x300f24: electrical ? 0 : 0x1e,
        0x300f18: 0xa5, 0x300f1e: 0x44 }, addr);
    for (const [i, n] of level.entries()) {
        h.set(0x300f19 + i, off ? 0 : n);
        h.set(0x300e16 + 2 * i, 1);
        h.set(0x300e17 + 2 * i, 0x5e);
    }
    return h;
}

function reference(selected) {
    const b = mockRead('1DF8', { 0x353000: 3, 0x3530e3: 3, 0x3530f5: selected ? 3 : 2,
        0x35302e: selected ? 0 : 20, 0x3531be: selected ? 0xdf : 0xda, 0x3532ba: selected ? 0x1f : 15,
        0x3532c0: selected ? 35 : 60, 0x3532c1: selected ? 40 : 70,
        0x3532d6: selected ? 0xcf : 0xc9, 0x3532d9: selected ? 60 : 55 });
    if (selected) b.set(0x353241, 0x33);
    else for (const i of [14, 15, 19, 20]) {
        b.set(0x35323e + i, 0xeb);
        b.set(0x35325d + i, 0x15);
    }
    const c = mockRead('40F9', { 0x310005: selected ? 1 : 3, 0x310201: 1, 0x310204: +!selected, 0x310206: +!!selected,
        0x310207: +!selected, 0x31020e: selected ? 3 : 10, 0x31020f: selected ? 2 : 5 });
    return [b, c];
}

function overlay(reads, draft) {
    const projections = draft.projections(draft.edits);
    return reads.map(r => {
        const p = projections.find(p => p.baseline === r.image.info);
        if (!p) return r;
        const spans = r.image.spans.map(s => ({ start: s.start, bytes: Buffer.from(s.bytes) }));
        for (const b of p.changedBytes) {
            const a = Number(b.address), span = spans.find(s => a >= s.start && a < s.start + s.bytes.length);
            assert.equal(span.bytes[a - span.start], b.before);
            assert.equal((b.proposed ^ b.before) & ~b.mask, 0);
            span.bytes[a - span.start] = b.proposed;
        }
        return { ...r, image: { ...r.image, spans } };
    });
}

test('a bare FLM2 file covers just five brightness classes, with no implied physical side', () => {
    const h = headlight(), file = { image: h.image() }, draft = draftFor([file]), f = draft.items.get(lamp);
    assert.equal(f.original, 'US levels');
    assert.equal(f.comparison.scope, 'One file · side unknown');
    assert.equal(f.comparison.total, 5);
    assert.equal(f.comparison.matches, 0);
    assert.deepEqual(f.comparison.supply.map(s => [s.group, s.count, s.lower, s.upper, s.matches]),
        [['Headlamp file', 1, 8, 30, true]]);
    draft.set(f, 'Off');
    const plan = draft.report({ title: 'Example' });
    assert.equal(plan.changes.length, 1);
    assert(plan.localOnly && plan.changes[0].comparison.scope.includes('unknown'));
    assert.equal(plan.projections.length, 1);
    const p = plan.projections[0];
    assert(p.fields.every(b => b.module === 'FLM2' && b.ecu == null));
    assert.deepEqual(p.changedBytes.map(b => [Number(b.address), b.before, b.proposed]),
        level.map((n, i) => [0x300f19 + i, n, 0]));
    const copies = overlay([file], draft);
    assert.equal(resolveOptions(copies).get(lamp).original, 'Off');
    const restored = draftFor(copies);
    restored.set(restored.items.get(lamp), 'US levels');
    assert.deepEqual(overlay(copies, restored)[0].image.spans, file.image.spans);
    assert.deepEqual(read(file.image, 0x300f19, 5), level);
});

test('addressed lamps need two unique, confirmed channels and keep their individual readings', () => {
    const l = headlight(0x43), r = headlight(0x44, true);
    const left = l.read(true), right = r.read(true);
    const single = resolveOptions([left]), partial = single.get(lamp);
    assert(!partial.ready);
    assert.match(partial.reason, /Right headlamp/);
    assert.equal(partial.comparison.present, 5);
    assert(groups(single).some(g => g.features.includes(partial)));
    for (const reads of [[left, left, right], [left, right, { image: l.image() }], [left, { ...right, addr: 0x45 }]])
        assert.equal(resolveOptions(reads).get(lamp).ready, false);
    const draft = draftFor([right, left]), f = draft.items.get(lamp);
    assert(f.ready && f.mixed && !f.known);
    assert.equal(f.comparison.matches, 5);
    assert.equal(f.comparison.total, 10);
    assert.deepEqual(f.comparison.supply.map(s => [s.group, s.ecu]), [['Left headlamp', 0x43], ['Right headlamp', 0x44]]);
    draft.set(f, 'Off');
    assert.deepEqual(draft.projections(draft.edits).map(p => [p.fields[0].ecu, p.fields.length, p.changedBytes.length]),
        [[0x43, 5, 5], [0x44, 5, 0]]);
    const complete = overlay([left, right], draft);
    complete[1].observation = 2;
    const later = new OwnerDraft(resolveOptions(complete), draft.edits, () => {});
    assert.equal(later.status(later.edits[0]), 'unconfirmed');
    complete[0].observation = 2;
    const fresh = new OwnerDraft(resolveOptions(complete), draft.edits, () => {});
    fresh.reconcile();
    assert.equal(fresh.edits.length, 0);
});

test('a marker file with no configured LEDs remains inspectable without inventing an On option', () => {
    const f = resolveOptions([{ image: headlight(null, true, true).image() }]).get(lamp);
    assert.equal(f.comparison.matches, 5);
    assert.equal(f.original, 'Off');
    assert.deepEqual(f.comparison.supply.map(s => [s.count, s.lower, s.upper, s.matches]), [[0, 0, 0, false]]);
    assert.equal(f.ready, false);
    assert.equal(f.choices.includes('US levels'), false);
    assert.match(f.reason, /LED count/);
    for (const [at, other] of [[0x300001, 0x20], [0x300e6a, 0x30], [0x300f1d, 0xc8], [0x300e17, 0x5a]]) {
        const h = headlight();
        h.set(at, other);
        const result = resolveOptions([{ image: h.image() }]).get(lamp);
        assert(!result.ready && result.reason);
    }
    const h = headlight().image();
    h.spans.find(s => s.start === 0x300f00).bytes = Buffer.alloc(30);
    assert(!resolveOptions([{ image: h }]).get(lamp).ready);
    const truncated = headlight(null, true).image();
    const block = truncated.spans.find(s => s.start === 0x301000);
    block.bytes = block.bytes.slice(0, -1);
    const incomplete = resolveOptions([{ image: truncated }]).get(lamp);
    assert.deepEqual(incomplete.comparison.supply, []);
    assert(!incomplete.ready);
});

test('F92 comparison counts 14 body and six camera positions, preserving both complete aiming tables', async t => {
    await boot(t, { expert: true });
    for (const selected of [false, true]) {
        const reads = reference(selected).map(h => h.read());
        const draft = draftFor(reads), f = draft.items.get(beam);
        const c = f.comparison;
        assert.equal(c.rows.filter(v => v.group === 'Front camera').length, 6);
        assert.equal(c.matches, selected ? 20 : 2);
        assert.equal(c.present, 20);
        assert.equal(c.rows.filter(r => r.basis.startsWith('Inferred')).length, 13);
        assert.equal(f.original, selected ? selective : us);
        const other = selected ? us : selective;
        assert.equal(describeChoice(f, other).basis, 'conditional');
        draft.set(f, other);
        const report = draft.report({ title: 'Example' });
        assert.equal(report.changes[0].comparison.target, other);
        const [b, c2] = report.projections;
        assert.equal(b.fields.length, 14);
        assert.equal(c2.fields.length, 6);
        assert.equal(b.changedBytes.length, 17);
        assert.equal(c2.changedBytes.length, 6);
        assert.deepEqual(b.fields.filter(p => p.width === 31).map(p => [p.before.length, p.proposed.length]),
            [[62, 62], [62, 62]]);
        for (const p of [b, c2]) {
            assert(p.assignmentChecks.complete);
            assert(p.assignmentChecks.locations.every(l => l.proposed === 'listed' && l.before === 'listed'));
        }
        assert.equal(b.assignmentChecks.locations.length, 12);
        assert.equal(b.assignmentChecks.locations.filter(l => l.width === 31).length, 2);
        assert.equal(c2.assignmentChecks.locations.length, 6);
        const edited = overlay(reads, draft);
        assert.deepEqual(edited.map(r => r.image.spans), reference(!selected).map(h => h.image().spans));
        const after = resolveOptions(edited);
        assert.equal(after.get(beam).original, other);
        assert.equal(readProfile(after.get(beam), other).matches, 20);
        const diff = compareItems(draft.items, after).changes.find(s => s.id === beam);
        assert.equal(diff.locations.length, 20);
        assert.equal(diff.locations.filter(l => l.before !== l.after).length, 18);
        assert.equal(coverage(after).rows.find(r => r.id === beam).comparison.present, 20);
        assert.equal(resolveOptions(reads).get(beam).original, f.original);
    }
});

test('a missing controller, unsupported camera region, unknown table or unmet prerequisites cannot enable a profile', () => {
    const [b, c] = reference(false);
    const other = reference(true)[1];
    for (const cameras of [[c, other], [other, c]]) {
        const x = resolveOptions([b.read(), ...cameras.map(o => o.read())]).get(beam);
        assert.match(x.reason, /More than one matching field/);
        assert.deepEqual([x.comparison.present, x.comparison.matches], [14, 2]);
        assert(!x.ready);
    }
    for (const which of [[b.read()], [c.read()], [b.read(), c.read(), c.read()], []]) {
        const f = resolveOptions(which).get(beam);
        assert(!f.ready && f.reason);
        if (which.length === 1) assert.equal(f.comparison.present, which[0].addr === b.unit.addr ? 14 : 6);
    }
    for (const [i, at, value] of [[0, 0x353000, 0], [0, 0x3532d6, 0xc8], [1, 0x310201, 3], [1, 0x310005, 4],
        [0, 0x35325c, 1], [0, 0x35327b, 1], [0, 0x35302c, 1]]) {
        const files = reference(true);
        files[i].set(at, value);
        const f = resolveOptions(files.map(h => h.read())).get(beam);
        assert(!f.ready && f.reason);
    }
    const swapped = { ...c.image(), headerCafd: b.cafd };
    assert(!resolveOptions([b.read(), { image: swapped }]).get(beam).ready);
    assert.throws(() => parseMap(JSON.stringify({ schema: 1, cafd: b.cafd, fields: [
        { address: 0x35323e, width: 31, table: true, name: 'LUT', values: {} }] })), /width/);
    const fake = parseMap(JSON.stringify({ schema: 1, cafd: b.cafd, fields: [
        { address: 0x3532d6, name: 'fake', mask: 1, owner: { module: 'BDC_BODY3', id: 'C_HBA_ENA' },
            values: { 0: 'Off', 1: 'On' } }] }));
    const broken = b.image();
    broken.spans = broken.spans.filter(s => s.start !== 0x353200);
    assert(!resolveOptions([{ image: broken, supplied: fake }, c.read()]).get(beam).ready);
    const normal = builtInMap(b.image());
    assert(!normal.fields.some(f => f.table), 'Whole calibration choices stay inside checked profiles');
});

test('an imported option cannot remove a prerequisite for an unchanged part of the requested lighting profile', () => {
    const b = reference(true)[0], c = reference(false)[1], id = 'PIA_DEFAULT_WL';
    const supplied = parseMap(JSON.stringify({ schema: 1, cafd: b.cafd, fields: [
        { owner: { module: 'BDC_BODY3', id }, name: 'Additional setting', address: 0x3530e3, mask: 1,
            values: { 0: 'Off', 1: 'On' } }] }));
    for (const [first, second] of [[[beam, selective], [id, 'Off']], [[id, 'Off'], [beam, selective]]]) {
        const d = draftFor([{ ...b.read(), supplied }, c.read()]);
        d.set(d.items.get(first[0]), first[1]);
        assert.throws(() => d.set(d.items.get(second[0]), second[1]), /Adaptive bend lighting required/);
        assert.deepEqual(d.edits.map(e => e.id), [first[0]]);
    }
});

test('individual cornering and beam settings cannot silently override parts of a combined proposal', () => {
    const reads = reference(false).map(h => h.read());
    const id = 'C_CLC_EXT_ENA', speed = 'C_HBA_GFHBA_ENA_V_HI';
    for (const [first, choice, next] of [[beam, selective, id], [id, 'On', beam], [speed, '49 km/h', beam]]) {
        const d = draftFor(reads);
        d.set(d.items.get(first), choice);
        const overlap = d.items.get(next);
        assert(d.blocked(overlap));
        assert.throws(() => d.set(overlap, next === beam ? selective : 'On'));
        assert.equal(d.edits.length, 1);
        const reverse = d.items.get('C_CLC_REV_ENA');
        d.set(reverse, 'Off');
        const result = resolveOptions(overlay(reads, d));
        assert.equal(result.get(reverse.id).original, 'Off');
        assert.equal(result.get(first).original, choice);
    }
    const memory = mockRead('7083', { 0x307504: 0xeb });
    const d = draftFor([memory.read()]);
    d.set(d.items.get('FLA_LAST_FUNCTION_ENA'), 'Off');
    assert.equal(d.projections(d.edits)[0].changedBytes[0].proposed, 0xcb);
    memory.set(0x307504, 0xe3);
    assert(!resolveOptions([memory.read()]).get('FLA_LAST_FUNCTION_ENA').ready);
});

async function saved(t, files) {
    const dataDir = fs.mkdtempSync(path.resolve(__dirname, '../../out/coding-inspector-lights-'));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    await submit(dataDir, files);
    const { ui } = await boot(t, { dataDir });
    await ui.expect(files.length === 1 ? 'Imported file' : 'Imported folder · Test');
    return ui;
}

test('Find a setting works before a read and explains why the traffic view is absent', async t => {
    const { ui } = await boot(t);
    await waitFor(() => ui.info().includes("Couldn't connect"), () => ui.info());
    await ui.action('Find a setting');
    for (const name of ['Amber front side markers', 'Anti-dazzle high beams', 'Offer SPORT PLUS', 'Assisted Driving View'])
        assert(ui.findRow(name));
    await ui.choose('Amber front side markers');
    assert.equal(ui.findRow('Reading').detail, 'Read needed');
    assert(!ui.rows().some(r => r.title === 'Choose brightness'));
    await ui.hardwareBack();
    await ui.choose('Assisted Driving View');
    assert(ui.findRow('Instrument cluster'));
    assert.match(ui.info(), /Active Cruise Control/);
});

test('the Exterior Lighting screens expose complete comparisons, local-only choices and undo', async t => {
    const ui = await saved(t, [headlight(), ...reference(false)]);
    const titles = ['Amber front side markers', 'Anti-dazzle high beams'];
    await ui.choose('Exterior Lighting');
    assert.deepEqual(ui.rows().slice(0, 2).map(r => r.title), titles);
    await ui.choose(titles[0]);
    assert.match(ui.info(), /side unknown/);
    await ui.choose('Choose brightness');
    await ui.choose('Off');
    await ui.hardwareBack();
    await ui.choose(titles[1]);
    await ui.choose('Compare with Selective beams · F92 reference');
    assert.match(ui.findRow('Body controller').detail, /2 of 14/);
    assert.match(ui.findRow('Front camera').detail, /0 of 6/);
    await ui.choose('Front camera');
    assert.match(ui.findRow('Camera region').detail, /USA.*Europe/);
    await ui.choose('Road reflector profile');
    assert.equal(ui.state(), 'C_FLA_COUNTRY_WITH_MULTIPLE_REFLECTORS');
    assert.equal(ui.findRow('F92 reference').detail, '0x01 · Excluded G015');
    assert.equal(ui.findRow('Exact location').detail, '0x310206');
    await ui.switchTo(0);
    assert.equal(ui.state(), 'Front camera');
    await ui.hardwareBack();
    await ui.hardwareBack();
    await ui.choose('Choose a profile');
    await ui.choose('Selective beams · F92 reference');
    await ui.action('Review changes (2)');
    await ui.choose(titles[1]);
    await ui.choose('Standard beams · US reference');
    assert(!ui.rows().some(r => r.title === titles[1]));
    await ui.choose(titles[0]);
    await ui.choose('US levels');
    assert.equal(ui.state(), titles[1]);
});

test('incomplete beam data and zeroed lamps keep a useful explanation in Customize', async t => {
    const ui = await saved(t, [headlight(undefined, true, true), reference(false)[0]]);
    await ui.choose('Exterior Lighting');
    await ui.choose('Amber front side markers');
    assert.match(ui.info(), /LED count/);
    assert.equal(ui.findRow('LED count and limits').detail, '0 LEDs · 00 / 00');
    assert(!ui.rows().some(r => r.title === 'Choose brightness'));
    await ui.hardwareBack();
    await ui.choose('Anti-dazzle high beams');
    assert.match(ui.info(), /Front camera/);
    assert(!ui.rows().some(r => r.title === 'Choose a profile'));
});
