'use strict';

const EventEmitter = require('events');
const { Strobe, KINDS, F, statusIndex, MAX_MS, SHOW_MS } = require('./strobe');
const Patterns = require('./patterns');
const { FUNCTIONS, LABELS } = Patterns;
const { cooldownMs, playBeats } = require('./pattern-player');
const { bytes, exchange, CHANNEL_STATUS, headlightReadout } = require('./output-diagnostics');
const { FlmOutputs, RENEW_MS } = require('./flm-outputs');

const BDC = 0x40;
const FUNCTION_DID = [0xd5, 0x42];
const FUNCTION_HOLD_MS = 2000;
const OUTPUT_CHECK_MS = 1500;
const LAMP_CHECK_MS = 5000;
const durationOf = (id) => id === 'show' ? SHOW_MS : MAX_MS;
const OUTPUT_PAIRS = [
    ['Low beams', [1, 'Left low beam'], [2, 'Right low beam']],
    ['Running lights', [3, 'Left running light'], [4, 'Right running light']],
    ['Side markers', [5, 'Left side marker'], [6, 'Right side marker']],
    ['High beams', [7, 'Left high beam'], [8, 'Right high beam']],
];
const OUTPUTS = [].concat(...OUTPUT_PAIRS.map(([, left, right]) => [left, right]));
const FUNCTION_PAIRS = [
    ['Turn indicators', 'indL', 'indR'],
    ['Cornering lamps', 'cornL', 'cornR'],
    ['Parking lamps', 'parkL', 'parkR'],
];
const readOnlyJob = (kind) => kind === 'scan' || kind === 'learn' || kind === 'headlights';

function outputAction(id, on) {
    const lamp = OUTPUTS.find(([key]) => key === id);
    return lamp[1] + ' ' + (on === null ? 'release' : on ? 'on' : 'off');
}

// Cleanup can return control after movement, even when it is too late to start another request.
function releases(sid, data) {
    if (sid === 0x10) return data[0] === 0x01;
    if (sid === 0x31) return data[0] === 0x02;
    if (sid === 0x2f) return data[2] === 0x00;
    return sid === 0x2e && ((data[0] === 0xd5 && data[1] === 0x42 && !data[4] && !data[5]) ||
        (data[0] === 0x45 && data[1] === 0x30 && !data[2] && !data[3] && !data[6] && !data[7]));
}

class Exterior extends EventEmitter {
    constructor(ctx, diag, vehicle, interior) {
        super();
        this.log = ctx.log;
        this.settings = ctx.settings;
        this.diag = diag;
        this.vehicle = vehicle;
        this.interior = interior;
        this.job = null;
        this.lastJob = null;
        this.pattern = null;
        this.playback = null;
        this.options = Patterns.preferences(this.settings.get('solAnimationOptions'));
        this.sequence = Patterns.sequence(this.settings.get('solLightSequence'));
        this.observed = {};
        this.kind = null;
        this.outputs = [];
        this.outputReadings = new Map();
        this.flmSides = [new FlmOutputs(this, 0x43, 'Left FLM2'), new FlmOutputs(this, 0x44, 'Right FLM2')];
        this.suggestHeadlightRead = false;
        this.headlightSnapshots = new Map();
        this.unreleasedOutputs = new Set();
        this.unconfirmedFunctions = new Set();
        this.scanned = false;
        this.note = '';
        this.changed = () => this.emit('change');
        this.queue = Promise.resolve();

        const guarded = {
            get available() { return diag.available; },
            on: diag.on.bind(diag), removeListener: diag.removeListener.bind(diag),
            physical: (target, sid, data, ms, accept) => this.request(target, sid, data, ms, accept),
        };
        const allowed = () => this.job && this.job.cancelled ? 'stopped' : this.blocked(this.job && this.job.kind);
        this.strobe = new Strobe({ diag: guarded, log: ctx.log, allowed });
        this.strobe.on('change', this.changed);
        this.strobe.on('learned', (channels) => this.settings.set('solHighBeam', { kind: this.strobe.kind, channels }));
    }

    blocked(kind) {
        if (this.closed) return 'Sol is closing';
        if (!this.diag.available) return 'Diagnostic link unavailable';
        if (readOnlyJob(kind)) return this.vehicle.occupied() ? null : 'Waiting for an active vehicle';
        if (kind === 'lampCheck' && this.job && this.job.kind === kind && !this.job.visible()) return 'Lamp check closed';
        if (kind === 'lampCheck' || kind === 'sequence') return this.vehicle.parkReason();
        return null;
    }

    request(target, sid, data, ms, accept, onPending) {
        const cleanup = releases(sid, data);
        const matching = accept || ((r) => (r[0] === sid + 0x40 && r[1] === data[0] &&
            (sid === 0x10 || r[2] === data[1])) || (r[0] === 0x7f && r[1] === sid));
        const next = this.queue.then(() => {
            const job = this.job;
            // No dispatch is distinct from the transport's null (a reply timeout).
            if (!cleanup && (!job || job.cancelled || this.blocked(job.kind))) return;
            if (job && readOnlyJob(job.kind) && sid !== 0x22) return;
            return this.diag.physical(target, sid, data, Math.min(ms || 1500, 2000), matching,
                { maxRetries: 0, callTimeoutMs: 1800, pendingTimeoutMs: 1800, hardTimeoutMs: 2200, onPending });
        });
        this.queue = next.catch(() => null);
        return next;
    }

    get busy() { return !!this.job; }
    get active() { return !!(this.pattern || (this.job && this.job.kind !== 'scan')); }

    run(kind, work, fields) {
        if (this.busy || this.blocked(kind)) return Promise.resolve();
        const job = Object.assign({ kind, cancelled: false }, fields);
        this.job = job;
        this.note = '';
        const drained = this.interior.lights.hold('exterior', true);
        job.done = Promise.all([drained, this.interior.scan]).then(() => {
            if (job.cancelled) return;
            const reason = this.blocked(kind);
            if (reason) { this.stop(reason); return; }
            return work(job);
        }).catch((e) => {
            this.log.warn('Sol exterior ' + kind + ': ' + e);
            this.note = 'The lamp controller did not accept the request';
            this.pattern = null;
            this.playback = null;
        }).then(() => {
            this.interior.lights.hold('exterior', false);
            this.lastJob = kind;
            this.job = null;
            this.changed();
        });
        this.changed();
        return job.done;
    }

    detect() {
        if (this.pattern) return;
        return this.run('scan', async (job) => {
            this.scanned = false;
            this.outputs = [];
            this.outputReadings.clear();
            this.headlightSnapshots.clear();
            this.suggestHeadlightRead = false;
            this.kind = null;
            this.observed = {};
            let sawOutputStatus = false;
            for (const kind of ['g05', 'bdc']) {
                const result = await exchange(this, BDC, 0x22, KINDS[kind].status, KINDS[kind].name + ' detect output states');
                if (job.cancelled) return;
                if (result.issue) continue;
                const answer = result.reply;
                sawOutputStatus = true;
                const supported = OUTPUTS.filter(([id]) => {
                    const state = answer[3 + statusIndex(kind, id)];
                    return state === 0 || state === 1;
                });
                if (supported.length) {
                    this.kind = kind;
                    this.outputs = supported;
                    for (const [id] of supported) this.outputReadings.set(id, { source: 'BDC', state: answer[3 + statusIndex(kind, id)] });
                    break;
                }
            }
            await this.strobe.find();
            if (job.cancelled) return;
            this.scanned = true;
            this.suggestHeadlightRead = !this.kind && (sawOutputStatus || !!this.strobe.kind);
            if (this.strobe.kind === 'fn') this.observed = Patterns.observations(this.settings.get(this.observationKey()));
            const saved = this.settings.get('solHighBeam'), head = this.strobe.head;
            if (head && saved && saved.kind === this.strobe.kind && Array.isArray(saved.channels)) {
                this.strobe.learned = saved.channels.filter((item) => item && Number.isInteger(item.ch) && item.ch >= 1 && item.ch <= head.n &&
                    Number.isInteger(item.cur) && item.cur > 0 && item.cur <= 150 && Number.isInteger(item.pwm) && item.pwm > 0 && item.pwm <= 100);
                if (this.strobe.learned.length === 0) this.strobe.learned = null;
            }
            this.note = this.suggestHeadlightRead ? 'Lamp controller detected · no individual output states' :
                this.kind || this.strobe.kind ? 'Lamp controller detected' : 'No compatible lamp controller answered';
        });
    }

    async sessionIssue(mode, action) {
        if (this.job && this.job.kind === 'outputs') {
            const label = mode === 3 ? 'open session for ' + (action || this.job.firstAction) : 'cleanup end session';
            const result = await exchange(this, BDC, 0x10, [mode], KINDS[this.kind].name + ' ' + label);
            return result.issue;
        }
        const reply = await this.request(BDC, 0x10, [mode]);
        return reply && reply[0] === 0x50 ? null : 'unconfirmed';
    }

    async closeSession() {
        return !await this.sessionIssue(0x01).catch(() => 'unconfirmed');
    }

    async inSession(job, work, releaseOutputs) {
        try {
            const issue = await this.sessionIssue(0x03);
            if (job.cancelled) return;
            if (issue) {
                this.note = job.kind === 'outputs' ? job.firstAction + ' · open session · ' + issue : 'Body controller declined lamp control';
                return;
            }
            if (!this.blocked()) await work();
        } finally {
            job.finishing = true;
            const outputOutcome = releaseOutputs && this.note;
            // On loss of parking, return all outputs in one request. An unconfirmed session
            // end falls back to the individual releases, which are also allowed after movement.
            let closed = releaseOutputs && this.blocked() && await this.closeSession();
            if (!closed) {
                if (releaseOutputs) await releaseOutputs();
                closed = await this.closeSession();
            }
            if (outputOutcome) this.note = outputOutcome;
            if (!closed) this.note = outputOutcome ? outputOutcome + ' · Session end unconfirmed' :
                'The vehicle did not confirm the end of lamp control';
            else if (releaseOutputs) this.unreleasedOutputs.clear();
        }
    }

    wait(job, ms) {
        if (job.cancelled || ms <= 0 || this.blocked(job.kind)) return Promise.resolve();
        return new Promise((resolve) => {
            const timer = setTimeout(() => job.wake(), ms);
            job.wake = () => { clearTimeout(timer); job.wake = null; resolve(); };
        });
    }

    canSetOutput(id) {
        const job = this.job;
        return !this.pattern && !this.blocked() && this.outputs.some(([supported]) => supported === id) &&
            (!job || (job.kind === 'outputs' && !job.cancelled && !job.finishing));
    }

    flmFor(id) { return this.flmSides[id % 2 ? 0 : 1]; }

    needsOutputRelease(id) { return this.unreleasedOutputs.has(id) || this.flmFor(id).held.has(id); }

    // true/false are confirmed overrides, null is vehicle control, undefined is unknown or pending.
    outputMode(id) {
        const job = this.job;
        if (job && job.kind === 'outputs') {
            const confirmed = job.confirmed.get(id);
            if (job.wanted.get(id) !== confirmed || (job.applying && job.applying.get(id) !== confirmed)) return undefined;
            if (confirmed !== undefined) {
                if (job.flm.has(id)) {
                    const reading = this.outputReadings.get(id);
                    if (!this.flmFor(id).holds(id, confirmed) || !reading || reading.state !== Number(confirmed)) return undefined;
                }
                return job.cancelled || job.finishing ? undefined : confirmed;
            }
        } else if (this.active || this.busy) return undefined;
        return this.needsOutputRelease(id) ? undefined : null;
    }

    setOutput(id, on) {
        if ((on !== null && typeof on !== 'boolean') || !this.canSetOutput(id)) return;
        const job = this.job;
        if (!job && on === null && !this.needsOutputRelease(id)) return;
        const action = outputAction(id, on);
        const side = this.flmFor(id);
        const source = (job && job.flm.has(id)) || (on === null && side.held.has(id)) ? side.name :
            KINDS[this.kind].name + ' ECU=0x40 DID=' + bytes(KINDS[this.kind].control) + ' element=' + id;
        this.log.info('Sol output selected ' + action + ' · ' + source);
        if (!job) {
            return this.run('outputs', (session) => this.holdOutputs(session), {
                firstAction: action,
                wanted: on === null ? new Map() : new Map([[id, on]]), confirmed: new Map(),
                owned: new Map(on === null && this.unreleasedOutputs.has(id) ? [[id, undefined]] : []), flm: new Set(),
            });
        }
        const wanted = new Map(job.wanted);
        if (on === null) {
            wanted.delete(id);
            if (this.unreleasedOutputs.has(id) && !job.owned.has(id)) job.owned.set(id, undefined);
        } else wanted.set(id, on);
        if (wanted.get(id) !== job.wanted.get(id)) {
            job.confirmed = new Map(job.confirmed);
            job.confirmed.delete(id);
        }
        job.wanted = wanted;
        if (job.wake) job.wake();
        this.changed();
    }

    async confirmBodyOutputs(job, wanted, targets) {
        const kind = this.kind;
        const { name, status } = KINDS[kind];
        const label = targets.map(([id, on]) => id + '=' + Number(on)).join(',');
        const read = await exchange(this, BDC, 0x22, status, name + ' readback ' + label, job.confirmed !== wanted);
        if (job.cancelled) return false;
        if (job.wanted !== wanted) return true;
        if (read.issue) {
            this.note = 'Output acknowledged · status read · ' + read.issue;
            return false;
        }
        for (const [id] of this.outputs) {
            if (!job.flm.has(id)) this.outputReadings.set(id, { source: 'BDC', state: read.reply[3 + statusIndex(kind, id)] });
        }
        let firstMismatch;
        for (const [id, on] of targets) {
            const actual = this.outputReadings.get(id).state;
            if (actual === Number(on)) continue;
            const state = actual === 0 ? 'Off' : actual === 1 ? 'On' : actual === undefined ? 'missing' : 'invalid (' + actual + ')';
            const mismatch = outputAction(id, on) + ' acknowledged · BDC reported ' + state;
            this.log.warn('Sol ' + name + ' ' + mismatch + ' ECU=0x40 request=' + bytes([0x22].concat(status)) + ' reply=' + bytes(read.reply));
            if (!firstMismatch) firstMismatch = mismatch;
            if (actual === 0 || actual === 1) this.suggestHeadlightRead = true;
        }
        if (firstMismatch) this.note = firstMismatch;
        return !firstMismatch;
    }

    async writeBodyOutput(job, id, on, cleanup = false) {
        const { name, control } = KINDS[this.kind];
        const action = outputAction(id, on);
        const data = control.concat([on === null ? 0x00 : 0x03, id, on ? 1 : 0]);
        const result = await exchange(this, BDC, 0x2f, data, name + (cleanup ? ' cleanup ' : ' ') + action);
        if (!result.issue && on === null) {
            job.owned.delete(id);
            this.unreleasedOutputs.delete(id);
        } else if (on !== null && (this.unreleasedOutputs.has(id) || (!result.skipped && result.nrc === undefined))) {
            // A timeout may have acquired the lamp. A new, explicitly refused write never did.
            job.owned.set(id, result.issue ? undefined : on);
            this.unreleasedOutputs.add(id);
        }
        if (result.issue && !cleanup && !job.cancelled) {
            this.note = name + ' · ' + action + ' · ' + result.issue;
            if (on !== null && [0x11, 0x13, 0x31].includes(result.nrc)) this.suggestHeadlightRead = true;
        }
        return result;
    }

    async updateBodyOutputs(job, wanted) {
        for (const id of job.owned.keys()) {
            if (job.wanted !== wanted) return true;
            if (!wanted.has(id) && (await this.writeBodyOutput(job, id, null)).issue) return false;
        }
        for (const [id, on] of wanted) {
            if (job.cancelled) return false;
            if (job.wanted !== wanted) return true;
            if (job.flm.has(id) || job.owned.get(id) === on) continue;
            if (job.bodyIdle) {
                // A headlight-only hold can outlast the BDC's extended session.
                const issue = await this.sessionIssue(0x03, outputAction(id, on));
                if (issue) { this.note = KINDS[this.kind].name + ' open session · ' + issue; return false; }
                job.bodyIdle = false;
                if (job.cancelled || wanted !== job.wanted) return true;
            }
            const result = await this.writeBodyOutput(job, id, on);
            if (!result.issue) continue;
            if (job.cancelled || result.nrc !== 0x13) return false;
            if (job.wanted.get(id) !== on) { this.note = ''; return true; }
            if (job.owned.has(id) && (await this.writeBodyOutput(job, id, null)).issue) return false;
            job.flm.add(id);
            this.outputReadings.set(id, { source: 'FLM2', state: undefined });
            this.note = '';
        }
        const targets = Array.from(wanted).filter(([id]) => !job.flm.has(id));
        job.bodyIdle = !targets.length;
        return job.bodyIdle || this.confirmBodyOutputs(job, wanted, targets);
    }

    async monitorOutputs(job) {
        while (!job.cancelled && !this.blocked()) {
            const wanted = job.wanted;
            job.applying = wanted;
            if (!await this.updateBodyOutputs(job, wanted)) return;
            for (const side of this.flmSides) {
                if (job.cancelled || wanted !== job.wanted) break;
                const lamps = [];
                for (const [id, on] of wanted) {
                    if (job.flm.has(id) && this.flmFor(id) === side) lamps.push({ id, on, action: outputAction(id, on) });
                }
                await side.sync(job, wanted, lamps);
            }
            if (job.cancelled || this.blocked()) return;
            if (wanted !== job.wanted) continue;
            const remaining = Math.min(...this.flmSides.map((side) => side.remaining()));
            if (remaining <= 0) throw new Error('FLM2 lamp hold expired');
            for (const id of job.flm) if (!wanted.has(id)) job.flm.delete(id);
            job.confirmed = wanted;
            this.changed();
            if (wanted !== job.wanted) continue;
            if (!wanted.size) { this.note = 'Lamp control returned to the vehicle'; return; }
            await this.wait(job, Math.min(OUTPUT_CHECK_MS, remaining - RENEW_MS));
        }
    }

    async releaseFlmOutputs() {
        const issues = [];
        for (const side of this.flmSides) {
            const issue = await side.release();
            if (issue) issues.push(issue);
        }
        return issues.join(' · ');
    }

    async holdOutputs(job) {
        // Retry an uncertain FLM session before accepting another override, including a BDC one.
        if (this.flmSides.some((side) => side.open)) {
            const issue = await this.releaseFlmOutputs();
            if (issue) { this.note = issue; return; }
        }
        if (job.cancelled) return;
        if (!job.wanted.size && !job.owned.size) { this.note = 'Lamp control returned to the vehicle'; return; }
        return this.inSession(job, async () => {
            try {
                await this.monitorOutputs(job);
            } catch (error) {
                if (!job.cancelled) {
                    this.note = error.message;
                    if (job.flm.size) this.note += ' · ' + KINDS[this.kind].name + ' rejected request format (NRC 0x13)';
                    this.log.warn('Sol ' + this.note);
                }
            } finally {
                job.finishing = true;
                const issue = await this.releaseFlmOutputs();
                if (issue) this.note = this.note ? this.note + ' · ' + issue : issue;
            }
        }, async () => {
            for (const id of job.owned.keys()) await this.writeBodyOutput(job, id, null, true);
        });
    }

    readHeadlights() {
        if (!this.suggestHeadlightRead || this.pattern) return;
        return this.run('headlights', async (job) => {
            const summary = [];
            for (const [side, ecu] of [['Left', 0x43], ['Right', 0x44]]) {
                if (job.cancelled) return;
                const label = 'FLM02 ' + side;
                const result = await exchange(this, ecu, 0x22, CHANNEL_STATUS, label);
                if (job.cancelled) return;
                const read = result.issue ? { summary: result.issue } : headlightReadout(result.reply, this.headlightSnapshots.get(ecu));
                if (read.channels) {
                    this.headlightSnapshots.set(ecu, read.channels);
                    this.log.info('Sol ' + label + ' channels ' + read.channels.map((v, i) => (i + 1) + '=' + (v || '?')).join(' '));
                } else {
                    this.headlightSnapshots.delete(ecu);
                    if (!result.issue) this.log.warn('Sol ' + label + ' ' + read.summary);
                }
                summary.push(side + ' ' + read.summary);
            }
            this.note = 'FLM02 · ' + summary.join(' · ');
        });
    }

    get functionJob() { return this.job && this.job.kind === 'function' ? this.job : null; }

    get functionsSupported() { return this.scanned && this.strobe.kind === 'fn'; }

    functionMode(name) {
        const job = this.functionJob;
        if (!this.functionsSupported || this.pattern || (this.job && !job)) return undefined;
        if (job && job.name === name) {
            return job.accepted && !job.cancelled && !job.finishing && !job.nextName ? true : undefined;
        }
        if ((job && job.nextName === name) || this.unconfirmedFunctions.has(name)) return undefined;
        return null;
    }

    canSetFunction(name, mode) {
        if (!LABELS.has(name)) return false;
        const job = this.functionJob;
        if (mode === null) {
            if (job) return !job.cancelled && (job.name === name || job.nextName === name) &&
                (!job.finishing || !!job.nextName);
            return this.unconfirmedFunctions.has(name) && this.functionsSupported && !this.busy && !this.pattern && !this.blocked();
        }
        if (mode !== true || !this.functionsSupported || this.blocked() || this.pattern || this.unconfirmedFunctions.size) return false;
        if (!this.busy) return true;
        return !!job && job.accepted && !job.cancelled && !job.finishing && !job.nextName &&
            FUNCTION_PAIRS.some(([, left, right]) => (job.name === left && name === right) || (job.name === right && name === left));
    }

    setFunction(name, mode) {
        if (!this.canSetFunction(name, mode)) return;
        const current = this.functionJob;
        if (mode === null) {
            if (current) return this.stop('Lamp function returned to vehicle control');
            // Retry an unconfirmed release without starting another hold.
            return this.run('function', (job) => this.inSession(job, () => this.releaseFunction(job)), { name, finishing: true });
        }
        if (current) {
            current.nextName = name;
            if (current.wake) current.wake();
            this.changed();
            return;
        }
        return this.run('function', (job) => this.inSession(job, async () => {
            while (!job.cancelled && !this.blocked()) {
                const released = await this.holdFunction(job);
                if (!released || !job.nextName || job.cancelled || this.blocked()) return;
                job.name = job.nextName;
                job.nextName = null;
                job.accepted = false;
                job.finishing = false;
                this.changed();
            }
        }), { name, accepted: false, nextName: null });
    }

    async holdFunction(job) {
        const command = FUNCTION_DID.concat([0, F[job.name]]);
        const ticks = FUNCTION_HOLD_MS / 10;
        let expires = 0, released = false;
        try {
            // The controller times this function itself. A lost session must expire on the car.
            while (!job.nextName && !job.cancelled && !this.blocked()) {
                const sent = Date.now();
                if (expires && sent >= expires) { this.note = 'Lamp function hold expired'; return false; }
                const reply = await this.request(BDC, 0x2e, command.concat([ticks >> 8, ticks & 255]));
                if (job.cancelled || this.blocked()) return false;
                if (!reply || reply[0] !== 0x6e) { this.note = 'Lamp function declined the request'; return false; }
                const now = Date.now();
                if (now >= (expires || sent + FUNCTION_HOLD_MS)) { this.note = 'Lamp function hold expired'; return false; }
                expires = sent + FUNCTION_HOLD_MS;
                if (!job.accepted) { job.accepted = true; this.changed(); }
                if (!job.nextName) await this.wait(job, Math.max(0, sent + FUNCTION_HOLD_MS / 2 - now));
            }
        } finally {
            released = await this.releaseFunction(job);
        }
        return released;
    }

    async releaseFunction(job) {
        job.finishing = true;
        this.changed();
        const command = FUNCTION_DID.concat([0, F[job.name], 0, 0]);
        const reply = await this.request(BDC, 0x2e, command).catch(() => null);
        if (reply && reply[0] === 0x6e) {
            this.unconfirmedFunctions.delete(job.name);
            return true;
        }
        this.unconfirmedFunctions.add(job.name);
        this.note = LABELS.get(job.name) + ' release unconfirmed';
        return false;
    }

    observationKey() {
        // The map belongs to this head unit's timed functions, even if its digital output probe misses a scan.
        return 'solLampPositions-' + this.strobe.kind;
    }

    setOption(key, value) {
        const entry = Patterns.OPTIONS[key];
        if (this.busy || this.pattern || !entry || !entry.options.some(([v]) => v === value)) return;
        this.options = Object.assign({}, this.options, { [key]: value });
        this.settings.set('solAnimationOptions', this.options);
        this.changed();
    }

    setBeat(index, key, value) {
        if (this.busy || this.pattern || !Number.isInteger(index) || !this.sequence[index]) return;
        if (key === 'lamp') {
            if (value !== '' && (!LABELS.has(value) || !this.observed[value])) return;
        } else if (key !== 'ms' || !Patterns.DURATIONS.includes(value)) return;
        const next = this.sequence.slice();
        next[index] = Object.assign({}, next[index], { [key]: value });
        this.sequence = next;
        this.settings.set('solLightSequence', next);
        this.changed();
    }

    plan(id) {
        if (this.pattern === id && this.playback) return this.playback;
        return Patterns.pattern(id, this.strobe, this.observed, this.options, this.sequence);
    }

    jobKind(plan) {
        return plan.parked ? 'sequence' : 'animation';
    }

    checkReason() {
        if (!this.scanned || this.strobe.kind !== 'fn') return 'Detect body-controller lamp functions first';
        if (this.busy || this.pattern) return 'Exterior lighting is busy';
        const blocked = this.blocked('lampCheck');
        if (blocked) return blocked;
        const seconds = Math.ceil(cooldownMs(this.strobe, LAMP_CHECK_MS) / 1000);
        return seconds ? 'Cooling · ' + seconds + ' s' : null;
    }

    async checkLamp(lamp, visible) {
        if (!LABELS.has(lamp) || !visible() || this.checkReason()) return false;
        let checked = false;
        await this.run('lampCheck', async (job) => {
            checked = await playBeats(this, job, { beats: [{ lamp, pulse: 150, ms: 170 }] }, LAMP_CHECK_MS, true);
        }, { visible, label: 'check ' + lamp });
        return checked && visible();
    }

    recordLamp(lamp, mask) {
        if (!this.scanned || this.strobe.kind !== 'fn' || !LABELS.has(lamp) || this.busy || this.pattern ||
            !Number.isInteger(mask) || mask < 0 || mask > 15) return false;
        this.observed = Object.assign({}, this.observed, { [lamp]: mask });
        this.settings.set(this.observationKey(), this.observed);
        this.changed();
        return true;
    }

    canPattern(id) {
        const plan = this.plan(id);
        return this.scanned && !plan.reason && !this.blocked(this.jobKind(plan));
    }

    setPattern(id, on) {
        if (!on) {
            if (this.pattern === id) this.stop();
            return;
        }
        if (this.busy || this.pattern || !Patterns.NAMES[id] || !this.canPattern(id)) return;
        this.playback = this.plan(id);
        this.pattern = id;
        this.changed();
        this.tick();
    }

    patternState() {
        if (this.job) {
            if (this.job.finishing || this.job.cancelled) return 'Releasing lamps';
            if (this.job.pulsesPerSecond) return 'Running · ' + this.job.pulsesPerSecond.toFixed(1) + ' pulses/s';
            if (this.job.started || (this.strobe.running && /^(Strobe|Light show) on\b/.test(this.strobe.note))) return 'Running';
            return 'Starting';
        }
        const seconds = Math.ceil(cooldownMs(this.strobe, durationOf(this.pattern)) / 1000);
        return seconds ? 'Cooling · resumes in ' + seconds + ' s' : 'Starting';
    }

    stopIfBlocked() {
        if (!this.pattern && (!this.job || this.job.cancelled)) return null;
        const kind = this.job ? this.job.kind : this.jobKind(this.playback);
        const blocked = this.blocked(kind);
        if (blocked) this.stop(blocked);
        return blocked;
    }

    tick() {
        if (this.stopIfBlocked() || this.busy || !this.pattern) return;
        const id = this.pattern, plan = this.playback, duration = durationOf(id);
        if (cooldownMs(this.strobe, duration)) return;
        this.run(this.jobKind(plan), async (job) => {
            let ok;
            if (plan.beats) ok = await playBeats(this, job, plan, duration, false);
            else {
                if (plan.native === 'show') await this.strobe.show({ rate: this.options.nativeShowRate });
                else await this.strobe.start({ pattern: plan.native, lights: 'high', rate: this.options.nativeRate,
                    flashMs: 80, every: 0, order: this.options.accent ? 'lbr' : 'lr' });
                ok = this.strobe.noteType !== 'warn';
                if (!ok && !job.cancelled) this.note = this.strobe.note;
            }
            if (!ok && !job.cancelled) {
                this.pattern = null;
                this.playback = null;
                this.note = this.blocked(job.kind) || this.note || 'The lighting pattern stopped before the first beat';
            }
        }, { label: id });
    }

    learn() {
        if (this.pattern || !this.strobe.head || this.strobe.high) return;
        return this.run('learn', async () => {
            await this.strobe.learn();
            this.note = this.strobe.note;
        });
    }

    stop(reason) {
        this.pattern = null;
        this.playback = null;
        if (this.job) {
            this.job.cancelled = true;
            if (this.job.wake) this.job.wake();
        }
        this.strobe.stop();
        this.note = reason || 'Exterior lighting stopped';
        this.changed();
    }

    status() {
        if (this.job && this.job.cancelled) return readOnlyJob(this.job.kind) ? 'Stopping lamp readout' : 'Returning lamps to the vehicle';
        if (this.job && this.job.kind === 'scan') return 'Detecting exterior lamp controls';
        if (this.job && this.job.kind === 'headlights') return 'Reading left and right headlight channels';
        if (this.job && this.job.kind === 'learn') return this.strobe.note || 'Reading headlight channels';
        if (!this.active && !this.busy && (this.note || !this.scanned)) {
            if (this.note && (this.lastJob === 'outputs' || this.lastJob === 'headlights')) return this.note;
            return this.blocked('scan') || this.note || 'Detect the lamp controller to begin';
        }
        const blocked = this.blocked();
        if (blocked) return blocked;
        if (this.job && this.job.kind === 'outputs') {
            if (this.job.finishing) return 'Returning lamps to the vehicle';
            const confirmed = this.job.confirmed === this.job.wanted && Array.from(this.job.flm).every((id) => this.outputMode(id) !== undefined);
            return confirmed ? 'Selected lamp states confirmed' : 'Applying lamp settings';
        }
        if (this.functionJob) {
            const label = LABELS.get(this.job.name);
            if (this.job.nextName) return 'Releasing ' + label.toLowerCase();
            if (this.job.finishing) return 'Returning lamps to the vehicle';
            return this.job.accepted ? label + ' request active' : 'Requesting ' + label.toLowerCase();
        }
        if (this.job && this.job.kind === 'lampCheck') return 'Checking a lamp';
        if (this.pattern) return this.playback.title + ' · ' + this.patternState();
        return this.note || (this.strobe.kind || this.kind ? 'Exterior controls ready' : 'Detect the lamp controller to begin');
    }
}

module.exports = { Exterior, FUNCTIONS, FUNCTION_PAIRS, OUTPUT_PAIRS };
