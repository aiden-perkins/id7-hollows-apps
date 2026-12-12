'use strict';
const D = require('./definitions');
const { Diag, NRC, hex } = require('./kit/diag');

const REQUEST_MS = 5000;
const FAST_REQUEST_MS = 1000, FAST_POLL_MS = 100, BUSY_RETRY_MS = 100, MAX_DIDS = 8;
const STATUS_MAX_DIDS = 12, STATUS_MAX_REPLY_BYTES = 57;
const STATUS_REQUEST_MS = 1600, STATUS_RETRY_MS = 15000, RECONNECT_MS = 5000;
const QUEUE_WAIT_MS = 1000;
const BACKGROUND_COST_FACTOR = 10;
const OVERLAP_RETRY_MS = 30000;
const floatBytes = new Uint8Array(4), floatView = new DataView(floatBytes.buffer);
function deadline(promise, ms, label) {
    let timer;
    return Promise.race([Promise.resolve(promise), new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error(label + ' timed out'), { kind: 'deadline' })), ms);
    })]).then((value) => { clearTimeout(timer); return value; }, (error) => { clearTimeout(timer); throw error; });
}
function byte(value) { return Number.isInteger(value) && value >= 0 && value <= 255; }
function transportBusy(verdict) { return verdict === '7' || /TEMPORARILY_NOT_ACCEPTED|BUSY/i.test(verdict); }
function deferBusy(job, now) {
    job.busyCount = Math.min(7, (job.busyCount || 0) + 1);
    job.retryAt = now + Math.min(5000, BUSY_RETRY_MS * 2 ** (job.busyCount - 1));
}
function identifier(group) {
    return group.sid === 0x22 ? group.params[0] * 256 + group.params[1] : group.params[0];
}
function batchPeer(first, other, mixedRates) {
    return other !== first && other.sid === 0x22 && other.target === first.target && other.payloadBytes !== undefined &&
        (mixedRates || other.pollMs === first.pollMs && other.focusedFast === first.focusedFast && other.background === first.background);
}
function instrument(group) { return group.focusedFast || group.timed; }
function exclusive(group) { return group.control || ![0x01, 0x09, 0x22, 0x23].includes(group.sid); }
function dueOrder(a, b) {
    return a.nextAt - b.nextAt || (a.lastStartAt || 0) - (b.lastStartAt || 0) || (a.servedOrder || 0) - (b.servedOrder || 0);
}
function requiredPayload(c) {
    return Math.max(c.at + c.bytes, c.minBytes || 0, c.validAt === undefined ? 0 : c.validAt + 1,
        c.qualityAt === undefined ? 0 : c.qualityAt + 1);
}
function configuration(d, candidate) {
    const c = candidate || d.diag;
    if (!c || typeof c !== 'object' || !byte(c.target) || c.target === 0xDF || c.target === 0xF2 ||
        ![0x22, 0x01].includes(c.sid) || !Number.isInteger(c.did) || c.did < 0 || c.did > (c.sid === 0x01 ? 255 : 65535) ||
        !Number.isSafeInteger(c.at) || c.at < 0 || !Number.isInteger(c.bytes) || c.bytes < 1 || c.bytes > 6 ||
        (c.signed !== undefined && typeof c.signed !== 'boolean') ||
        (c.minBytes !== undefined && (!Number.isSafeInteger(c.minBytes) || c.minBytes < 0)) ||
        (c.exactBytes !== undefined && (!Number.isSafeInteger(c.exactBytes) || c.exactBytes < c.at + c.bytes)) ||
        (c.format !== undefined && (c.format !== 'float32' || c.bytes !== 4 || c.signed || c.mask !== undefined)) ||
        (c.validAt !== undefined && (!Number.isSafeInteger(c.validAt) || c.validAt < 0 ||
            !Array.isArray(c.validValues) || !c.validValues.length || !c.validValues.every(byte))) ||
        (c.validMask !== undefined && (!byte(c.validMask) || c.validAt === undefined)) ||
        (c.mask !== undefined && (!byte(c.mask) || c.bytes !== 1 || !Number.isInteger(c.shift) || c.shift < 0 || c.shift > 7)) ||
        (c.qualityAt !== undefined && (!Number.isSafeInteger(c.qualityAt) || c.qualityAt < 0))) {
        throw new Error('Invalid physical read-only diagnostic configuration');
    }
    return Object.assign({}, c, { validValues: c.validValues && c.validValues.slice() });
}

class DiagnosticServices {
    constructor(ctx, model) {
        this.ctx = ctx; this.model = model; this.signals = ctx.signals;
        this.closed = false; this.generation = 0; this.signature = ''; this.groups = [];
        this.link = null; this.pending = new Map(); this.sending = null; this.exclusive = null;
        this.readWindow = 1; this.probeAt = 0; this.overlapMiss = null; this.timingBarrier = null;
        this.timer = null; this.control = null; this.picks = {};
        this.busyUntil = 0; this.backgroundTurnAt = 0; this.targets = new Map();
        this.savedWidths = new Map();
        this.liveGauges = false; this.statusPage = false; this.statusEpoch = 0; this.servedOrder = 0; this.footerStreak = 0;
        this.readMs = FAST_POLL_MS;
        this.timingQueue = []; this.timingListener = null; this.timingConnection = null;
        this.timingLinkStatus = 'Connecting to diagnostic provider'; this.preferTiming = true;
    }
    activate(definitions, page) {
        if (this.closed) return;
        const now = Date.now();
        const statusPage = page === 'status', liveGauges = statusPage || page === 'driving';
        if (statusPage && !this.statusPage) this.statusEpoch = now;
        if (liveGauges && (!this.liveGauges || this.statusPage !== statusPage)) {
            this.backgroundTurnAt = now + FAST_POLL_MS;
            this.footerStreak = 0;
        }
        this.statusPage = statusPage; this.liveGauges = liveGauges;
        const active = definitions.filter((d) => d.diag);
        const candidatesFor = (d) => d.selectDiagCandidates ? d.selectDiagCandidates(this.model.engineFamily) : d.diagCandidates;
        const sourceFor = (d) => [d.id, D.sourceKey(d), d.field, d.diag, candidatesFor(d), d.fallbackFor, d.fallbackMaxAgeMs];
        const signature = JSON.stringify([page, active.map((d) => [sourceFor(d), d.focusedFast, d.statusPoll,
            d.pollMs, d.sampleMs, d.refreshPriority, d.batchPressure, d.background])]);
        if (signature === this.signature) return;
        this.signature = signature; this.generation++;
        clearTimeout(this.timer); this.timer = null;
        const previous = new Map(this.groups.map((group) => [group.key, group]));
        const groups = new Map();
        active.forEach((d) => {
            try {
                const selected = candidatesFor(d);
                const candidates = selected && selected.map((c) => configuration(d, c));
                const pick = candidates && !d.selectDiagCandidates ? this.picks[d.id] || 0 : 0;
                const c = candidates ? candidates[pick] : configuration(d);
                if (!c) throw new Error('No diagnostic candidate for this engine family');
                const key = candidates ? d.id : [c.target, c.sid, c.did].join(':');
                if (!groups.has(key)) groups.set(key, { key, target: c.target, sid: c.sid,
                    params: c.sid === 0x01 ? [c.did] : [c.did >> 8, c.did & 255], entries: [], nextAt: now,
                    candidates, pick, failedCandidates: 0 });
                const group = groups.get(key);
                if (d.focusedFast) group.focusedFast = true;
                if (d.statusPoll) group.statusPoll = true;
                if (d.batchPressure) group.batchPressure = true;
                if (d.id === 'statusAmbientPressure') group.reference = true;
                if (d.refreshPriority) group.refreshPriority = true;
                group.entries.push({ d, config: c });
            } catch (error) { this.model.transport(D.sourceKey(d), d.field, 'error', error.message); }
        });
        // Keep a continuing group's validated DID, schedule and pending reply when
        // unrelated Driving groups are added or removed.
        for (const old of this.groups) {
            if (groups.has(old.key) || old.payloadBytes === undefined || old.batchCheck || old.batchAfter > now) continue;
            const op = this.pending.get(old.target);
            if (op && (op.groups.includes(old) || op.aliases && op.aliases.includes(old))) continue;
            // A page change can retire a decoder. Save only its verified wire
            // layout. Neither the old reading nor its pending work can return.
            this.savedWidths.set(old.key, { signature: old.signature, target: old.target, sid: old.sid,
                did: identifier(old), length: old.payloadBytes });
        }
        this.groups = Array.from(groups.values(), (group) => {
            group.signature = JSON.stringify(group.entries.map(({ d }) => sourceFor(d)));
            const schedule = { focusedFast: !!group.focusedFast, timed: group.entries.some(({ d }) => !!d.sampleMs), statusPoll: !!group.statusPoll,
                batchPressure: !!group.batchPressure, refreshPriority: !!group.refreshPriority,
                background: group.entries.every(({ d }) => !!d.background),
                fallback: group.entries.every(({ d }) => !!d.fallbackFor),
                pollMs: group.focusedFast ? FAST_POLL_MS : Math.min(...group.entries.map(({ d }) => d.pollMs || FAST_POLL_MS)) };
            const old = previous.get(group.key);
            const saved = this.savedWidths.get(group.key);
            if (saved) {
                this.savedWidths.delete(group.key);
                if (saved.signature === group.signature && saved.target === group.target && saved.sid === group.sid &&
                    saved.did === identifier(group) && this._payloadFits(group, saved.length)) group.payloadBytes = saved.length;
            }
            if (old && old.signature === group.signature) {
                if (schedule.pollMs < old.pollMs) old.nextAt = Math.min(old.nextAt, now);
                return Object.assign(old, schedule);
            }
            if (old && group.entries.some(({ d }) => d.selectDiagCandidates)) {
                this._status(group, 'waiting', 'Waiting for a measurement with the new engine profile');
            }
            return Object.assign(group, schedule);
        });
        // Spread periodic Status reads across the second when the link
        // serializes them. Keep all fields from one ECU on the same phase.
        const slots = statusPage ? Array.from(new Set(this.groups.filter(instrument).map((g) => g.target))) : [];
        for (const group of this.groups) {
            group.pairUntil = 0;
            if (statusPage && group.timed) group.phase = Math.floor(group.pollMs * slots.indexOf(group.target) / slots.length);
            if (group.batchCheck && group.batchCheck.groups.some((member) => !this.groups.includes(member))) {
                this._checkBatchMember(group, false);
            }
        }
        this._wake();
    }
    async setExhaust(mode) {
        if (!['open', 'closed', 'oem'].includes(mode)) throw new Error('Unsupported exhaust mode');
        if (this.closed || this.ctx.preview || !this.signals.hasNative()) throw new Error('Live exhaust control unavailable');
        if (this.control) throw new Error('An exhaust command is already pending');
        const control = { generation: this.generation, cancelled: false, request: null };
        this.control = control;
        const timer = setTimeout(() => {
            control.cancelled = true;
            const error = new Error('Exhaust control deadline expired; any already sent command may have taken effect');
            if (control.request) { control.request.reject(error); control.request = null; }
            if (this.exclusive && this.exclusive.group.control) this._finish(this.exclusive, { state: 'error', note: error.message });
        }, 30000);
        const request = (target, sid, params) => new Promise((resolve, reject) => {
            if (this.closed || control.cancelled || control.generation !== this.generation) {
                reject(new Error('Exhaust control cancelled by connection or page change')); return;
            }
            control.request = { target, sid, params, entries: [], nextAt: 0, control: true, resolve, reject };
            this._wake();
        });
        try {
            // Probe each physical DME before any write; no inferred one-DME/bank routing.
            for (const target of [0x12, 0x13]) {
                const reply = await request(target, 0x22, [0x62, 0xFD]);
                if (reply.uds.length !== 5) throw new Error('Electric flap capability read has unexpected length');
            }
            const params = mode === 'oem' ? [0x60, 0xFD, 0] :
                [0x60, 0xFD, 3].concat(mode === 'open' ? [0x03, 0xE8] : [0x23, 0x28]);
            const outcomes = [];
            for (const target of [0x12, 0x13]) {
                try {
                    await request(target, 0x2F, params);
                    outcomes.push({ target, accepted: true });
                } catch (error) { outcomes.push({ target, accepted: false, error: error.message }); }
            }
            this.groups.forEach((group) => {
                if ((group.params[0] === 0x62 || group.params[0] === 0x64) && group.params[1] === 0xFD) {
                    group.nextAt = Math.min(group.nextAt, Date.now());
                }
            });
            if (outcomes.some((outcome) => !outcome.accepted)) throw new Error(outcomes.map((outcome) =>
                'DME 0x' + hex(outcome.target) + ': ' + (outcome.accepted ? 'accepted' : outcome.error)).join('; '));
            return { accepted: true, mode, outcomes, confirmed: 'UNKNOWN',
                detail: 'Both DMEs accepted request; mechanical position unmeasured. Override self-times; no automatic refresh.' };
        } finally { clearTimeout(timer); this.control = null; this._wake(); }
    }
    _choose(group, pick) {
        const c = group.candidates[pick];
        group.pick = pick; group.target = c.target; group.sid = c.sid;
        group.params = c.sid === 0x01 ? [c.did] : [c.did >> 8, c.did & 255];
        group.entries[0].config = c;
        group.payloadBytes = undefined; group.batchAfter = 0; group.lastMalformedAt = undefined;
    }
    _status(group, state, note, deliveries) {
        group.entries.forEach(({ d }) => this._fieldStatus(d, state, note, deliveries));
    }
    _statusAll(state, note) {
        // One availability event affects every active DID on this provider.
        const deliveries = [];
        this.groups.forEach((group) => this._status(group, state, note, deliveries));
        if (deliveries.length) this.model.receiveBatch(deliveries, Date.now());
    }
    _live(link) { return !this.closed && this.link === link && !link.closed; }
    _current(op) {
        return this._live(op.link) && this.pending.get(op.target) === op && op.epoch === op.link.epoch &&
            (op.group.timing ? op.group.connection === this.timingConnection : op.group.control ?
                op.generation === this.generation : op.dispatched ? op.groups.some((group) => this.groups.includes(group)) :
                    op.groups.every((group) => this.groups.includes(group)));
    }
    watchTiming(listener) {
        this.timingListener = listener;
        listener(this.timingConnection, this.timingLinkStatus);
        if (this.link && this._live(this.link) && this.link.ready && !this.link.diag.available) this._awaitProvider(this.link);
        this._wake();
        return () => { if (this.timingListener === listener) this.timingListener = null; };
    }
    _timingLink(connection, status) {
        if (this.timingConnection === connection && this.timingLinkStatus === status) return;
        this.timingConnection = connection; this.timingLinkStatus = status;
        if (!connection) this.timingQueue.splice(0).forEach((request) => {
            request.reject(Object.assign(new Error(status), { kind: 'connection' }));
        });
        if (this.timingListener) this.timingListener(connection, status);
    }
    requestTiming(connection, target, sid, params, timeoutMs, canDispatch, draining, options = {}) {
        if (this.closed || !connection || connection !== this.timingConnection) {
            return Promise.reject(Object.assign(new Error('Diagnostic provider disconnected'), { kind: 'connection' }));
        }
        return new Promise((resolve, reject) => {
            const queuedAt = Date.now();
            const { engineIdentification, verifiedBytes, standalone } = options;
            const poll = sid === 0x22 && params.length === 2 && !engineIdentification && !draining &&
                Number.isSafeInteger(verifiedBytes) && verifiedBytes > 0;
            this.timingQueue.push({ timing: true, engineIdentification, standalone, connection, target, sid, params, timeoutMs,
                canDispatch, draining, queuedAt, nextAt: queuedAt, payloadBytes: poll ? verifiedBytes : undefined, resolve, reject });
            this._wake();
        });
    }
    _shutdown(proxy) {
        if (proxy && proxy.shutdown) Promise.resolve().then(() => proxy.shutdown())
            .catch((error) => this.ctx.log.warn('Diagnostic shutdown: ' + error));
    }
    _dispose(link) {
        link.closed = true; clearTimeout(link.waitTimer);
        link.diag.removeAllListeners();
        const proxy = link.proxy; link.proxy = null;
        this._shutdown(proxy);
    }
    _awaitProvider(link) {
        clearTimeout(link.waitTimer);
        link.waitTimer = setTimeout(() => {
            if (!this._live(link) || link.diag.available) return;
            const note = 'No diagnostic provider announcement received';
            if (this.timingListener) this._reconnect(link, note);
            else {
                this._statusAll('unavailable', note);
                this._timingLink(null, note);
            }
        }, RECONNECT_MS);
    }
    _open() {
        const link = { closed: false, ready: false, available: null, epoch: 0, proxy: null, waitTimer: null,
            diag: null, draining: new Map() };
        this.link = link;
        this._timingLink(null, 'Connecting to diagnostic provider');
        // Keep the kit's TASU framing/transport implementation. Guards also run inside the
        // native queue, so a request queued before deactivate/close cannot be sent later.
        const signals = {
            proxy: async (iface, instance) => {
                const opening = this.signals.proxy(iface, instance);
                opening.then((proxy) => {
                    if (this._live(link)) link.proxy = proxy;
                    else this._shutdown(proxy);
                }).catch(() => {});
                const proxy = await deadline(opening, 5000, 'Diagnostic connect');
                if (!this._live(link)) throw new Error('Diagnostic link closed');
                return proxy;
            },
            on: (proxy, name, handler, log) => {
                if (!this._live(link)) return Promise.reject(new Error('Diagnostic link closed'));
                return deadline(this.signals.on(proxy, name, (value) => {
                    if (this._live(link)) handler(value);
                }, log), 2000, 'Diagnostic response subscription');
            },
            onAvailable: (proxy, handler) => {
                if (!this._live(link)) return Promise.reject(new Error('Diagnostic link closed'));
                return deadline(this.signals.onAvailable(proxy, (available) => {
                    if (this._live(link)) handler(available);
                }), 2000, 'Diagnostic availability subscription');
            },
            call: (proxy, method, params) => {
                const op = this.sending;
                if (!op || !this._current(op) || op.done) return Promise.reject(new Error('Diagnostic request cancelled'));
                // The scheduler owns retries. Each operation gets one native dispatch.
                if (op.sent) return Promise.reject(new Error('Diagnostic transport busy; request not repeated'));
                op.sent = true;
                const guarded = { callMethod: (name, values, timeout) => {
                    if (!this._current(op) || op.done || op.group.timing && !op.group.canDispatch() ||
                        op.poll && !op.poll.canDispatch()) {
                        throw Object.assign(new Error('Diagnostic request cancelled'), { kind: 'cancelled' });
                    }
                    const now = Date.now();
                    if (now >= op.queueUntil) {
                        throw Object.assign(new Error('Diagnostic request expired in the native queue'), { kind: 'queue' });
                    }
                    clearTimeout(op.timer);
                    op.startedAt = now;
                    op.expiresAt = now + op.requestMs;
                    // Count actual concurrent ECU waits, excluding time spent in the native queue.
                    this.pending.forEach((peer) => {
                        if (peer !== op && peer.dispatched && !peer.done) {
                            op.depth++;
                            op.shared = true; peer.shared = true;
                        }
                    });
                    op.dispatched = true;
                    op.timer = setTimeout(() => this._finish(op, { state: 'unavailable', kind: 'timeout',
                        note: 'No diagnostic response from ECU 0x' + hex(op.group.target) + ' within ' + op.requestMs + ' ms' }), op.requestMs);
                    // Bound the promise inside the kit's native queue. If the binding
                    // misses its own timeout, retire this proxy before issuing another send.
                    return deadline(proxy.callMethod(name, values, timeout), timeout + BUSY_RETRY_MS, 'Diagnostic send acknowledgement')
                        .catch((error) => {
                            if (error && error.kind === 'deadline' && this._live(link)) this._reconnect(link, error.message);
                            throw error;
                        });
                } };
                return this.signals.call(guarded, method, params, op.requestMs);
            },
        };
        link.diag = new Diag(signals, this.ctx.log); link.diag.quiet = true;
        link.diag.on('frame', (frame) => {
            const retired = link.draining.get(frame.ecu);
            if (retired && Date.now() < retired.until) {
                const uds = frame.uds;
                if (uds[0] === retired.sid + 0x40 && (!retired.ids || retired.ids.has(uds[1] * 256 + uds[2])) ||
                    uds[0] === 0x7F && uds[1] === retired.sid && uds.length >= 3 && uds[2] !== 0x78) {
                    link.draining.delete(frame.ecu);
                    this._wake();
                }
                return;
            }
            const op = this.pending.get(frame.ecu);
            if (op && op.link === link) op.onFrame(frame);
        });
        link.diag.on('tasError', (error) => {
            if (error !== 'REQUEST_PENDING' && error !== '1') this._unaddressed(link, {
                state: 'error', kind: 'transport', busy: transportBusy(error), note: 'Diagnostic transport: ' + error,
            });
        });
        link.diag.on('tasReject', (code) => this._unaddressed(link, {
            state: 'error', kind: 'transport', note: 'TASU rejected diagnostic request: 0x' + hex(code),
        }));
        link.diag.on('available', (available) => {
            if (!this._live(link) || link.available === available) return;
            link.available = available;
            clearTimeout(link.waitTimer);
            if (!available) {
                this.generation++; link.epoch++;
                this._statusAll('unavailable', 'Diagnostic provider unavailable');
                this._timingLink(null, 'Diagnostic provider disconnected');
                this.pending.forEach((op) => {
                    // Availability can bounce on the same proxy. An old reply
                    // has no transaction ID, so wait only on its ECU until it
                    // arrives or its original deadline expires.
                    if (op.dispatched && !op.done && !op.answer) {
                        const ids = op.group.sid === 0x22 ? op.widths || new Set([identifier(op.group)]) : null;
                        link.draining.set(op.target, { sid: op.group.sid, ids, until: op.expiresAt });
                    }
                    this._finish(op, { state: 'unavailable', kind: 'connection', note: 'Diagnostic provider disconnected' });
                });
                if (link.ready && this.timingListener) this._awaitProvider(link);
            } else {
                const now = Date.now();
                this.groups.forEach((group) => {
                    group.payloadBytes = undefined; group.batchAfter = 0; group.nextAt = now; group.lastReadMs = 0;
                    group.busyCount = 0; group.retryAt = 0; group.silent = 0; group.pairUntil = 0;
                    group.lastStartAt = undefined; group.lastMalformedAt = undefined; group.batchCheck = null;
                });
                this.targets.clear(); this.savedWidths.clear(); this.busyUntil = 0; this.backgroundTurnAt = now + FAST_POLL_MS;
                this.readWindow = 1; this.probeAt = 0; this.overlapMiss = null; this.footerStreak = 0;
                this.readMs = FAST_POLL_MS;
                this._statusAll('waiting', 'Diagnostic provider connected; waiting for measurement');
                if (link.ready && !this.timingConnection) this._timingLink({}, '');
                this._wake();
            }
        });
        this._statusAll('waiting', 'Connecting to read-only diagnostic provider');
        link.diag.init().then(() => {
            if (!this._live(link)) return;
            if (link.diag.error || !link.diag.p) {
                this._reconnect(link, link.diag.error || 'No diagnostic link'); return;
            }
            link.ready = true;
            if (link.diag.available) {
                this.backgroundTurnAt = Date.now() + FAST_POLL_MS;
                this._timingLink({}, '');
            } else this._awaitProvider(link);
            this._wake();
        }).catch((error) => {
            if (this._live(link)) this._reconnect(link, error.message);
        });
    }
    _reconnect(link, error) {
        link.retryAt = Date.now() + RECONNECT_MS;
        this.generation++;
        this._dispose(link);
        this._statusAll('error', error);
        this._timingLink(null, error);
        this.pending.forEach((op) => {
            if (op.link === link) this._finish(op, { state: 'unavailable', kind: 'connection', note: error });
        });
        this._wake();
    }
    _schedule(delay) {
        this.timer = setTimeout(() => this._wake(), Math.max(1, delay));
        if (this.timer.unref) this.timer.unref();
    }
    _unaddressed(link, error) {
        if (!this._live(link) || !this.pending.size) return;
        const op = this.pending.values().next().value;
        if (op.shared) {
            // This event has no ECU address. Drain addressed replies/deadlines;
            // it cannot invalidate a particular gauge or acknowledge a command.
            this.readWindow = 1; this.probeAt = Date.now() + OVERLAP_RETRY_MS;
        } else op.answerWith({ error });
    }
    _wake() {
        clearTimeout(this.timer); this.timer = null;
        if (this.closed || !this.groups.length && !this.control && !this.timingListener && !this.timingQueue.length) return;
        if (this.ctx.preview || !this.signals.hasNative()) {
            this._statusAll('unavailable', this.ctx.preview ? 'Preview has no live diagnostic feed' : 'SOME/IP native module unavailable');
            return;
        }
        const now = Date.now();
        if (this.link && this.link.retryAt) {
            if (now < this.link.retryAt) { this._schedule(this.link.retryAt - now); return; }
            this.link = null;
        }
        if (!this.link) { this._open(); return; }
        if (this.sending && this.sending.done && !this.sending.dispatched) {
            // An expired native queue entry still owns the kit lane. Do not
            // pile more work behind it or leave timing shutdown waiting.
            for (const request of this.timingQueue.splice(0)) {
                request.reject(Object.assign(new Error('Diagnostic native queue stalled'), { kind: 'queue', dispatched: false }));
            }
            return;
        }
        if (!this._live(this.link) || !this.link.ready || !this.link.diag.available || this.sending || this.exclusive) return;
        if (now < this.busyUntil) { this._schedule(this.busyUntil - now); return; }
        if (this.control) {
            if (this.pending.size || !this.control.request) return;
            const retired = this.link.draining.get(this.control.request.target);
            if (retired && now < retired.until) { this._schedule(retired.until - now); return; }
            const request = this.control.request; this.control.request = null;
            if (this.control.cancelled || this.control.generation !== this.generation) {
                request.reject(new Error('Exhaust control cancelled')); return;
            }
            this._request(request); return;
        }
        this.timingQueue = this.timingQueue.filter((request) => {
            if (request.canDispatch()) return true;
            request.reject(Object.assign(new Error('Diagnostic request cancelled'), { kind: 'cancelled' }));
            return false;
        });
        if (this.timingBarrier && !this.timingQueue.includes(this.timingBarrier)) this.timingBarrier = null;
        if (this.timingBarrier && this.pending.size && this.timingBarrier.until) {
            const barrier = this.timingBarrier;
            if (barrier.until > now) { this._schedule(barrier.until - now); return; }
            // A silent controller must not stall other gauges while a timing
            // setup waits for exclusive access. Yield once, to those specific
            // reads, then drain normally so setup cannot starve either.
            barrier.waiting = Array.from(this.pending.values());
            barrier.until = 0;
            this.timingBarrier = null;
        }
        if (this.timingBarrier) {
            if (this.pending.size) return;
            const request = this.timingBarrier;
            this.timingBarrier = null;
            this.timingQueue.splice(this.timingQueue.indexOf(request), 1);
            this._request(request);
            return;
        }
        if (this.pending.size >= (this.liveGauges ? this.readWindow : 1)) return;
        let nextAt = Infinity;
        const groups = this.groups.filter((group) => {
            if (this.pending.has(group.target)) return false;
            const wanted = group.entries.some(({ d }) =>
                !d.fallbackFor || this.model.state(this.model.definitions[d.fallbackFor], d.fallbackMaxAgeMs).state !== 'live');
            if (!wanted) {
                // A primary notification can go quiet. In-flight ECUs have their
                // own reply/deadline wakeup and do not need this fallback timer.
                nextAt = now + FAST_POLL_MS;
                if (group.batchCheck) this._checkBatchMember(group, false);
            }
            return wanted;
        });
        const dueAt = (group) => {
            const target = this.liveGauges && this.targets.get(group.target);
            const retired = this.link.draining.get(group.target);
            // On a serial-only link, start a footer read in time for its reply
            // to meet the slot. Bound the lead even after a very slow response.
            const lead = group.timed && target && this.readWindow === 1 && now < this.probeAt ?
                Math.min(target.elapsed || 0, group.pollMs / 2) : 0;
            return Math.max((group.nextAt || 0) - lead, group.retryAt || 0, target && target.retryAt || 0,
                retired && retired.until || 0);
        };
        const targetSlots = this.liveGauges && this.readWindow - this.pending.size > 1 ? new Map() : null;
        let fast = null, timed = null, prime = null, paired = null, nextInstrumentAt = Infinity, timedDeadline = Infinity;
        for (const group of groups) {
            if (!this.liveGauges || !instrument(group)) continue;
            const at = dueAt(group);
            nextInstrumentAt = Math.min(nextInstrumentAt, at);
            if (targetSlots) targetSlots.set(group.target, Math.min(targetSlots.get(group.target) || Infinity, at));
            if (at > now) continue;
            if (group.pairUntil > now && this.readWindow === 1) paired = group;
            // Start with the measured barometric reference, then learn each pressure's
            // width once. Other controllers can start their own reads during these waits.
            if (group.lastStartAt === undefined) {
                if (this.statusPage && (group.reference || group.focusedFast) && (!prime || group.reference)) prime = group;
                // Give the native primary a chance to arrive while the first
                // independent chassis measurements are in progress.
                if (!this.statusPage && group.focusedFast && (!prime || prime.fallback && !group.fallback)) prime = group;
            }
            if (group.timed) {
                const first = !this.statusPage && group.lastStartAt === undefined;
                const deadline = group.nextAt + (first ? group.pollMs : 0);
                if (deadline < timedDeadline || deadline === timedDeadline && dueOrder(group, timed) < 0) {
                    timed = group; timedDeadline = deadline;
                }
            } else if (!fast || dueOrder(group, fast) < 0) fast = group;
        }
        if (nextInstrumentAt > now) nextAt = Math.min(nextAt, nextInstrumentAt);
        // Start a cold Driving sweep with the live instruments. A periodic
        // measurement still needs its first reply within the first period.
        if (!this.statusPage && now + 2 * this.readMs >= timedDeadline) prime = null;
        // On Status three independent temperature controllers can be due at
        // once. The DME's own temperatures can share its pressure packet.
        const limit = this.statusPage && timed && timed.nextAt <= now ? 3 : 2;
        const priority = prime || ((!fast || this.footerStreak < limit) ? timed : null) || paired;

        // Use measured transaction time to fill gaps, including BM3 reads whose
        // failure timeout can be much longer than their normal round trip.
        const fits = (group) => {
            if (!this.liveGauges) return true;
            if (prime) return false;
            if (priority && (!targetSlots || priority.target === group.target || exclusive(group))) return false;
            const target = this.targets.get(group.target);
            const cost = group.lastReadMs || target && target.elapsed || FAST_POLL_MS;
            const slot = targetSlots && !exclusive(group) ? targetSlots.get(group.target) || Infinity : nextInstrumentAt;
            if (cost <= slot - now) return true;
            const lastTurn = targetSlots && target ? target.backgroundTurnAt || 0 : this.backgroundTurnAt;
            // A never-read DID cannot share a packet until its width is known.
            // Allow one such single between pressure batches on a saturated DME.
            // A refused batch needs independent checks. Interleave them with
            // other controllers instead of promoting the whole batch to prime.
            const recheck = group.batchCheck && group.batchCheck.pending.has(group);
            const discoveryAt = target && (recheck || this.statusPage && group.statusPoll &&
                group.lastStartAt === undefined && cost < group.pollMs) ?
                (target.lastBackgroundAt || 0) + 2 * cost : Infinity;
            const turnAt = Math.max(Math.min(lastTurn, discoveryAt), (group.queuedAt || group.nextAt) + FAST_POLL_MS);
            if (now >= turnAt) return true;
            nextAt = Math.min(nextAt, turnAt);
            return false;
        };
        let background = null;
        for (const group of groups) {
            if (this.liveGauges && instrument(group)) continue;
            const at = dueAt(group);
            if (at > now) nextAt = Math.min(nextAt, at);
            else if (fits(group) && (!background || group.nextAt < background.nextAt ||
                group.nextAt === background.nextAt && group.refreshPriority && !background.refreshPriority)) background = group;
        }
        const timing = this.timingQueue.find((request) => {
            if (this.pending.has(request.target) && !exclusive(request)) return false;
            const retired = this.link.draining.get(request.target);
            if (retired && retired.until > now) { nextAt = Math.min(nextAt, retired.until); return false; }
            if (request.draining && request.draining()) return true;
            if (request.waiting && request.waiting.some((op) => !op.done)) return false;
            const at = dueAt(request);
            if (at > now) { nextAt = Math.min(nextAt, at); return false; }
            return fits(request) && (!background || this.preferTiming);
        });
        if (timing && exclusive(timing) && this.pending.size) {
            this.timingBarrier = timing;
            if (this.liveGauges && !timing.waiting && !(timing.draining && timing.draining())) {
                timing.until = now + FAST_POLL_MS;
                this._schedule(FAST_POLL_MS);
            }
            return;
        }
        let due = timing || priority || background || fast || timed;
        if (fast && due === fast && !timed && !this.statusPage && this.readWindow === 1 && this.readMs >= FAST_POLL_MS) {
            due = this._spaceSharedRead(fast, groups, dueAt, now);
        }
        if (due) this._readDue(due, groups, now, dueAt);
        else if (Number.isFinite(nextAt)) this._schedule(nextAt - now);
    }
    _spaceSharedRead(oldest, groups, dueAt, now) {
        // Kickdown also arrives with the five-second voltage read. On a
        // saturated link, try to fit a regular read halfway between those
        // packets. Never move it ahead by more than two measured turns.
        const advance = 2 * this.readMs;
        for (const periodic of groups) {
            if (!periodic.timed || !periodic.payloadBytes || periodic.batchCheck || dueAt(periodic) - now < advance) continue;
            const target = this.targets.get(periodic.target);
            if (!target || (target.provenDids || 0) < 2 || target.maxDids === 1) continue;
            const peer = groups.find((g) => g.focusedFast && !g.fallback && !g.batchCheck &&
                batchPeer(periodic, g, true) && dueAt(g) <= now && g.lastStartAt !== undefined &&
                now - g.lastStartAt >= periodic.pollMs / 2);
            if (peer && peer.nextAt - oldest.nextAt <= advance &&
                (!target.maxBytes || 5 + periodic.payloadBytes + peer.payloadBytes <= target.maxBytes)) return peer;
        }
        return oldest;
    }
    _readDue(first, groups, now, dueAt) {
        const target = this.targets.get(first.target);
        // A provider can acknowledge overlap but silently lose the second
        // request. Give that controller a chance to go first on its retry.
        // Never wait indefinitely for an unrelated pending controller.
        if (target && target.tryFirst) {
            if (this.pending.size) {
                if (!target.drainUntil) target.drainUntil = now + Math.min(FAST_REQUEST_MS / 2, 2 * this.readMs);
                if (target.drainUntil > now) { this._schedule(target.drainUntil - now); return; }
            }
            target.tryFirst = false; target.drainUntil = 0;
        }
        // Only verified recurring same-ECU polls can join a normal 22 packet.
        // The ordinary byte/count limits and field priorities apply either way.
        const candidate = first.timing ? first : this.timingQueue.find((g) => g.target === first.target);
        const poll = this.liveGauges && target && !(target.separateUntil > now) && candidate && !candidate.standalone &&
            candidate.payloadBytes !== undefined && first.sid === 0x22 ? candidate : null;
        if (first.timing && !poll) {
            this.timingQueue.splice(this.timingQueue.indexOf(first), 1);
            this._request(first);
            return;
        }
        const batch = this._dueBatch(first, poll && poll !== first ? groups.concat(poll) : groups, now, dueAt);
        if (poll && batch.includes(poll)) {
            this.timingQueue.splice(this.timingQueue.indexOf(poll), 1);
            if (batch.length === 1) { this._request(poll); return; }
            const fields = batch.filter((g) => g !== poll);
            this._request(fields[0], fields, groups, poll, first);
        } else this._request(first, batch, groups);
    }
    _payloadFits(group, length) {
        return Number.isSafeInteger(length) && group.entries.every(({ config: c }) =>
            length >= requiredPayload(c) && (c.exactBytes === undefined || length === c.exactBytes));
    }
    _dueBatch(first, groups, now, dueAt) {
        const same = groups.filter((g) => g !== first && g.sid === first.sid && g.target === first.target &&
            identifier(g) === identifier(first) && dueAt(g) <= now);
        if (first.sid !== 0x22 || first.batchCheck || first.payloadBytes === undefined ||
            same.some((g) => g.batchCheck || g.payloadBytes !== first.payloadBytes)) {
            // A single identifier can validate several independent field decoders,
            // including while an ECU's multi-read capability is being rechecked.
            return [first].concat(same);
        }
        const batch = [first], widths = new Map([[identifier(first), first.payloadBytes]]);
        const target = this.targets.get(first.target);
        const maxBytes = target && target.maxBytes || Infinity;
        let maxDids = Math.min(MAX_DIDS, target && target.maxDids || Infinity);
        // On a slow serial Status link the five pressures and temperatures
        // can fill every packet. Add one verified counter to an ordinary
        // read at a time. Never test a larger size and a timing mix together.
        if (this.statusPage && this.readWindow === 1 && target && target.elapsed >= FAST_POLL_MS &&
            target.provenDids >= MAX_DIDS) {
            maxDids = Math.min(target.maxDids || STATUS_MAX_DIDS, target.provenDids + 1);
        }
        let bytes = 3 + first.payloadBytes; // Positive SID, first echoed DID and data.
        const peers = groups.filter((g) => !g.batchCheck && !(g.retryAt > now) && batchPeer(first, g, this.liveGauges) &&
            (dueAt(g) <= now || this.liveGauges && !first.focusedFast && g.focusedFast && target &&
                dueAt(g) <= now + Math.min(FAST_POLL_MS, target.elapsed || 0)));
        // If the ECU accepts only short packets, reserve one field before
        // a counter goes stale. Leave time for two full request deadlines.
        const limited = target && (target.maxDids < MAX_DIDS || target.maxBytes);
        const urgent = this.statusPage && limited && peers.filter((g) => g.statusPoll && !instrument(g) &&
            now + 2 * STATUS_REQUEST_MS >= g.lastStartAt + g.entries[0].d.staleMs).sort(dueOrder)[0];
        const priority = (g) => {
            // Keep a full set of pressures together even when counters are
            // overdue. A constrained ECU still owes each fixed-rate gauge a turn.
            if (g.timed && (now - g.nextAt >= g.pollMs / 2 || urgent && now >= g.nextAt)) return 5;
            if (g === urgent) return 4;
            if (g.focusedFast && dueAt(g) <= now) return 3;
            if (g.timed) return 2;
            // A fast reading due during this exchange can ride it, including
            // kickdown on a voltage read or shaft speed on a temperature read.
            return g.focusedFast ? 1 : 0;
        };
        for (const group of peers.sort((a, b) => priority(b) - priority(a) || dueOrder(a, b))) {
            const did = identifier(group);
            if (widths.has(did)) {
                if (widths.get(did) !== group.payloadBytes) continue;
            } else {
                const size = 2 + group.payloadBytes;
                if (widths.size >= maxDids || bytes + size > maxBytes) continue;
                if (widths.size >= MAX_DIDS) {
                    if (bytes + size > STATUS_MAX_REPLY_BYTES) continue;
                    if (widths.size >= target.provenDids && (group.timing || batch.some((g) => g.timing))) continue;
                }
                widths.set(did, group.payloadBytes); bytes += size;
            }
            batch.push(group);
        }
        return batch;
    }
    _splitBatch(widths, frame) {
        const uds = frame.uds, replies = new Map();
        let at = 1;
        while (at < uds.length) {
            if (at + 2 > uds.length) return null;
            const did = uds[at] * 256 + uds[at + 1];
            if (!widths.has(did) || replies.has(did)) return null;
            const end = at + 2 + widths.get(did);
            // A short final field cannot supply a reading. Earlier complete
            // fields retain their validated widths and echoed identifiers.
            if (end > uds.length) break;
            replies.set(did, { ecu: frame.ecu, uds: [0x62].concat(uds.slice(at, end)) });
            at = end;
        }
        return replies.size ? replies : null;
    }
    _recoverBatch(op, error, now) {
        const target = this.targets.get(op.target);
        // Each width came from a successful single read. Keep it on a size refusal.
        if (target && error.nrc === 0x13) {
            target.maxDids = Math.min(target.maxDids || MAX_DIDS, op.widths.size - 1);
            return;
        }
        if (target && error.nrc === 0x14) {
            const rejectedBytes = Array.from(op.widths.values()).reduce((sum, n) => sum + 2 + n, 1);
            target.maxBytes = Math.min(target.maxBytes || Infinity, rejectedBytes - 1);
            return;
        }
        const checkSize = error.nrc === 0x31 || error.busy || error.kind === 'verdict';
        if (target && (checkSize || error.kind === 'timeout') && op.groups.every((g) => this.groups.includes(g))) {
            const limit = checkSize || target.lastBatchTimeout !== undefined && now - target.lastBatchTimeout < STATUS_RETRY_MS;
            if (error.kind === 'timeout') target.lastBatchTimeout = now;
            const check = { target, limit, count: op.widths.size, groups: op.groups, pending: new Set(op.groups) };
            op.groups.forEach((g) => {
                g.batchCheck = check; g.payloadBytes = undefined; g.batchAfter = 0; g.nextAt = Math.min(g.nextAt, now);
            });
            return;
        }
        // Relearn the widths after a malformed reply. Repeated failures leave
        // those members on individual reads for the normal diagnostic retry period.
        op.groups.forEach((g) => {
            const firstMalformed = error.kind === 'batchPayload' &&
                (g.lastMalformedAt === undefined || now - g.lastMalformedAt >= STATUS_RETRY_MS);
            g.payloadBytes = undefined; g.nextAt = now;
            g.batchAfter = firstMalformed ? now : now + STATUS_RETRY_MS;
            if (error.kind === 'batchPayload') g.lastMalformedAt = now;
        });
    }
    _checkBatchMember(group, delivered) {
        const check = group.batchCheck;
        if (!check) return;
        check.pending.delete(group);
        if (delivered && check.pending.size) {
            // A first timeout is not evidence of a packet limit. Rejoin
            // verified peers while the remaining singles are still pending.
            if (!check.limit) group.batchCheck = null;
            return;
        }
        // A refusal could affect a single field. Only narrow the packet
        // count when every member still works by itself.
        if (delivered && check.limit) check.target.maxDids = Math.min(check.target.maxDids || MAX_DIDS, check.count - 1);
        check.groups.forEach((g) => { if (g.batchCheck === check) g.batchCheck = null; });
    }
    _request(group, groups, eligible, poll, lead = group) {
        groups = groups || [group];
        const link = this.link, diag = link.diag;
        // Several gauges can select different fields of one DID. Request it once and
        // give each gauge its own validated reply and decoder.
        const widths = groups.length > 1 || poll ? new Map(groups.map((g) => [identifier(g), g.payloadBytes])) : null;
        if (poll) widths.set(identifier(poll), poll.payloadBytes);
        const batch = !!widths && widths.size > 1;
        const params = batch ? Array.from(widths.keys()).reduce((all, did) => all.concat(did >> 8, did & 255), []) : group.params;
        const timeout = group.timing ? group.timeoutMs : group.control ? REQUEST_MS :
            group.focusedFast && !this.statusPage ? FAST_REQUEST_MS : STATUS_REQUEST_MS;
        const requestMs = poll ? Math.min(timeout, poll.timeoutMs) : timeout;
        const queuedAt = Date.now();
        // Another decoder of a requested identifier can become due while the
        // ECU is answering. Keep only peers eligible under this page's source
        // priorities; recovery probes still require their individual packet.
        const aliases = eligible && eligible.filter((peer) => {
            if (peer.target !== group.target || peer.sid !== group.sid || groups.includes(peer) || peer.retryAt > queuedAt) return false;
            const did = identifier(peer);
            if (!batch) return did === identifier(group);
            return !peer.batchCheck && !(peer.batchAfter > queuedAt) && widths.has(did) &&
                (peer.payloadBytes === undefined || peer.payloadBytes === widths.get(did));
        });
        const op = { link, target: group.target, group, groups, aliases, poll, lead, batch, widths,
            requestMs, queuedAt, queueUntil: queuedAt + QUEUE_WAIT_MS, startedAt: null,
            generation: this.generation, epoch: link.epoch, expiresAt: null,
            depth: 1, shared: false,
            sent: false, dispatched: false, sendSettled: false, accepted: false, answer: null, done: false, timer: null };
        this.pending.set(op.target, op);
        this.sending = op;
        if (exclusive(group)) this.exclusive = op;
        const echo = group.sid === 0x23 ? [] : group.sid === 0x2C || group.control && group.sid === 0x2F ? params.slice(0, 3) : params;
        const answer = (result) => {
            const receivedAt = Date.now();
            if (op.done || op.answer || !op.dispatched || this.pending.get(op.target) !== op || !this._live(op.link) ||
                receivedAt >= op.expiresAt) return;
            result.receivedAt = receivedAt; op.answer = result;
            // The ECU answered in time. A pending native send acknowledgement
            // has its own deadline and must still accept the request to publish.
            clearTimeout(op.timer);
            if (op.accepted) this._finish(op, result.error, result);
        };
        op.answerWith = answer;
        op.onFrame = (frame) => {
            if (frame.ecu !== group.target) return;
            const uds = frame.uds;
            if (!Array.isArray(uds) || !uds.length) return;
            const negative = uds[0] === 0x7F && uds[1] === group.sid;
            const matches = batch ? widths.has(uds[1] * 256 + uds[2]) : echo.every((value, index) => uds[index + 1] === value);
            const positive = uds[0] === group.sid + 0x40 && matches;
            if (!negative && !positive) return;
            // An expired packet can contain the whole retry followed by
            // another echoed identifier. Even a short trailing field proves
            // that this reply belongs to a different read.
            if (positive && group.sid === 0x22) {
                const target = this.targets.get(op.target), late = target && target.lateBatch;
                if (late && Date.now() < late.until) {
                    if (!batch && late.widths.has(identifier(group)) && uds.length > 3 + late.widths.get(identifier(group))) return;
                    let at = 1;
                    while (at + 1 < uds.length) {
                        const did = uds[at] * 256 + uds[at + 1];
                        if (!late.widths.has(did)) break;
                        if (batch ? !widths.has(did) : did !== identifier(group)) return;
                        at += 2 + late.widths.get(did);
                    }
                }
            }
            if (!uds.every(byte) || (negative && uds.length < 3)) {
                answer({ error: { state: 'invalid', kind: 'payload', note: 'Malformed diagnostic response' } });
            } else if (negative) {
                if (uds[2] === 0x78) return; // Pending never extends the hard request deadline.
                if (group.timing) {
                    answer({ ecu: frame.ecu, uds: uds.slice() });
                    return;
                }
                answer({ ecu: frame.ecu, error: { state: [0x11, 0x12, 0x31].includes(uds[2]) ? 'unavailable' : 'error',
                    nrc: uds[2], busy: uds[2] === 0x21, ecuBusy: uds[2] === 0x21,
                    note: 'Diagnostic NRC 0x' + hex(uds[2]) + ': ' + (NRC[uds[2]] || 'request rejected') } });
            } else if (batch) {
                const replies = this._splitBatch(widths, frame);
                answer(replies ? { ecu: frame.ecu, replies } : { error: { state: 'invalid', kind: 'batchPayload',
                    note: 'Malformed multi-DID diagnostic response' } });
            } else answer({ ecu: frame.ecu, uds: uds.slice() });
        };
        op.timer = setTimeout(() => this._finish(op, { state: 'waiting', kind: 'queue',
            note: 'Diagnostic request expired in the native queue' }), QUEUE_WAIT_MS);
        // Submit to the kit's serialized native queue now. Its callMethod guard
        // checks the current page and connection again at actual dispatch.
        diag.send(group.target, group.sid, params, { maxRetries: 0, callTimeoutMs: requestMs }).then((verdict) => {
            op.sendSettled = true;
            this.sending = null;
            op.verdict = verdict;
            if (op.done) { this._release(op); return; }
            if (!['NO_ERROR', 'REQUEST_PENDING', '0', '1'].includes(verdict)) {
                this._finish(op, { state: 'error', kind: 'verdict', busy: transportBusy(verdict),
                    note: 'Diagnostic transport refused: ' + verdict }); return;
            }
            op.accepted = true;
            op.answerBeforeAck = !!op.answer;
            if (op.answer) this._finish(op, op.answer.error, op.answer);
            else this._wake();
        }, (error) => {
            op.sendSettled = true;
            this.sending = null;
            if (op.done) this._release(op);
            else this._finish(op, { state: 'error', kind: error && error.kind || 'send', note: error && error.message || String(error) });
        });
    }
    _fieldStatus(d, state, note, deliveries) {
        const key = D.sourceKey(d), field = d.field;
        if (deliveries) deliveries.push({ key, field, transport: { state, note } });
        else this.model.transport(key, field, state, note);
    }
    _deliver(group, reply, deliveries) {
        const base = 1 + group.params.length;
        let delivered = false;
        group.entries.forEach(({ d, config: c }) => {
            const required = base + requiredPayload(c);
            if (c.exactBytes !== undefined && reply.uds.length !== base + c.exactBytes) {
                this._fieldStatus(d, 'invalid', 'Unexpected diagnostic payload length: expected exactly ' + c.exactBytes + ' bytes', deliveries);
                return;
            }
            if (reply.uds.length < required) {
                this._fieldStatus(d, 'invalid', 'Short diagnostic response: expected at least ' + required + ' bytes', deliveries);
                return;
            }
            const validity = c.validAt === undefined ? null : reply.uds[base + c.validAt];
            if (c.validAt !== undefined && !c.validValues.includes(c.validMask === undefined ? validity : validity & c.validMask)) {
                this._fieldStatus(d, 'unavailable', 'Diagnostic validity byte at payload offset ' +
                    c.validAt + ' is 0x' + hex(validity), deliveries);
                return;
            }
            if (c.qualityAt !== undefined) {
                const quality = reply.uds[base + c.qualityAt];
                if (quality <= 50 || quality > 100) {
                    this._fieldStatus(d, 'unavailable', 'Wheel signal quality ' + quality +
                        '%: no signal, weak signal or invalid quality', deliveries); return;
                }
            }
            let value = 0;
            if (c.format === 'float32') {
                for (let index = 0; index < 4; index++) floatBytes[index] = reply.uds[base + c.at + index];
                value = floatView.getFloat32(0, false);
            } else {
                for (let index = 0; index < c.bytes; index++) value = value * 256 + reply.uds[base + c.at + index];
                if (c.signed && reply.uds[base + c.at] >= 0x80) value -= Math.pow(256, c.bytes);
                if (c.mask !== undefined) value = (value & c.mask) >>> c.shift;
            }
            if (c.format === 'float32' ? !Number.isFinite(value) : !Number.isSafeInteger(value)) {
                this._fieldStatus(d, 'invalid', 'Diagnostic quantity is not finite or safely representable', deliveries); return;
            }
            // The reply already owns its UDS bytes. All fields can retain those
            // same bytes as provenance without copying the packet per decoder.
            const raw = { value, ecu: reply.ecu, sid: group.sid, identifier: c.did, uds: reply.uds };
            let validated;
            if (group.candidates) {
                const decoded = D.decode(d, raw);
                if (decoded.state !== 'live') {
                    this._fieldStatus(d, decoded.state, decoded.note, deliveries); return;
                }
                validated = { definition: d, decoded };
            }
            const key = D.sourceKey(d);
            deliveries.push({ key, field: d.field, raw, validated });
            delivered = true;
        });
        return delivered;
    }
    _pairFallback(group, op, receivedAt) {
        // Axle power needs torque and shaft speed within the same freshness
        // window. A lost turn can otherwise leave the streams out of phase.
        // Only promote a due peer once. It must not promote this one back.
        const followUp = group.pairUntil > op.startedAt;
        group.pairUntil = 0;
        // Shaft speed may already ride the periodic gearbox packet. That
        // extra sample must not reserve another controller's turn every second.
        if (followUp || this.readWindow !== 1 || op.groups.some((g) => g.timed)) return;
        const { fallbackFor, fallbackMaxAgeMs } = group.entries[0].d;
        if (!fallbackMaxAgeMs) return;
        const peer = this.groups.find((g) => g !== group && g.focusedFast && g.fallback &&
            g.entries[0].d.fallbackFor === fallbackFor);
        if (peer && peer.nextAt <= receivedAt && this.model.state(peer.entries[0].d, fallbackMaxAgeMs).state !== 'live') {
            peer.pairUntil = receivedAt + fallbackMaxAgeMs;
        }
    }
    _nextSlot(group, op) {
        const cadence = group.pollMs;
        if (!this.statusPage && group.timed && group.lastStartAt === undefined) {
            // Start periodic Driving reads on the slots found during discovery.
            return op.startedAt + cadence;
        }
        const stagger = this.statusPage && group.timed && this.readWindow === 1 && this.readMs < FAST_POLL_MS;
        if (stagger || this.statusPage && group.focusedFast) {
            // Keep pressures together after a split packet or candidate change.
            const phase = this.statusEpoch + (stagger ? group.phase : 0);
            const early = stagger || op.aliases && op.aliases.includes(group);
            const slot = early ? Math.max(group.nextAt, op.startedAt) : op.startedAt;
            return phase + (Math.floor((slot - phase) / cadence) + 1) * cadence;
        }
        // Advance from the requested slot. Skip missed periods without
        // accumulating catch-up requests or drifting with each reply.
        const missed = Math.max(0, Math.floor((op.startedAt - group.nextAt) / cadence));
        return group.nextAt + (missed + 1) * cadence;
    }
    _finishPoll(op, error, reply, now) {
        const poll = op.poll;
        const connected = this._live(op.link) && op.epoch === op.link.epoch && poll.connection === this.timingConnection;
        const part = !error && reply && reply.replies && reply.replies.get(identifier(poll));
        const target = connected && this.targets.get(op.target);
        if (target && op.dispatched) {
            if (!op.accepted && error && error.busy) {
                // An overlap refusal says nothing about the combination. A
                // serial refusal should not cost a failed probe every poll.
                if (op.depth === 1) target.separateUntil = now + OVERLAP_RETRY_MS;
            } else if (part && reply.replies.size === op.widths.size) target.mixedOK = true;
            else {
                // A proven combination can recover after a transient outage.
                // Unproven or incomplete layouts stay separate until reconnect.
                const transient = error && (error.kind === 'timeout' || error.ecuBusy);
                target.separateUntil = target.mixedOK && transient ? now + OVERLAP_RETRY_MS : Infinity;
                target.mixedOK = false;
            }
        }
        if (!connected || !poll.canDispatch()) {
            op.result = { error: { kind: connected ? 'cancelled' : 'connection', note: 'Timing poll cancelled' }, at: now };
        } else if (part && op.accepted) {
            op.result = { reply: Object.assign(part, { receivedAt: reply.receivedAt }), at: now };
        } else {
            // Always try a failed combination separately before mixing again.
            // Repeated ECU-busy replies must reach the poll's normal backoff.
            poll.standalone = true;
            if (error && error.kind === 'timeout') poll.retryAt = now + FAST_POLL_MS;
            this.timingQueue.unshift(poll);
        }
    }
    _trackBatch(op, current, error, reply, now) {
        const target = this.targets.get(op.target);
        if (!target || !this._live(op.link) || op.epoch !== op.link.epoch) return;
        // A page change can retire every decoder while its request is on
        // the wire. Recognize a late batch even after returning to that tab.
        if (error && error.kind === 'timeout') target.lateBatch = { widths: op.widths, until: now + op.requestMs };
        if (!current) return;
        if (op.accepted && !error && reply.replies.size === op.widths.size) {
            target.provenDids = Math.max(target.provenDids || 0, op.widths.size);
        } else if (op.widths.size > MAX_DIDS && op.widths.size > target.provenDids) {
            // A native refusal can arrive before acceptance. Return to the
            // last working size without penalizing all the fields in it.
            target.maxDids = target.provenDids;
            op.refusedGrowth = true;
        }
    }
    _finish(op, error, reply) {
        if (op.done) return;
        op.done = true; clearTimeout(op.timer);
        const current = this._current(op), now = Date.now();
        const refusedOverlap = op.depth > 1 && error && (error.kind === 'verdict' || error.kind === 'send');
        if (current && refusedOverlap) {
            this.readWindow = Math.min(this.readWindow, op.depth - 1);
            this.probeAt = now + OVERLAP_RETRY_MS;
            error.busy = true;
        } else if (current && op.answerBeforeAck && op.depth === 1 && !exclusive(op.group)) {
            // When the method itself outlasts the ECU reply, the serialized
            // native queue has no spare slot. Re-probe on a normal handoff.
            this.readWindow = 1;
        } else if (current && !error && !op.answerBeforeAck && !exclusive(op.group) &&
            this.liveGauges && op.depth === this.readWindow && now >= this.probeAt) {
            // Grow by one only after this depth returned an addressed reply.
            // Every TASU method invocation is still serialized through the kit.
            this.readWindow++;
        }
        const busy = error && error.busy && !refusedOverlap;
        if (op.batch && op.dispatched) this._trackBatch(op, current, error, reply, now);
        if (this.onRequest && op.dispatched && !op.group.control) this.onRequest(op, error, now);
        if (current && op.dispatched && (op.accepted || busy || error && error.kind === 'timeout')) {
            const target = this.targets.get(op.group.target) || { misses: 0, retryAt: 0 };
            if (reply && reply.ecu === op.target) {
                target.elapsed = Math.max(1, now - op.startedAt);
                this.readMs = Math.min(target.elapsed, FAST_REQUEST_MS / 2);
            }
            if (error && error.kind === 'timeout') {
                if (op.group.timing && op.group.payloadBytes && target.separateUntil) {
                    target.separateUntil = Math.max(target.separateUntil, now + OVERLAP_RETRY_MS);
                }
                // Some transports accept an overlapping send but lose its reply.
                // Two newly silent, distinct ECUs warrant a trial back in serial mode.
                if (!target.misses && this.liveGauges && op.shared && this.readWindow > 1) {
                    if (op.depth > 1) target.tryFirst = true;
                    const miss = this.overlapMiss;
                    if (miss && miss.target !== op.target && now - miss.at <= 2 * STATUS_REQUEST_MS) {
                        this.readWindow = 1; this.probeAt = now + OVERLAP_RETRY_MS;
                        this.overlapMiss = null;
                    } else this.overlapMiss = { target: op.target, at: now };
                }
                // A silent ECU may have many due status DIDs. After two misses
                // probe one at a time with backoff instead of paying every timeout.
                target.misses++;
                // An individual identity or timing read can go silent while
                // the same DME keeps answering pressure and kickdown reads.
                const reading = !op.group.timing || op.group.engineIdentification || op.group.payloadBytes !== undefined;
                const recentlyAnswered = this.liveGauges && reading && !op.group.control &&
                    target.lastReplyAt !== undefined && op.startedAt - target.lastReplyAt <= STATUS_REQUEST_MS * 2;
                target.retryAt = now + (target.misses === 1 ? (recentlyAnswered ? 0 : op.requestMs) :
                    Math.min(30000, 5000 * Math.pow(2, Math.min(3, target.misses - 2))));
            } else if (reply && reply.ecu === op.group.target) {
                target.misses = 0; target.retryAt = 0; target.lastReplyAt = now;
            }
            if (busy) deferBusy(target, now);
            else if (reply) target.busyCount = 0;
            this.targets.set(op.group.target, target);
        }
        if (current && busy && !(this.liveGauges && error.ecuBusy)) this.busyUntil = now + BUSY_RETRY_MS;
        if (op.poll) this._finishPoll(op, error, reply, now);
        if (op.group.timing) {
            if (current && refusedOverlap && !exclusive(op.group) && error.kind === 'verdict' &&
                transportBusy(op.verdict) && !op.group.deferred) {
                // The provider never admitted this read. Keep its original queue
                // age for one retry at the reduced depth. Never repeat a write.
                op.group.deferred = true;
                this.timingQueue.unshift(op.group);
                this._release(op);
                return;
            }
            op.result = { error: error || (!current ? { kind: 'connection', note: 'Diagnostic provider disconnected' } : null),
                reply, at: now };
            this._release(op);
            return;
        }
        let deliveries;
        if (current && error && (!op.dispatched || error.busy)) {
            // A busy verdict consumes no sampling slot. The smaller read window,
            // provider backoff or ECU backoff above gates the next attempt.
            const target = this.targets.get(op.target);
            // The provider is shared. Don't unlearn a working packet on
            // two adjacent busy verdicts from a short contention burst.
            const transient = op.batch && !error.ecuBusy && target &&
                target.provenDids >= op.widths.size && target.busyCount < 4;
            if (busy && op.dispatched && op.batch && !op.poll && !op.refusedGrowth && !transient &&
                op.groups.some((g) => g.busyCount)) {
                // Repeated refusals could belong to just one field. Check it
                // separately so the remaining fields can resume batching.
                this._recoverBatch(op, error, now);
            } else if (!refusedOverlap && !op.refusedGrowth && !op.group.control && !op.poll) {
                for (const group of op.groups) {
                    // Leave the intended sample slot intact. A repeatedly busy
                    // field must yield even when it is the oldest on the page.
                    deferBusy(group, now);
                    if (group.batchCheck) this._checkBatchMember(group, false);
                }
            }
        } else if (current && op.batch && error) {
            // Retry regular identifiers without a rejected mixed poll before
            // attributing the failure to an ordinary packet or its size.
            if (!op.poll && !op.refusedGrowth) this._recoverBatch(op, error, now);
        } else if (current) {
            if (op.aliases && !error) {
                for (const peer of op.aliases) {
                    if (peer.nextAt <= reply.receivedAt && this.groups.includes(peer) &&
                        (!op.batch || reply.replies.has(identifier(peer)))) op.groups.push(peer);
                }
            }
            deliveries = [];
            op.groups.forEach((group) => {
                if (group.control || !this.groups.includes(group)) return;
                group.busyCount = 0; group.retryAt = 0;
                const part = op.batch ? reply.replies.get(identifier(group)) : reply;
                let delivered = false;
                if (error) this._status(group, error.state, error.note, deliveries);
                else if (part) delivered = this._deliver(group, part, deliveries);
                if (delivered && group.focusedFast && group.fallback) this._pairFallback(group, op, reply.receivedAt);
                const checking = !!group.batchCheck;
                this._checkBatchMember(group, delivered);
                group.silent = error && error.kind === 'timeout' ? (group.silent || 0) + 1 : 0;
                if (group.silent === 1 && this.liveGauges && instrument(group) && (checking || group.payloadBytes !== undefined) &&
                    (!group.candidates || group.candidates.length === 1)) {
                    // A previously valid single gets one early retry. Leave a
                    // full timeout for late replies. A second miss backs off.
                    group.payloadBytes = undefined;
                    group.retryAt = now + op.requestMs;
                    return;
                }
                if (op.batch && !delivered) {
                    if (!part && (op.refusedGrowth || op.poll)) return;
                    // Confirm this gauge on its own before advancing its existing fallback list.
                    group.payloadBytes = undefined; group.nextAt = now;
                    group.batchAfter = now + STATUS_RETRY_MS;
                    return;
                }
                const cadence = group.pollMs;
                // Give the other gauges on this ECU time to run after a
                // complete round of silent candidates. Keep their order.
                const retryMs = group.statusPoll ? STATUS_RETRY_MS * (group.silent > 1 ? 2 : 1) : 5000;
                const paced = this.liveGauges || group.focusedFast || group.statusPoll;
                group.nextAt = error ? now + Math.max(retryMs, cadence) : this._nextSlot(group, op);
                if (error) group.payloadBytes = undefined;
                else if (!op.batch && paced && group.sid === 0x22 && (this.liveGauges || !group.candidates || group.batchPressure) &&
                    now >= (group.batchAfter || 0)) {
                    const length = part.uds.length - 3;
                    if (delivered && this._payloadFits(group, length)) {
                        // Join the earliest compatible poll without postponing any other gauge.
                        if (group.payloadBytes === undefined && !group.timed && !(this.statusPage && group.focusedFast)) {
                            for (const peer of this.groups) {
                                if (batchPeer(group, peer)) group.nextAt = Math.min(group.nextAt, peer.nextAt);
                            }
                        }
                        group.payloadBytes = length;
                    } else group.payloadBytes = undefined;
                }
                if (group.candidates) {
                    if (!error && delivered) {
                        const { d } = group.entries[0];
                        if (!d.selectDiagCandidates) this.picks[d.id] = group.pick;
                        group.failedCandidates = 0;
                    } else {
                        this._choose(group, (group.pick + 1) % group.candidates.length);
                        group.failedCandidates++;
                        // A definitive addressed refusal or invalid field leaves
                        // the ECU free to try its next candidate on the next turn.
                        const retryDelay = !error || error.nrc !== undefined ? 0 : 50;
                        group.nextAt = now + (group.failedCandidates < group.candidates.length ? retryDelay : Math.max(retryMs, cadence));
                        if (group.failedCandidates >= group.candidates.length) group.failedCandidates = 0;
                    }
                }
            });
        }
        if (op.group.control) {
            if (!current) op.group.reject(new Error('Exhaust control cancelled'));
            else if (error) op.group.reject(new Error(error.note));
            else op.group.resolve(reply);
        }
        // Queue the next native call before history, log and redraw work. Publish
        // the whole reply synchronously, still on its original arrival clock.
        this._release(op);
        if (deliveries && deliveries.length) this.model.receiveBatch(deliveries, reply ? reply.receivedAt : now);
    }
    _release(op) {
        if (!op.done || this.pending.get(op.target) !== op || !op.sendSettled && op.dispatched) return;
        if (op.result) {
            const request = op.poll || op.group;
            const { error, reply, at } = op.result;
            const details = { dispatched: op.dispatched, startedAt: op.startedAt, verdict: op.verdict,
                queueMs: Math.max(0, (op.dispatched ? op.startedAt : at) - request.queuedAt),
                elapsedMs: op.dispatched ? Math.max(0, at - op.startedAt) : 0 };
            if (error) request.reject(Object.assign(new Error(error.note), details, { kind: error.kind, busy: error.busy }));
            else request.resolve(Object.assign(reply, details));
        }
        if (!op.sendSettled) {
            // The guard will reject this job if the kit eventually runs it.
            // Until then retain the serialization lock, but settle only once.
            op.result = null;
            this._wake();
            return;
        }
        const admitted = op.accepted && this._current(op);
        this.pending.delete(op.target);
        if (this.exclusive === op) this.exclusive = null;
        const now = Date.now();
        const elapsed = op.dispatched ? Math.max(1, now - op.startedAt) : 0;
        if (elapsed && admitted) op.groups.forEach((group) => {
            group.lastReadMs = elapsed; group.lastStartAt = op.startedAt;
            if (this.liveGauges) group.servedOrder = ++this.servedOrder;
        });
        if (admitted && this.liveGauges) {
            if (op.groups.some((g) => g.focusedFast)) this.footerStreak = 0;
            else if (op.group.timed) this.footerStreak++;
        }
        // Keep the queues alternating even on Fuel and in the background.
        // Charge the actual turn, which can differ from the first field.
        const retryingPoll = op.poll && !op.result;
        const extra = admitted && !retryingPoll && !op.lead.control && !instrument(op.lead);
        if (extra) this.preferTiming = !op.lead.timing;
        if (extra && this.liveGauges) this._chargeBackground(op, elapsed, now);
        if (op.group.timing && op.result) {
            // Give a completed timing read a chance to enqueue cleanup or its next
            // step before selecting the next regular diagnostic request.
            setImmediate(() => this._wake());
            return;
        }
        this._wake();
    }
    _chargeBackground(op, elapsed, now) {
        const target = this.targets.get(op.target);
        const separate = this.statusPage && this.readWindow > 1 && target && target.separateUntil > now;
        // An ordinary read that supplied every fast gauge on this DME used
        // a pressure slot. The standalone timing poll still needs its turn.
        if (separate && op.batch && op.answer && op.answer.replies && op.answer.replies.size === op.widths.size &&
            op.groups.some((g) => g.focusedFast) &&
            this.groups.every((g) => g.target !== op.target || !g.focusedFast || op.groups.includes(g))) return;
        let factor = target && target.maxDids === 1 ? 2 : BACKGROUND_COST_FACTOR;
        if (separate && op.group.timing && op.group.payloadBytes && elapsed < FAST_POLL_MS) {
            // An 80 ms read leaves 20 ms per 100 ms slot, enough for
            // another read after four pressure packets.
            factor = Math.min(factor, elapsed / (FAST_POLL_MS - elapsed));
        }
        const cost = (op.answer ? elapsed : this.readMs) * factor;
        // A successful combined poll served both queues. On a saturated
        // Driving link, give part of the saved turn to the chassis.
        const shared = !this.statusPage && this.readWindow === 1 && op.poll && op.result && op.result.reply;
        this.backgroundTurnAt = now + Math.max(FAST_POLL_MS, cost + (shared ? Math.min(FAST_REQUEST_MS, cost / 2) : 0));
        if (target) { target.lastBackgroundAt = now; target.backgroundTurnAt = this.backgroundTurnAt; }
    }
    close() {
        if (this.closed) return;
        this.closed = true; this.generation++;
        clearTimeout(this.timer); this.timer = null; this.groups = [];
        this._timingLink(null, 'Diagnostic service closed');
        if (this.control) {
            this.control.cancelled = true;
            if (this.control.request) this.control.request.reject(new Error('Exhaust control closed'));
        }
        this.pending.forEach((op) => this._finish(op));
        if (this.link) this._dispose(this.link);
    }
}
module.exports = { DiagnosticServices, FAST_POLL_MS };
