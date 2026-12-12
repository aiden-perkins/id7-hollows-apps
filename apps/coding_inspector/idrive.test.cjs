'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot: launch, waitFor, tick, root, kit } = require('./test-ui.cjs');
const Fixture = require('./fixtures.cjs');
const { name, before, after } = Fixture;
const { digest } = require(path.join(root, 'library'));
const boot = (t, options) => launch(t, Object.assign({ expert: true }, options));

async function files(ui) {
    if (ui.state() === 'Coding files') return;
    if (ui.state() !== 'Expert') await ui.switchTo(1);
    await ui.choose('Coding files');
    await ui.expect('Coding files');
}

async function importAll(ui) {
    await files(ui);
    await ui.choose('Import inbox');
    await ui.choose('Import all');
}

async function selectRead(ui, origin) {
    await files(ui);
    await ui.choose('CAFD_FFFFFFFE');
    await ui.choose(name, origin);
    await ui.expect('Snapshot');
}

async function planFile(ui, origin) {
    await selectRead(ui, origin);
    await ui.choose('Plan settings');
    await ui.expect('Settings planner');
}

function seedMapped(app) {
    app.seed('Before', name, before);
    app.seed('', 'display.coding-map.json', Fixture.mapText);
}

async function importInbox(ui, summary) {
    await importAll(ui);
    await waitFor(() => ui.info().includes(summary), () => ui.info());
    await ui.hardwareBack();
    await ui.expect('Coding files');
}

test('rendered sheets import, compare and export reads and retain the parent at every depth', async t => {
    const { ui, data, seed, warnings } = await boot(t);
    seed('After', name, after);
    seed('Before', name, before);
    seed('', 'display.coding-map.json', Fixture.mapText);
    await files(ui);
    await ui.choose('Import inbox');
    await ui.choose('display.coding-map.json');
    await waitFor(() => ui.info().includes('Map saved'), () => ui.info());
    await ui.choose(name, 'After');
    await ui.expect('Snapshot');
    await ui.hardwareBack();
    await ui.choose(name, 'Before');
    await ui.expect('Snapshot');
    await ui.choose('Browse data ranges');
    await ui.choose('0x012000 – 0x012007');
    await ui.choose('0x012000');
    assert.equal(ui.rows()[0].detail, '08 18 24 F0');
    for (let i = 0; i < 3; i++) await ui.hardwareBack();
    await ui.expect('Snapshot');
    await ui.choose('Compare with another read');
    await ui.choose(name, 'After');
    await ui.expect('Comparison');
    assert.match(ui.info(), /3 changed · 1 added · 1 removed/);
    await ui.choose('Changed fields');
    assert.deepEqual(ui.rows().map(r => r.title), ['Palette', 'Welcome volume']);
    await ui.choose('Palette');
    assert.equal(ui.state(), 'Palette');
    assert.equal(ui.findRow('Baseline').detail, 'Slate (0x00)');
    assert.equal(ui.findRow('Comparison').detail, 'Amber (0x01)');
    await ui.hardwareBack();
    await ui.hardwareBack();
    await ui.choose('Changed byte rows');
    await ui.choose('0x013000');
    assert.deepEqual(ui.rows().map(r => r.detail), ['Removed', 'Added']);
    await ui.hardwareBack();
    await ui.hardwareBack();
    await ui.choose('Export comparison');
    await waitFor(() => ui.info().includes('Saved in data/reports'), () => ui.info());
    assert.equal(ui.state(), 'Comparison');
    const reports = path.join(data, 'reports');
    const report = JSON.parse(fs.readFileSync(path.join(reports, fs.readdirSync(reports)[0])));
    assert.equal(report.example, false);
    assert.equal(report.baseline.sha256, digest(before));
    assert.equal(report.comparison.sha256, digest(after));
    assert.equal(report.fieldMap.sha256, digest(Fixture.mapText));
    assert.deepEqual(report.dataBytes, { changed: 3, added: 1, removed: 1 });
    assert.equal(report.fields.length, 2);
    assert.equal(report.rows.length, 2);
    assert.deepEqual(warnings, []);
});

test('library handles unknown identity, incompatible revisions, three-level page selection and confirmed deletion', async t => {
    const { ui, data, seed } = await boot(t);
    const alternate = name.replace('001.ncd', '002.ncd');
    const opaque = Buffer.alloc(48 * 15 * 16, 0x55);
    seed('', 'Opaque.ncd', opaque);
    seed('Before', name, before);
    seed('After', alternate, after);
    await importAll(ui);
    await waitFor(() => ui.info().includes('3 reads'), () => ui.info());
    await ui.choose('Opaque.ncd');
    await ui.expect('Snapshot');
    assert.match(ui.info(), /Unknown CAFD revision/);
    await ui.choose('Decoded fields');
    assert.match(ui.info(), /Unknown encoding/);
    await ui.choose('Browse data ranges');
    await ui.choose('0x000000 – 0x002CFF');
    const staleHit = ui.findRow('0x000000').hit;
    await ui.choose('Next page');
    staleHit.act();
    assert.equal(ui.state(), 'Hexadecimal data');
    assert.equal(ui.findRow('Go to page').detail, '2 / 15');
    await ui.choose('Go to page');
    await ui.choose('Pages 13 – 15');
    await ui.choose('Page 15');
    assert.equal(ui.findRow('Go to page').detail, '15 / 15');
    await ui.choose('0x002A00');
    assert.equal(ui.rows()[0].detail, '55 55 55 55');
    for (let i = 0; i < 3; i++) await ui.hardwareBack();
    await ui.choose('Remove archived copy');
    await ui.action('Keep snapshot');
    await ui.expect('Snapshot');
    await ui.choose('Remove archived copy');
    await ui.action('Remove from this library');
    await ui.expect('Local inbox');
    assert.ok(fs.readFileSync(path.join(data, 'inbox/Opaque.ncd')).equals(opaque));
    assert.equal(fs.readdirSync(path.join(data, 'library')).length, 2);
    await ui.hardwareBack();
    await selectRead(ui, 'Before');
    await ui.choose('Compare with another read');
    assert.equal(ui.state(), 'Local inbox');
    assert.match(ui.info(), /compatible second read/);
});

test('one inbox import and one comparison keep explicit Before and After roles regardless of import order', async t => {
    const app = await boot(t), { ui, seed, data } = app;
    seedMapped(app);
    seed('After', name, after);
    await importInbox(ui, '2 reads · 1 map');
    await ui.choose('Compare Before and After');
    await ui.expect('Comparison');
    assert.match(ui.info(), /3 changed · 1 added · 1 removed/);
    await ui.choose('Export comparison');
    await waitFor(() => ui.info().includes('Saved in data/reports'), () => ui.info());
    const dir = path.join(data, 'reports');
    const saved = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0])));
    assert.equal(saved.baseline.sha256, digest(before));
    assert.equal(saved.comparison.sha256, digest(after));
    assert.equal(saved.fieldMap.sha256, digest(Fixture.mapText));
    await ui.hardwareBack();
    await ui.expect('Coding files');
    await importInbox(ui, '3 already imported');
    assert.equal(fs.readdirSync(path.join(data, 'library')).length, 2);
});

test('bulk import continues after a bad file and asks before replacing an installed map', async t => {
    const app = await boot(t), { ui, data, seed } = app;
    seedMapped(app);
    await importInbox(ui, '1 read · 1 map');
    seed('', 'bad.ncd', 'S103000001\n');
    seed('', 'display.coding-map.json', Fixture.mapText.replace('Palette', 'Color'));
    seed('After', name, after);
    await importAll(ui);
    await waitFor(() => ui.info().includes('1 read · 1 already imported · 1 to review · 1 failed'), () => ui.info());
    const maps = path.join(data, 'maps');
    const readMap = () => fs.readFileSync(path.join(maps, fs.readdirSync(maps)[0]), 'utf8');
    assert.equal(readMap(), Fixture.mapText);
    await ui.choose('bad.ncd');
    await waitFor(() => ui.info().includes('checksum'), () => ui.info());
    await ui.choose('display.coding-map.json', 'Review map');
    await ui.expect('Replace field map?');
    await ui.choose('Keep current map');
    assert.equal(readMap(), Fixture.mapText);
    await ui.choose('display.coding-map.json');
    await ui.expect('Replace field map?');
    await ui.choose('Use new map');
    await waitFor(() => ui.info().includes('Map saved'), () => ui.info());
    assert.match(readMap(), /"Color"/);
    assert.equal(fs.readdirSync(path.join(data, 'library')).length, 2);
});

test('home planner autosaves each choice, resumes after restart, and exports the actual mapped read', async t => {
    const first = await boot(t), data = first.data;
    let ui = first.ui;
    seedMapped(first);
    await importInbox(ui, '1 read · 1 map');
    await planFile(ui);
    await ui.expect('Settings planner');
    await ui.choose('Palette');
    await ui.choose('Amber (0x01)');
    await ui.choose('Clock');
    await ui.choose('12-hour (0x00)');
    await ui.choose('Review selected changes');
    assert.match(ui.info(), /1 byte would change/);
    await ui.choose('Projected bytes');
    assert.equal(ui.rows()[0].title, '0x012000');
    assert.equal(ui.rows()[0].detail, '08 → 01');
    first.stop();
    const reopened = await boot(t, { dataDir: data });
    ui = reopened.ui;
    await planFile(ui);
    assert.equal(ui.rows()[0].detail, '2');
    await ui.choose('Palette');
    await ui.choose('Use original value · Slate (0x00)');
    assert.equal(ui.rows()[0].detail, '1');
    await ui.choose('Export settings draft');
    await waitFor(() => ui.info().includes('Saved in'), () => ui.info());
    const reports = path.join(data, 'reports');
    const report = JSON.parse(fs.readFileSync(path.join(reports, fs.readdirSync(reports)[0])));
    assert.equal(report.example, false);
    assert.equal(report.baseline.sha256, digest(before));
    assert.deepEqual(report.changes.map(c => c.name), ['Clock']);
    assert.deepEqual(report.changedBytes.map(b => [b.before, b.proposed]), [[8, 0]]);
    await ui.hardwareBack();
    reopened.seed('After', name, after);
    await importInbox(ui, '1 read · 2 already imported');
    await planFile(ui, 'After');
    assert.equal(ui.rows()[0].detail, '0');
    await ui.choose('Palette'); await ui.choose('Slate (0x00)');
    await ui.choose('Review selected changes'); await ui.choose('Projected bytes');
    assert.equal(ui.rows()[0].detail, '09 → 08');
    const library = path.join(data, 'library');
    const originals = fs.readdirSync(library).map(id => fs.readFileSync(path.join(library, id, 'original.ncd'), 'utf8'));
    assert.deepEqual(originals.sort(), [before, after].sort());
    assert.equal(fs.readFileSync(path.join(data, 'inbox/Before', name), 'utf8'), before);
});

test('Settings tab uses the kit choice sheet and rotary input returns to the same inspector page', async t => {
    const app = await boot(t), { ui, settings } = app;
    seedMapped(app);
    await importInbox(ui, '1 read · 1 map');
    await files(ui);
    ui.buttons.get('BTN_SETTINGS')();
    await ui.expect('Settings');
    assert.deepEqual(ui.rows().map(r => r.title), ['Rows per browser page']);
    const sh = ui.display.sheet;
    sh.press();
    await ui.expect('Rows per browser page');
    assert.deepEqual(ui.rows().filter(r => r.checked).map(r => r.title), ['48 rows']);
    sh.move(1); sh.press();
    assert.equal(settings.get('rowsPerPage'), 96);
    assert.equal(ui.findRow('Rows per browser page').detail, '96 rows');
    ui.tab(1);
    await ui.expect('Coding files');
    await planFile(ui);
    await ui.choose('Palette');
    assert.deepEqual(ui.rows().filter(r => r.checked).map(r => r.title), ['Use original value · Slate (0x00)']);
    sh.move(1); sh.press();
    await ui.expect('Settings planner');
    await ui.choose('Palette');
    assert.equal(ui.findRow('Amber (0x01)').checked, true);
});

test('canvas controls operate the same settings picker while the renderer is offline and through reconnects', async t => {
    const app = await boot(t, { renderer: false }), { ui, settings } = app;
    seedMapped(app);
    await importInbox(ui, '1 read · 1 map');
    const button = async id => { ui.buttons.get(id)(); await ui.render(); };
    assert.equal(ui.display.sheet, null);
    await button('BTN_SETTINGS');
    await button('BTN_SELECT');
    assert.equal(ui.state(), 'Rows per browser page');
    await button('BTN_UP'); await button('BTN_SELECT');
    assert.equal(settings.get('rowsPerPage'), 24);
    await button('BTN_BACK');
    assert.equal(ui.state(), 'Coding files');
    await selectRead(ui);
    await button('BTN_DOWN'); await button('BTN_DOWN');
    await button('BTN_SELECT');
    await ui.expect('Settings planner');
    await button('BTN_DOWN'); await button('BTN_DOWN'); await button('BTN_SELECT');
    await ui.expect('Display · Palette');
    ui.renderer = true; ui.layout(); await ui.render();
    assert.ok(ui.display.sheet);
    await ui.choose('Amber (0x01)');
    ui.renderer = false; ui.layout(); await ui.render();
    assert.equal(ui.display.sheet, null);
    assert.equal(ui.findRow('Palette').detail, 'Slate (0x00) → Amber (0x01)');
    await button('BTN_BACK');
    assert.equal(ui.state(), 'Snapshot');
});

test('long mapped choice lists retain their checked value across pages', async t => {
    const { ui, seed } = await boot(t);
    const definition = JSON.parse(Fixture.mapText);
    const values = {};
    for (let i = 0; i < 128; i++) values[i] = 'Choice ' + i;
    definition.fields = [{ name: 'Index', address: '0x012003', width: 1, values }];
    seed('', 'large.coding-map.json', JSON.stringify(definition));
    seed('', name, before);
    await importInbox(ui, '1 read · 1 map');
    await planFile(ui);
    await ui.choose('Index');
    await ui.choose('Go to page'); await ui.choose('Page 3');
    await ui.choose('Choice 100 (0x64)');
    await ui.expect('Settings planner');
    await ui.choose('Index');
    assert.equal(ui.findRow('Go to page').detail, '3 / 3');
    assert.equal(ui.findRow('Choice 100 (0x64)').checked, true);
});

test('one press reads both getters, saves partial results, and labels a saved read after restart', async t => {
    let navValid = false, navReads = 0, tcReads = 0;
    const codings = {
        CodingNavigationProxy: class {
            isCodingValid() { return navValid; }
            getNAVI_VARIANTE() { navReads++; return 42; }
        },
        CodingTelematicsProxy: class {
            isCodingValid() { return true; }
            getTELEMATIC_ECU() { tcReads++; return 4; }
        }
    };
    const app = await boot(t, { codings }), { ui, data } = app;
    assert.equal(tcReads, 0);
    assert.equal(ui.rows()[0].title, 'Control units');
    await ui.choose('Vehicle reports');
    await ui.choose('Read vehicle');
    await waitFor(() => ui.info().includes('Saved in data/reports'), () => ui.info());
    assert.equal(navReads, 0);
    assert.equal(ui.rows()[0].detail, 'Coding invalid');
    assert.equal(ui.rows()[1].detail, 'ATM 2 (4)');
    assert.match(ui.info(), /Vehicle diagnostics unavailable/);
    navValid = true;
    await ui.choose('Read again');
    await waitFor(() => ui.info().includes('Saved in data/reports'), () => ui.info());
    assert.equal(navReads, 1);
    assert.equal(tcReads, 2);
    await ui.choose('Navigation variant');
    assert.equal(ui.findRow('Raw value').detail, '42');
    assert.equal(ui.findRow('MGU getter').detail, 'getNAVI_VARIANTE');
    assert.match(ui.info(), /Unknown value \(42\)/);
    const reports = path.join(data, 'reports');
    const records = fs.readdirSync(reports).sort();
    assert.equal(records.length, 2);
    const last = JSON.parse(fs.readFileSync(path.join(reports, records[1])));
    assert.equal(last.identification, null);
    assert.match(last.identificationError, /Vehicle diagnostics unavailable/);
    app.stop();
    const reopened = await boot(t, { dataDir: data, codings });
    await reopened.ui.choose('Vehicle reports');
    await reopened.ui.expect('Vehicle reports');
    assert.equal(reopened.ui.rows().length, 3);
    assert.match(reopened.ui.rows()[1].title, / UTC$/);
    await reopened.ui.choose(reopened.ui.rows()[1].title);
    await reopened.ui.expect('Saved vehicle read');
    assert.equal(reopened.ui.findRow('Navigation variant').detail, 'Unknown value (42)');
    assert.equal(tcReads, 2);
});

test('one home action identifies responding ECUs through the kit, releases the proxy and saves the result', async t => {
    const sent = [];
    let response, closed = 0;
    const emit = (addr, data) => response({ udsResponse: [0, 0, 0, 0, 0, 0, addr, 0, 0, ...data] });
    const proxy = {
        callMethod(method, request) {
            sent.push({ method, service: request.serviceID, data: [...request.udsData] });
            setImmediate(() => {
                emit(0x44, [0x62, 0x41, 0x01, 1, 2, 3]);
                emit(0x63, [0x62, 0xf1, 0x50, 1, 2, 3]);
                emit(0x12, [0x62, 0xf1, 0x50, 4, 5, 6]);
            });
            return Promise.resolve('NO_ERROR');
        },
        shutdown() { closed++; }
    };
    const signals = { hasNative: () => true, proxy: async () => proxy,
        on: async (_, event, fn) => { assert.equal(event, 'sendTasuResponse'); response = fn; },
        onAvailable: async (_, fn) => fn(true), call: (p, ...args) => p.callMethod(...args) };
    const { ui, data } = await boot(t, { signals });
    assert.equal(sent.length, 0);
    await ui.choose('Vehicle reports');
    await ui.choose('Read vehicle');
    await waitFor(() => ui.info().includes('Saved in data/reports'), () => ui.info());
    assert.match(ui.info(), /2 control units/);
    const ecuNames = require(path.join(kit, 'ecus')).ECU;
    assert.equal(ui.findRow(ecuNames[0x12], '0x12').detail, '0x12 · SGBD 040506');
    assert.equal(ui.findRow(ecuNames[0x63], '0x63').detail, '0x63 · SGBD 010203');
    assert.deepEqual(sent, [{ method: 'sendTasuRequest', service: 0x22, data: [0xf1, 0x50] }]);
    assert.equal(closed, 1);
    await ui.choose(ecuNames[0x63], '0x63');
    assert.equal(ui.rows().find(r => r.title === 'SGBD index').detail, '010203');
    assert.equal(ui.rows().find(r => r.title === 'CAFD revision').detail, 'Unknown');
    await ui.hardwareBack();
    await ui.hardwareBack();
    await ui.expect('Vehicle reports');
    await ui.choose(ui.rows()[1].title);
    await ui.expect('Saved vehicle read');
    assert.match(ui.info(), /2 control units/);
    assert.equal(sent.length, 1);
    const reports = path.join(data, 'reports');
    const report = JSON.parse(fs.readFileSync(path.join(reports, fs.readdirSync(reports)[0])));
    assert.deepEqual(report.identification.units.map(u => u.addr), [0x12, 0x63]);
    assert.equal(report.headUnit.values.length, 2);
});

test('hardware Back cancels a pending vehicle read before the mock native proxy is ready', async t => {
    let provide, closed = 0, calls = 0;
    const signals = { hasNative: () => true, proxy: () => new Promise(resolve => { provide = resolve; }),
        on: async () => {}, onAvailable: async (_, fn) => fn(true), call() { calls++; } };
    const { ui, data } = await boot(t, { signals });
    await ui.choose('Vehicle reports');
    await ui.choose('Read vehicle');
    await waitFor(() => !!provide, () => 'mock proxy request');
    await ui.hardwareBack();
    provide({ shutdown() { closed++; } });
    await waitFor(() => closed === 1, () => 'proxy disposal');
    assert.equal(calls, 0);
    assert.equal(ui.state(), 'Vehicle reports');
    assert.equal(ui.rows().length, 1);
    assert.deepEqual(fs.readdirSync(path.join(data, 'reports')), []);
});

test('save retry keeps the captured values and a later empty read preserves the earlier inventory', async t => {
    let reads = 0, valid = true;
    const codings = { CodingNavigationProxy: class {
        isCodingValid() { return valid; }
        getNAVI_VARIANTE() { reads++; return 0; }
    } };
    const { ui, data, warnings } = await boot(t, { codings });
    const reports = path.join(data, 'reports');
    await ui.choose('Vehicle reports');
    await ui.expect('Vehicle reports');
    fs.rmdirSync(reports);
    fs.writeFileSync(reports, 'fixture blocking output directory');
    await ui.choose('Read vehicle');
    await waitFor(() => ui.info().includes('Save failed'), () => ui.info());
    assert.equal(ui.findRow('Navigation variant').detail, 'No navigation (0)');
    fs.unlinkSync(reports);
    fs.mkdirSync(reports);
    await ui.choose('Retry save');
    await waitFor(() => ui.info().includes('Saved in data/reports'), () => ui.info());
    assert.equal(reads, 1);
    const original = fs.readdirSync(reports);
    assert.equal(original.length, 1);
    valid = false;
    await ui.choose('Read again');
    await waitFor(() => ui.info().includes('No readings to save'), () => ui.info());
    assert.equal(ui.findRow('Navigation variant').detail, 'Coding invalid');
    assert.ok(warnings.some(line => line.includes('getNAVI_VARIANTE=Coding invalid') && line.includes('Vehicle diagnostics unavailable')));
    assert.deepEqual(fs.readdirSync(reports), original);
    await ui.hardwareBack();
    await ui.choose(ui.rows()[1].title);
    await ui.expect('Saved vehicle read');
    assert.equal(ui.findRow('Navigation variant').detail, 'No navigation (0)');
});

test('head-unit values are visible during identification and survive a silent diagnostic provider', async t => {
    let sent = 0, released = 0;
    const proxy = { callMethod() { sent++; return Promise.resolve('NO_ERROR'); }, shutdown() { released++; } };
    const signals = { hasNative: () => true, proxy: async () => proxy,
        on: async () => {}, onAvailable: async (_, fn) => fn(true), call: (p, ...args) => p.callMethod(...args) };
    const codings = { CodingTelematicsProxy: class {
        isCodingValid() { return true; }
        getTELEMATIC_ECU() { return 4; }
    } };
    const { ui, data } = await boot(t, { codings, signals });
    await ui.choose('Vehicle reports');
    await ui.choose('Read vehicle');
    await waitFor(() => sent === 1, () => 'identification request');
    assert.match(ui.info(), /Identifying control units/);
    assert.equal(ui.findRow('Telematics ECU type').detail, 'ATM 2 (4)');
    await waitFor(() => ui.info().includes('Saved in data/reports'), () => ui.info());
    assert.match(ui.info(), /No control units answered/);
    assert.equal(released, 1);
    const dir = path.join(data, 'reports');
    const saved = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0])));
    assert.equal(saved.identification, null);
    assert.equal(saved.headUnit.values[1].value, 4);
});

test('saved reads from the earlier release open beside a damaged report without contacting the car', async t => {
    const { ui, data } = await boot(t);
    const reports = path.join(data, 'reports');
    fs.mkdirSync(reports, { recursive: true });
    const name = 'vehicle-inventory-2026-11-01T12-00-00-000Z-123456.json';
    const older = { schema: 1, kind: 'vehicle-inventory', headUnit: { at: '2026-11-01T12:00:00.000Z',
        values: [{ label: 'Navigation variant', getter: 'getNAVI_VARIANTE', value: 2, text: 'US (2)' }] }, identification: null };
    fs.writeFileSync(path.join(reports, name), JSON.stringify(older));
    fs.writeFileSync(path.join(reports, name.replace('-01T', '-02T')), '{}');
    await ui.choose('Vehicle reports');
    assert.equal(ui.rows()[1].detail, 'Damaged report');
    await ui.choose('2026-11-01 12:00:00 UTC');
    await ui.expect('Saved vehicle read');
    assert.equal(ui.findRow('Navigation variant').detail, 'US (2)');
    assert.match(ui.info(), /identification was not recorded/);
});

test('Control units reads on selection, preserves Back, and explicitly reopens a saved read', async t => {
    const { profilesFor } = require(path.join(root, 'coding-profiles'));
    const { Library } = require(path.join(root, 'library'));
    const mgu = { addr: 0x63, sgbd: '0F25B0' }, profile = profilesFor(mgu)[0];
    const sent = [], sizes = new Map(profile.blocks.map(([did, length]) => [did, length]));
    let short = false, hold = false, release;
    const signals = {
        hasNative: () => true, proxy: async () => ({ callMethod: reply, shutdown() {} }),
        on: async (p, _, fn) => { p.emit = (addr, uds) => fn({ udsResponse: [0, 0, 0, 0, 0, 0, addr, 0, 0, ...uds] }); },
        onAvailable: async (_, fn) => fn(true), call: (p, ...args) => p.callMethod(...args)
    };
    function reply(method, request) {
        const proxy = this;
        const addr = request.targetAddress, [hi, lo] = request.udsData, did = hi * 256 + lo;
        assert.equal(method, 'sendTasuRequest'); assert.equal(request.serviceID, 0x22);
        sent.push([addr, did]);
        const respond = () => {
            if (addr === 0xDF) {
                assert.equal(did, 0xF150);
                proxy.emit(0x10, [0x62, hi, lo, 15, 37, 240]);
                proxy.emit(0x63, [0x62, hi, lo, 15, 37, 176]);
                return;
            }
            assert.equal(addr, mgu.addr); assert.ok(sizes.has(did));
            const block = did === profile.identityDid ? Buffer.from('0500003e52080a40', 'hex') :
                Buffer.alloc(short && did === 0x3000 ? 1 : sizes.get(did), 0x17);
            proxy.emit(addr, [0x62, hi, lo, ...block]);
        };
        if (hold && did === 0x3000) release = respond;
        else setImmediate(respond);
        return 'NO_ERROR';
    }
    const app = await boot(t, { signals }), { ui, data } = app;
    // The named field and the vehicle values in this test are synthetic.
    app.seed('', 'test.coding-map.json', JSON.stringify({ schema: 1, cafd: profile.cafd,
        fields: [{ name: 'Palette', group: 'Display', subgroups: ['Theme'], address: 0x300000,
            mask: 1, values: { 0: 'Dark', 1: 'Light' } }] }));
    await importInbox(ui, '1 map');
    await ui.hardwareBack();
    await ui.choose('Control units');
    await waitFor(() => ui.info().includes('2 control units'), () => ui.info());
    assert.equal(ui.rows()[0].title, 'Head unit · HU_MGU');
    await ui.choose('Head unit · HU_MGU');
    await waitFor(() => ui.rows().some(r => r.title === 'CAFD 00003E52'), () => ui.info());
    assert.deepEqual(sent, [[0xDF, 0xF150], [0x63, 0x3015]]);
    await ui.choose('CAFD 00003E52');
    await ui.expect('Choose field definitions');
    await ui.choose('Imported field map');
    await ui.expect('Coding data');
    assert.match(ui.info(), /Vehicle read/);
    await ui.choose('Display'); await ui.choose('Theme');
    assert.equal(ui.findRow('Palette').detail, 'Light (0x01)');
    await ui.choose('Palette');
    assert.equal(ui.findRow('Dark').detail, '0x00');
    for (let i = 0; i < 3; i++) await ui.hardwareBack();
    await ui.choose('Unmapped data');
    await ui.choose('Coding block 3000');
    assert.equal(ui.state(), 'Hexadecimal data');
    await ui.hardwareBack(); await ui.hardwareBack(); await ui.hardwareBack();
    await ui.expect('Head unit · HU_MGU');
    const lib = new Library(data), info = lib.list().files[0];
    assert.equal(info.capture.addr, mgu.addr);
    assert.equal(lib.open(info.id).headerCafd, profile.cafd);
    short = true;
    await ui.choose('CAFD 00003E52');
    await waitFor(() => ui.info().includes('expected bytes'), () => ui.info());
    assert.ok(ui.findRow('Retry read'));
    assert.equal(lib.list().files.length, 1);
    await ui.choose('Open saved read');
    await ui.choose('Imported field map');
    assert.match(ui.info(), /Saved vehicle read/);
    await ui.hardwareBack();
    short = false; hold = true;
    await ui.choose('Retry read');
    await waitFor(() => !!release, () => 'pending block');
    await ui.hardwareBack();
    const atCancel = sent.length;
    release(); await tick(); await tick();
    await ui.expect('Control units');
    await ui.choose('BDC gateway');
    assert.match(ui.info(), /No supported coding layout/);
    assert.equal(sent.length, atCancel);
    assert.equal(lib.list().files.length, 1);
    app.stop();
    const reopened = await boot(t, { dataDir: data });
    await reopened.ui.choose('Control units');
    await waitFor(() => reopened.ui.info().includes('Vehicle diagnostics unavailable'), () => reopened.ui.info());
    await reopened.ui.choose('Head unit · HU_MGU');
    await reopened.ui.choose('Open saved read');
    await reopened.ui.choose('Imported field map');
    assert.match(reopened.ui.info(), /Saved vehicle read/);
    await reopened.ui.hardwareBack();
    await reopened.ui.choose('Open saved read');
    await reopened.ui.choose('Built-in definitions');
    assert.ok(reopened.ui.findRow('Find function'));
    await reopened.ui.choose('3000 · HMI');
    assert.equal(reopened.ui.findRow('5_FACH_TIPPBLINKEN').detail, 'On (0x01)');
    await reopened.ui.hardwareBack();
    await reopened.ui.choose('All data ranges');
    await reopened.ui.choose('0x300000 – 0x300096');
    assert.equal(reopened.ui.findRow('0x300000').detail, '17 17 17');
});

test('an unreadable file draft can be retried without losing edits or overwriting a saved baseline', async t => {
    const app = await boot(t), { ui, data } = app;
    seedMapped(app);
    await importInbox(ui, '1 read · 1 map');
    await planFile(ui);
    await ui.choose('Palette'); await ui.choose('Amber (0x01)');
    await ui.choose('Clock'); await ui.choose('12-hour (0x00)');
    await ui.hardwareBack();
    const { Library } = require(path.join(root, 'library'));
    const lib = new Library(data), file = lib.list().files[0], key = digest(Fixture.mapText);
    const initial = lib.loadDraft(file.id, key);
    assert.equal(initial.length, 2);
    const intercept = () => t.mock.method(Library.prototype, 'loadDraft', () => { throw new Error('Temporary EIO'); },
        { times: 1 });
    intercept();
    await ui.choose('Plan settings');
    await ui.expect('Saved draft unavailable');
    assert.deepEqual(ui.rows().map(r => r.title), ['Retry', 'Discard this file draft']);
    await ui.choose('Discard this file draft');
    await ui.action('Keep draft');
    assert.deepEqual(lib.loadDraft(file.id, key), initial);
    await ui.choose('Retry');
    assert.equal(ui.findRow('Review selected changes').detail, '2');
    await ui.hardwareBack();
    intercept();
    await ui.choose('Plan settings');
    await ui.choose('Discard this file draft');
    await ui.action('Discard file draft');
    assert.equal(ui.findRow('Review selected changes').detail, '0');
    assert.deepEqual(lib.loadDraft(file.id, key), []);
    assert.equal(lib.original(file.id).toString(), before);
});

test('one mapped function opens its exact file draft choice and resumes from the planner', async t => {
    const app = await boot(t), { ui } = app;
    seedMapped(app);
    await importInbox(ui, '1 read · 1 map');
    await selectRead(ui);
    await ui.choose('Decoded fields');
    await ui.choose('Palette');
    await ui.choose('Plan this setting');
    assert.equal(ui.findRow('Use original value · Slate (0x00)').checked, true);
    await ui.choose('Amber (0x01)');
    assert.equal(ui.state(), 'Settings planner');
    assert.equal(ui.findRow('Palette').detail, 'Slate (0x00) → Amber (0x01)');
    await ui.hardwareBack();
    assert.equal(ui.state(), 'Palette');
    await ui.choose('Plan this setting');
    assert.equal(ui.findRow('Amber (0x01)').checked, true);
});

test('a direct file edit keeps its field across planning pages, a page size change and reopening', async t => {
    const { ui, seed, settings } = await boot(t);
    settings.set('rowsPerPage', 24);
    const definition = JSON.parse(Fixture.mapText);
    definition.fields = Array.from({ length: 64 }, (_, i) => ({ name: 'Bit ' + i,
        address: 0x12000 + (i >> 3), mask: 1 << (i & 7), values: { 0: 'Off', 1: 'On' } }));
    seed('', 'many.coding-map.json', JSON.stringify(definition));
    seed('', name, before);
    await importInbox(ui, '1 read · 1 map');
    await selectRead(ui);
    await ui.choose('Decoded fields');
    await ui.choose('Go to page');
    await ui.choose('Page 3');
    await ui.choose('Bit 50');
    await ui.choose('Plan this setting');
    assert(ui.findRow('Use original value · Off (0x00)').checked);
    await ui.choose('On (0x01)');
    await ui.expect('Settings planner');
    const nav = ui.display.sheet;
    const focus = () => nav.view(nav.current()).rows[nav.current().focus];
    assert.equal(focus().label, 'Bit 50');
    assert.equal(focus().value, 'Off (0x00) → On (0x01)');
    assert.equal(ui.findRow('Go to page').detail, '3 / 3');
    await ui.switchTo(3);
    await ui.choose('Rows per browser page');
    await ui.choose('96 rows');
    await ui.switchTo(1);
    await ui.expect('Settings planner');
    assert.equal(focus().label, 'Bit 50');
    assert.equal(focus().value, 'Off (0x00) → On (0x01)');
    await ui.hardwareBack();
    await ui.expect('Bit 50');
    await ui.choose('Plan this setting');
    assert(ui.findRow('On (0x01)').checked);
    await ui.hardwareBack();
    assert.equal(focus().label, 'Bit 50');
});
