'use strict';
const { FuelMeasurements, COUNTER_SOURCE, FRESH_MS, REQUEST_MS } = require('./fuel_intervals');
const GALLON_LITRES = 3.785411784;
const POLL_MS = 1000;
const REPROBE_MS = 30000, RETRY_WITHOUT_FUEL_MS = 5000;
const CALIBRATION_WINDOW_MS = 60000;
// Master indexes for N63TU_R0, S63TU_R0, DME8FF_R and DME98_R in the upstream SGBD catalog.
const TWIN_DME = new Set(['0F1A10', '0F1A20', '0F2422', '0F2424', '0F2426', '0F2427', '0F2428', '0F2429',
    '0F242A', '0F242C', '0F242E', '0F2460', '0F25A0', '0F25A2', '0F26B4',
    '0F26B8', '0F26BC', '0F26E0', '0F26E4', '0F26E8', '0F2930', '0F2E00']);
const IDENTITY = { ecu: 0x12, sid: 0x22, params: [0xF1, 0x50], bytes: 3 };
const BANK_1 = { ecu: 0x12, sid: 0x22, params: [0x56, 0x56], bytes: 2, factor: 0.00119209 * 3.6 };
const BANK_2 = Object.assign({}, BANK_1, { ecu: 0x13 });
const OBD = { ecu: 0x12, sid: 0x01, params: [0x5E], bytes: 2, factor: 0.05 };
const OBD_UDS = { ecu: 0x12, sid: 0x22, params: [0xF4, 0x5E], bytes: 2, factor: OBD.factor };
const mono = () => { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1000000; };
const byte = (n) => Number.isInteger(n) && n >= 0 && n <= 255;
function deadline(promise, ms) {
    let timer;
    return Promise.race([Promise.resolve(promise), new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Diagnostic initialization timed out')), ms);
    })]).then((value) => { clearTimeout(timer); return value; }, (error) => { clearTimeout(timer); throw error; });
}
class FuelSource {
    constructor(ctx, changed, Diag) {
        this.ctx = ctx; this.changed = changed; this.Diag = Diag;
        this.running = false; this.closed = false; this.link = null; this.pending = null; this.timer = null;
        this.generation = 0; this.epoch = 0; this.source = null; this.identity = null;
        this.diagnostic = null; this.last = null; this.rate = null; this.acc = 0; this.accMs = 0;
        this.factor = null; this.calibratedSince = null; this.ratios = []; this.spread = null; this.lastRateMono = null;
        this.note = 'Fuel acquisition stopped';
        this.firstBank = null; this.probeIdentityAt = 0; this.probeBanksAt = 0; this.obdChoice = OBD;
        this.lastState = 'unavailable';
        this.measurements = null;
    }
    beginRecording(origin) { this.measurements = new FuelMeasurements(origin); }
    endRecording() { this.measurements = null; }
    _live(link) { return this.running && !this.closed && this.link === link && !link.closed; }
    _current(op) { return this._live(op.link) && this.pending === op && op.generation === this.generation; }
    _shutdown(proxy) {
        if (proxy && proxy.shutdown) Promise.resolve().then(() => proxy.shutdown()).catch((error) => {
            if (this.ctx.log) this.ctx.log.warn('Fuel diagnostic shutdown: ' + error);
        });
    }
    _dispose(link) {
        if (!link || link.closed) return;
        link.closed = true;
        if (link.diag) link.diag.removeAllListeners();
        this._shutdown(link.proxy); link.proxy = null;
        if (this.link === link) this.link = null;
    }
    _clearCounterWindow() {
        this.last = null; this.rate = null; this.acc = 0; this.accMs = 0;
        this.ratios = []; this.spread = null;
        if (this.measurements) this.measurements.breakCounter();
    }
    _clearCalibration() {
        this.factor = null; this.calibratedSince = null; this.lastRateMono = null;
        this._clearCounterWindow();
    }
    interruptCounter() {
        this._clearCounterWindow();
        this._emit(mono());
    }
    resetCounter() {
        this._clearCalibration();
        this._emit(mono());
    }
    _resetProvider(note) {
        this.generation++; this.identity = null; this.diagnostic = null;
        if (this.measurements) this.measurements.breakDiagnostic();
        this.firstBank = null; this.probeIdentityAt = 0; this.probeBanksAt = 0; this.obdChoice = OBD;
        this._clearCalibration(); this.note = note;
    }
    start() {
        if (this.closed || this.running) return;
        this.running = true; this._resetProvider('Connecting to physical DME0x12');
        this._emit(mono()); this._wake(0);
    }
    stop() {
        if (!this.running) return;
        this.running = false; clearTimeout(this.timer); this.timer = null;
        this._resetProvider('Fuel acquisition stopped');
        if (this.pending) this._finish(this.pending, null, 'Fuel acquisition stopped');
        this._dispose(this.link); this._emit(mono());
    }
    close() { this.stop(); this.closed = true; }
    _wake(ms) {
        if (!this.running || this.closed || this.timer) return;
        this.timer = setTimeout(() => { this.timer = null; this._poll(); }, ms);
        if (this.timer.unref) this.timer.unref();
    }
    _open() {
        const link = { closed: false, ready: false, proxy: null, diag: null };
        this.link = link;
        const signals = this.ctx.signals;
        const guarded = {
            proxy: async (iface, instance) => {
                const opening = signals.proxy(iface, instance);
                opening.then((proxy) => { if (this._live(link)) link.proxy = proxy; else this._shutdown(proxy); }).catch(() => {});
                const proxy = await deadline(opening, 5000);
                if (!this._live(link)) throw new Error('Fuel diagnostic link closed');
                return proxy;
            },
            on: (proxy, name, handler, log) => {
                if (!this._live(link)) return Promise.reject(new Error('Fuel diagnostic link closed'));
                return deadline(signals.on(proxy, name, (value) => { if (this._live(link)) handler(value); }, log), 2000);
            },
            onAvailable: (proxy, handler) => {
                if (!this._live(link)) return Promise.reject(new Error('Fuel diagnostic link closed'));
                return deadline(signals.onAvailable(proxy, (available) => { if (this._live(link)) handler(available); }), 2000);
            },
            call: (proxy, method, params) => {
                const op = this.pending;
                if (!op || !this._current(op) || op.done || op.sent) return Promise.reject(new Error('Fuel diagnostic request cancelled'));
                op.sent = true;
                // signals.call may queue native work: check again at actual native dispatch.
                const native = { callMethod: (name, values, timeout) => {
                    const remaining = op.expires - mono();
                    if (!this._current(op) || op.done || remaining <= 0) throw new Error('Fuel diagnostic dispatch expired');
                    op.dispatched = true;
                    return proxy.callMethod(name, values, Math.max(1, Math.floor(Math.min(timeout, remaining))));
                } };
                return signals.call(native, method, params, Math.max(1, op.expires - mono()));
            },
        };
        try {
            link.diag = new this.Diag(guarded, this.ctx.log); link.diag.quiet = true;
            link.diag.on('available', (available) => {
                if (!this._live(link)) return;
                this._resetProvider(available ? 'Diagnostic provider connected; reading identity' : 'Diagnostic provider disconnected');
                if (this.pending) this._finish(this.pending, null, this.note);
                this._emit(mono()); this._wake(0);
            });
            deadline(link.diag.init(), 10000).then(() => {
                if (!this._live(link)) return;
                if (link.diag.error || !link.diag.p) throw new Error(link.diag.error || 'No diagnostic proxy');
                link.ready = true; this._wake(0);
            }).catch((error) => {
                if (!this._live(link)) return;
                this.note = String(error); this._dispose(link); this._emit(mono()); this._wake(5000);
            });
        } catch (error) {
            this.note = String(error); this._dispose(link); this._emit(mono()); this._wake(5000);
        }
    }
    _poll() {
        if (!this.running || this.closed || this.pending) return;
        if (!this.ctx.signals || this.ctx.preview || !this.ctx.signals.hasNative()) {
            this.note = 'Native fuel diagnostics unavailable'; this._emit(mono()); return;
        }
        if (!this.link) { this._open(); return; }
        const link = this.link;
        if (!link.ready || !link.diag.available) { this._wake(POLL_MS); return; }
        const now = mono();
        if (this.firstBank) this._request(link, BANK_2);
        else if (!this.identity && now >= this.probeIdentityAt) this._request(link, IDENTITY);
        else if (TWIN_DME.has(this.identity) && now >= this.probeBanksAt) this._request(link, BANK_1);
        else this._request(link, this.obdChoice);
    }
    _request(link, choice) {
        const op = { link, choice, generation: this.generation, expires: mono() + REQUEST_MS, nextPollMs: POLL_MS,
            sent: false, dispatched: false, accepted: false, settled: false, done: false, answer: null, timer: null };
        this.pending = op;
        op.frame = (frame) => {
            const receivedMono = mono();
            if (!this._current(op) || !op.dispatched || op.done || op.answer || receivedMono >= op.expires || frame.ecu !== choice.ecu) return;
            const u = frame.uds;
            if (!Array.isArray(u) || !u.every(byte)) return;
            const negative = u[0] === 0x7F && u[1] === choice.sid;
            const positive = u[0] === choice.sid + 0x40 && choice.params.every((v, i) => u[i + 1] === v);
            if (!negative && !positive) return;
            if (negative && u.length === 3 && u[2] === 0x78) return; // hard deadline is never extended
            const valid = positive && u.length === 1 + choice.params.length + choice.bytes;
            const reason = negative && u.length === 3 ? 'DME refusal (NRC 0x' + u[2].toString(16) + ')' :
                valid ? null : 'Malformed DME reply (' + u.length + ' bytes)';
            op.answer = { uds: u.slice(), valid, reason, receivedMono, receivedAt: Date.now() };
            if (op.accepted) this._finish(op, op.answer, reason);
        };
        op.error = (error) => {
            if (!this._current(op) || !op.dispatched || op.done) return;
            this._finish(op, null, 'Fuel transport error: ' + error);
            if (!op.settled) {
                this._resetProvider('Fuel transport failed; waiting for native send to settle');
                this._dispose(link); this._emit(mono());
            }
        };
        link.diag.on('frame', op.frame); link.diag.on('tasError', op.error); link.diag.on('tasReject', op.error);
        op.timer = setTimeout(() => {
            this._finish(op, null, 'Fuel diagnostic request deadline expired');
            // A hung native send retains the single request slot even across stop/start.
            // Retire its proxy; never open a replacement until send() has actually settled.
            if (!op.settled) {
                this._resetProvider('Fuel native send blocked; waiting for transport to settle');
                this._dispose(link); this._emit(mono());
            }
        }, REQUEST_MS);
        Promise.resolve().then(() => {
            if (!this._current(op) || op.done) throw new Error('Fuel diagnostic request cancelled');
            return link.diag.send(choice.ecu, choice.sid, choice.params, { maxRetries: 0, callTimeoutMs: REQUEST_MS });
        }).then((verdict) => {
            op.settled = true;
            if (op.done) { this._release(op); return; }
            if (!['NO_ERROR', 'REQUEST_PENDING', '0', '1'].includes(verdict)) {
                this._finish(op, null, 'Fuel transport refused: ' + verdict); return;
            }
            op.accepted = true;
            if (op.answer) this._finish(op, op.answer, op.answer.reason);
        }, (error) => {
            op.settled = true;
            if (op.done) this._release(op);
            else this._finish(op, null, String(error));
        });
    }
    _finish(op, answer, note) {
        if (op.done) return;
        const current = this._current(op);
        op.done = true; clearTimeout(op.timer);
        op.link.diag.removeListener('frame', op.frame);
        op.link.diag.removeListener('tasError', op.error); op.link.diag.removeListener('tasReject', op.error);
        if (current) {
            const now = mono(), choice = op.choice;
            if (choice === IDENTITY) {
                if (answer && answer.valid) {
                    this.identity = answer.uds.slice(3).map((v) => v.toString(16).toUpperCase().padStart(2, '0')).join('');
                } else this._failure(choice, now, note, answer);
                this.probeIdentityAt = now + REPROBE_MS;
                op.nextPollMs = 0;
            } else this._acceptFlow(op, answer, now, note);
            this._emit(now);
        }
        if (op.settled) this._release(op);
    }
    _failure(choice, now, reason, answer) {
        this.note = 'ECU 0x' + choice.ecu.toString(16) + ' / ' +
            choice.params.map((n) => n.toString(16).padStart(2, '0')).join('') + ' / ' + reason;
        if (this.measurements) this.measurements.failures.push({ atMs: now - this.measurements.origin,
            ecu: choice.ecu, sid: choice.sid, params: choice.params.slice(), reason, reply: answer ? answer.uds : null });
    }
    _acceptFlow(op, answer, now, note) {
        const choice = op.choice, first = this.firstBank;
        this.firstBank = null;
        const base = 1 + choice.params.length;
        const value = answer && answer.valid ? answer.uds[base] * 256 + answer.uds[base + 1] : null;
        const pairExpired = choice === BANK_2 && (!first || answer && answer.receivedMono - first.receivedMono > REQUEST_MS);
        if (value === null || value === 0xFFFF || pairExpired) {
            this._failure(choice, now, value === null ? note : value === 0xFFFF ? 'Invalid fuel rate (0xffff)' :
                'Fuel bank readings are too far apart', answer);
            if (this.measurements) this.measurements.breakDiagnostic();
            if (choice === BANK_1 || choice === BANK_2) {
                this.probeBanksAt = now + REPROBE_MS;
                op.nextPollMs = 0;
            } else {
                this.obdChoice = choice === OBD ? OBD_UDS : OBD;
                if (this.obdChoice === OBD_UDS) op.nextPollMs = 0;
                const retryAt = now + RETRY_WITHOUT_FUEL_MS;
                this.probeBanksAt = Math.min(this.probeBanksAt, retryAt);
                this.probeIdentityAt = Math.min(this.probeIdentityAt, retryAt);
            }
            return;
        }
        const { receivedMono, receivedAt } = answer;
        const reading = { lph: value * choice.factor, receivedMono, receivedAt,
            raw: { ecu: choice.ecu, sid: choice.sid, params: choice.params.slice(), uds: answer.uds, value, receivedMono, receivedAt } };
        if (choice === BANK_1) {
            this.firstBank = reading;
            op.nextPollMs = 0;
            return;
        }
        reading.source = choice === BANK_2 ? 'DME0x12+0x13/5656' : choice === OBD_UDS ? 'DME0x12/F45E' : 'DME0x12/OBD01/5E';
        if (this.measurements) this.measurements.diagnostic(reading.source,
            (choice === BANK_2 ? [first, reading] : [reading]).map((bank) => ({
                at: bank.receivedMono, gph: bank.lph / GALLON_LITRES, ecu: bank.raw.ecu, raw: bank.raw.value,
            })), this.identity);
        if (choice === BANK_2) {
            reading.lph += first.lph;
            reading.receivedMono = first.receivedMono;
            reading.receivedAt = first.receivedAt;
            reading.raw = { banks: [first.raw, reading.raw] };
        }
        if (this.diagnostic && this.diagnostic.source !== reading.source) {
            this._clearCalibration();
        }
        if (this.diagnostic && this.source === reading.source && reading.receivedMono - this.diagnostic.receivedMono > FRESH_MS) this.epoch++;
        this.diagnostic = reading;
        this.note = 'Waiting for a fresh whole-engine fuel reading';
        this._learn(now);
    }
    _release(op) {
        if (this.pending !== op) return;
        this.pending = null;
        this._wake(op.nextPollMs);
    }
    feed(rawCounter, monotonicMs, wallMs) {
        if (!this.running || this.closed) return;
        if (!Number.isInteger(rawCounter) || rawCounter < 0 || rawCounter > 65535 ||
            !Number.isFinite(monotonicMs) || !Number.isFinite(wallMs)) { this.interruptCounter(); return; }
        // A short delivery glitch breaks the measured interval. The learned volume per
        // count still applies to the next clean window from this provider and session.
        if (this.lastRateMono !== null && monotonicMs - this.lastRateMono > CALIBRATION_WINDOW_MS) this._clearCalibration();
        if (this.last) {
            const dt = monotonicMs - this.last.t, delta = (rawCounter - this.last.raw + 65536) % 65536;
            if (dt <= 0) { this.interruptCounter(); return; }
            if (dt > FRESH_MS || delta > 40000 || delta / dt * 1000 > 40000) {
                this._clearCounterWindow();
            } else {
                this.acc += delta; this.accMs += dt;
                if (this.accMs >= 1000) {
                    this.rate = { value: this.acc / this.accMs * 1000, t: monotonicMs, wall: wallMs };
                    this.lastRateMono = monotonicMs;
                    this.acc = 0; this.accMs = 0;
                }
                if (this.measurements && this.factor && this.last.t >= this.calibratedSince) this.measurements.counter(this.last.t, monotonicMs,
                    delta * 1000 / dt * this.factor / GALLON_LITRES, this.rate !== null);
            }
        }
        this.last = { raw: rawCounter, t: monotonicMs, wall: wallMs };
        this._emit(monotonicMs);
    }
    _learn(now) {
        const d = this.diagnostic, r = this.rate;
        if (!d || !r || !(d.lph > 0.5) || !(r.value > 0) || now < r.t || now - r.t > 1500 ||
            now - d.receivedMono > 1500) return;
        this.ratios = this.ratios.filter((entry) => now - entry.t <= CALIBRATION_WINDOW_MS);
        this.ratios.push({ value: d.lph / r.value, t: now });
        if (this.ratios.length > 30) this.ratios.shift();
        if (this.ratios.length < 10) return;
        const sorted = this.ratios.map((entry) => entry.value).sort((a, b) => a - b);
        const q1 = sorted[Math.floor(sorted.length / 4)], q3 = sorted[Math.floor(sorted.length * 3 / 4)];
        this.spread = q3 / q1;
        if (this.spread <= 1.3) {
            if (this.factor === null) this.calibratedSince = now;
            this.factor = sorted[Math.floor(sorted.length / 2)];
        }
    }
    sample(monotonicMs) {
        const now = Number.isFinite(monotonicMs) ? monotonicMs : mono();
        let selected = null;
        if (this.running && this.diagnostic && now >= this.diagnostic.receivedMono &&
            now - this.diagnostic.receivedMono <= FRESH_MS) selected = this.diagnostic;
        else if (this.running && this.factor && this.last && this.rate && now >= this.last.t && now >= this.rate.t &&
            now - this.last.t <= FRESH_MS && now - this.rate.t <= FRESH_MS) {
            selected = { lph: this.rate.value * this.factor, receivedMono: this.rate.t, receivedAt: this.rate.wall,
                source: COUNTER_SOURCE,
                raw: { counter: this.last.raw, counterReceivedMono: this.last.t, rate: this.rate.value, rateMono: this.rate.t } };
        }
        const source = selected ? selected.source : null;
        const state = selected ? 'live' : 'unavailable';
        if (source !== this.source || state !== this.lastState) { this.epoch++; this.source = source; this.lastState = state; }
        return { state, value: selected ? selected.lph / GALLON_LITRES : null, source, epoch: this.epoch,
            receivedMono: selected ? selected.receivedMono : null, receivedAt: selected ? selected.receivedAt : null,
            ageMs: selected ? now - selected.receivedMono : null,
            raw: Object.assign({}, selected ? selected.raw : {}, {
                injectionCounter: this.last ? { value: this.last.raw, receivedMono: this.last.t, receivedAt: this.last.wall } : null,
                diagnostic: this.diagnostic ? this.diagnostic.raw : null,
            }),
            note: selected ? (source === COUNTER_SOURCE ? 'Vehicle-session calibrated counter flow' : 'Fresh whole-engine fuel flow') : this.note,
            identity: this.identity, calibration: { factorLphPerCountSecond: this.factor, samples: this.ratios.length,
                iqrRatio: this.spread, identity: this.identity }, unit: 'US gal/h' };
    }
    _emit(now) { if (this.changed) this.changed(this.sample(now)); }
}
module.exports = { FuelSource, GALLON_LITRES };
