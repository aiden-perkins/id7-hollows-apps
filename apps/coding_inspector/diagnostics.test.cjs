'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const root = process.env.CODING_INSPECTOR_JS || __dirname;
const packaged = fs.existsSync(path.join(root, 'kit/readonly-diag.js'));
const kit = packaged ? path.join(root, 'kit') : path.resolve(__dirname, '../../dist/coding_inspector/source/javascript/kit');

// Keep the kit's diagnostic link, frame filters and native call queue. No
// native binding or real provider can be reached from this synthetic link.
const load = Module._load;
let Vehicle, signals, Diagnostics, readings, decode;
try {
    Module._load = function(request, parent, main) {
        if (request === 'someip') return null;
        if (!packaged && parent && path.dirname(parent.filename) === root && request.startsWith('./kit/'))
            return load.call(this, path.join(kit, path.basename(request)), parent, main);
        return load.call(this, request, parent, main);
    };
    signals = require(path.join(kit, 'signals'));
    Vehicle = require(path.join(root, 'vehicle'));
    ({ Diagnostics, readings, decode } = require(path.join(root, 'diagnostics')));
} finally { Module._load = load; }

const tick = () => new Promise(resolve => setImmediate(resolve));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const open = () => true;
async function until(check) {
    const end = Date.now() + 4000;
    while (!check()) {
        if (Date.now() >= end) assert.fail('Timed out waiting for ' + check);
        await wait(5);
    }
}

function provider(reply, stopped = false) {
    const hooks = [], calls = [], handles = [], warnings = [];
    const handle = () => {
        const h = { closed: 0, shutdown() { this.closed++; } };
        handles.push(h);
        return h;
    };
    const ctx = {
        log: { info() {}, warn: m => warnings.push(m), error: m => warnings.push(m) },
        onPanic(fn) { hooks.push(fn); if (stopped) fn(true); },
        signals: {
            hasNative: () => true, on: signals.on, onAvailable: signals.onAvailable, call: signals.call,
            watch: async () => handle(),
            proxy: async () => Object.assign(handle(), {
                subscribe({ name, onReceive }) {
                    assert.equal(name, 'sendTasuResponse');
                    this.emit = (addr, uds) => onReceive({ udsResponse: [0, 0, 0, 0, 0, 0, addr, 0, 0, ...uds] });
                },
                subscribeToAvailability(fn) { this.available = fn; fn(true); },
                callMethod(method, req) {
                    calls.push([method, req.sourceAddress, req.targetAddress, req.serviceID,
                        req.subroutineID, req.udsDataLength, ...req.udsData]);
                    return reply(this, req) || 'NO_ERROR';
                }
            })
        }
    };
    return { ctx, calls, handles, hooks, warnings, panic(on) { stopped = on; hooks.forEach(fn => fn(on)); },
        released(n = 1) { assert.deepEqual(handles.map(h => h.closed), Array(3 * n).fill(1)); } };
}

function live(t, p) {
    let changed, page, visible = true;
    const nav = {
        listen(fn) { changed = fn; },
        current: () => page, foreground: () => visible,
        push(make, opts) { page = { ...opts, make }; changed(page, visible); return page; },
        refresh() { page.refreshes++; },
        show(on) { visible = on; changed(page, visible); }
    };
    const app = new Diagnostics(p.ctx, nav, () => assert.fail('Live readings must not write files'));
    t.after(() => app.stop());
    app.live();
    page.refreshes = 0;
    return { app, nav, page };
}

const samples = { 12: [0x10, 0x03], 13: [62], 5: [129], 66: [0x36, 0xB1] };
const values = ['1024.75 rpm', '62 km/h', '89 °C', '14.001 V'];
test('each PID needs the exact byte count, service, echo and valid data before it has a value', () => {
    assert.deepEqual(readings.map(d => d.pid), [12, 13, 5, 66]);
    for (const [i, d] of readings.entries()) {
        const bytes = [0x41, d.pid, ...samples[d.pid]];
        const good = decode(d, Buffer.from(bytes));
        assert.equal(good.text, values[i]);
        assert.ok(Number.isFinite(good.at));
        for (const bad of [null, undefined, [], bytes.slice(0, -1), [...bytes, 0], [0x7F, 1, 0x31],
            [0x62, ...bytes.slice(1)], [0x41, d.pid + 1, ...bytes.slice(2)],
            ...[-1, 256, 0.5, '1'].map(v => [...bytes.slice(0, -1), v])]) {
            const value = decode(d, bad);
            assert.ok(value.issue);
            assert.equal(value.text, undefined);
            assert.equal(value.at, undefined);
        }
    }
});

test('offline, preview and Stop all refuse all reads before opening a proxy', async t => {
    for (const reason of ['offline', 'preview', 'stopped']) {
        const p = provider(() => {}, reason === 'stopped');
        p.ctx.preview = reason === 'preview';
        p.ctx.signals.hasNative = () => reason !== 'offline';
        const why = reason === 'stopped' ? /Stop all/ : /unavailable/;
        await assert.rejects(Vehicle.readFaults(p.ctx, open), why);
        await assert.rejects(Vehicle.discover(p.ctx, open), why);
        const { app, page } = live(t, p);
        await until(() => !!page.failed);
        assert.match(page.failed, why);
        assert.equal(app.liveJob, null);
        assert.equal(page.make().at(4).label, 'Retry readings');
        assert.ok([...page.samples.values()].every(v => v.issue && !v.text));
        assert.equal(p.hooks.length, reason === 'stopped' ? 1 : 0);
        p.released(0);
    }
});

test('a cancelled connection shuts down even late proxy and guard subscriptions once', async () => {
    const p = provider(() => {}), pending = [];
    for (const key of ['watch', 'proxy']) {
        const acquire = p.ctx.signals[key];
        p.ctx.signals[key] = (...args) => new Promise(resolve => pending.push(() => resolve(acquire(...args))));
    }
    let cancel;
    const running = Vehicle.readFaults(p.ctx, open, fn => { cancel = fn; });
    await until(() => pending.length === 3);
    cancel();
    await assert.rejects(running, /closed/i);
    pending.forEach(resolve => resolve());
    await tick();
    p.released();
    assert.deepEqual(p.calls, []);
});

test('a startup deadline releases both guards when availability never arrives', async () => {
    const p = provider(() => {}), proxy = p.ctx.signals.proxy;
    p.ctx.signals.proxy = async () => Object.assign(await proxy(), { subscribeToAvailability(fn) { fn(false); } });
    await assert.rejects(Vehicle.withReader(p.ctx, open, null, 30, () => assert.fail('No provider')), /timed out/i);
    await tick();
    p.released();
    assert.deepEqual(p.calls, []);
});

test('a stalled proxy cannot leave the live page checking forever, even with no scan deadline', async t => {
    const p = provider(() => {}), proxy = p.ctx.signals.proxy;
    let release;
    p.ctx.signals.proxy = () => new Promise(resolve => { release = () => resolve(proxy()); });
    // Shorten the connection timer only. Keep the real scan and provider code.
    const schedule = global.setTimeout;
    const timer = t.mock.method(global, 'setTimeout', (fn, ms, ...args) => schedule(fn, ms === 11000 ? 30 : ms, ...args));
    const { app, page } = live(t, p);
    timer.mock.restore();
    assert.ok(timer.mock.calls.some(c => c.arguments[1] === 11000));
    await until(() => !!page.failed);
    assert.match(page.failed, /connection timed out/i);
    assert.equal(app.liveJob, null);
    release();
    await tick();
    p.released();
    assert.deepEqual(p.calls, []);
});

test('disconnects before dispatch and between live requests stop the queue and invalidate prior samples', async t => {
    const queued = provider(() => {});
    queued.ctx.signals.call = (...args) => {
        const result = signals.call(...args);
        queued.handles.find(h => h.available).available(false);
        return result;
    };
    await assert.rejects(Vehicle.readFaults(queued.ctx, open), /disconnected/);
    assert.deepEqual(queued.calls, []);
    queued.released();

    const p = provider((proxy, req) => {
        const [pid] = req.udsData;
        proxy.emit(0x12, [0x41, pid, ...samples[pid]]);
        proxy.available(false);
    });
    let enqueued = 0;
    p.ctx.signals.call = (...args) => { enqueued++; return signals.call(...args); };
    const { page } = live(t, p);
    await until(() => !!page.failed);
    assert.match(page.failed, /disconnected/);
    assert.equal(page.samples.get(12).stale, true);
    assert.equal(enqueued, 1);
    assert.equal(p.calls.length, 1);
    p.released();
});

test('only the exact functional fault request leaves the queue and only its replies reach the report', async () => {
    const p = provider(proxy => {
        proxy.emit(0x41, [0x62, 0xF1, 0x50, 1, 2, 3]);
        proxy.emit(0x42, [0x59, 0x17, 0xFF]);
        proxy.emit(0x43, [0x7F, 0x22, 0x31]);
        proxy.emit(0x12, [0x7F, 0x19, 0x78]);
        proxy.emit(0x12, [0x59, 2, 255, 1, 2, 3, 9]);
        proxy.emit(0x13, [0x59, 2, 255, 1]);
        proxy.emit(0x40, [0x7F, 0x19, 0x22]);
    });
    const replies = await Vehicle.readFaults(p.ctx, open);
    assert.deepEqual(p.calls, [['sendTasuRequest', 0xF2, 0xDF, 0x19, 0, 2, 2, 255]]);
    assert.deepEqual([...replies.keys()], [0x12, 0x13, 0x40]);
    const { buildReport } = require(path.join(root, 'fault-report'));
    const units = [0x12, 0x13, 0x40, 0x44].map(addr => ({ addr }));
    const report = buildReport(units, replies, { db: null });
    assert.deepEqual([report.complete, report.checked, report.answered, report.activeCount], [false, 1, 3, 1]);
    assert.equal(report.units[0].dtcs[0].code, '010203');
    p.released();
});

test('the fault gate rechecks the queued bytes and Stop all before native dispatch', async () => {
    for (const stop of [true, false]) {
        const p = provider(() => {});
        p.ctx.signals.call = (proxy, name, data, timeout) => {
            const result = signals.call(proxy, name, data, timeout);
            if (stop) p.panic(true);
            else data.udsData[1] = 0x0C;
            return result;
        };
        await assert.rejects(Vehicle.readFaults(p.ctx, open), stop ? /Stop all/ : /fault status/);
        await tick();
        p.released();
        assert.deepEqual(p.calls, []);
    }
});

test('live values expire, repeated data refreshes, and a malformed frame keeps the last good sample', async t => {
    const p = provider((proxy, req) => {
        const [pid] = req.udsData;
        proxy.emit(0x13, [0x41, pid, ...samples[pid].map(() => 0)]);
        proxy.emit(0x12, [0x41, pid + 1, ...samples[pid]]);
        proxy.emit(0x12, [0x41, pid, ...(p.calls.length === 5 ? [] : samples[pid])]);
    });
    const { page, nav, app } = live(t, p);
    await until(() => page.samples.size === 4);
    assert.deepEqual(p.calls, readings.map(d => ['sendTasuRequest', 0xF2, 0x12, 1, 0, 1, d.pid]));
    assert.deepEqual([...page.samples.values()].map(v => v.text), values);
    const engine = page.samples.get(12), speed = page.samples.get(13);
    speed.at -= 5000;
    const at = engine.at;
    await until(() => speed.stale && page.refreshes >= 2);
    assert.match(page.make().at(1).value, /^Stale/);
    await until(() => page.samples.get(13) !== speed);
    assert.ok(page.samples.get(13).at > speed.at);
    assert.deepEqual(page.samples.get(12), { text: values[0], at, stale: true });
    nav.show(false);
    await tick();
    assert.equal(app.liveJob, null);
    assert.ok([...page.samples.values()].every(v => v.stale));
    p.released();
});

test('focus loss closes a live request and ignores a late matching reply', async t => {
    let reply;
    const p = provider((proxy, req) => {
        const [pid] = req.udsData;
        const respond = () => proxy.emit(0x12, [0x41, pid, ...samples[pid]]);
        if (pid === 13) reply = respond;
        else respond();
    });
    const { page, nav } = live(t, p);
    await until(() => !!reply);
    nav.show(false);
    await tick();
    p.released();
    reply();
    await tick();
    assert.equal(p.calls.length, 2);
    assert.deepEqual([...page.samples.keys()], [12]);
    assert.equal(page.samples.get(12).stale, true);
    assert.equal(page.refreshes, 0);
});

test('Stop all cancels a busy retry and live readings resume only on explicit retry', async t => {
    const p = provider((proxy, req) => {
        if (p.calls.length === 1) return 'BUSY';
        const [pid] = req.udsData;
        proxy.emit(0x12, [0x41, pid, ...samples[pid]]);
    });
    const { nav, page, app } = live(t, p);
    await until(() => p.calls.length > 0);
    p.panic(true);
    await until(() => !!page.failed);
    assert.match(page.failed, /Stop all/);
    assert.equal(app.liveJob, null);
    p.panic(false);
    await wait(150);
    assert.equal(p.calls.length, 1);
    p.released();
    page.make().at(4).select();
    await until(() => page.samples.get(66).text);
    assert.equal(p.hooks.length, 1);
    assert.equal(p.calls.length, 5);
    nav.show(false);
    await tick();
    p.released(2);
});
