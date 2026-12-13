'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { root, boot, waitFor } = require('./test-ui.cjs');
const { mockRead, body, hu, submit } = require('./synthetic.cjs');

function lamp(addr, value) {
    const image = mockRead('43AF', { 0x300f19: value }).image();
    if (addr != null) image.info.capture = { addr };
    return { image, addr };
}
const ready = () => true;
const sources = { baseline: { title: 'Test', missing: [] }, comparison: { title: 'Later', missing: [] } };

test('saved FDL pairs track physical addresses independently of file order and omit ambiguous counterparts', async t => {
    await boot(t, { expert: true });
    const Saved = require(path.join(root, 'saved-fdl'));
    const left = lamp(0x43, 1), right = lamp(0x44, 2), changed = lamp(0x44, 3);
    const result = await Saved.collect([left, right], [changed, left], ready);
    assert.equal(result.runs.length, 2);
    assert.equal(result.changed, 1);
    assert.equal(result.shared, 2448);
    assert.equal(result.skipped.length, 0);
    const first = result.runs[0];
    assert.equal(first.name, 'FLM2 · 43AF · 0x44');
    assert.match(first.meta.unitScope.note, /Both files were read at address 0x44/);
    const json = JSON.parse([...Saved.report(result, sources)].join(''));
    assert.equal(json.pairs[0].locations[0].before, '02');
    assert.equal(json.pairs[0].locations[0].after, '03');
    assert.equal(json.pairs[0].locations[0].interpretation.function, 'LM03_DUTY_CYCLE_BINNING_CLASS0');
    assert.deepEqual(json.pairs[1].locations, []);
    const copy = lamp(undefined, 5);
    for (const [a, b] of [[[left], [right]], [[copy], [left, right]], [[left, right], [copy]]]) {
        const omitted = await Saved.collect(a, b, ready);
        assert.equal(omitted.runs.length, 0);
        assert.equal(omitted.skipped.length, a.length + b.length);
        assert(omitted.skipped.every(s => /address|unclear/.test(s.reason)));
        assert.deepEqual(JSON.parse([...Saved.report(omitted, sources)].join('')).pairs, []);
    }
    const single = await Saved.collect([copy], [changed], ready);
    assert.equal(single.changed, 1);
    assert.match(single.runs[0].meta.unitScope.note, /do not confirm/);
    let iterations = 0;
    assert.equal(await Saved.collect([left, right], [changed, left], () => ++iterations < 2), undefined);
});

test('partial file sets compare complete matching groups and retain the reason for omissions', async t => {
    await boot(t, { expert: true });
    const Saved = require(path.join(root, 'saved-fdl'));
    const a = hu().image(), b = hu().image(), c = body().image();
    const original = b.spans.length;
    b.spans = b.spans.filter(s => s.start !== 0x300200);
    assert.equal(b.spans.length, original - 1);
    const result = await Saved.collect([{ image: a }, { image: c }], [{ image: b }], ready);
    assert.equal(result.changed, 0);
    assert(result.shared > 0 && result.shared < 1595);
    assert.deepEqual(result.runs[0].meta.overlap.beforeOnly, ['3002']);
    assert.deepEqual(result.skipped.map(s => [s.cafd, s.side, s.reason]), [[c.cafd, 'Baseline', 'No matching revision']]);
    b.headerCafd = c.cafd;
    const none = await Saved.collect([{ image: a }], [{ image: b }], ready);
    assert.equal(none.runs.length, 0);
    assert(none.skipped.every(s => s.reason === 'No shared FDL layout'));
});

test('Expert can trace and export a whole-source FDL change without exporting garage keys or snapshots', async t => {
    const dataDir = fs.mkdtempSync(path.resolve(__dirname, '../../out/coding-inspector-saved-fdl-'));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const a = await submit(dataDir, [hu(), body(80), mockRead('2066')], 'First');
    const hu2 = hu();
    hu2.set(0x300200, 2);
    const b = await submit(dataDir, [hu2, body(60)], 'Second');
    const { ui } = await boot(t, { expert: true, dataDir });
    for (const label of ['Coding files', 'Saved settings', 'Compare saved settings']) await ui.choose(label);
    for (const key of [a.key, b.key]) {
        const nav = ui.display.sheet;
        await ui.choose(nav.view(nav.current()).rows.find(r => r.id === key).label);
    }
    await ui.expect('Setting changes');
    await ui.choose('Compare FDL fields');
    await ui.expect('FDL comparison');
    assert.match(ui.info(), /2 changes across 3311 shared fields · 2 file pairs/);
    await ui.choose('HU_MGU · 3E52');
    await ui.choose('Changed FDL locations');
    await ui.choose('VOLUME_POPUP_DISPLAY');
    assert.equal(ui.findRow('Baseline').detail, 'On (0x01)');
    assert.equal(ui.findRow('Comparison').detail, 'Off (0x00)');
    await ui.choose('Listed codes');
    assert.equal(ui.findRow('0x00 · Comparison · Off').detail, 'Byte 0x02 · Excluded G015');
    assert.equal(ui.findRow('0x01 · Baseline · On').detail, 'Byte 0x82');
    for (let i = 0; i < 3; i++) await ui.hardwareBack();
    await ui.choose('Compare complete files');
    await ui.expect('Comparison');
    assert.equal(ui.findRow('Changed FDL locations').detail, '1');
    await ui.hardwareBack();
    await ui.hardwareBack();
    await ui.choose('Files left out');
    assert.equal(ui.findRow('Baseline · LMV2 · 2066').detail, 'No matching revision');
    await ui.hardwareBack();
    await ui.choose('Export FDL comparison');
    await waitFor(() => /Saved in/.test(ui.info()), () => ui.info());
    const dir = path.join(dataDir, 'reports');
    const text = fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8');
    const json = JSON.parse(text);
    assert.equal(json.kind, 'saved-fdl-comparison');
    assert.equal(json.changed, 2);
    assert.equal(json.pairs.length, 2);
    assert.equal(json.skipped.length, 1);
    assert.equal(json.pairs.find(p => p.module === 'HU_MGU').locations[0].afterLabel, 'Off');
    assert.equal(json.pairs.find(p => p.module === 'HU_MGU').locations[0].afterExcludedG015, true);
    for (const key of [a.key, b.key, '"spans"', '"edits"', '"checks"']) assert(!text.includes(key));
});
