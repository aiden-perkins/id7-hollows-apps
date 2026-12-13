'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot, tick, root, waitFor } = require('./test-ui.cjs');
const { body, hu, submit, mockRead } = require('./synthetic.cjs');
const { Library } = require(path.join(root, 'library'));
const { Garage } = require(path.join(root, 'garage'));
const { OwnerDraft } = require(path.join(root, 'owner-draft'));
const { resolveOptions, coverage, groups, categories } = require(path.join(root, 'options'));

const doors = 'Doors, Windows & Mirrors';
const amount = 'Reverse mirror tilt amount';
const tilt = 'Tilt passenger mirror in reverse';
const fold = 'Fold mirrors when locking';
const idrive = 'iDrive & Infotainment';
const popup = 'Show volume pop-up';
const header = n => 'Review changes (' + n + ')';
const has = (ui, text) => ui.paint().labels.some(l => l.s === text);
const chosen = ui => ui.display.sheet.current();
const focused = ui => {
    const nav = ui.display.sheet;
    return nav.view(nav.current()).rows[nav.current().focus].label;
};

async function saved(t, images = [body(), hu()]) {
    const dataDir = fs.mkdtempSync(path.resolve(__dirname, '../../out/coding-inspector-customize-'));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    await submit(dataDir, images);
    const app = await boot(t, { dataDir });
    await app.ui.expect(images.length === 1 ? 'Imported file' : 'Imported folder · Test');
    return app;
}

test('Customize is first, offline recovery is singular, and the Expert guide accounts for 105 IDs offline', async t => {
    const { ui, data } = await boot(t);
    await waitFor(() => ui.info().includes("Couldn't connect"), () => ui.info());
    assert.equal(ui.display.sheet.activeTab, 0);
    assert.deepEqual(ui.rows().map(r => r.title), ['Retry connection']);
    await ui.choose('Retry connection');
    await waitFor(() => ui.info().includes("Couldn't connect"), () => ui.info());
    await ui.switchTo(1);
    assert.deepEqual(ui.rows().map(r => r.title), ['Control units', 'Vehicle reports', 'Coding files']);
    await ui.choose('Coding files');
    await ui.choose('Option guide');
    assert.match(ui.info(), /105 published entries/);
    await ui.choose('Export coverage and references');
    await waitFor(() => ui.info().includes('Saved in'), () => ui.info());
    const reports = path.join(data, 'reports');
    const report = JSON.parse(fs.readFileSync(path.join(reports, fs.readdirSync(reports)[0])));
    assert.equal(report.sources, 105);
    assert.equal(report.mapped, 0);
    await ui.choose(doors);
    await ui.choose(amount);
    assert.match(ui.info(), /driver's side/);
    await ui.switchTo(0);
    assert.equal(ui.state(), 'Vehicle settings');
    await ui.switchTo(1);
    assert.equal(ui.state(), amount);
    await ui.switchTo(1);
    assert.equal(ui.state(), 'Expert');
});

test('every built-in setting has one category entry and an explanation before the first read', async t => {
    const { ui } = await boot(t);
    await waitFor(() => ui.info().includes("Couldn't connect"), () => ui.info());
    await ui.action('Find a setting');
    const nav = ui.display.sheet, view = () => nav.view(nav.current());
    const remaining = resolveOptions([]);
    assert(remaining.size >= 240);
    for (const [id, title] of categories) {
        await ui.choose(title);
        assert.equal(view().title, title);
        for (const entry of view().rows) {
            const item = remaining.get(entry.id);
            assert(item, 'Unknown or duplicate setting ' + entry.label);
            assert.equal(item.category, id);
            assert.equal(entry.label, item.title);
            entry.select();
            const details = view();
            assert.equal(details.title, item.title);
            assert(details.info.includes(item.effect));
            assert(details.rows.some(r => r.label === 'Inspect in Expert' && r.select));
            assert(!details.rows.some(r => r.id === 'choice' || r.kind === 'toggle'));
            nav.back();
            remaining.delete(item.id);
        }
        await ui.hardwareBack();
    }
    assert.deepEqual(Array.from(remaining.keys()), []);
});

test('the Customize search finds owner terms, equipment codes and BMW functions without a vehicle', async t => {
    const { ui } = await boot(t);
    await waitFor(() => ui.info().includes("Couldn't connect"), () => ui.info());
    await ui.action('Find a setting');
    const nav = ui.display.sheet, directory = nav.current();
    const rows = () => nav.view(nav.current()).rows;
    for (const [label, queries] of [
        ['Amber front side markers', ['AMBER', 'SIDEMARKER', 'LM03']],
        ['Anti-dazzle high beams', ['ANTIDAZZLE', 'GFHB', '5AP']],
        ['COMFORT PLUS with ECO PRO options', ['COMFORT']],
        ['Assisted Driving View', ['ASSISTED', 'UMGEBUNG']]
    ]) for (const word of queries) {
        await ui.choose('Search by name');
        for (let i = 1; i <= word.length && rows()[0].label === 'All matches'; i++)
            await ui.choose(word.slice(0, i));
        if (rows()[0].label === 'All matches') await ui.choose('All matches');
        await ui.choose(label);
        assert.equal(ui.state(), label, word);
        while (nav.current() !== directory && nav.stack.length > 1) await ui.hardwareBack();
        assert.equal(nav.current(), directory);
    }
});

test('Review and Find a setting stay reachable together while a draft is pending', async t => {
    const { ui } = await saved(t);
    await ui.choose(doors);
    await ui.choose(fold);
    await ui.hardwareBack();
    assert(has(ui, header(1)));
    await ui.choose('Find a setting');
    await ui.choose('Driving Assistance');
    await ui.choose('Assisted Driving View');
    assert.match(ui.info(), /Active Cruise Control/);
    await ui.action(header(1));
    assert.equal(ui.findRow(fold).detail, 'On → Off');
    await ui.hardwareBack();
    assert.equal(ui.state(), 'Assisted Driving View');
});

test('touch keeps the original, picker selection, scroll and cross-category review order on disk', async t => {
    const app = await saved(t), { ui, data } = app;
    assert.equal(ui.findRow(doors).detail, '(BDC_BODY3, HU_MGU)');
    await ui.choose(doors);
    const old = ui.findRow(amount).hit;
    await ui.choose(amount);
    assert.equal(ui.state(), amount);
    assert.equal(focused(ui), '80%');
    assert.equal(ui.findRow('80%').checked, true);
    assert.equal(ui.findRow('80%').detail, 'Original');
    assert.match(ui.info(), /mirror selector/);
    assert.equal(ui.findRow('50%').detail, 'Custom');
    assert.equal(ui.findRow('60%').detail, '');
    old.act();
    assert.equal(ui.state(), amount);
    await ui.choose('60%');
    assert.equal(ui.state(), doors);
    assert.equal(focused(ui), amount);
    assert.equal(ui.findRow(amount).detail, '80% → 60%');
    assert.ok(has(ui, header(1)));
    assert.match(ui.info(), /Draft saved on this device/);
    await ui.choose(amount);
    assert.equal(focused(ui), '60%');
    const picker = ui.display.sheet;
    picker.move(1);
    assert.equal(focused(ui), '63%');
    assert.equal(ui.findRow('60%').checked, true);
    await ui.switchTo(1);
    assert.equal(ui.state(), 'Expert');
    await ui.choose('Coding files');
    await ui.switchTo(0);
    assert.equal(ui.state(), doors);
    assert.equal(focused(ui), amount);
    await ui.choose(fold);
    assert.equal(ui.findRow(fold).detail, 'Was on');
    await ui.hardwareBack();
    assert.equal(focused(ui), doors);
    await ui.choose(idrive);
    await ui.choose(popup);
    assert.ok(has(ui, header(3)));
    await ui.action(header(3));
    assert.deepEqual(ui.rows().map(r => r.title), [amount, fold, popup, 'Discard changes']);
    await ui.choose(amount); await ui.choose('50%');
    await ui.choose(amount); await ui.choose('59%');
    assert.equal(ui.findRow(amount).detail, '80% → 59%');
    await ui.choose(fold);
    assert.equal(ui.findRow('On').detail, 'Original');
    assert.equal(ui.findRow('Off').checked, true);
    await ui.choose('On');
    assert.equal(focused(ui), popup);
    await ui.hardwareBack();
    assert.equal(ui.state(), idrive);
    assert.ok(has(ui, header(2)));
    await ui.switchTo(1);
    assert.equal(ui.state(), 'Coding files');
    await ui.choose('Saved settings');
    await ui.choose('Export current draft');
    await waitFor(() => ui.info().includes('Saved in'), () => ui.info());
    const reports = path.join(data, 'reports');
    const savedJSON = JSON.parse(fs.readFileSync(path.join(reports, fs.readdirSync(reports)[0])));
    assert.equal(savedJSON.localOnly, true);
    assert.deepEqual(savedJSON.changes.map(c => [c.title, c.proposed]), [[amount, '59%'], [popup, 'Off']]);
    assert.equal(savedJSON.changes[1].evidence.basis, 'conditional');
    assert.equal(savedJSON.projections[1].fields[0].source, 'conditional');
    assert.equal(savedJSON.projections.length, 2);
    assert.deepEqual(savedJSON.projections.map(p => p.changedBytes[0].proposed), [59, 2]);
    app.stop();
    const reopened = await boot(t, { dataDir: data }), u = reopened.ui;
    assert.ok(has(u, header(2)));
    await u.action(header(2));
    await u.choose('Discard changes');
    assert.equal(chosen(u).sheet.focus, 0);
    await u.action('Keep changes');
    assert.equal(u.state(), 'Review changes');
    await u.choose('Discard changes'); await u.action('Discard changes');
    assert.equal(u.state(), 'Imported folder · Test');
    assert.equal(has(u, header(2)), false);
    assert.equal(new Garage(new Library(data)).list().sources[0].edits.length, 0);
});

test('rotary input reaches the review header, dependency confirmation and nearest surviving row', async t => {
    const { ui } = await saved(t);
    const nav = ui.display.sheet;
    nav.press();
    assert.equal(ui.state(), doors);
    nav.move(3);
    assert.equal(focused(ui), amount);
    nav.press();
    assert.equal(focused(ui), '80%');
    nav.move(-5);
    assert.equal(focused(ui), '60%');
    nav.press();
    assert.equal(ui.findRow(amount).detail, '80% → 60%');
    nav.move(-1); nav.press();
    assert.ok(has(ui, 'Keep tilt on'));
    nav.press();
    assert.ok(has(ui, header(1)));
    nav.press(); nav.move(1); nav.press();
    assert.equal(ui.findRow(tilt).detail, 'Was on');
    assert.equal(ui.findRow(amount).detail, 'Turn on mirror tilt first');
    nav.move(1); nav.press();
    assert.equal(focused(ui), tilt);
    nav.press();
    await ui.hardwareBack();
    assert.equal(focused(ui), amount);
    assert.equal(ui.findRow(amount).detail, '80%');
    assert.equal(has(ui, header(1)), false);
    nav.move(-3); nav.press(); ui.paint(); nav.move(-1);
    assert.equal(chosen(ui).focus, -1);
    nav.press();
    assert.equal(ui.state(), 'Review changes');
    assert.equal(focused(ui), fold);
    nav.press();
    assert.equal(focused(ui), 'Off');
    nav.move(1); nav.press();
    assert.equal(ui.state(), doors);
    assert.equal(has(ui, header(1)), false);
});

test('unrecognized originals stay intact and a save failure restores the previous selection', async t => {
    const { ui, data } = await saved(t, [body(87)]);
    await ui.choose(doors);
    assert.equal(ui.findRow(amount).detail, 'Custom value');
    await ui.choose(amount);
    assert.equal(ui.findRow('Custom value').checked, true);
    await ui.choose('63%');
    const destination = path.join(data, 'customize');
    fs.renameSync(destination, destination + '-away');
    await ui.choose(amount); await ui.choose('59%');
    assert.match(ui.info(), /Couldn't save this change/);
    await ui.hardwareBack();
    assert.equal(ui.findRow(amount).detail, 'Custom value → 63%');
    assert.ok(has(ui, header(1)));
    fs.renameSync(destination + '-away', destination);
    await ui.choose(amount); await ui.choose('Custom value');
    assert.equal(ui.findRow(amount).detail, 'Custom value');
    assert.ok(!has(ui, header(1)));
});

test('coverage separates known readings from presets and mapped codes from usable choices', () => {
    const h = hu(), b = body().read(true);
    h.set(0x300003, 10);
    b.image.spans = b.image.spans.filter(s => s.start !== 0x345000);
    const { rows } = coverage(resolveOptions([h.read(true), b]));
    const notice = rows.find(r => r.id === 'LEGAL_DISCLAIMER');
    assert.equal(notice.original, 'Timed notice');
    assert.equal(notice.recognized, true);
    assert.equal(notice.matchesPreset, false);
    const heated = rows.find(r => r.id === 'AUTO_HEATED_STEERING_WHEEL_1_2');
    assert.equal(heated.status, 'prerequisite unconfirmed');
    assert.ok(heated.choiceEvidence.length && heated.choiceEvidence.every(c => c.mapped && !c.available && c.reason));
});

test('two distinct front seats share a category and the driver stays available alone', () => {
    const d = mockRead('2259', { 0x300000: 0xaa, 0x301100: 1 });
    const p = mockRead('225a', { 0x300000: 0x99, 0x301100: 9 });
    const first = resolveOptions([d.read()]), both = resolveOptions([d.read(), p.read()]);
    assert.deepEqual(groups(first).find(g => g.id === 'seats').features.map(f => f.original), ['Do not save']);
    const seats = groups(both).find(g => g.id === 'seats');
    assert.deepEqual(seats.modules, ['SM2']);
    assert.deepEqual(seats.features.map(f => f.original), ['Do not save', '15 minutes']);
    const draft = new OwnerDraft(both, [], () => {});
    draft.set(seats.features[0], '24 hours'); draft.set(seats.features[1], 'Unlimited');
    assert.equal(draft.edits.length, 2);
    assert.deepEqual(draft.projections(draft.edits).map(p => p.changedBytes[0].proposed), [17, 25]);
    d.set(0x300000, 0x99);
    assert.equal(groups(resolveOptions([d.read(), p.read()])).find(g => g.id === 'seats').features.length, 1);
    assert.equal(coverage(both).sources, 105);
});

test('file import keeps paired sources separate and changed data cannot inherit a draft', async t => {
    const { ui, seed, data } = await boot(t);
    const b = body(), h = hu();
    seed('One', b.cafd + '.ncd', await b.raw());
    seed('One', h.cafd + '.ncd', await h.raw());
    seed('Two', b.cafd + '.ncd', await b.raw());
    await ui.switchTo(1); await ui.choose('Coding files'); await ui.choose('Import inbox');
    await ui.choose('Import all');
    await waitFor(() => ui.info().includes('3 reads'), () => ui.info());
    await ui.hardwareBack(); await ui.choose('BDC_BODY3');
    await ui.choose(b.cafd + '.ncd', 'One');
    await ui.choose('Customize this folder');
    await ui.action('Open folder in Customize');
    assert.equal(ui.findRow(doors).detail, '(BDC_BODY3, HU_MGU)');
    await ui.choose(doors); await ui.choose(fold);
    await ui.switchTo(1); await ui.hardwareBack();
    await ui.choose(b.cafd + '.ncd', 'Two');
    await ui.choose('Open in Customize');
    assert.equal(ui.findRow(doors).detail, '(BDC_BODY3)');
    assert.equal(has(ui, header(1)), false);
    const garage = new Garage(new Library(data));
    assert.deepEqual(garage.list().sources.map(s => s.edits.length).sort(), [0, 1]);
    await tick();
});

test('a failed rename or directory sync never advances the draft and a successful retry clears the warning', async t => {
    const { ui, data } = await saved(t);
    const db = new Garage(new Library(data));
    const disk = () => db.list().sources[0].edits.map(e => e.title);
    await ui.choose(doors);
    await ui.choose(fold);
    for (const mode of ['renameSync', 'fsyncSync']) {
        const native = fs[mode];
        let injected = false;
        const hook = t.mock.method(fs, mode, (...args) => {
            if (!injected && (mode === 'renameSync' ? args[1].startsWith(path.join(data, 'customize')) :
                fs.fstatSync(args[0]).isDirectory())) {
                injected = true;
                throw Object.assign(new Error('Mock write failure'), { code: 'EIO' });
            }
            return native(...args);
        });
        try { await ui.choose(tilt); } finally { hook.mock.restore(); }
        assert.equal(injected, true);
        assert.match(ui.info(), /Couldn't save this change/);
        assert.deepEqual(disk(), [fold]);
        assert.ok(has(ui, header(1)));
        await ui.choose(tilt);
        assert.deepEqual(disk(), [fold, tilt]);
        assert.ok(has(ui, header(2)));
        assert.doesNotMatch(ui.info(), /Couldn't save/);
        await ui.choose(tilt);
    }
    await ui.choose(fold);
    assert.deepEqual(disk(), []);
    assert.doesNotMatch(ui.info(), /Couldn't save/);
});

test('guide distinguishes additional settings and opens a mapped setting on the right Customize row', async t => {
    const { ui } = await saved(t);
    await ui.switchTo(1);
    await ui.choose('Coding files');
    await ui.choose('Option guide');
    await ui.choose('Coverage for this read');
    assert.match(ui.info(), /100 owner settings from 105 published entries/);
    assert.ok(Number(ui.findRow('Mapped').detail));
    assert.ok(Number(ui.findRow('Additional settings available').detail));
    await ui.choose('Mapped');
    await ui.choose(amount);
    await ui.choose('Open in Customize');
    assert.equal(ui.display.sheet.activeTab, 0);
    assert.equal(ui.state(), doors);
    assert.equal(focused(ui), amount);
    await ui.choose(amount);
    await ui.choose('60%');
    await ui.switchTo(1);
    assert.equal(ui.state(), amount);
    await ui.choose('Open in Customize');
    assert.equal(focused(ui), amount);
    assert.equal(ui.findRow(amount).detail, '80% → 60%');
});

test('the owner comparison requires the same trusted revision and all parts of each setting', () => {
    const { compareSettings } = require(path.join(root, 'options'));
    const original = body(80).image(), proposed = body(60).image();
    const result = compareSettings(original, proposed);
    assert.ok(result.shared > 10);
    assert.deepEqual(result.changes.map(f => [f.title, f.before, f.after]), [[amount, '80%', '60%']]);
    assert.deepEqual(result.changes[0].fields, ['ASP_BORDSTEINAUTOMATIK_DELTA']);
    assert.equal(compareSettings(original, hu().image()), null);
    const missing = body(60).image();
    missing.spans = missing.spans.filter(s => s.start !== 0x311000);
    const comparable = compareSettings(original, missing);
    assert.deepEqual(comparable.changes, []);
    assert.ok(comparable.shared < result.shared);
    proposed.headerCafd = '';
    assert.equal(compareSettings(original, proposed), null);
});

test('Expert projects each draft field and compares saved settings without selecting a source or folding in a draft', async t => {
    const { ui, data } = await saved(t);
    await ui.choose(doors);
    await ui.choose(amount);
    await ui.choose('59%');
    const garage = new Garage(new Library(data));
    const first = garage.list().sources[0];
    const other = hu();
    other.set(0x300200, 2);
    const second = await submit(data, [body(60), other], 'Later');
    await ui.switchTo(1);
    await ui.choose('Coding files');
    await ui.choose('Saved settings');
    await ui.choose('Inspect current draft');
    await ui.choose('BDC_BODY3');
    assert.equal(ui.findRow('ASP_BORDSTEINAUTOMATIK_DELTA').detail, '0x50 → 0x3B');
    await ui.choose('Projected bytes');
    assert.equal(ui.findRow('0x311001').detail, '0x50 → 0x3B');
    for (let i = 0; i < 3; i++) await ui.hardwareBack();
    await ui.choose('Compare saved settings');
    const select = async prefix => {
        const name = ui.rows().find(r => r.title.startsWith('Imported folder · ' + prefix));
        assert(name);
        await ui.choose(name.title);
    };
    await select('Test');
    await select('Later');
    await ui.expect('Setting changes');
    assert.match(ui.info(), /2 changes across/);
    assert.equal(ui.findRow(idrive).detail, '1 change');
    await ui.choose(doors);
    assert.equal(ui.findRow(amount).detail, '80% → 60%');
    await ui.choose(amount);
    await ui.choose('ASP_BORDSTEINAUTOMATIK_DELTA');
    assert.equal(ui.findRow('Comparison').detail, '0x3C');
    for (let i = 0; i < 3; i++) await ui.hardwareBack();
    await ui.choose('Export setting comparison');
    await waitFor(() => /Saved in/.test(ui.info()), () => ui.info());
    const reports = path.join(data, 'reports');
    const text = fs.readFileSync(path.join(reports, fs.readdirSync(reports)[0]), 'utf8');
    assert(!text.includes(first.key) && !text.includes(second.key));
    const report = JSON.parse(text);
    assert.equal(report.settings.changes.length, 2);
    assert.equal(report.baseline.files.length, 2);
    assert.deepEqual(garage.load(first.key), first);
    assert.deepEqual(garage.load(second.key), second);
    await ui.switchTo(0);
    assert.equal(ui.findRow(amount).detail, '80% → 59%');
    fs.writeFileSync(path.join(data, 'library', second.files[0].id, 'original.ncd'), 'damaged');
    const result = require(path.join(root, 'saved-settings')).compareSources(garage, first.key, second.key);
    assert.equal(result.comparison.missing.length, 1);
    assert.deepEqual(result.settings.changes.map(c => c.title), [popup]);
    assert.equal(result.settings.omitted.find(c => c.title === amount).reason, 'Baseline only');
});

test('Expert retains a current projection and retires the entire branch on a revised or discarded draft', async t => {
    const { ui } = await saved(t);
    await ui.choose(doors);
    await ui.choose(amount);
    await ui.choose('59%');
    await ui.switchTo(1);
    await ui.choose('Coding files');
    await ui.choose('Saved settings');
    const projected = async hex => {
        await ui.choose('Inspect current draft');
        await ui.choose('BDC_BODY3');
        await ui.choose('Projected bytes');
        assert.equal(ui.findRow('0x311001').detail, '0x50 → ' + hex);
    };
    await projected('0x3B');
    await ui.switchTo(0);
    await ui.switchTo(1);
    assert.equal(ui.state(), 'Projected bytes');
    await ui.switchTo(0);
    await ui.choose(amount);
    await ui.choose('60%');
    await ui.switchTo(1);
    assert.equal(ui.state(), 'Saved settings');
    assert.match(ui.info(), /projection was closed/);
    await projected('0x3C');
    await ui.switchTo(0);
    await ui.choose(amount);
    await ui.choose('80%');
    await ui.switchTo(1);
    assert.equal(ui.state(), 'Saved settings');
    assert(!ui.rows().some(r => /current draft/.test(r.title)));
});

test('a custom switch value is visible before the first tap and stays marked in the draft', async t => {
    const trunk = mockRead('570E', { 0x300000: 1, 0x300100: 1, 0x300800: 2, 0x300801: 5 });
    const { ui } = await saved(t, [trunk]);
    await ui.choose('Trunk & Tailgate');
    const press = 'Close with a short push down';
    assert.equal(ui.findRow(press).detail, 'Off is custom');
    assert.equal(ui.findRow('Warn when pushing the switch down').detail, 'On is custom');
    await ui.choose(press);
    assert.equal(ui.findRow(press).detail, 'Was on · Custom');
    await ui.action(header(1));
    await ui.choose(press);
    assert.equal(ui.findRow('Off').detail, 'Custom');
    assert.equal(ui.findRow('On').detail, 'Original');
});

test('mixed values explain which parts disagree before choosing a complete setting', async t => {
    const h = hu();
    h.set(0x300800, 0);
    const { ui } = await saved(t, [body(), h]);
    const offer = 'Offer COMFORT PLUS';
    await ui.choose('Engine & Battery');
    assert.equal(ui.findRow(offer).detail, 'Partly enabled');
    await ui.choose(offer);
    assert.match(ui.info(), /Body · On \/ iDrive · Off/);
    assert.equal(ui.findRow('Partly enabled').checked, true);
    await ui.choose('On');
    assert.equal(ui.findRow(offer).detail, 'Partly enabled → On');
    assert(has(ui, header(1)));
});

test('file labels identify two imports and comparisons keep the selected vehicle observation across refresh', async t => {
    const { ui, data } = await saved(t, [body(60)]);
    const lib = new Library(data), garage = new Garage(lib);
    const after = garage.list().sources[0], before = await submit(data, [body(80)], 'Before');
    assert.match(garage.describe(before), /^Before · BDC_BODY3 · [0-9A-F]{8}$/);
    const compare = require(path.join(root, 'saved-settings')).compareSources;
    const pair = compare(garage, before.key, after.key);
    assert.match(pair.baseline.title, /^Before · /);
    assert.match(pair.comparison.title, /^Test · /);
    assert.throws(() => compare(garage, before.key, before), /different saved sources/);
    const car = garage.vehicle('car-' + 'a'.repeat(64));
    const capture = async (amount, at) => {
        const r = body(amount), snapshot = lib.capture(r.unit, r.cafd, await r.raw());
        return garage.save({ ...car, at, files: [{ id: snapshot.id, addr: r.unit.addr, cafd: r.cafd, at }] });
    };
    const original = await capture(80, '2026-08-01T00:00:00Z');
    await ui.switchTo(1);
    await ui.choose('Coding files');
    await ui.choose('Saved settings');
    await ui.choose('Compare saved settings');
    const nav = ui.display.sheet, label = s => nav.view(nav.current()).rows.find(r => r.id === s.key).label;
    await ui.choose(label(original));
    const other = label(after);
    await ui.switchTo(0);
    const changed = await capture(50, '2026-09-01T00:00:00Z');
    await ui.switchTo(1);
    await ui.choose(other);
    await ui.expect('Setting changes');
    assert.match(ui.info(), /Vehicle settings → Test · BDC_BODY3/);
    await ui.choose(doors);
    assert.equal(ui.findRow(amount).detail, '80% → 60%');
    assert.deepEqual(garage.load(car.key), changed);
});

test('a second imported setting cannot overwrite an unchanged part of a compound decision', () => {
    const cafd = 'CAFD_0000FFFF_001_001_001';
    const image = { cafd, headerCafd: cafd, format: 'srecord', info: { name: 'Fixture' },
        spans: [{ start: 0x123400, bytes: Buffer.from([1]) }] };
    const ids = ['CKT_DOOR_LOCK_UNLOCK', 'KEY_CONF_UNLOCK_VEHICLE', 'DOOR_LOCK_AFTER_DRIVING_AWAY'];
    const supplied = require(path.join(root, 'fields')).parseMap(JSON.stringify({ schema: 1, cafd,
        fields: ids.map((id, i) => ({ name: id, address: 0x123400, mask: i === 1 ? 2 : 1,
            values: { 0: 'Off', 1: 'On' }, owner: { id, module: 'HU_MGU' } })) }));
    const items = resolveOptions([{ image, supplied }]), draft = new OwnerDraft(items, [], () => {});
    draft.set(items.get(ids[0]), 'On');
    assert.throws(() => draft.set(items.get(ids[2]), 'Off'), /conflicts with/);
    assert.equal(draft.edits.length, 1);
    assert.equal(draft.report({}).projections[0].changedBytes[0].proposed, 3);
});

test('combined chirps and the individual controls share one decision with an explicit route to undo', async t => {
    const sound = mockRead('1D92', { 0x300200: 1, 0x300205: 0x89, 0x300123: 0x8f, 0x300124: 10 });
    const { ui } = await saved(t, [sound]);
    const combo = 'Chirp on lock and unlock', unlock = 'Chirp when unlocking';
    await ui.choose('Alarm & Lock Sounds');
    await ui.choose(combo);
    assert.equal(ui.findRow(unlock).detail, 'Part of combined choice');
    assert.equal(ui.findRow('Chirp when locking').detail, 'Part of combined choice');
    await ui.choose(unlock);
    assert.equal(ui.state(), combo);
    assert.equal(ui.findRow('Off').detail, 'Original');
    await ui.choose('Off');
    assert(!has(ui, header(1)));
    await ui.choose(unlock);
    assert.equal(ui.findRow(combo).detail, 'Edited separately');
    const length = 'Confirmation sound duration';
    await ui.choose(length);
    assert.equal(ui.findRow('Normal').detail, 'Original');
    assert.equal(ui.findRow('Short').detail, 'Custom');
    await ui.choose('Short');
    await ui.action(header(2));
    assert.equal(ui.findRow(length).detail, 'Normal → Short · Custom');
    await ui.choose(length);
    assert.equal(ui.findRow('Short').checked, true);
    await ui.choose('Normal');
    assert.deepEqual(ui.rows().map(r => r.title), [unlock, 'Discard changes']);
});

test('find settings by owner name or BMW word, and find expert functions across the selected readings', async t => {
    const { ui } = await saved(t);
    const search = async (title, word) => {
        await ui.expect(title);
        let prefix = '';
        for (const letter of word) {
            if (!ui.rows().some(r => r.title === 'All matches')) break;
            prefix += letter;
            await ui.choose(prefix);
        }
        if (ui.rows().some(r => r.title === 'All matches')) await ui.choose('All matches');
    };
    for (const word of ['MIRROR', 'BORDSTEINAUTOMATIK']) {
        await ui.switchTo(1);
        await ui.choose('Coding files');
        await ui.choose('Option guide');
        await ui.choose('Find a setting');
        await search('Find a setting', word);
        await ui.choose(amount);
        await ui.choose('Open in Customize');
        assert.equal(focused(ui), amount);
        await ui.switchTo(1);
        await ui.switchTo(1);
        await ui.switchTo(0);
    }
    const cases = [['VOLUME', 'VOLUME_POPUP_DISPLAY', 'HU_MGU', '00003E52'],
        ['311001', 'ASP_BORDSTEINAUTOMATIK_DELTA', 'BDC_BODY3', '00007083']];
    await ui.switchTo(1);
    for (const [word, field, module, cafd] of cases) {
        await ui.choose('Coding files');
        await ui.choose('Saved settings');
        await ui.choose('Find across control units');
        await search('Find function', word);
        await ui.choose(field, module);
        assert.match(ui.info(), new RegExp(cafd));
        assert.equal(ui.findRow('Plan this setting').detail, 'File draft');
        await ui.switchTo(1);
    }
});
