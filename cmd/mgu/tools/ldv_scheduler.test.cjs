'use strict';
// Run with node --test cmd/mgu/tools/ldv_scheduler.test.cjs. No SDK or vehicle required.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { compileFunction } = require('node:vm');
const { definitions } = require('../../../apps/live_data_viewer/definitions');
const { SampleVisit } = require('../../../apps/live_data_viewer/sample_visit');

const pressures = ['statusFuelHighActualAbsolute', 'fuelHighTargetAbsolute', 'statusBoostTargetAbsolute',
    'statusBoostActualAbsolute', 'oilPressureAbsolute'];
const timingDid = 0xF301;
const payloads = {
    0x4007: [0, 0], 0x64FD: [3, 232], 0xD69A: [0, 0, 0, 0], 0xDB33: [127, 250, 1, ...Array(8).fill(0)],
    0x586A: [2, 88], 0xDB29: [0, 0, 0, 0],
    0x58EF: [40, 0], 0x5837: [40, 0], 0x4AB0: [100, 0], 0x4205: [50, 0], 0x4436: [3, 232],
    0x4201: [101, 0], 0x6000: [100], 0xDC47: [0, 64], 0x580F: [105], 0x59D4: [50, 200],
    0xDB32: [0, 120, 0, 2, 0, 0, 0, 0], 0xDA2A: [6, 164, 5, 220], 0x4005: [0, 19],
    0x4A36: [0], 0x4B23: [0, 0], 0x4B24: [0, 0], 0x4B25: [0, 0], 0x4B30: [0, 0],
    0x4B31: [0, 0], 0x4B32: [0, 0], 0x4B33: [0, 0], 0x4B34: [0, 0],
    [timingDid]: [1, 0, 2, 0, 3, 0, 4, 0],
};
function positive({ dids }) {
    return [0x62, ...dids.flatMap(did => [did >> 8, did & 255, ...payloads[did]])];
}

// Only the kit boundary and time are simulated. Keep production tab selection,
// dispatch guards, decoding and sample accounting, without patching Node globals.
function fixture(t, { delay = 25, ackMs = 0, serial = false, nativeTemperatures = false, dropOverlap = false,
    refuse = () => false, reply = positive,
    call = (proxy, ...args) => proxy.callMethod(...args) } = {}) {
    let now = 10000, provider;
    const timers = new Set(), active = new Set(), requests = [], samples = [];
    function schedule(run, ms = 0) {
        const task = { run, at: now + ms };
        timers.add(task);
        return task;
    }
    async function advance(ms, until) {
        const end = now + ms;
        for (let count = 0; count < 1000; count++) {
            // Let the native acknowledgement and all its Promise continuations settle.
            await new Promise(setImmediate);
            if (until && until()) return;
            const next = [...timers].sort((a, b) => a.at - b.at)[0];
            if (!next || next.at > end) { now = end; return; }
            now = next.at;
            timers.delete(next);
            next.run();
        }
        assert.fail('Scheduler did not advance');
    }
    class Diag extends EventEmitter {
        constructor(signals) { super(); this.signals = signals; }
        async init() {
            provider = this;
            this.p = { callMethod: (_, request) => this.dispatch(request) };
            this.online(true);
        }
        online(value) { this.available = value; this.emit('available', value); }
        async send(ecu, sid, bytes) {
            const dids = [];
            for (let i = 0; i < bytes.length; i += 2) dids.push(bytes[i] * 256 + bytes[i + 1]);
            return this.signals.call(this.p, 'sendTasuRequest', { ecu, sid, dids });
        }
        dispatch(request) {
            request.at = now;
            request.waiting = [...active].map(r => r.ecu);
            request.busy = serial && active.size > 0 || refuse(request);
            requests.push(request);
            if (request.busy) return typeof request.busy === 'string' ? request.busy : '7';
            if (dropOverlap && active.size) { request.dropped = true; return '0'; }
            active.add(request);
            schedule(() => {
                active.delete(request);
                assert.equal(request.sid, 0x22);
                const uds = reply(request);
                if (uds) {
                    request.repliedAt = now;
                    this.emit('frame', { ecu: request.ecu, uds });
                }
            }, delay);
            return ackMs ? new Promise(resolve => schedule(() => resolve('0'), ackMs)) : '0';
        }
    }
    const modules = { './kit/diag': { Diag, NRC: {}, hex: n => n.toString(16) } };
    function load(name) {
        const filename = resolve(__dirname, '../../../apps/live_data_viewer', name + '.js');
        const local = createRequire(filename), mod = {};
        const source = readFileSync(filename, 'utf8');
        const run = compileFunction(source, ['require', 'module', 'Date', 'setTimeout', 'clearTimeout', 'setImmediate'], { filename });
        run(id => modules[id] || local(id), mod, { now: () => now }, schedule, timer => timers.delete(timer), schedule);
        return mod.exports;
    }
    modules['./diagnostic'] = load('diagnostic');
    const { Services } = load('services'), { Model } = load('model');
    const model = new Model({ loadSettings: () => ({}) }, () => {}, null, null, (id, at) => samples.push({ id, at }));
    const signals = { hasNative: () => true, call };
    if (nativeTemperatures) {
        signals.proxy = async () => ({ getValue: async field => {
            assert.equal(field, 'statusEngineTemperature');
            return { temperatureEngineDrive: 134, temperatureEngineOilDrive: 138 };
        } });
        signals.onAvailable = async (_, receive) => receive(true);
        signals.on = async (_, field, receive) => {
            if (field !== 'ExteriorTemperature') return;
            const outside = () => { receive({ temperatureExterior: 118 }); schedule(outside, 1000); };
            schedule(outside, 5);
        };
    }
    const services = new Services({ signals }, model);
    const { diagnostic } = services;
    t.after(() => services.close());
    return {
        advance, requests, samples, readings: model.readings,
        driving: (ids, background = []) => services.activate(ids, false, 'driving', background),
        status: ids => services.activate([], false, 'status', ids),
        timing: (verifiedBytes, canDispatch = () => true) => diagnostic.requestTiming(diagnostic.timingConnection,
            0x12, 0x22, [timingDid >> 8, timingDid & 255], 1200, canDispatch, null, { verifiedBytes }),
        online: value => provider.online(value),
        frame: (request, uds = positive(request)) => provider.emit('frame', { ecu: request.ecu, uds }),
    };
}

test('80 ms Car Status reads sustain every raw pressure and PSI timestamp while rendering is idle', async t => {
    const f = fixture(t, { delay: 80, nativeTemperatures: true });
    const psi = pressures.map(id => id.replace(/Absolute$/, ''));
    const temperatures = ['oil', 'coolant', 'transmission2', 'rearDifferential',
        'preThrottleAir', 'chargeAirBank2', 'iatBank1', 'iatBank2', 'outsideStatus'];
    f.status([...psi, ...temperatures]);
    await f.advance(15000);
    const start = f.samples.length;
    for (let i = 0; i < 10; i++) await f.advance(5000);
    const times = id => f.samples.slice(start).filter(s => s.id === id).map(s => s.at);
    for (const [i, id] of pressures.entries()) {
        const raw = times(id);
        assert.equal(raw.length, 500, id);
        assert.deepEqual(times(psi[i]), raw);
        assert.ok(raw.every((at, j) => !j || at - raw[j - 1] === 100), id);
    }
    for (const id of temperatures) assert.equal(times(id).length, 50, id);
    assert.equal(times('statusAmbientPressure').length, 10);
});

test('a refused overlap keeps its place and further reads serialize', async t => {
    const f = fixture(t, { serial: true, delay: 200 });
    f.driving(['rearAxle', 'kickdown', 'swayFrontMotorActual', 'swayRearMotorActual']);
    await f.advance(1800);
    const admitted = f.requests.filter(r => !r.busy);
    assert.equal(f.requests.length - admitted.length, 1);
    assert.equal(new Set(admitted.slice(0, 4).map(r => r.ecu)).size, 4);
    assert.ok(admitted.length >= 8);
    assert.ok(admitted.every((r, i) => !i || r.at - admitted[i - 1].at >= 200));
});

const mixedTiming = r => r.dids.includes(timingDid) && r.dids.length > 1;
const pressurePair = pressures.slice(0, 2).sort();
const samplesAt = (f, at) => f.samples.filter(s => s.at === at).map(s => s.id).sort();
const counters = Array.from({ length: 8 }, (_, i) => 'misfire' + (i + 1));
const fullStatus = [...pressures, 'rearDifferential', 'transmission2', 'preThrottleAir', 'iatBank1',
    'iatBank2', 'chargeAirBank2', 'knockDme1', ...counters];

async function recurringTiming(f, seconds) {
    let pending, active = false;
    for (let i = 0; i < seconds * 2; i++) {
        if (!active) {
            active = true;
            pending = f.timing(8).then(() => { active = false; });
        }
        await f.advance(500);
    }
    await f.advance(5000, () => !active);
    assert.equal(active, false);
    await pending;
}

test('native busy on a combined read cools down that combination only', async t => {
    const f = fixture(t, { delay: 80, refuse: mixedTiming });
    f.status(pressurePair);
    await f.advance(1500);
    await recurringTiming(f, 20);
    assert.equal(f.requests.filter(mixedTiming).length, 1);
    for (const id of pressurePair) assert.ok(f.samples.filter(s => s.at > 11500 && s.id === id).length >= 198);
    assert.ok(f.requests.filter(r => r.dids[0] === timingDid && r.repliedAt).length >= 38);
});

test('a waiting timing poll cannot prevent ordinary packets from growing', async t => {
    const f = fixture(t, { delay: 200, serial: true });
    f.status(fullStatus);
    await f.advance(1000);
    await recurringTiming(f, 60);
    const working = f.requests.filter(r => r.repliedAt);
    for (const size of [9, 10, 11, 12]) {
        const first = working.find(r => r.dids.length === size);
        assert.ok(first && !mixedTiming(first), 'try ' + size + ' fields separately first');
    }
    for (const id of counters) assert.ok(f.samples.filter(s => s.id === id && s.at > 30000).length >= 25, id);
});

test('missing ordinary fields in a mixed reply immediately resume at the proven size', async t => {
    const f = fixture(t, { delay: 80, reply: r => mixedTiming(r) ? positive({ dids: [timingDid] }) : positive(r) });
    f.status(pressures);
    await f.advance(1500);
    const poll = f.timing(8);
    await f.advance(10000);
    const mixed = f.requests.find(mixedTiming);
    assert.equal((await poll).receivedAt, mixed.repliedAt);
    assert.deepEqual(samplesAt(f, mixed.repliedAt), []);
    for (const id of pressures) assert.ok(f.samples.filter(s => s.at > 11500 && s.id === id).length >= 98, id);
});

test('only verified timing and pressure reads combine, and both await native acceptance', async t => {
    const f = fixture(t, { delay: 60, ackMs: 120 });
    f.status(pressurePair);
    await f.advance(5);
    const verify = f.timing();
    await f.advance(1000);
    const width = (await verify).uds.length - 3;
    for (const did of [0x58EF, 0x5837, timingDid]) {
        assert.deepEqual(f.requests.find(r => r.dids.includes(did))?.dids, [did]);
    }

    let timing;
    const poll = f.timing(width).then(r => { timing = r; });
    await f.advance(1000, () => f.requests.some(r => mixedTiming(r) && r.repliedAt));
    const packet = f.requests.find(mixedTiming);
    assert.ok(packet?.repliedAt);
    assert.equal(timing, undefined);
    assert.deepEqual(samplesAt(f, packet.repliedAt), []);
    await f.advance(120);
    await poll;
    assert.deepEqual(timing.uds, positive({ dids: [timingDid] }));
    assert.equal(timing.receivedAt, packet.repliedAt);
    assert.deepEqual(samplesAt(f, packet.repliedAt), pressurePair);
});

for (const failure of ['omitted', 'refused']) {
    test('timing read retries separately and preserves pressure batching when ' + failure, async t => {
        const f = fixture(t, { delay: 120, reply(r) {
            if (!mixedTiming(r)) return positive(r);
            if (failure === 'refused') return [0x7F, 0x22, 0x13];
            return positive({ dids: r.dids.filter(did => did !== timingDid) });
        } });
        f.status(pressurePair);
        await f.advance(500);
        const poll = f.timing(8);
        await f.advance(3000);
        const packets = f.requests.filter(r => r.dids.includes(timingDid));
        assert.equal(packets.length, 2);
        const [combined, retry] = packets;
        assert.ok(mixedTiming(combined));
        assert.deepEqual(samplesAt(f, combined.repliedAt), failure === 'omitted' ? pressurePair : []);
        assert.deepEqual(retry.dids, [timingDid]);
        assert.equal((await poll).receivedAt, retry.repliedAt);
        const later = f.requests.find(r => r.at > retry.at && r.dids.length === 2 && r.repliedAt);
        assert.deepEqual(samplesAt(f, later?.repliedAt), pressurePair);
    });
}

test('cancelling an in-flight timing poll preserves both pressure deliveries', async t => {
    const f = fixture(t, { delay: 120 });
    f.status(pressurePair);
    await f.advance(500);
    let active = true;
    const cancelled = assert.rejects(f.timing(8, () => active), { kind: 'cancelled' });
    await f.advance(1000, () => f.requests.some(mixedTiming));
    active = false;
    await f.advance(500);
    await cancelled;
    const packets = f.requests.filter(r => r.dids.includes(timingDid));
    assert.equal(packets.length, 1);
    assert.deepEqual(samplesAt(f, packets[0].repliedAt), pressurePair);
});

test('an expired mixed reply cannot complete the smaller retry that it contains', async t => {
    let expired;
    const f = fixture(t, { delay: 120, reply(r) {
        if (!expired && mixedTiming(r)) { expired = r; return null; }
        return positive(r);
    } });
    f.status(pressurePair);
    await f.advance(500);
    const poll = f.timing(8);
    await f.advance(2000, () => expired && f.requests.at(-1).at >= expired.at + 1200);
    const retry = f.requests.at(-1);
    assert.deepEqual(retry.dids, expired.dids.filter(did => did !== timingDid));
    const count = f.requests.length;
    f.frame(expired);
    await f.advance(5);
    assert.equal(f.requests.length, count);
    await f.advance(2000);
    assert.deepEqual(samplesAt(f, retry.repliedAt), pressurePair);
    assert.deepEqual((await poll).uds, positive({ dids: [timingDid] }));
});

test('a single byte of a late second identifier cannot extend a verified single field', async t => {
    let expired;
    const f = fixture(t, { delay: 120, reply(r) {
        if (!expired && mixedTiming(r)) { expired = r; return null; }
        return positive(r);
    } });
    f.status(pressurePair.slice(0, 1));
    await f.advance(500);
    const poll = f.timing(8);
    await f.advance(2000, () => expired && f.requests.at(-1).at >= expired.at + 1200);
    const retry = f.requests.at(-1), count = f.samples.length;
    assert.deepEqual(retry.dids, expired.dids.slice(0, 1));
    f.frame(expired, positive(expired).slice(0, 6));
    await f.advance(10);
    assert.equal(f.samples.length, count);
    await f.advance(1500);
    assert.equal((await poll).uds.length, 11);
    assert.deepEqual(samplesAt(f, retry.repliedAt), pressurePair.slice(0, 1));
});

test('a rapid availability bounce drains only the outstanding controller before rediscovery', async t => {
    const f = fixture(t, { delay: 120 });
    f.status(pressurePair);
    await f.advance(500);
    const poll = assert.rejects(f.timing(8), { kind: 'connection' });
    await f.advance(300, () => f.requests.some(mixedTiming));
    const expired = f.requests.find(mixedTiming);
    await f.advance(20);
    f.online(false);
    f.online(true);
    f.frame(expired, [0x62]);
    f.frame(expired, [0x62, 0x40, 0x07, 0, 0]);
    f.frame(expired, [0x7F, 0x22, 0x78]);
    f.status([...pressurePair, 'transmission2']);
    const before = f.samples.length;
    await f.advance(110);
    assert.equal(f.samples.length, before);
    await f.advance(900);
    await poll;
    const next = f.requests.filter(r => r.at > expired.at);
    assert.ok(next.find(r => r.ecu === 0x18).at < expired.repliedAt);
    assert.ok(next.find(r => r.ecu === 0x12).at >= expired.repliedAt);
    for (const id of pressurePair) assert.ok(f.samples.some(s => s.id === id && s.at > expired.repliedAt));
});

test('a late packet is still recognized after both of its original decoders retired', async t => {
    let expired;
    const f = fixture(t, { delay: 120, reply(r) {
        if (!expired && mixedTiming(r)) { expired = r; return null; }
        return positive(r);
    } });
    f.status(pressurePair);
    await f.advance(500);
    const poll = f.timing(8);
    await f.advance(300, () => !!expired);
    f.driving(['kickdown']);
    await f.advance(10);
    f.status(pressurePair);
    await f.advance(1500, () => f.requests.at(-1).at >= expired.at + 1200);
    const retry = f.requests.at(-1);
    assert.deepEqual(retry.dids, expired.dids.slice(0, 1));
    const before = f.samples.length;
    f.frame(expired);
    await f.advance(10);
    assert.equal(f.samples.length, before);
    await f.advance(1500);
    assert.equal((await poll).uds.length, 11);
    assert.ok(f.requests.some(r => r.at > retry.at && r.dids.length === 2 && r.repliedAt &&
        samplesAt(f, r.repliedAt).length === 2));
});

test('a blocked kit lane settles unsent timing work and skips the expired call on recovery', async t => {
    let resume;
    const f = fixture(t, { call(proxy, method, r) {
        if (!r.dids.includes(timingDid)) return proxy.callMethod(method, r);
        return new Promise((resolveCall, rejectCall) => {
            resume = () => {
                try { resolveCall(proxy.callMethod(method, r)); }
                catch (error) { rejectCall(error); }
            };
        });
    } });
    f.driving(['kickdown']);
    await f.advance(100);
    let failure;
    const poll = f.timing().catch(e => { failure = e; });
    await f.advance(1600);
    assert.equal(failure?.kind, 'queue');
    assert.equal(failure.dispatched, false);
    await poll;
    await assert.rejects(f.timing(), { kind: 'queue', dispatched: false });
    const count = f.requests.length;
    resume();
    await f.advance(350);
    assert.ok(f.requests.length > count);
    assert.ok(f.requests.every(r => !r.dids.includes(timingDid)));
});

test('independent ECU waits overlap while native calls and same-ECU reads stay serialized', async t => {
    const f = fixture(t, { delay: 180, ackMs: 10 });
    f.driving(['kickdown', 'exhaustRight', 'rearAxle', 'swayFrontMotorActual']);
    await f.advance(1200);
    assert.ok(f.requests.some(r => r.waiting.length));
    assert.ok(f.requests.every(r => !r.waiting.includes(r.ecu)));
    assert.ok(f.requests.every((r, i) => !i || r.at - f.requests[i - 1].at >= 10));
});

for (const delay of [120, 340]) {
    test('a provider that drops acknowledged overlap still serves both ECUs at ' + delay + ' ms', async t => {
        const f = fixture(t, { dropOverlap: true, delay });
        f.driving(['rearAxle', 'kickdown']);
        await f.advance(20000);
        assert.ok(f.requests.some(r => r.dropped));
        for (const id of ['rearAxle', 'kickdown']) {
            const readings = f.samples.filter(s => s.id === id && s.at >= 20000);
            assert.ok(readings.length >= Math.floor(9000 / (2 * delay)), id + ' lost its turn');
        }
        assert.ok(f.requests.filter(r => r.dropped).length <= 2);
    });
}

test('rechecking a refused DME batch gives independent Driving gauges turns', async t => {
    let refused;
    const f = fixture(t, { serial: true, delay: 200, reply(r) {
        if (!refused && r.dids.length >= 4) { refused = r; return [0x7F, 0x22, 0x31]; }
        return positive(r);
    } });
    f.driving(['rearAxle', 'kickdown', 'swayFrontMotorActual'], pressures);
    await f.advance(20000);
    assert.ok(refused, 'expected a learned multi-DID packet');
    const recovery = f.requests.slice(f.requests.indexOf(refused) + 1).filter(r => !r.busy);
    assert.ok(recovery.slice(0, refused.dids.length).some(r => r.ecu !== refused.ecu),
        'a single DME should not block all other targets for the entire recheck');
    for (const did of refused.dids) assert.ok(recovery.some(r => r.dids.includes(did)));
});

test('a busy provider cannot reserve every serial read for the same controller', async t => {
    const f = fixture(t, { serial: true, delay: 200, refuse: r => r.ecu === 0x25 && r.at < 16000 });
    const healthy = ['rearAxle', 'kickdown', 'swayRearMotorActual'];
    f.driving([...healthy, 'swayFrontMotorActual']);
    await f.advance(12500);
    for (const id of healthy) {
        const duringFailure = f.samples.filter(s => s.id === id && s.at < 16000);
        assert.ok(duringFailure.length >= 6, id);
    }
    const recovered = f.samples.filter(s => s.id === 'swayFrontMotorActual');
    assert.ok(recovered.length && recovered[0].at >= 16000);
    assert.ok(f.requests.filter(r => r.busy).length < 12);
});

test('a short busy burst does not dismantle a proven packet', async t => {
    let refused = 0;
    const f = fixture(t, { delay: 80, refuse: r => {
        if (r.at < 13000 || r.dids.length !== pressures.length || refused >= 2) return false;
        refused++;
        return true;
    } });
    f.status(pressures);
    await f.advance(7000);
    assert.equal(refused, 2);
    const first = f.requests.findIndex(r => r.busy);
    const resumed = f.requests.slice(first).find(r => !r.busy);
    assert.equal(resumed.dids.length, pressures.length);
    assert.ok(resumed.at < f.requests[first].at + 700);
    assert.deepEqual(samplesAt(f, resumed.repliedAt), [...pressures].sort());
});

test('a timeout during packet isolation still gives a learned fast field an early retry', async t => {
    let rejected, lost;
    const f = fixture(t, { delay: 80, reply(r) {
        if (!rejected && r.at > 11500 && r.dids.length === 2) {
            rejected = r;
            return [0x7F, 0x22, 0x31];
        }
        if (rejected && !lost && r.dids[0] === 0x4007 && r.dids.length === 1) {
            lost = r;
            return null;
        }
        return positive(r);
    } });
    f.driving(['kickdown', 'exhaustRight']);
    await f.advance(7000);
    assert.ok(rejected && lost);
    const next = f.samples.find(s => s.at > lost.at && s.id === 'kickdown');
    assert.ok(next && next.at >= lost.at + 2000 && next.at < lost.at + 2500);
});

for (const verdict of ['7', 'INVALID_LENGTH']) test('ordinary packets adapt to native refusal ' + verdict, async t => {
    const f = fixture(t, { delay: 80, refuse: r => r.dids.length > 2 && verdict });
    f.status(pressures);
    await f.advance(15000);
    for (const id of pressures) assert.ok(f.samples.filter(s => s.id === id && s.at > 20000).length >= 22, id);
    assert.ok(f.requests.some(r => r.busy));
    assert.ok(f.requests.filter(r => r.at > 20000).every(r => r.dids.length <= 2));
});

test('a recurring busy field in a learned batch yields to healthy fields on the same ECU', async t => {
    const f = fixture(t, { delay: 40, reply: r => r.at >= 11000 && r.dids.includes(0x5837) ?
        [0x7F, 0x22, 0x21] : positive(r) });
    f.status(pressures);
    await f.advance(6500);
    assert.ok(f.requests.some(r => r.at < 11000 && r.dids.length === pressures.length));
    assert.ok(f.requests.some(r => r.at >= 11000 && r.dids.length === 1 && r.dids[0] === 0x5837));
    for (const id of pressures) {
        const later = f.samples.filter(s => s.at >= 12500 && s.id === id);
        if (id === 'fuelHighTargetAbsolute') assert.equal(later.length, 0);
        else assert.ok(later.length >= 32, id);
    }
});

test('a shared damper request counts repeated measurements and validates each valve', async t => {
    const data = Array(56).fill(0);
    data[52] = 0xFF; // Front left compression only.
    const f = fixture(t, { reply: () => [0x62, 0xDC, 0x75, ...data] });
    const valves = definitions.filter(d => d.diag?.did === 0xDC75).map(d => d.id);
    f.driving(valves);
    await f.advance(275);
    assert.equal(valves.length, 8);
    const arrivals = f.requests.filter(r => r.repliedAt !== undefined).map(r => r.repliedAt);
    assert.ok(arrivals.length >= 2);
    for (const r of f.requests) assert.deepEqual(r.dids, [0xDC75]);
    for (const id of valves) {
        const expected = id === 'damperCompressionFLH' ? [] : arrivals;
        assert.deepEqual(f.samples.filter(s => s.id === id).map(s => s.at), expected, id);
    }
});

test('a packet cap and short final field preserve complete pressure measurements', async t => {
    let refused, partial;
    const f = fixture(t, { delay: 20, reply(r) {
        if (r.dids.length > 2) { refused ||= r; return [0x7F, 0x22, 0x13]; }
        if (refused && !partial && r.dids.length === 2) { partial = r; return positive(r).slice(0, -1); }
        return positive(r);
    } });
    f.status(pressures.slice(0, 3));
    await f.advance(800);
    assert.ok(refused && partial);
    const later = f.requests.slice(f.requests.indexOf(refused) + 1);
    assert.ok(later.every(r => r.dids.length <= 2));
    const [complete, missing] = partial.dids;
    const at = partial.repliedAt;
    const idOf = did => definitions.find(d => d.diag?.did === did).id;
    assert.deepEqual(f.samples.filter(s => s.at === at).map(s => s.id), [idOf(complete)]);
    assert.ok(later.some(r => r.at >= at && r.dids.length === 1 && r.dids[0] === missing));
    assert.ok(f.samples.some(s => s.at > at && s.id === idOf(missing)));
});

for (const outcome of ['accepted', 'refused', 'partial', 'silent', 'native busy', 'native rejection']) {
    test('a larger Car Status read on a saturated link is ' + outcome, async t => {
        let trial;
        const f = fixture(t, { serial: true, delay: 200, refuse(r) {
            if (r.dids.length <= 8 || !outcome.startsWith('native')) return false;
            trial ||= r;
            return outcome === 'native busy' ? '7' : 'INVALID_LENGTH';
        }, reply(r) {
            if (r.dids.length > 8 && !trial) {
                trial = r;
                if (outcome === 'refused') return [0x7F, 0x22, 0x13];
                if (outcome === 'partial') return positive({ dids: r.dids.slice(0, -1) });
                if (outcome === 'silent') return null;
            }
            return positive(r);
        } });
        f.status(fullStatus);
        await f.advance(49000);
        assert.ok(trial);
        const packets = f.requests.filter(r => r.ecu === 0x12 && (!r.busy || r.dids.length > 8));
        const index = packets.indexOf(trial);
        assert.ok(packets.slice(0, index).some(r => r.dids.length === 8));
        assert.equal(trial.dids.length, 9);
        const later = packets.slice(index + 1);
        if (outcome === 'accepted') {
            const sizes = later.filter(r => r.dids.length > 9).map(r => r.dids.length);
            assert.deepEqual([...new Set(sizes)], [10, 11, 12]);
        } else {
            assert.ok(later.every(r => r.dids.length <= 8));
            assert.ok(later.some(r => r.dids.length === 8 && r.at < trial.at + 3500));
            if (outcome === 'partial') {
                const missing = definitions.find(d => d.diag?.did === trial.dids.at(-1)).id;
                assert.ok(!samplesAt(f, trial.repliedAt).includes(missing));
            } else if (outcome === 'refused') assert.deepEqual(samplesAt(f, trial.repliedAt), []);
        }
        for (const id of [...pressures, ...counters]) {
            assert.ok(f.samples.some(s => s.at > trial.at && s.id === id), id + ' failed to recover');
        }
    });
}

test('tab return reuses verified widths and reconnect discards them and ignores late frames', async t => {
    const f = fixture(t);
    const ids = ['kickdown', 'exhaustRight'];
    f.driving(ids);
    await f.advance(750);
    assert.ok(f.requests.some(r => r.dids.length === 2));
    f.status([pressures[0]]);
    await f.advance(80);
    const start = f.requests.length, count = f.samples.length;
    f.driving(ids, [pressures[0]]);
    await f.advance(5);
    assert.ok([0x4007, 0x64FD].every(did => f.requests[start].dids.includes(did)));
    f.online(false);
    await f.advance(40);
    assert.equal(f.samples.length, count);
    const reconnect = f.requests.length;
    f.online(true);
    await f.advance(300);
    for (const did of [0x4007, 0x64FD]) {
        const first = f.requests.slice(reconnect).find(r => r.dids.includes(did));
        assert.deepEqual(first?.dids, [did], 'relearn each width on the new connection');
    }
    for (const id of ids) assert.ok(f.samples.slice(count).some(s => s.id === id));
});

test('one lost steering sample recovers without the full unsupported-field delay', async t => {
    let lost;
    const f = fixture(t, { delay: 80, reply(r) {
        if (r.ecu === 0x2B && r.at >= 10500 && !lost) { lost = r; return null; }
        return positive(r);
    } });
    f.driving(['rearAxle', 'kickdown']);
    await f.advance(3500);
    assert.ok(lost);
    const next = f.samples.find(s => s.id === 'rearAxle' && s.at > lost.at);
    assert.ok(next && next.at - lost.at >= 2000 && next.at - lost.at < 2300);
    assert.ok(f.samples.filter(s => s.id === 'kickdown' && s.at > lost.at && s.at < next.at).length >= 18);
});

test('axle inputs realign after a lost reply without displacing the other Driving gauges', async t => {
    let lost;
    const f = fixture(t, { serial: true, delay: 340, reply(r) {
        if (r.ecu === 0x19 && r.at > 14000 && !lost) { lost = r; return null; }
        return positive(r);
    } });
    const ids = ['rearAxle', 'kickdown', 'swayFrontMotorActual', 'swayRearMotorActual', 'rearDiffLockTorque'];
    f.driving([...ids, 'frontPower']);
    await f.advance(28000);
    assert.ok(lost);
    const times = id => f.samples.filter(s => s.id === id && s.at > lost.at + 5000).map(s => s.at);
    for (const id of [...ids, 'lmvFrontTorque', 'gearboxOutputRpm', 'frontPower']) {
        const seen = times(id);
        assert.ok(seen.length >= 5, id + ' only received ' + seen.length);
        assert.ok(seen.every((at, i) => !i || at - seen[i - 1] < 3500), id);
    }
});

test('a shared five-second DME poll spaces kickdown without displacing slower chassis reads', async t => {
    const f = fixture(t, { serial: true, delay: 300 });
    const chassis = ['rearAxle', 'swayFrontMotorActual', 'swayRearMotorActual', 'rearDiffLockTorque'];
    f.driving([...chassis, 'kickdown', 'brakePressure', 'frontPower', 'transmission2', 'voltage']);
    await f.advance(60000);
    const times = id => f.samples.filter(s => s.id === id && s.at > 20000).map(s => s.at);
    assert.ok(f.requests.some(r => r.dids.includes(0x586A) && r.dids.includes(0x4007)));
    assert.equal(times('voltage').length, 10);
    const kicks = times('kickdown');
    assert.ok(kicks.length >= 20);
    assert.ok(kicks.every((at, i) => !i || at - kicks[i - 1] <= 3000));
    for (const id of [...chassis, 'brakePressure', 'frontPower']) assert.ok(times(id).length >= 15, id);
});

test('kickdown spacing yields to overdue chassis reads with a delayed acknowledgement', async t => {
    const f = fixture(t, { serial: true, delay: 202, ackMs: 315, reply(r) {
        if (r.ecu === 0x18 && r.dids.length > 1) return [0x7F, 0x22, 0x13];
        if (r.ecu === 0x76) return [0x62, 0xDC, 0x75, ...Array(48).fill(1), ...Array(8).fill(2)];
        return positive(r);
    } });
    const chassis = ['rearAxle', 'swayFrontMotorActual', 'swayRearMotorActual', 'rearDiffLockTorque',
        'brakePressure', 'damperCompressionFLH', 'frontPower'];
    f.driving([...chassis, 'kickdown', 'voltage', 'transmission2'], fullStatus);
    await f.advance(60000);
    const count = id => f.samples.filter(s => s.id === id && s.at > 20000).length;
    for (const id of chassis) assert.ok(count(id) >= 10, id);
    assert.ok(count('kickdown') >= 15);
    assert.equal(count('voltage'), 10);
    assert.ok(f.requests.every((r, i) => !i || r.at - f.requests[i - 1].at >= 315));
});

test('periodic gearbox packets do not give torque an extra turn for each shaft reading', async t => {
    const f = fixture(t, { serial: true, delay: 210 });
    const ids = ['rearAxle', 'kickdown', 'swayFrontMotorActual', 'swayRearMotorActual', 'rearDiffLockTorque'];
    f.driving([...ids, 'frontPower', 'transmission2']);
    await f.advance(28000);
    const count = id => f.samples.filter(s => s.id === id && s.at > 18000).length;
    const chassis = ids.map(count);
    assert.ok(f.requests.some(r => r.dids.includes(0x6000) && r.dids.includes(0xDA2A)));
    assert.ok(count('transmission2') >= 19);
    assert.ok(Math.min(...chassis) >= 10);
    assert.ok(count('lmvFrontTorque') <= Math.max(...chassis) + 1);
    assert.ok(count('frontPower') >= count('lmvFrontTorque') - 1);
});

test('refused overlap probes preserve both serial handoff intervals', () => {
    const visit = new SampleVisit('driving', [], 0);
    function done(startedAt, depth, accepted, shared) {
        const receivedAt = startedAt + 200;
        visit.request({ accepted, queuedAt: startedAt, startedAt, depth, shared, answer: { receivedAt } },
            accepted ? null : { busy: true }, receivedAt);
    }
    done(0, 1, true, false);
    done(230, 2, false, true);
    done(220, 1, true, true);
    done(450, 1, true, false);
    const output = [];
    visit.log({ info: text => output.push(text) }, 1500);
    assert.match(output[0], /accepted\/s=2\.00 peak=1 .*busy=1 .*serial gap ms \(mean\/max\)=25\.0\/30/);
});

test('a silent ECU releases the link and its expired reply cannot publish', async t => {
    const f = fixture(t, { reply: r => r.ecu === 0x2B ? null : positive(r) });
    f.driving(['rearAxle', 'kickdown']);
    await f.advance(2000);
    const expired = f.requests.find(r => r.ecu === 0x2B);
    assert.ok(expired && f.samples.some(s => s.id === 'kickdown' && s.at >= expired.at + 1000));
    f.frame(expired);
    assert.equal(f.readings.rearAxle.validSamples, 0);
});
