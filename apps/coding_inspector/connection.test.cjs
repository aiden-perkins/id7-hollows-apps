'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot, root, waitFor, tick } = require('./test-ui.cjs');
const { body, hu, mockRead } = require('./synthetic.cjs');
const { Garage } = require(path.join(root, 'garage'));
const { Library } = require(path.join(root, 'library'));

const doors = 'Doors, Windows & Mirrors', amount = 'Reverse mirror tilt amount';
const header = n => 'Review changes (' + n + ')';
const includes = (ui, text) => ui.paint().labels.some(l => l.s === text);
const selections = (ui, page = ui.display.sheet.current()) => ui.display.sheet.view(page).rows;
const vinA = 'AAAAAAAAAAAAAAA12', vinB = 'BBBBBBBBBBBBBBB34';

// Simulate TASU response frames, including replies for unrelated traffic.
// All kit pacing, visibility checks and cancellation run unchanged.
function provider(reads) {
    const state = { reads, vin: vinA, calls: [], held: [], released: 0, failures: new Set(),
        hold: null, inventory: [], open: 0 };
    const reply = function(method, r) {
        assert.equal(method, 'sendTasuRequest');
        const target = r.targetAddress, [hi, lo] = r.udsData;
        const did = hi * 256 + lo;
        state.calls.push([target, r.serviceID, did]);
        if (r.serviceID === 0x19) {
            assert.equal(target, 0xdf);
            assert.deepEqual([...r.udsData], [2, 255]);
            setImmediate(() => { for (const [addr, data] of state.faults) this.emit(addr, data); });
            return 'NO_ERROR';
        }
        assert.equal(r.serviceID, 0x22);
        const answer = () => {
            if (target === 0xdf) {
                assert.equal(did, 0xf150);
                const units = state.inventory.length ? state.inventory :
                    [{ addr: 0x12, sgbd: '000001' }].concat(state.reads.map(r => r.unit));
                this.emit(0x21, [0x62, 0x12, 0x34, 0, 0, 0]);
                for (const u of units) this.emit(u.addr, [0x62, hi, lo, ...Buffer.from(u.sgbd, 'hex')]);
                return;
            }
            if (target === 0x12 && did === 0xf190) {
                this.emit(target, state.vin ? [0x62, hi, lo, ...Buffer.from(state.vin)] : [0x7f, 0x22, 0x31]);
                return;
            }
            if (state.failures.has(target)) { this.emit(target, [0x7f, 0x22, 0x22]); return; }
            const file = state.reads.find(d => d.unit.addr === target && d.blocks.has(did));
            this.emit(target, file ? file.answer(did) : [0x7f, 0x22, 0x31]);
        };
        if (state.hold && state.hold(target, did)) state.held.push(answer);
        else setImmediate(answer);
        return 'NO_ERROR';
    };
    state.signals = {
        hasNative: () => true,
        proxy: async () => { state.open++; return { callMethod: reply, shutdown() { state.released++; } }; },
        on: async (p, _, fn) => { p.emit = (addr, uds) => fn({ udsResponse: [0, 0, 0, 0, 0, 0, addr, 0, 0, ...uds] }); },
        onAvailable: async (_, fn) => fn(true), call: (p, ...args) => p.callMethod(...args)
    };
    state.done = n => waitFor(() => state.released >= n, () => 'proxy release ' + n + ' · ' + state.calls.length);
    return state;
}

async function reconnect(ui, state) {
    const n = state.released + 1;
    ui.focused = false; ui.focus('MAIN', false);
    ui.focused = true; ui.focus('MAIN', true);
    await state.done(n);
    await tick();
}

test('fresh identity, changed reading, rebase, verified match, different and unknown vehicles remain separate', async t => {
    const b = body(), state = provider([b]);
    const { ui, data } = await boot(t, { signals: state.signals });
    const library = new Library(data), db = new Garage(library);
    assert.match(ui.info(), /Checking vehicle/);
    await state.done(1);
    assert.deepEqual(state.calls.slice(0, 2), [[0xdf, 0x22, 0xf150], [0x12, 0x22, 0xf190]]);
    assert.equal(ui.findRow(doors).detail, '(BDC_BODY3)');
    await ui.choose(doors); await ui.choose(amount); await ui.choose('60%');
    const key = db.list().sources[0].key;
    assert.match(key, /^car-[a-f0-9]{64}$/);
    assert.equal(db.load(key).edits.length, 1);
    await reconnect(ui, state);
    assert.equal(library.list().files.length, 1);
    assert.equal(ui.findRow(amount).detail, '80% → 60%');
    b.set(0x311001, 70);
    await reconnect(ui, state);
    assert.equal(ui.findRow(amount).detail, 'Value changed');
    await ui.action(header(1)); await ui.choose(amount);
    assert.ok(includes(ui, 'CAR NOW') && includes(ui, '70%'));
    assert.ok(includes(ui, 'YOUR CHOICE') && includes(ui, '60%'));
    await ui.action('Keep my choice');
    assert.equal(ui.findRow(amount).detail, '70% → 60%');
    await ui.hardwareBack();
    b.set(0x311001, 60);
    await reconnect(ui, state);
    assert.equal(db.load(key).edits.length, 0);
    assert.equal(ui.findRow(amount).detail, '60%');
    assert.ok(!includes(ui, header(1)));
    await ui.choose(amount); await ui.choose('50%');
    state.vin = vinB;
    await reconnect(ui, state);
    assert.equal(ui.state(), 'Vehicle settings');
    assert.ok(!includes(ui, header(1)));
    assert.equal(db.load(key).edits.length, 1);
    assert.equal(db.list().sources.length, 2);
    state.vin = null;
    await reconnect(ui, state);
    assert.equal(ui.state(), 'Unconfirmed vehicle');
    assert.ok(!includes(ui, header(1)));
    state.vin = vinA;
    await reconnect(ui, state);
    assert.ok(includes(ui, header(1)));
    await ui.choose(doors);
    assert.equal(ui.findRow(amount).detail, '60% → 50%');
    for (const name of fs.readdirSync(db.dir)) {
        const text = fs.readFileSync(path.join(db.dir, name), 'utf8');
        assert.ok(!text.includes(vinA) && !text.includes(vinB));
    }
    assert.ok(state.calls.every(c => c[1] === 0x22));
});

test('section retry reads only the failed seat and restores focused row when its sibling arrives', async t => {
    const d = mockRead('2259', { 0x300000: 0xaa, 0x301100: 1 });
    const p = mockRead('225A', { 0x300000: 0x99, 0x301100: 1 });
    const state = provider([d, p]); state.failures.add(0x6e);
    const { ui } = await boot(t, { signals: state.signals });
    await state.done(1);
    await ui.choose('Seats & Seat Heating');
    const driver = 'Driver seat heating and ventilation memory';
    assert.equal(ui.findRow(driver).detail, 'Do not save');
    const n = state.calls.length;
    state.failures.clear();
    await ui.choose("Couldn't read passenger seat");
    ui.display.sheet.move(-1);
    await state.done(2);
    assert.equal(ui.findRow('Passenger seat heating and ventilation memory').detail, 'Do not save');
    assert.equal(selections(ui)[ui.display.sheet.current().focus].label, driver);
    assert.ok(state.calls.slice(n).every(([a]) => [0x12, 0xdf, 0x6e].includes(a)));
    assert.ok(!selections(ui).some(r => r.value === 'Retry'));
});

test('a suspended reply cannot save, send the next block or replace another tab', async t => {
    const state = provider([hu()]);
    state.hold = (a, d) => a === 0x63 && d === 0x3000;
    const { data, ui } = await boot(t, { signals: state.signals });
    await waitFor(() => state.held.length === 1, () => 'coding data request');
    await ui.switchTo(1);
    await state.done(1);
    const n = state.calls.length;
    state.held.shift()(); await tick(); await tick();
    assert.equal(state.calls.length, n);
    assert.equal(new Library(data).list().files.length, 0);
    assert.equal(ui.state(), 'Expert');
    state.hold = null;
    await ui.switchTo(0);
    await state.done(2);
    assert.ok(ui.findRow('iDrive & Infotainment'));
    assert.equal(new Library(data).list().files.length, 1);
});

test('a newly discovered unit on an unsupported revision does not look like connection failure', async t => {
    const state = provider([]);
    state.inventory = [{ addr: 0x63, sgbd: '999999' }];
    const { ui } = await boot(t, { signals: state.signals });
    await state.done(1);
    assert.match(ui.info(), /No supported settings found/);
    assert.deepEqual(ui.rows().map(r => r.title), ['View control units']);
    assert.equal(state.calls.length, 1);
});

test('fault scan groups missing modules and stores the original outcome for offline history', async t => {
    const state = provider([hu()]);
    state.faults = [[0x63, [0x59, 2, 0xff, 0x44, 0, 0x21, 9]]];
    const app = await boot(t, { signals: state.signals, expert: true }), { ui, data } = app;
    await ui.switchTo(2); await ui.choose('Fault codes');
    await waitFor(() => ui.info().includes('Saved to History'), () => ui.info());
    assert.match(ui.info(), /Incomplete · 1\/2 checked · 1 code/);
    assert.equal(state.calls.length, 2);
    assert.equal(state.released, 2);
    await ui.choose('Could not check');
    assert.equal(ui.rows()[0].detail, 'No response');
    await ui.hardwareBack();
    await ui.choose(ui.rows()[0].title);
    await ui.choose(ui.rows()[0].title);
    assert.ok(ui.state().includes('440021'));
    assert.equal(ui.findRow('Status byte').detail, '0x09');
    await ui.switchTo(2);
    await ui.choose('History');
    assert.equal(ui.rows().length, 1);
    const at = ui.rows()[0].title;
    await ui.choose(at);
    assert.ok(ui.info().includes(at));
    await ui.switchTo(2);
    state.faults = [[0x63, [0x59, 2, 0xff]], [0x12, [0x59, 2, 0xff]]];
    await ui.choose('Fault codes'); await ui.expect('No fault codes reported');
    assert.match(ui.info(), /Complete · 2\/2 checked · 0 codes/);
    const lib = new Library(data);
    assert.equal(lib.faultReports().length, 2);
    assert.equal(lib.vehicleReports().length, 0);
    assert.equal(new Garage(lib).list().sources.length, 0);
    assert.deepEqual(state.calls.map(c => c[1]), [0x22, 0x19, 0x22, 0x19]);
    assert.equal(state.open, state.released);
});
