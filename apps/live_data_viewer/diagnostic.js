'use strict';
const D = require('./definitions');
const { Diag, NRC, hex } = require('./kit/diag');

const REQUEST_MS = 5000;
const FAST_REQUEST_MS = 1000, FAST_POLL_MS = 100, BUSY_RETRY_MS = 100, MAX_DIDS = 8;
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
function identifier(group) { return group.entries[0].config.did; }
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
        this.liveGauges = false; this.statusPage = false; this.statusEpoch = 0; this.servedOrder = 0; this.footerStreak = 0;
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
                if (d.id === 'boostAbsolute' || d.id === 'barometricPressure') group.boost = true;
                group.entries.push({ d, config: c });
            } catch (error) { this.model.transport(D.sourceKey(d), d.field, 'error', error.message); }
        });
        // Keep a continuing group's validated DID, schedule and pending reply when
        // unrelated Driving groups are added or removed.
        this.groups = Array.from(groups.values(), (group) => {
            group.signature = JSON.stringify(group.entries.map(({ d }) => sourceFor(d)));
            const schedule = { focusedFast: !!group.focusedFast, timed: group.entries.some(({ d }) => !!d.sampleMs), statusPoll: !!group.statusPoll,
                batchPressure: !!group.batchPressure, refreshPriority: !!group.refreshPriority,
                background: group.entries.every(({ d }) => !!d.background),
                pollMs: group.focusedFast ? FAST_POLL_MS : Math.min(...group.entries.map(({ d }) => d.pollMs || FAST_POLL_MS)) };
            const old = previous.get(group.key);
            if (old && old.signature === group.signature) {
                if (schedule.pollMs < old.pollMs) old.nextAt = Math.min(old.nextAt, now);
                return Object.assign(old, schedule);
            }
            if (old && group.entries.some(({ d }) => d.selectDiagCandidates)) {
                this._status(group, 'waiting', 'Waiting for a measurement with the new engine profile');
            }
            return Object.assign(group, schedule);
        });
        for (const group of this.groups) {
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
    requestTiming(connection, target, sid, params, timeoutMs, canDispatch, draining, engineIdentification = false) {
        if (this.closed || !connection || connection !== this.timingConnection) {
            return Promise.reject(Object.assign(new Error('Diagnostic provider disconnected'), { kind: 'connection' }));
        }
        return new Promise((resolve, reject) => {
            this.timingQueue.push({ timing: true, engineIdentification, connection, target, sid, params, timeoutMs,
                canDispatch, draining, queuedAt: Date.now(), resolve, reject });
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
        const link = { closed: false, ready: false, available: null, epoch: 0, proxy: null, waitTimer: null, diag: null };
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
                    if (!this._current(op) || op.done || op.group.timing && !op.group.canDispatch()) {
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
                this.pending.forEach((op) => this._finish(op, { state: 'unavailable', kind: 'connection', note: 'Diagnostic provider disconnected' }));
                if (link.ready && this.timingListener) this._awaitProvider(link);
            } else {
                const now = Date.now();
                this.groups.forEach((group) => {
                    group.payloadBytes = undefined; group.batchAfter = 0; group.nextAt = now; group.lastReadMs = 0;
                    group.lastStartAt = undefined; group.lastMalformedAt = undefined; group.batchCheck = null;
                });
                this.targets.clear(); this.busyUntil = 0; this.backgroundTurnAt = now + FAST_POLL_MS;
                this.readWindow = 1; this.probeAt = 0; this.overlapMiss = null; this.footerStreak = 0;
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
        if (!this._live(this.link) || !this.link.ready || !this.link.diag.available || this.sending || this.exclusive) return;
        if (now < this.busyUntil) { this._schedule(this.busyUntil - now); return; }
        if (this.control) {
            if (this.pending.size || !this.control.request) return;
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
        if (this.timingBarrier) {
            if (this.pending.size) return;
            const request = this.timingBarrier;
            this.timingBarrier = null;
            this.timingQueue.splice(this.timingQueue.indexOf(request), 1);
            this._request(request);
            return;
        }
        if (this.pending.size >= (this.liveGauges ? this.readWindow : 1)) return;
        const needBoost = this.groups.length && this.model.boostFromDme();
        let nextAt = Infinity;
        const groups = this.groups.filter((group) => {
            if (this.pending.has(group.target)) return false;
            const wanted = (!group.boost || needBoost) && group.entries.some(({ d }) =>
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
            // On a serial-only link, start a footer read in time for its reply
            // to meet the slot. Bound the lead even after a very slow response.
            const lead = group.timed && target && this.readWindow === 1 && now < this.probeAt ?
                Math.min(target.elapsed || 0, group.pollMs / 2) : 0;
            return Math.max((group.nextAt || 0) - lead, target && target.retryAt || 0);
        };
        const targetSlots = this.liveGauges && this.readWindow - this.pending.size > 1 ? new Map() : null;
        let fast = null, timed = null, prime = null, nextInstrumentAt = Infinity;
        for (const group of groups) {
            const recheck = group.batchCheck && group.batchCheck.pending.has(group);
            if (!this.liveGauges || !instrument(group) && !recheck) continue;
            const at = dueAt(group);
            nextInstrumentAt = Math.min(nextInstrumentAt, at);
            if (targetSlots) targetSlots.set(group.target, Math.min(targetSlots.get(group.target) || Infinity, at));
            if (at > now) continue;
            // Start with the measured barometric reference, then learn each pressure's
            // width once. Other controllers can start their own reads during these waits.
            if ((recheck || this.statusPage && group.lastStartAt === undefined && (group.reference || group.focusedFast)) &&
                (!prime || group.reference)) prime = group;
            if (!instrument(group)) continue;
            if (group.timed) {
                if (!timed || dueOrder(group, timed) < 0) timed = group;
            } else if (!fast || dueOrder(group, fast) < 0) fast = group;
        }
        if (nextInstrumentAt > now) nextAt = Math.min(nextAt, nextInstrumentAt);
        // Footer deadlines can coincide. Give a waiting chassis gauge a turn
        // after two footer reads if the fixed-rate work itself saturates TASU.
        const footerDue = prime || ((!fast || this.footerStreak < 2) ? timed : null);

        // Use measured transaction time to fill gaps, including BM3 reads whose
        // failure timeout can be much longer than their normal round trip.
        const fits = (group) => {
            if (!this.liveGauges) return true;
            if (footerDue && (!targetSlots || footerDue.target === group.target || exclusive(group))) return false;
            const target = this.targets.get(group.target);
            const cost = group.lastReadMs || target && target.elapsed || FAST_POLL_MS;
            const slot = targetSlots && !exclusive(group) ? targetSlots.get(group.target) || Infinity : nextInstrumentAt;
            if (cost <= slot - now) return true;
            const lastTurn = targetSlots && target ? target.backgroundTurnAt || 0 : this.backgroundTurnAt;
            // A never-read DID cannot share a packet until its width is known.
            // Allow one such single between pressure batches on a saturated DME.
            const discoveryAt = this.statusPage && group.statusPoll && group.lastStartAt === undefined && target && cost < group.pollMs ?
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
            if (request.draining && request.draining()) return true;
            const at = dueAt(request);
            if (at > now) { nextAt = Math.min(nextAt, at); return false; }
            return fits(request) && (!background || this.preferTiming);
        });
        if (timing) {
            this.preferTiming = false;
            if (exclusive(timing) && this.pending.size) { this.timingBarrier = timing; return; }
            this.timingQueue.splice(this.timingQueue.indexOf(timing), 1);
            this._request(timing);
            return;
        }
        const due = footerDue || background || fast || timed;
        if (due) {
            if (background) this.preferTiming = true;
            this._request(due, this._dueBatch(due, groups, now, dueAt), groups);
        } else if (Number.isFinite(nextAt)) this._schedule(nextAt - now);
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
        const maxDids = target && target.maxDids || MAX_DIDS, maxBytes = target && target.maxBytes || Infinity;
        let bytes = 3 + first.payloadBytes; // Positive SID, first echoed DID and data.
        const peers = groups.filter((g) => !g.batchCheck && batchPeer(first, g, this.liveGauges) &&
            (dueAt(g) <= now || this.statusPage && !first.focusedFast && g.focusedFast && target &&
                g.nextAt <= now + Math.min(FAST_POLL_MS, target.elapsed || 0)));
        const priority = (g) => {
            // Spare bytes in an already necessary read can sample a pressure whose
            // next slot falls inside this round trip. Every due field goes first.
            if (dueAt(g) > now) return -1;
            // Spend a slot on an overdue slower DID before it misses another period.
            // This matters when the ECU accepts only two or three identifiers.
            if (this.liveGauges && !g.focusedFast && now - g.nextAt >= g.pollMs / 2 &&
                (g.timed || this.statusPage && (!target || target.elapsed < g.pollMs))) return 3;
            return this.liveGauges && g.focusedFast ? 2 : instrument(g) ? 1 : 0;
        };
        for (const group of peers.sort((a, b) => priority(b) - priority(a) || dueOrder(a, b))) {
            const did = identifier(group);
            if (widths.has(did)) {
                if (widths.get(did) !== group.payloadBytes) continue;
            } else {
                const size = 2 + group.payloadBytes;
                if (widths.size >= maxDids || bytes + size > maxBytes) continue;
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
        if (target && (error.nrc === 0x31 || error.kind === 'timeout') && op.groups.every((g) => this.groups.includes(g))) {
            const limit = error.nrc === 0x31 || target.lastBatchTimeout !== undefined && now - target.lastBatchTimeout < STATUS_RETRY_MS;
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
        if (delivered && check.pending.size) return;
        // NRC 31 can mean an unsupported DID or a multi-read restriction. Only
        // narrow the target's count when every member still works by itself.
        if (delivered && check.limit) check.target.maxDids = Math.min(check.target.maxDids || MAX_DIDS, check.count - 1);
        check.groups.forEach((g) => { g.batchCheck = null; });
    }
    _request(group, groups, eligible) {
        groups = groups || [group];
        const link = this.link, diag = link.diag;
        // Several gauges can select different fields of one DID. Request it once and
        // give each gauge its own validated reply and decoder.
        const widths = groups.length > 1 ? new Map(groups.map((g) => [identifier(g), g.payloadBytes])) : null;
        const batch = !!widths && widths.size > 1;
        const params = batch ? Array.from(widths.keys()).reduce((all, did) => all.concat(did >> 8, did & 255), []) : group.params;
        const requestMs = group.timing ? group.timeoutMs : group.control ? REQUEST_MS :
            group.focusedFast && !this.statusPage ? FAST_REQUEST_MS : STATUS_REQUEST_MS;
        const queuedAt = Date.now();
        // Another decoder of a requested identifier can become due while the
        // ECU is answering. Keep only peers eligible under this page's source
        // priorities; recovery probes still require their individual packet.
        const aliases = eligible && eligible.filter((peer) => {
            if (peer.target !== group.target || peer.sid !== group.sid || groups.includes(peer)) return false;
            const did = identifier(peer);
            if (!batch) return did === identifier(group);
            return !peer.batchCheck && !(peer.batchAfter > queuedAt) && widths.has(did) &&
                (peer.payloadBytes === undefined || peer.payloadBytes === widths.get(did));
        });
        const op = { link, target: group.target, group, groups, aliases, batch, widths, requestMs, queueUntil: queuedAt + QUEUE_WAIT_MS, startedAt: null,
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
        Promise.resolve().then(() => {
            if (!this._current(op) || op.done) throw new Error('Diagnostic request cancelled');
            return diag.send(group.target, group.sid, params, { maxRetries: 0, callTimeoutMs: requestMs });
        }).then((verdict) => {
            op.sendSettled = true;
            this.sending = null;
            op.verdict = verdict;
            if (op.done) { this._release(op); return; }
            if (!['NO_ERROR', 'REQUEST_PENDING', '0', '1'].includes(verdict)) {
                this._finish(op, { state: 'error', kind: 'verdict', busy: transportBusy(verdict),
                    note: 'Diagnostic transport refused: ' + verdict }); return;
            }
            op.accepted = true;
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
    _deliver(group, reply, deliveries, at) {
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
            if (deliveries) deliveries.push({ key, field: d.field, raw, validated });
            else this.model.receive(key, d.field, raw, 'diagnostic', at, validated);
            delivered = true;
        });
        return delivered;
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
        } else if (current && !error && !exclusive(op.group) && this.liveGauges && op.depth === this.readWindow && now >= this.probeAt) {
            // Grow by one only after this depth returned an addressed reply.
            // Every TASU method invocation is still serialized through the kit.
            this.readWindow++;
        }
        if (current && op.dispatched && (op.accepted || error && error.kind === 'timeout')) {
            const target = this.targets.get(op.group.target) || { misses: 0, retryAt: 0 };
            if (reply && reply.ecu === op.target) target.elapsed = Math.max(1, reply.receivedAt - op.startedAt);
            if (error && error.kind === 'timeout') {
                // Some transports accept an overlapping send but lose its reply.
                // Two newly silent, distinct ECUs warrant a trial back in serial mode.
                if (!target.misses && this.liveGauges && op.shared && this.readWindow > 1) {
                    const miss = this.overlapMiss;
                    if (miss && miss.target !== op.target && now - miss.at <= 2 * STATUS_REQUEST_MS) {
                        this.readWindow = 1; this.probeAt = now + OVERLAP_RETRY_MS;
                        this.overlapMiss = null;
                    } else this.overlapMiss = { target: op.target, at: now };
                }
                // A silent ECU may have many due status DIDs. After two misses
                // probe one at a time with backoff instead of paying every timeout.
                target.misses++;
                // An unanswered identity read can coexist with healthy gauge replies from the same DME.
                const recentlyAnswered = this.liveGauges && (!op.group.timing || op.group.engineIdentification) && !op.group.control &&
                    target.lastReplyAt !== undefined && now - target.lastReplyAt <= STATUS_REQUEST_MS * 2;
                target.retryAt = now + (target.misses === 1 ? (recentlyAnswered ? 0 : op.requestMs) :
                    Math.min(30000, 5000 * Math.pow(2, Math.min(3, target.misses - 2))));
            } else if (reply && reply.ecu === op.group.target) {
                target.misses = 0; target.retryAt = 0; target.lastReplyAt = now;
            }
            if (error && error.ecuBusy) target.retryAt = now + BUSY_RETRY_MS;
            this.targets.set(op.group.target, target);
        }
        if (current && error && error.busy && !refusedOverlap && !(this.liveGauges && error.ecuBusy)) this.busyUntil = now + BUSY_RETRY_MS;
        if (op.group.timing) {
            op.result = { error: error || (!current ? { kind: 'connection', note: 'Diagnostic provider disconnected' } : null),
                reply, at: now };
            this._release(op);
            return;
        }
        if (current && error && (!op.dispatched || error.busy)) {
            // Queue expiry and busy refusals provide no new measurement.
            op.groups.forEach((group) => { group.nextAt = now + BUSY_RETRY_MS; });
        } else if (current && op.batch && error) {
            this._recoverBatch(op, error, now);
        } else if (current) {
            if (op.aliases && !error) {
                for (const peer of op.aliases) {
                    if (peer.nextAt <= reply.receivedAt && this.groups.includes(peer) &&
                        (!op.batch || reply.replies.has(identifier(peer)))) op.groups.push(peer);
                }
            }
            const deliveries = op.groups.length > 1 || !op.group.control && op.group.entries.length > 1 ? [] : null;
            op.groups.forEach((group) => {
                if (group.control || !this.groups.includes(group)) return;
                const part = op.batch ? reply.replies.get(identifier(group)) : reply;
                let delivered = false;
                if (error) this._status(group, error.state, error.note, deliveries);
                else if (part) delivered = this._deliver(group, part, deliveries, reply.receivedAt);
                this._checkBatchMember(group, delivered);
                const cadence = group.pollMs, retryMs = group.statusPoll ? STATUS_RETRY_MS : 5000;
                const paced = this.liveGauges || group.focusedFast || group.statusPoll;
                if (error) group.nextAt = now + Math.max(retryMs, cadence);
                else if (this.statusPage && group.focusedFast) {
                    // Keep pressures on a shared phase after discovery, an OBD fallback
                    // or a split batch. Skip missed slots without adding a reply-time delay.
                    const slot = op.aliases && op.aliases.includes(group) ? Math.max(group.nextAt, op.startedAt) : op.startedAt;
                    group.nextAt = this.statusEpoch + (Math.floor((slot - this.statusEpoch) / cadence) + 1) * cadence;
                } else {
                    // Advance from the requested slot. A late start doesn't shift
                    // every subsequent reading, and missed slots never accumulate.
                    const missed = Math.max(0, Math.floor((op.startedAt - group.nextAt) / cadence));
                    group.nextAt += (missed + 1) * cadence;
                }
                if (op.batch && !delivered) {
                    // Confirm this gauge on its own before advancing its existing fallback list.
                    group.payloadBytes = undefined; group.nextAt = now;
                    group.batchAfter = now + STATUS_RETRY_MS;
                    return;
                }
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
            if (deliveries && deliveries.length) this.model.receiveBatch(deliveries, reply ? reply.receivedAt : now);
        }
        if (op.group.control) {
            if (!current) op.group.reject(new Error('Exhaust control cancelled'));
            else if (error) op.group.reject(new Error(error.note));
            else op.group.resolve(reply);
        }
        // Even a response timeout cannot start a second native call before the first settles.
        this._release(op);
    }
    _release(op) {
        if (!op.done || !op.sendSettled || this.pending.get(op.target) !== op) return;
        this.pending.delete(op.target);
        if (this.exclusive === op) this.exclusive = null;
        const now = Date.now();
        const elapsed = op.dispatched ? Math.max(1, now - op.startedAt) : 0;
        if (elapsed && op.accepted) op.groups.forEach((group) => {
            group.lastReadMs = elapsed; group.lastStartAt = op.startedAt;
            if (this.liveGauges) group.servedOrder = ++this.servedOrder;
        });
        if (instrument(op.group) && op.accepted) this.footerStreak = op.group.timed ? this.footerStreak + 1 : 0;
        if (this.liveGauges && !instrument(op.group) && !op.group.control) {
            const target = this.targets.get(op.target);
            const factor = target && target.maxDids === 1 ? 2 : BACKGROUND_COST_FACTOR;
            this.backgroundTurnAt = now + Math.max(FAST_POLL_MS, elapsed * factor);
            if (target) { target.lastBackgroundAt = now; target.backgroundTurnAt = this.backgroundTurnAt; }
        }
        if (op.group.timing) {
            const { error, reply, at } = op.result;
            const details = { dispatched: op.dispatched, startedAt: op.startedAt, verdict: op.verdict,
                queueMs: Math.max(0, (op.dispatched ? op.startedAt : at) - op.group.queuedAt),
                elapsedMs: op.dispatched ? Math.max(0, at - op.startedAt) : 0 };
            if (error) op.group.reject(Object.assign(new Error(error.note), details, { kind: error.kind, busy: error.busy }));
            else op.group.resolve(Object.assign(reply, details));
            // Give a completed timing read a chance to enqueue cleanup or its next
            // step before selecting the next regular diagnostic request.
            setImmediate(() => this._wake());
            return;
        }
        this._wake();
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
