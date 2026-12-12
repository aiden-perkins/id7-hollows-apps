'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { root, boot, tick, waitFor } = require('./test-ui.cjs');
const { Library } = require(path.join(root, 'library'));
const { body, hu } = require('./synthetic.cjs');

const vehicle = () => require(path.join(root, 'vehicle'));
const idle = async nav => {
    await waitFor(() => !nav.current().job, () => 'foreground operation');
    await tick();
};

test('targeted retries survive tab changes, stale data stays saved, missing first reads can retire', async t => {
    const { data } = await boot(t, { expert: true });
    const { Session } = require(path.join(root, 'session'));
    const bdc = body(), head = hu(), reads = [];
    let units = [bdc.unit, head.unit], deny = true, offline = false, held = false, change;
    const nav = { listen(fn) { change = fn; }, refresh() {}, foreground: () => true, activeTab: 0, stack: [{}] };
    const lib = new Library(data);
    const session = new Session({ preview: true, log: { warn() {} } }, nav, () => lib, () => {});
    session.vehicleKey = async () => 'car-' + '2'.repeat(64);
    const active = async () => waitFor(() => !session.job, () => 'targeted controller read');
    const link = { read: async (addr, did) => {
        reads.push([addr, did]);
        if (addr === head.unit.addr && deny) throw new Error('Interrupted mock reply');
        return (addr === head.unit.addr ? head : bdc).answer(did);
    } };
    t.mock.method(vehicle(), 'identify', async () => units);
    t.mock.method(vehicle(), 'withReader', async (ctx, active, cancel, ms, read) => {
        if (offline) throw new Error('Not connected');
        if (held) await new Promise(resolve => cancel(resolve));
        if (active()) return read(link, active);
    });
    session.start(); await active();
    const retry = Array.from(session.failures.values()).find(f => f.cafd === head.cafd);
    const mirror = () => session.draft.items.get('ASP_BORDSTEINAUTOMATIK_DELTA');
    assert(retry && mirror().fresh);
    assert.equal(reads.filter(([addr, did]) => addr === bdc.unit.addr && did === bdc.profile.identityDid).length, 3);
    deny = false;
    session.start(retry); await active();
    assert.equal(mirror().fresh, false);
    assert(mirror().ready);
    assert(session.draft.items.get('VOLUME_POPUP_DISPLAY').fresh);
    deny = true;
    session.start(); await active();
    assert(mirror().fresh);
    offline = true;
    session.start(retry); await active();
    assert.equal(mirror().fresh, false);
    assert.match(session.status(), /Saved settings/);
    offline = false;
    units = [bdc.unit, { ...head.unit, sgbd: 'FFFFFF' }];
    session.start(retry); await active();
    assert(!session.failures.has(retry.id));
    units = [bdc.unit, head.unit];
    session.failed(retry.addr, retry.cafd);
    deny = false; held = true; reads.length = 0;
    session.start(retry); await tick();
    nav.activeTab = 1; change({}, true); await tick();
    held = false; nav.activeTab = 0; change({}, true); await active();
    assert.deepEqual([...new Set(reads.map(([addr]) => addr))], [head.unit.addr]);
    assert.equal(session.failures.size, 0);
    assert.equal(mirror().fresh, false);
    assert.equal(session.draft.items.get('VOLUME_POPUP_DISPLAY').fresh, true);
    assert.match(session.status(), /Saved settings/);

    // Inventory evidence from a retry applies to all known controllers,
    // even though this retry should only read the failed head unit.
    session.draft.set(mirror(), '60%');
    session.failed(retry.addr, retry.cafd);
    units = [head.unit];
    session.start(retry); await active();
    assert(mirror().ready && !mirror().fresh);
    assert.equal(session.draft.status(session.draft.edits[0]), 'pending');
    units = [{ ...bdc.unit, sgbd: 'FFFFFF' }, head.unit];
    reads.length = 0;
    session.start(retry); await active();
    assert.deepEqual([...new Set(reads.map(([addr]) => addr))], [head.unit.addr]);
    assert(!mirror().ready);
    assert.equal(session.draft.status(session.draft.edits[0]), 'unavailable');
    assert.deepEqual(session.draft.report(session.source).projections, []);
    assert(!session.source.files.some(f => f.cafd === bdc.cafd));
    assert(!session.draft.items.get('FES_COMFORT_PLUS').ready);
});

test('a late discovery cannot turn a saved passenger seat press into a live driver seat read', async t => {
    const { ui, data } = await boot(t, { expert: true });
    const unit = (addr, name) => ({ addr, name, sgbd: '123ABC' });
    const saved = [unit(0x6d, 'Driver seat'), unit(0x6e, 'Passenger seat')];
    const library = new Library(data);
    library.rememberUnits({ at: new Date(0).toISOString(), units: saved });
    let publish;
    t.mock.method(vehicle(), 'discover', () => new Promise(resolve => { publish = resolve; }));
    await ui.choose('Control units');
    const nav = ui.display.sheet;
    await waitFor(() => !!publish, () => 'discovery start');
    ui.paint();
    nav.move(1);
    const page = nav.current();
    assert.equal(nav.view(page).rows[page.focus].label, 'Passenger seat');
    publish([unit(0x17, 'Body'), ...saved]);
    await idle(nav);
    nav.press();
    assert.equal(nav.current(), page);
    assert.equal(nav.view(page).rows[page.focus].label, 'Passenger seat');
    ui.paint(); nav.press();
    assert.equal(ui.state(), 'Passenger seat');
});

test('failed scan saves never duplicate History and a failed rescan preserves the unsaved result', async t => {
    const { ui, data } = await boot(t, { expert: true });
    const library = new Library(data);
    let fail = false;
    t.mock.method(vehicle(), 'discover', async () => {
        if (fail) throw new Error('No replies');
        return [{ addr: 17, name: 'Test module', sgbd: '123ABC' }];
    });
    t.mock.method(vehicle(), 'readFaults', async () => new Map([[17, [0x59, 2, 0xff, 0x80, 0x80, 1, 1]]]));
    await ui.switchTo(2);
    const nav = ui.display.sheet;
    const sync = fs.fsyncSync;
    let injected = false;
    const hook = t.mock.method(fs, 'fsyncSync', fd => {
        if (!injected && fs.fstatSync(fd).isDirectory()) {
            injected = true;
            throw Object.assign(new Error('Mock directory sync failure'), { code: 'EIO' });
        }
        return sync(fd);
    });
    try { await ui.choose('Fault codes'); await idle(nav); }
    finally { hook.mock.restore(); }
    assert(injected);
    assert.equal(library.faultReports().length, 0);
    assert.match(ui.info(), /save this scan/);
    fail = true;
    await ui.choose('Scan again'); await idle(nav);
    assert.match(ui.info(), /No replies/);
    await ui.hardwareBack();
    assert.match(ui.info(), /save this scan/);
    await ui.choose('Retry save'); await idle(nav);
    assert.match(ui.info(), /Saved to History/);
    assert.equal(library.faultReports().length, 1);
    assert.equal(library.faultReport(library.faultReports()[0]).faultCount, 1);
});

test('a failed removal leaves the archive and existing source usable for new changes', async t => {
    const { data } = await boot(t, { expert: true });
    const { Garage } = require(path.join(root, 'garage'));
    const { submit } = require('./synthetic.cjs');
    const saved = await submit(data, [body()]);
    const file = saved.files[0], lib = new Library(data);
    const sync = fs.fsyncSync;
    let failed = false;
    const hook = t.mock.method(fs, 'fsyncSync', fd => {
        if (!failed && fs.fstatSync(fd).isDirectory()) {
            failed = true;
            throw new Error('Directory sync failed');
        }
        return sync(fd);
    });
    try { assert.throws(() => lib.remove(file.id), /sync failed/); }
    finally { hook.mock.restore(); }
    assert(failed);
    assert.deepEqual(lib.list().files.map(f => f.id), [file.id]);
    const garage = new Garage(lib);
    assert.equal(garage.open(file).image.cafd, file.cafd);
    const { resolveOptions } = require(path.join(root, 'options'));
    const { OwnerDraft } = require(path.join(root, 'owner-draft'));
    const draft = new OwnerDraft(resolveOptions([garage.open(file)]), [], edits => garage.save({ ...saved, edits }));
    draft.set(draft.items.get('ASP_BORDSTEINAUTOMATIK_DELTA'), '60%');
    assert.equal(garage.load(saved.key).edits[0].choice, '60%');
});

test('unchanged fresh data replaces a damaged archived copy and a bad imported map cannot mask built-in settings', async t => {
    const { data } = await boot(t, { expert: true });
    const { Session } = require(path.join(root, 'session'));
    const bdc = body(), key = 'car-' + '3'.repeat(64);
    const nav = { listen() {}, refresh() {}, foreground: () => true, activeTab: 0, stack: [{}] };
    const lib = new Library(data), warnings = [];
    const session = new Session({ preview: true, log: { warn: m => warnings.push(m) } }, nav, () => lib, () => {});
    session.vehicleKey = async () => key;
    const read = () => {
        session.start();
        return waitFor(() => !session.job, () => 'mock BDC read');
    };
    t.mock.method(vehicle(), 'identify', async () => [bdc.unit]);
    t.mock.method(vehicle(), 'withReader', async (ctx, active, cancel, ms, run) =>
        run({ read: async (addr, did) => bdc.answer(did) }, active));
    await read();
    const id = session.source.files[0].id;
    const item = () => session.draft.items.get('ASP_BORDSTEINAUTOMATIK_DELTA');
    session.draft.set(item(), '60%');
    fs.writeFileSync(path.join(lib.library, id, 'original.ncd'), 'Invalid copy');
    fs.writeFileSync(path.join(lib.maps, bdc.cafd + '.json'), '{');
    await read();
    const replacement = session.source.files[0].id;
    assert.notEqual(replacement, id);
    assert.ok(warnings.some(w => w.includes('SHA-256')));
    assert.equal(session.failures.size, 0);
    assert(item().fresh && item().ready);
    assert.match(session.status(), /Imported definitions unavailable/);
    assert.equal(session.draft.proposed(item()), '60%');
    assert.deepEqual(lib.original(replacement), await bdc.raw());
    await read();
    assert.equal(session.source.files[0].id, replacement);
    assert.equal(session.draft.edits.length, 1);
});

async function changingVehicle(t) {
    const { data } = await boot(t, { expert: true });
    const { Session } = require(path.join(root, 'session'));
    const bdc = body(), head = hu();
    const rig = { key: 'car-' + '4'.repeat(64), second: 'car-' + '5'.repeat(64),
        bdc, head, units: [bdc.unit, head.unit], attempts: [] };
    const nav = { listen(fn) { this.change = fn; }, refresh() {}, foreground: () => true, activeTab: 0,
        stack: [{}], current() { return this.stack[this.stack.length - 1]; }, home() { this.stack.length = 1; },
        radio(title, choices, selected, fn) { this.choose = fn; },
        message(s) { this.note = s; }, pop() { this.stack.pop(); } };
    const lib = new Library(data);
    const s = new Session({ preview: true, log: { warn() {} } }, nav, () => lib, () => {});
    s.vehicleKey = async () => rig.key;
    t.mock.method(vehicle(), 'identify', async () => rig.units);
    t.mock.method(vehicle(), 'withReader', async (ctx, active, cancel, ms, run) =>
        run({ read: async (addr, did) => {
            rig.attempts.push(addr);
            if (rig.pauseBody && addr === bdc.unit.addr) await new Promise(resolve => cancel(resolve));
            if (rig.failHead && addr === head.unit.addr) throw new Error('Missing HU');
            return (addr === head.unit.addr ? head : bdc).answer(did);
        } }, active));
    const wait = () => waitFor(() => !s.job, () => 'new vehicle reading');
    const read = async retry => { s.start(retry); await wait(); };
    return Object.assign(rig, { nav, s, read, wait, mirror: () => s.draft.items.get('ASP_BORDSTEINAUTOMATIK_DELTA') });
}

test('a damaged second source leaves the previous draft intact and invalidates its open picker', async t => {
    const rig = await changingVehicle(t), { s, nav, mirror } = rig;
    await rig.read();
    const old = rig.key, file = path.join(s.garage().dir, rig.second + '.json');
    s.draft.set(mirror(), '60%');
    fs.writeFileSync(file, '{');
    const { Customize } = require(path.join(root, 'customize'));
    new Customize(nav, s, () => {}).picker(mirror());
    nav.stack.push({ category: 'doors' }, { transient: true });
    rig.key = rig.second;
    await rig.read();
    assert.equal(nav.stack.length, 1);
    assert.equal(s.source, null);
    assert.match(s.status(), /open this vehicle/);
    assert(!mirror().ready);
    nav.choose('50%');
    assert.match(nav.note, /Settings changed/);
    assert.deepEqual(s.garage().load(old).edits.map(e => e.choice), ['60%']);
    assert.equal(fs.readFileSync(file, 'utf8'), '{');
    rig.key = old;
    await rig.read();
    assert.equal(s.draft.proposed(mirror()), '60%');
});

test('an incompatible reading retires even on disk failure and the other sections still refresh', async t => {
    const rig = await changingVehicle(t), { s, bdc, head, mirror } = rig;
    await rig.read();
    s.draft.set(mirror(), '60%');
    rig.units = [{ ...bdc.unit, sgbd: 'FFFFFF' }, head.unit];
    const db = s.garage(), save = db.save.bind(db);
    let failed = false;
    t.mock.method(db, 'save', entry => {
        if (!failed) { failed = true; throw new Error('No space'); }
        return save(entry);
    });
    await rig.read();
    assert(failed);
    assert.match(s.status(), /save the updated list/);
    assert.equal(s.state, 'ready');
    assert(!mirror().ready);
    assert(!db.load(rig.key).files.some(f => f.cafd === bdc.cafd));
    assert.equal(s.draft.status(s.draft.edits[0]), 'unavailable');
    assert.deepEqual(s.draft.report(s.source).projections, []);
    assert(s.draft.items.get('VOLUME_POPUP_DISPLAY').fresh);
});

test('a retry interrupted after a vehicle switch resumes the full new check', async t => {
    const rig = await changingVehicle(t), { s, bdc, head, nav } = rig;
    rig.failHead = true;
    await rig.read();
    const retry = Array.from(s.failures.values()).find(f => f.cafd === head.cafd);
    assert(retry);
    rig.key = rig.second;
    rig.failHead = false;
    rig.pauseBody = true;
    rig.attempts.length = 0;
    s.start(retry);
    await waitFor(() => rig.attempts.includes(bdc.unit.addr), () => 'first new BDC attempt');
    nav.activeTab = 1; nav.change({}, true); await tick();
    rig.pauseBody = false; rig.attempts.length = 0;
    nav.activeTab = 0; nav.change({}, true);
    await rig.wait();
    assert.deepEqual(new Set(rig.attempts), new Set([bdc.unit.addr, head.unit.addr]));
    assert.equal(s.source.key, rig.second);
    assert(s.draft.items.get('VOLUME_POPUP_DISPLAY').fresh && rig.mirror().fresh);
});

test('Stop all explains a paused connection and the kit can resume it without initiating a new read', async t => {
    let release, attempts = 0, paused = false;
    const signals = { hasNative: () => true, proxy: () => {
        attempts++;
        return new Promise(resolve => { release = resolve; });
    }, on: async () => {}, onAvailable: async () => {}, call() { assert.fail('No requests while stopped'); } };
    const { ui } = await boot(t, { signals, kitFirstRows: () => [{
        label: 'Stop all', value: 'Resume', open() { paused = false; ui.panic(false); return null; }
    }] });
    await waitFor(() => ui.panic && release, () => 'opening link');
    paused = true;
    ui.panic(true); release({ shutdown() {} });
    await waitFor(() => ui.rows().some(r => r.title === 'Retry connection'), () => ui.info());
    assert.match(ui.info(), /Stop all.*Settings/);
    await ui.choose('Retry connection'); await tick();
    assert.equal(attempts, 1);
    await ui.switchTo(3);
    await ui.choose('Stop all');
    assert(!paused);
    assert(!ui.rows().some(r => r.title === 'Stop all'));
    await ui.switchTo(0);
    assert.doesNotMatch(ui.info(), /Stop all/);
    assert.equal(attempts, 1);
});
