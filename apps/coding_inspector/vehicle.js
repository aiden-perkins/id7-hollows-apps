'use strict';
const { ReadOnlyDiag } = require('./kit/readonly-diag');
const { Diag } = require('./kit/diag');
const { ECU } = require('./kit/ecus');
const gates = new WeakMap();

function stopGate(ctx) {
    if (!gates.has(ctx)) {
        const gate = { stopped: false, active: new Set() };
        gates.set(ctx, gate);
        if (ctx.onPanic) ctx.onPanic(on => {
            gate.stopped = on;
            if (on) for (const cancel of gate.active) cancel();
            if (gate.listener) gate.listener(on);
        });
    }
    return gates.get(ctx);
}

function faultRequest(method, data) {
    return method === 'sendTasuRequest' && data && data.sourceAddress === 0xf2 &&
        data.targetAddress === 0xdf && data.serviceID === 0x19 && data.subroutineID === 0 &&
        data.udsDataLength === 2 && Buffer.isBuffer(data.udsData) && data.udsData.length === 2 &&
        data.udsData[0] === 2 && data.udsData[1] === 0xff;
}

// Front MGU proxy and enum names from the factory OAP coding consumer. Keep
// an unrecognized value numeric so newer firmware cannot select an old label.
const FLAGS = [
    { label: 'Navigation variant', proxy: 'CodingNavigationProxy', getter: 'getNAVI_VARIANTE',
        names: { 0: 'No navigation', 1: 'Europe', 2: 'US', 3: 'Japan', 4: 'China', 5: 'Korea',
            6: 'Hong Kong', 7: 'Taiwan', 9: 'Navigation preparation', 10: 'TV without navigation' } },
    { label: 'Telematics ECU type', proxy: 'CodingTelematicsProxy', getter: 'getTELEMATIC_ECU',
        names: { 0: 'Inactive', 1: 'TCB', 2: 'TPL', 3: 'ATM', 4: 'ATM 2' } }
];

function localCoding(ctx) {
    let binding;
    if (!ctx.preview) {
        try { binding = require('codings'); } catch (error) { ctx.log.warn('MGU coding module: ' + error.message); }
    }
    return FLAGS.map((flag) => {
        const result = { label: flag.label, getter: flag.getter, value: null, text: 'Unavailable' };
        if (!binding || typeof binding[flag.proxy] !== 'function') return result;
        try {
            const proxy = new binding[flag.proxy]();
            if (!proxy.isCodingValid()) { result.text = 'Coding invalid'; return result; }
            const value = proxy[flag.getter]();
            if (!Number.isInteger(value)) return result;
            result.value = value;
            result.text = (flag.names[value] || 'Unknown value') + ' (' + value + ')';
        } catch (error) { ctx.log.warn(flag.label + ': ' + error.message); }
        return result;
    });
}

// Each visible operation owns its read-only link. Back, loss of focus and the
// deadline all close the send gate, including native sends still in the kit queue.
async function withLink(ctx, stillOpen, onCancel, deadlineMs, operation, faults) {
    const base = ctx.signals;
    if (ctx.preview || !base || !base.hasNative()) throw new Error('Vehicle diagnostics unavailable.');
    const gate = stopGate(ctx), watchers = [];
    if (gate.stopped) throw new Error('Vehicle reads paused by Stop all.');
    let closed = false, proxy, timer, startup, cancel;
    const isActive = () => !closed && !gate.stopped && stillOpen();
    const release = (p) => {
        if (p && p.shutdown) Promise.resolve().then(() => p.shutdown()).catch((error) => ctx.log.warn(error.message));
    };
    // The kit schedules native calls. Recheck the page when one reaches the
    // front of its queue, including retries after a transport-busy response.
    const signals = Object.create(base);
    if (base.watch) signals.watch = async (...args) => {
        if (!isActive()) return null;
        const w = await base.watch(...args);
        if (isActive()) watchers.push(w);
        else release(w);
        return w;
    };
    signals.proxy = async (iface, instance) => {
        const p = await base.proxy(iface, instance);
        if (!isActive()) { release(p); throw new Error('Scan closed'); }
        proxy = p;
        return p;
    };
    signals.call = (p, method, data, timeout) => {
        if (!isActive()) throw new Error('Scan closed');
        if (!link.available) throw new Error('Diagnostic provider disconnected.');
        if (faults && !faultRequest(method, data)) throw new Error('Only a fault status read is allowed.');
        return base.call({
            callMethod: (name, args, ms) => {
                if (!isActive()) throw new Error('Scan closed');
                if (!link.available) throw new Error('Diagnostic provider disconnected.');
                if (faults && !faultRequest(name, args)) throw new Error('Only a fault status read is allowed.');
                return p.callMethod(name, args, ms);
            }
        }, method, data, timeout);
    };
    const link = faults ? new Diag(signals, ctx.log) : new ReadOnlyDiag(signals, ctx.log);
    async function run() {
        await link.init();
        if (link.error || !(faults ? link.p : link.ready)) throw new Error(link.error || 'Diagnostic provider unavailable.');
        const until = Date.now() + 3500;
        while (isActive() && !link.available && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
        if (!isActive()) throw new Error('Scan closed');
        if (!link.available) throw new Error('The diagnostic provider did not announce availability.');
        clearTimeout(startup);
        return operation(link, isActive);
    }
    try {
        const deadline = new Promise((_, reject) => {
            if (deadlineMs) timer = setTimeout(() => reject(new Error('Vehicle read timed out.')), deadlineMs);
            startup = setTimeout(() => reject(new Error('Diagnostic connection timed out.')), 11000);
            cancel = () => { closed = true; reject(new Error(gate.stopped ? 'Vehicle reads paused by Stop all.' : 'Scan closed')); };
            gate.active.add(cancel);
            if (onCancel) onCancel(cancel);
        });
        return await Promise.race([run(), deadline]);
    } finally {
        clearTimeout(timer);
        clearTimeout(startup);
        closed = true;
        gate.active.delete(cancel);
        if (link.cancel) link.cancel();
        for (const watcher of watchers) release(watcher);
        release(proxy);
    }
}

function withReader(ctx, stillOpen, onCancel, deadlineMs, operation) {
    return withLink(ctx, stillOpen, onCancel, deadlineMs, operation, false);
}

// ReadOnlyDiag excludes all functional requests except identification. Keep
// the narrow status scan private and recheck its one constant request at
// dispatch. No general diagnostic handle is exposed to the rest of the app.
function readFaults(ctx, stillOpen, onCancel) {
    return withLink(ctx, stillOpen, onCancel, 35000, link =>
        link.functional(0x19, [0x02, 0xff], { idleMs: 3000, maxMs: 22000 }), true);
}

async function identify(link) {
    const replies = await link.discover({ idleMs: 1500, maxMs: 10000 });
    if (!replies || !replies.size) throw new Error('No control units answered the identification request.');
    return Array.from(replies, ([addr, sgbd]) => ({ addr, name: ECU[addr] || 'Control unit', sgbd }))
        .sort((a, b) => a.addr - b.addr);
}

function discover(ctx, stillOpen, onCancel) {
    return withReader(ctx, stillOpen, onCancel, 22000, identify);
}

function onPause(ctx, listener) {
    const gate = stopGate(ctx);
    gate.listener = listener;
    if (gate.stopped) listener(true);
}

module.exports = { localCoding, discover, identify, withReader, readFaults, onPause };
