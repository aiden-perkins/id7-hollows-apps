'use strict';

const EventEmitter = require('events');
const { Strobe, KINDS, F, statusIndex, MAX_MS, SHOW_MS } = require('./strobe');

const BDC = 0x40;
const FUNCTION_DID = [0xd5, 0x42];
const FUNCTION_HOLD_MS = 2000;
const OUTPUT_CHECK_MS = 1500;
const FLASH_BUDGET_MS = 120000;
const OUTPUTS = [
    [1, 'Left low beam'], [2, 'Right low beam'], [3, 'Left running light'], [4, 'Right running light'],
    [5, 'Left side marker'], [6, 'Right side marker'], [7, 'Left high beam'], [8, 'Right high beam'],
];
const FUNCTIONS = [
    ['high', 'High beams'], ['fog', 'Front fog lamps'], ['cornL', 'Left cornering'], ['cornR', 'Right cornering'],
    ['indL', 'Left indicator'], ['indR', 'Right indicator'], ['parkL', 'Left parking'], ['parkR', 'Right parking'],
    ['brake', 'Brake lamps'], ['reverse', 'Reverse lamps'], ['rearFog', 'Rear fog lamp'],
];
const PATTERNS = [
    ['strobe', 'Strobe', ['High beams flash together']],
    ['show', 'Light show', ['Cycles through the available lamps']],
    ['cop', 'Cop mode', ['High beam bursts', 'Alternate where supported']],
];

const readOnlyJob = (kind) => kind === 'scan' || kind === 'learn';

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
        this.pattern = null;
        this.kind = null;
        this.outputs = [];
        this.scanned = false;
        this.factoryPending = false;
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
        if (this.factoryPending) return 'Applying factory light switch';
        // return this.vehicle.parkReason();
        return null;
    }

    request(target, sid, data, ms, accept) {
        const cleanup = releases(sid, data);
        const matching = accept || ((r) => (r[0] === sid + 0x40 && r[1] === data[0] &&
            (sid === 0x10 || r[2] === data[1])) || (r[0] === 0x7f && r[1] === sid));
        const next = this.queue.then(() => {
            const job = this.job;
            if (!cleanup && (!job || job.cancelled || this.blocked(job.kind))) return null;
            if (job && readOnlyJob(job.kind) && sid !== 0x22) return null;
            return this.diag.physical(target, sid, data, Math.min(ms || 1500, 2000), matching,
                { maxRetries: 0, callTimeoutMs: 1800, pendingTimeoutMs: 1800, hardTimeoutMs: 2200 });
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
            if (!job.cancelled && !this.blocked(kind)) return work(job);
        }).catch((e) => {
            this.log.warn('Sol exterior ' + kind + ': ' + e);
            this.note = 'The lamp controller did not accept the request';
            this.pattern = null;
        }).then(() => {
            this.interior.lights.hold('exterior', false);
            this.job = null;
            this.changed();
        });
        this.changed();
        return job.done;
    }

    async setFactorySwitch(command, on) {
        if (this.closed || this.factoryPending || !this.vehicle.switchAllowed(command)) return;
        this.factoryPending = true;
        this.changed();
        try {
            if (this.active) {
                const job = this.job;
                this.stop('Factory light switch selected');
                if (job) await job.done;
            }
            if (!this.closed) await this.vehicle.setSwitch(command, on);
        } finally {
            this.factoryPending = false;
            this.changed();
        }
    }

    detect() {
        if (this.pattern) return;
        return this.run('scan', async (job) => {
            this.scanned = false;
            this.outputs = [];
            this.kind = null;
            for (const kind of ['g05', 'bdc']) {
                const answer = await this.request(BDC, 0x22, KINDS[kind].status, 1500).catch(() => null);
                if (!answer || answer[0] !== 0x62) continue;
                const supported = OUTPUTS.filter(([id]) => {
                    const state = answer[3 + statusIndex(kind, id)];
                    return state === 0 || state === 1;
                });
                if (supported.length) { this.kind = kind; this.outputs = supported; break; }
            }
            await this.strobe.find();
            if (job.cancelled) return;
            this.scanned = true;
            const saved = this.settings.get('solHighBeam'), head = this.strobe.head;
            if (head && saved && saved.kind === this.strobe.kind && Array.isArray(saved.channels)) {
                this.strobe.learned = saved.channels.filter((item) => item && Number.isInteger(item.ch) && item.ch >= 1 && item.ch <= head.n &&
                    Number.isInteger(item.cur) && item.cur > 0 && item.cur <= 150 && Number.isInteger(item.pwm) && item.pwm > 0 && item.pwm <= 100);
                if (this.strobe.learned.length === 0) this.strobe.learned = null;
            }
            this.note = this.kind || this.strobe.kind ? 'Lamp controller detected' : 'No compatible lamp controller answered';
        });
    }

    async closeSession() {
        const reply = await this.request(BDC, 0x10, [0x01]).catch(() => null);
        return reply && reply[0] === 0x50;
    }

    async inSession(job, work, releaseOutputs) {
        try {
            const open = await this.request(BDC, 0x10, [0x03]);
            if (job.cancelled) return;
            if (!open || open[0] !== 0x50) { this.note = 'Body controller declined lamp control'; return; }
            if (!this.blocked()) await work();
        } finally {
            job.finishing = true;
            // On loss of parking, return all outputs in one request. An unconfirmed session
            // end falls back to the individual releases, which are also allowed after movement.
            const closed = releaseOutputs && this.blocked() && await this.closeSession();
            if (!closed) {
                if (releaseOutputs) await releaseOutputs();
                if (!await this.closeSession()) this.note = 'The vehicle did not confirm the end of lamp control';
            }
        }
    }

    wait(job, ms) {
        if (job.cancelled || this.blocked()) return Promise.resolve();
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

    outputState(id) {
        return this.job && this.job.kind === 'outputs' ? this.job.confirmed.get(id) : undefined;
    }

    setOutput(id, on) {
        if (!this.canSetOutput(id)) return;
        const job = this.job;
        if (!job) {
            if (on === null) return;
            return this.run('outputs', (session) => this.holdOutputs(session), {
                wanted: new Map([[id, on]]), confirmed: new Map(),
            });
        }
        const wanted = new Map(job.wanted);
        if (on === null) wanted.delete(id);
        else wanted.set(id, on);
        job.wanted = wanted;
        if (job.wake) job.wake();
        this.changed();
    }

    holdOutputs(job) {
        const kind = this.kind;
        const { status, control } = KINDS[kind];
        const owned = new Set();
        const write = async (id, on) => {
            const reply = await this.request(BDC, 0x2f, control.concat([on === null ? 0x00 : 0x03, id, on ? 1 : 0]));
            return reply && reply[0] === 0x6f;
        };
        return this.inSession(job, async () => {
            while (!job.cancelled && !this.blocked()) {
                const wanted = job.wanted;
                for (const id of owned) {
                    if (wanted.has(id)) continue;
                    if (!await write(id, null)) { this.note = 'Lamp output release was not confirmed'; return; }
                    owned.delete(id);
                }
                for (const [id, on] of wanted) {
                    if (owned.has(id) && job.confirmed.get(id) === on) continue;
                    // A lost reply may still have applied the override.
                    owned.add(id);
                    if (!await write(id, on)) { this.note = 'Lamp output declined the request'; return; }
                }
                if (wanted.size) {
                    // Reading the same output status keeps the session alive and detects a lost override.
                    const read = await this.request(BDC, 0x22, status);
                    if (job.cancelled) return;
                    if (!read || read[0] !== 0x62 || Array.from(wanted).some(([id, on]) =>
                        read[3 + statusIndex(kind, id)] !== Number(on))) {
                        this.note = 'Lamp output state could not be confirmed'; return;
                    }
                }
                job.confirmed = wanted;
                this.changed();
                if (wanted !== job.wanted) continue;
                if (!wanted.size) { this.note = 'Lamp control returned to the vehicle'; return; }
                await this.wait(job, OUTPUT_CHECK_MS);
            }
        }, async () => {
            for (const id of owned) await write(id, null).catch(() => null);
        });
    }

    get functionJob() { return this.job && this.job.kind === 'function' ? this.job : null; }

    setFunction(name, on) {
        if (!on) {
            const job = this.functionJob;
            if (job && job.name === name && !job.cancelled && !job.finishing) this.stop('Lamp function off');
            return;
        }
        if (this.pattern || !this.scanned || this.strobe.kind !== 'fn' || !FUNCTIONS.some(([supported]) => supported === name)) return;
        const command = FUNCTION_DID.concat([0, F[name]]);
        const ticks = FUNCTION_HOLD_MS / 10;
        return this.run('function', (job) => this.inSession(job, async () => {
            let expires = 0;
            try {
                // The controller times this function itself. A lost session must expire on the car.
                while (!job.cancelled && !this.blocked()) {
                    const sent = Date.now();
                    if (expires && sent >= expires) { this.note = 'Lamp function hold expired'; return; }
                    const reply = await this.request(BDC, 0x2e, command.concat([ticks >> 8, ticks & 255]));
                    if (job.cancelled || this.blocked()) return;
                    if (!reply || reply[0] !== 0x6e) { this.note = 'Lamp function declined the request'; return; }
                    const now = Date.now();
                    if (now >= (expires || sent + FUNCTION_HOLD_MS)) { this.note = 'Lamp function hold expired'; return; }
                    expires = sent + FUNCTION_HOLD_MS;
                    if (!job.accepted) { job.accepted = true; this.changed(); }
                    await this.wait(job, Math.max(0, sent + FUNCTION_HOLD_MS / 2 - now));
                }
            } finally {
                job.finishing = true;
                const released = await this.request(BDC, 0x2e, command.concat([0, 0])).catch(() => null);
                if (!released || released[0] !== 0x6e) this.note = 'Lamp function release was not confirmed';
            }
        }), { name, accepted: false });
    }

    canPattern(id) {
        return PATTERNS.some(([name]) => name === id) && !!this.strobe.kind &&
            (id === 'show' || !this.strobe.head || !!this.strobe.high);
    }

    setPattern(id, on) {
        if (!on) {
            if (this.pattern === id) this.stop();
            return;
        }
        if (this.busy || this.pattern || this.blocked() || !this.canPattern(id)) return;
        this.pattern = id;
        this.changed();
        this.tick();
    }

    cooling() {
        if (!this.pattern) return null;
        const rest = this.strobe._resting();
        if (rest) return 'Cooling: ' + rest;
        const nextRun = (this.pattern === 'show' ? SHOW_MS : MAX_MS) + 4000;
        return this.strobe._flashedLately() + nextRun > FLASH_BUDGET_MS ? 'Cooling: rolling flash limit' : null;
    }

    stopIfBlocked() {
        if (!this.pattern && (!this.job || this.job.cancelled)) return null;
        const blocked = this.blocked(this.job && this.job.kind);
        if (blocked) this.stop(blocked);
        return blocked;
    }

    tick() {
        if (this.stopIfBlocked() || this.busy || !this.pattern || this.cooling()) return;
        const id = this.pattern;
        this.run('animation', async () => {
            if (id === 'show') await this.strobe.show({ rate: 'normal' });
            else await this.strobe.start({ pattern: id === 'cop' ? 'police' : 'both', lights: 'high', rate: 'normal' });
            if (this.strobe.noteType === 'warn') {
                this.pattern = null;
                this.note = this.strobe.note;
            }
        });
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
        if (this.job && this.job.kind === 'learn') return this.strobe.note || 'Reading headlight channels';
        if (!this.active && !this.busy && (this.note || !this.scanned)) {
            return this.blocked('scan') || this.note || 'Detect the lamp controller to begin';
        }
        const blocked = this.blocked();
        if (blocked) return blocked;
        if (this.job && this.job.kind === 'outputs') {
            if (this.job.finishing) return 'Returning lamps to the vehicle';
            return this.job.confirmed === this.job.wanted ? 'Selected lamp states confirmed' : 'Applying lamp settings';
        }
        if (this.functionJob) {
            if (this.job.finishing) return 'Returning lamps to the vehicle';
            const label = FUNCTIONS.find(([name]) => name === this.job.name)[1];
            return this.job.accepted ? label + ' request active' : 'Requesting ' + label.toLowerCase();
        }
        if (this.job) return this.strobe.note || 'Starting exterior animation';
        return this.cooling() || this.note || (this.strobe.kind || this.kind ? 'Exterior controls ready' : 'Detect the lamp controller to begin');
    }
}

module.exports = { Exterior, FUNCTIONS, PATTERNS };
