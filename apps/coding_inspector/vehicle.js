'use strict';
const { ReadOnlyDiag } = require('./kit/readonly-diag');
const { ECU } = require('./kit/ecus');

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
async function withReader(ctx, stillOpen, onCancel, deadlineMs, operation) {
    const base = ctx.signals;
    if (ctx.preview || !base || !base.hasNative()) throw new Error('Vehicle diagnostics unavailable.');
    let closed = false, proxy, timer;
    const isActive = () => !closed && stillOpen();
    const release = (p) => {
        if (p && p.shutdown) Promise.resolve().then(() => p.shutdown()).catch((error) => ctx.log.warn(error.message));
    };
    // The kit schedules native calls. Recheck the page when one reaches the
    // front of its queue, including retries after a transport-busy response.
    const signals = Object.create(base);
    signals.proxy = async (iface, instance) => {
        const p = await base.proxy(iface, instance);
        if (!isActive()) { release(p); throw new Error('Scan closed'); }
        proxy = p;
        return p;
    };
    signals.call = (p, method, data, timeout) => base.call({
        callMethod: (name, args, ms) => {
            if (!isActive()) throw new Error('Scan closed');
            return p.callMethod(name, args, ms);
        }
    }, method, data, timeout);
    const link = new ReadOnlyDiag(signals, ctx.log);
    async function run() {
        await link.init();
        if (link.error || !link.ready) throw new Error(link.error || 'Diagnostic provider unavailable.');
        const until = Date.now() + 3500;
        while (isActive() && !link.available && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
        if (!isActive()) throw new Error('Scan closed');
        if (!link.available) throw new Error('The diagnostic provider did not announce availability.');
        return operation(link, isActive);
    }
    try {
        const deadline = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('Vehicle read timed out.')), deadlineMs);
            if (onCancel) onCancel(() => reject(new Error('Scan closed')));
        });
        return await Promise.race([run(), deadline]);
    } finally {
        clearTimeout(timer);
        closed = true;
        link.cancel();
        release(proxy);
    }
}

function discover(ctx, stillOpen, onCancel) {
    return withReader(ctx, stillOpen, onCancel, 22000, async link => {
        const replies = await link.discover({ idleMs: 1500, maxMs: 10000 });
        if (!replies || !replies.size) throw new Error('No control units answered the identification request.');
        return Array.from(replies, ([addr, sgbd]) => ({ addr, name: ECU[addr] || 'Control unit', sgbd }))
            .sort((a, b) => a.addr - b.addr);
    });
}

module.exports = { localCoding, discover, withReader };
