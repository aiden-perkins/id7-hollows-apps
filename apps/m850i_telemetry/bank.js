'use strict';

const { TARGETS, fault } = require('./link');
const profile = require('./profile');
const alternatives = require('./did_fallbacks');
const { word, address, sizeOf, record, unpack, publish } = require('./records');
const now = require('./clock');

// Start-to-start, including the request itself. A slower reply costs no extra
// sleep. Keep the original pacing on individual noncritical fallback reads.
const BATCH_MS = 25, SINGLE_MS = 65, SLOT_FIRST = 0xf300, SLOT_LAST = 0xf30f;
const CRITICAL = /Boost|Ambient Pressure|Ignition Timing Corr\.|^(Engine speed|Vehicle Speed)$/;
const sizeOrRange = (e) => e.kind === 'layout' || (e.kind === 'nrc' && [0x13, 0x14, 0x31].includes(e.code));
const temporary = (e) => ['timeout', 'busy', 'verdict', 'link'].includes(e.kind) ||
    (e.kind === 'nrc' && [0x21, 0x22, 0x78].includes(e.code));
const halves = (xs) => { const mid = Math.ceil(xs.length / 2); return [xs.slice(0, mid), xs.slice(mid)]; };
const canSplit = (fields) => fields.length > 1 || fields[0].count > 1;
const memoryKey = (f) => f.address + '/' + sizeOf(f);
const accessRefused = (e) => e.kind === 'nrc' && [0x33, 0x34, 0x7e, 0x7f].includes(e.code);

function splitFields(fields) {
    if (fields.length > 1) return halves(fields);
    const f = fields[0];
    return Array.from({ length: f.count }, (_, i) => [Object.assign({}, f, {
        name: f.name + ' ' + (i + 1), address: f.address + i * f.bytes, count: 1,
    })]);
}

function group(records, confirmed) {
    return { records, due: 0, failures: 0, replyMs: null, confirmed: !!confirmed, refused: new WeakSet(),
        critical: records.some((r) => r.fields.some((f) => CRITICAL.test(f.name))) };
}

const period = (g) => g.critical || g.records.length > 1 || g.records[0].aggregate ? BATCH_MS : SINGLE_MS;

function timelyBatch(a, b, elapsed) {
    if (![a.replyMs, b.replyMs, elapsed].every(Number.isFinite)) return true;
    // Compare against the working plan. With one critical group its two turns
    // per general turn shorten the fast-channel budget. Allow for bus jitter.
    let budget = a.replyMs + b.replyMs;
    if (a.critical !== b.critical) budget -= (a.critical ? b : a).replyMs / 2;
    return elapsed <= Math.max(BATCH_MS, budget) * 1.25 + 5;
}

// BM3's 3.28.002 planner budgets 57 ordinary or 83 RAM data bytes and up to
// 40 fields on its capped path. A mixed slot is defined in two successive
// requests and read with just one echoed DID. Keep the latency-sensitive
// channels together even if the DME only permits one slot per read.
function plannedBlocks(ordinary, ram) {
    const all = ordinary.concat(ram);
    const fields = all.filter((f) => CRITICAL.test(f.name)).concat(all.filter((f) => !CRITICAL.test(f.name)));
    const blocks = [];
    let current = [], bytes = 0, count = 0;
    for (const f of fields) {
        const n = f.count || 1;
        if (bytes + sizeOf(f) > 83 || count + n > 40) {
            blocks.push(current);
            current = []; bytes = 0; count = 0;
        }
        current.push(f); bytes += sizeOf(f); count += n;
    }
    if (current.length) blocks.push(current);
    return blocks.map((part, i) => ({ type: 'define', fields: part, preferRamSlot: i !== 0 }));
}

class Bank {
    constructor(session, index, channels) {
        this.session = session;
        this.link = session.link;
        this.index = index;
        this.target = TARGETS[index];
        this.channels = channels;
        this.slots = new Set();
        this.owned = new Set();
        this.jobs = [];
        this.groups = [];
        this.fastTurns = 0;
        this.lastSetup = true;
        this.software = 'identifying';
        this.usedDidFallbacks = false;
        this.lastError = '';
        this.badReads = 0;
        this.lastGood = -Infinity;
        this.memoryUnavailable = false;
        this.ramSeen = new Set();
        this.ramError = '';
        this.alternates = new Map();
        this.directMemory = new Map();
        this.requests = new WeakMap();
        this.combineAfter = 0;
        this.combineMisses = 0;
        this.triedSingleSlot = false;

        const ordinary = [];
        for (const field of profile.ordinary) {
            if (!channels.has(field.name)) continue;
            const options = this.alternates.get(field.name);
            if (options) options.push(field);
            else { ordinary.push(field); this.alternates.set(field.name, []); }
        }
        for (const field of alternatives) {
            const options = this.alternates.get(field.name) || [];
            options.push(field);
            this.alternates.set(field.name, options);
        }
        this.ram = profile.ram.filter((f) => channels.has(f.name) || (f.count > 1 && channels.has(f.name + ' 1')));
        this.ramCount = this.ram.reduce((n, f) => n + f.count, 0);
        this.direct(ordinary);
        this.ordinaryJob = { type: 'define', fields: ordinary, preferRamSlot: false };
        this.jobs.push({ type: 'identity' }, this.ordinaryJob);
    }

    active() { return this.session.active && !this.link.closed; }

    statusText() {
        if (this.badReads >= 3) return this.lastError;
        if (this.software !== 'V4C9J7N6B') return this.software;
        const detail = this.ramSeen.size < this.ramCount && this.ramError ? ' (' + this.ramError + ')' : '';
        return 'RAM ' + this.ramSeen.size + '/' + this.ramCount + detail;
    }

    async read(records) {
        let request = this.requests.get(records);
        if (!request) {
            const data = [], ids = new Set();
            for (const r of records) { data.push(...word(r.did)); ids.add(r.did); }
            request = { data, accepts: (u) => ids.has(u[1] * 256 + u[2]) };
            this.requests.set(records, request);
        }
        const reply = await this.link.request(this.target, 0x22, request.data, request.accepts);
        return { samples: unpack(reply.uds, records), time: reply.time, roundTrip: reply.roundTrip };
    }

    async identify() {
        const did = 0xf101;
        let matched;
        try {
            const reply = await this.link.request(this.target, 0x22, word(did), (u) => u[1] === 0xf1 && u[2] === 1);
            matched = profile.matchesSoftware(reply.uds.slice(3));
        } catch (e) {
            // Some emissions profiles identify the calibration over OBD service 09.
            // Accept only a complete matching 16-byte CALID record on this DME.
            if (!this.active() || e.kind !== 'nrc' || ![0x11, 0x12, 0x31].includes(e.code)) throw e;
            const reply = await this.link.request(this.target, 9, [4], (u) => u[1] === 4);
            matched = profile.matchesCalibration(reply.uds);
        }
        if (!matched) {
            this.software = 'RAM profile mismatch';
            this.useDiagnosticFallbacks();
            return;
        }
        this.software = 'V4C9J7N6B';
        const index = this.jobs.indexOf(this.ordinaryJob);
        if (index >= 0 && !this.ordinaryJob.retries) {
            this.jobs.splice(index, 1, ...plannedBlocks(this.ordinaryJob.fields, this.ram));
        } else this.jobs.unshift({ type: 'define', fields: this.ram, preferRamSlot: true });
    }

    useDiagnosticFallbacks() {
        if (this.usedDidFallbacks) return;
        this.usedDidFallbacks = true;
        this.fallback(this.ram, false);
    }

    direct(fields) {
        // Colliding DIDs (e.g. ordinary vs optional diagnostic fallback) are
        // kept in separate groups. Each response record has exactly one wire width.
        const records = fields.map((f) => record(f.did, [f], false));
        if (records.length) this.groups.push(group(records));
    }

    dropNames(fields) {
        const names = new Set(fields.map((f) => f.name));
        for (const g of this.groups.slice()) {
            const remaining = g.records.filter((r) => r.aggregate || !r.fields.every((f) => names.has(f.name)));
            if (remaining.length === g.records.length) continue;
            g.records = remaining;
            g.confirmed = false;
            g.replyMs = null;
            g.refused = new WeakSet();
            if (!g.records.length) this.groups.splice(this.groups.indexOf(g), 1);
            else g.critical = g.records.some((r) => r.fields.some((f) => CRITICAL.test(f.name)));
        }
    }

    async vacant(preferRamSlot, spareOnly) {
        // Only NRC 31 on the exact read indicates a candidate is unused. A
        // positive response belongs to an existing reader and is left alone.
        const preferred = preferRamSlot ? SLOT_FIRST + 1 : SLOT_FIRST;
        const candidates = [preferred];
        for (let id = SLOT_FIRST + 2; id <= SLOT_LAST; id++) candidates.push(id);
        for (const did of candidates) {
            if (!this.active()) throw fault('Session ended', 'link');
            if (this.slots.has(did)) continue;
            const id = word(did);
            try { await this.link.request(this.target, 0x22, id, (u) => u[1] === id[0] && u[2] === id[1]); }
            catch (e) { if (e.kind === 'nrc' && e.code === 0x31) return did; throw e; }
            this.slots.add(did);
            if (spareOnly) break;
        }
        throw fault('Measurement blocks occupied', 'occupied');
    }

    async define(job) {
        const { fields, replace } = job;
        if (!fields.length) return;
        if (replace && !replace.every((old) => this.groups.includes(old.group) && old.records === old.group.records)) {
            if (job.block) await this.release(job.block.did);
            return;
        }
        if (!job.block) {
            const did = await this.vacant(job.preferRamSlot, !!replace);
            if (!this.active()) return;
            const regular = fields.filter((f) => f.did !== undefined);
            const ram = fields.filter((f) => f.address !== undefined);
            job.block = record(did, regular.concat(ram), true);
            job.parts = [regular, ram].filter((part) => part.length);
            this.slots.add(did);
        }
        const block = job.block, did = block.did, id = word(did);
        let replyMs;
        try {
            while (job.parts.length) {
                const source = job.parts[0], mode = source[0].did !== undefined ? 1 : 2;
                const data = [mode, ...id];
                if (mode === 2) data.push(0x24);
                for (const f of source) {
                    if (mode === 1) data.push(...word(f.did), 1, f.bytes);
                    else data.push(...address(f.address), ...word(sizeOf(f)));
                }
                try {
                    await this.link.request(this.target, 0x2c, data,
                        (u) => u.length === 4 && u[1] === mode && u[2] === id[0] && u[3] === id[1]);
                } catch (e) { e.defineMode = mode; throw e; }
                this.owned.add(did);
                job.parts.shift();
                if (!this.active()) return;
                // A spare-slot trial yields between steps so the established
                // groups can keep delivering samples during the trial.
                if (replace) { this.jobs.unshift(job); return; }
            }
            const result = await this.read([block]);
            if (!this.active()) return;
            this.lastGood = result.time;
            publish(result.samples, this, result.time);
            replyMs = result.roundTrip;
            if (replace && !timelyBatch(replace[0].group, replace[1].group, replyMs)) {
                // One slow frame can be jitter. Let the original groups poll before
                // the second comparison, then discard a consistently slower block.
                if (job.slow) await this.release(did);
                else { job.slow = true; this.jobs.push(job); }
                return;
            }
        } catch (e) {
            if (this.owned.has(did)) await this.release(did);
            else if (e.kind === 'nrc' || e.kind === 'busy') this.slots.delete(did);
            job.block = null;
            throw e;
        }
        // The entire ordered payload has now been read successfully.
        if (replace) {
            for (const old of replace) {
                this.groups.splice(this.groups.indexOf(old.group), 1);
                for (const r of old.records) this.jobs.push({ type: 'release', did: r.did });
            }
        } else this.dropNames(fields);
        const verified = group([block], true);
        verified.replyMs = replyMs;
        verified.due = this.lastGood + BATCH_MS;
        this.groups.push(verified);
    }

    async release(did) {
        if (!this.owned.has(did) || this.link.closed) return;
        const id = word(did);
        try {
            await this.link.request(this.target, 0x2c, [3, ...id],
                (u) => u.length === 4 && u[1] === 3 && u[2] === id[0] && u[3] === id[1]);
            this.slots.delete(did);
        } catch (e) { /* Leave this slot out of circulation on an ambiguous clear. */ }
        this.owned.delete(did);
    }

    fallback(fields, allowMemory) {
        const byDid = new Map();
        for (const f of fields) {
            if (allowMemory && f.address !== undefined && this.link.name === 'ENET' && !this.memoryUnavailable) {
                this.directMemory.set(f.name, f);
            }
            const options = this.alternates.get(f.name);
            if (options && options.length) {
                const next = options.shift();
                if (byDid.has(next.did)) this.direct([next]);
                else byDid.set(next.did, next);
            } else if (this.directMemory.has(f.name) && !this.memoryUnavailable) {
                const source = this.directMemory.get(f.name);
                this.directMemory.delete(f.name);
                if (this.session.failedMemory[this.index].has(memoryKey(source))) {
                    if (source.count > 1) {
                        for (const part of splitFields([source])) this.fallback(part, true);
                    }
                    continue;
                }
                // This private socket serializes addressless 0x63 answers per DME.
                // Only catalog measurements on the identified firmware can reach this path.
                const g = group([record(null, [source], false)]);
                g.memory = source;
                this.groups.push(g);
            }
        }
        this.direct(Array.from(byDid.values()));
    }

    rejectedDefinition(fields, error) {
        const regular = fields.filter((f) => f.did !== undefined);
        const ram = fields.filter((f) => f.address !== undefined);
        if (regular.length && ram.length) {
            // Isolate a rejected append from the original definition. A refused
            // access mode stays disabled; we can still use independent stock DIDs.
            const refused = accessRefused(error);
            if (!refused || error.defineMode === 2) this.jobs.push({ type: 'define', fields: regular, preferRamSlot: false });
            if (!refused || error.defineMode === 1) this.jobs.push({ type: 'define', fields: ram, preferRamSlot: true });
            else { this.ramError = error.message; this.fallback(ram, false); }
            return;
        }
        if (canSplit(fields) && (sizeOrRange(error) || (error.kind === 'timeout' && now() - this.lastGood < 10000))) {
            for (const part of splitFields(fields)) this.jobs.push({ type: 'define', fields: part, preferRamSlot: !!ram.length });
        } else if (ram.length) {
            this.ramError = error.message;
            const noAggregate = error.kind === 'occupied' ||
                (error.kind === 'nrc' && ([0x11, 0x12].includes(error.code) ||
                    (error.code === 0x31 && error.defineMode === 2 && !canSplit(fields))));
            this.fallback(ram, noAggregate);
        }
        // Stock DIDs are already polling until a candidate block is verified.
    }

    async setup(job) {
        try {
            if (job.type === 'identity') await this.identify();
            else if (job.type === 'release') await this.release(job.did);
            else await this.define(job);
        } catch (e) {
            if (!this.active() || job.replace) return;
            this.lastError = e.message;
            const retries = job.retries || 0;
            if (temporary(e) && retries < 2) {
                job.retries = retries + 1;
                job.due = now() + 500 * job.retries;
                this.jobs.push(job);
            } else if (job.type === 'identity') {
                this.software = 'RAM ID unavailable';
                this.useDiagnosticFallbacks();
                // Try a later wake-up without holding up normal channels.
                this.jobs.push({ type: 'identity', due: now() + 15000 });
            } else if (job.type === 'define') {
                this.rejectedDefinition(job.fields, e);
            }
        }
        this.session.status();
    }

    pairFor(g, time) {
        if (!g.confirmed || g.failures || g.memory || this.groups.length < 2 ||
            time < this.combineAfter || this.combineMisses >= 12 ||
            this.jobs.some((job) => job.type === 'define' && (!job.due || job.due <= time))) return null;
        for (const peer of this.groups) {
            if (peer === g || peer.memory || !peer.confirmed || peer.failures || g.refused.has(peer.records)) continue;
            const records = g.records.concat(peer.records);
            if (records.reduce((n, r) => n + 2 + r.length, 1) > 240 ||
                new Set(records.map((r) => r.did)).size !== records.length) continue;
            return { peer, records };
        }
        return null;
    }

    refusePair(g, pair, trySingleSlot) {
        const peer = pair.peer;
        g.refused.add(peer.records);
        peer.refused.add(g.records);
        this.combineMisses++;
        this.combineAfter = now() + 1500;
        if (!trySingleSlot || this.triedSingleSlot || this.groups.length !== 2 || this.software !== 'V4C9J7N6B' ||
            !pair.records.every((r) => r.aggregate && this.owned.has(r.did))) return;

        // Some DMEs answer just the first block in a multiple-DID request.
        // Try the same verified measurements under ONE echoed DID. Each of the
        // two definition requests stays inside BM3's source-type byte budget.
        const fields = [].concat(...pair.records.map((r) => r.fields));
        const regular = fields.filter((f) => f.did !== undefined), ram = fields.filter((f) => f.address !== undefined);
        if (!regular.length || !ram.length || regular.length > 40 || ram.length > 40 ||
            regular.reduce((n, f) => n + sizeOf(f), 0) > 57 || ram.reduce((n, f) => n + sizeOf(f), 0) > 83) return;
        this.triedSingleSlot = true;
        this.jobs.push({ type: 'define', fields, preferRamSlot: false,
            replace: [g, peer].map((old) => ({ group: old, records: old.records })) });
    }

    async poll(g) {
        const started = now(), pair = this.pairFor(g, started);
        try {
            let result;
            if (g.memory) {
                const f = g.memory, len = sizeOf(f);
                const reply = await this.link.request(this.target, 0x23, [0x14, ...address(f.address), len],
                    (u) => u.length === len + 1);
                result = { samples: [{ entry: g.records[0], bytes: reply.uds.slice(1) }],
                    time: reply.time, roundTrip: reply.roundTrip };
            } else result = await this.read(pair ? pair.records : g.records);
            if (!this.active()) return;
            const samples = result.samples;
            this.lastGood = result.time;
            publish(samples, this, result.time, result.roundTrip);
            g.failures = 0;
            this.badReads = 0;
            if (pair && (samples.length !== pair.records.length || !timelyBatch(g, pair.peer, result.roundTrip))) {
                // Account for the measurements that actually arrived and keep
                // both working plans. The missing measurements stay due.
                this.refusePair(g, pair, true);
                const present = new Set(samples.map((s) => s.entry));
                for (const part of [g, pair.peer]) {
                    part.due = part.records.every((r) => present.has(r)) ? started + period(part) : 0;
                }
            } else {
                if (pair) {
                    this.groups.splice(this.groups.indexOf(pair.peer), 1);
                    g.records = pair.records;
                    g.critical = g.critical || pair.peer.critical;
                    g.replyMs = null;
                    g.refused = new WeakSet();
                }
                if (samples.length < g.records.length) {
                    const present = new Set(samples.map((s) => s.entry));
                    this.isolate(g.records.filter((r) => !present.has(r)), g, true);
                    g.records = samples.map((s) => s.entry);
                    g.critical = g.records.some((r) => r.fields.some((f) => CRITICAL.test(f.name)));
                    g.refused = new WeakSet();
                }
                g.confirmed = true;
                if (Number.isFinite(result.roundTrip)) {
                    g.replyMs = g.replyMs === null ? result.roundTrip : (3 * g.replyMs + result.roundTrip) / 4;
                }
                g.due = started + period(g);
            }
        } catch (e) {
            if (!this.active()) return;
            if (pair) {
                // A failed optimization cannot split, suppress or back off an
                // independently working group. Transient congestion gets a cooldown.
                if (temporary(e) && e.kind !== 'timeout') this.combineAfter = now() + 5000;
                else this.refusePair(g, pair, sizeOrRange(e));
                return;
            }
            this.lastError = e.message;
            this.badReads++;
            if (g.memory && e.kind === 'timeout') {
                // A late 0x63 has no address echo. Retire this individual request
                // and reopen the socket before reading any other address of the same width.
                this.session.failedMemory[this.index].add(memoryKey(g.memory));
                this.session.reconnect();
            } else if (g.memory && e.kind === 'nrc' && [0x11, 0x7f].includes(e.code)) {
                this.memoryUnavailable = true;
                this.ramError = e.message;
                this.groups = this.groups.filter((item) => !item.memory);
            } else if (e.kind === 'busy' || (e.kind === 'nrc' && [0x21, 0x22].includes(e.code))) {
                g.due = now() + Math.min(600, 20 * Math.pow(2, Math.min(5, g.failures++)));
            } else if (sizeOrRange(e) || (e.kind === 'nrc' && !temporary(e)) ||
                (e.kind === 'timeout' && g.failures >= 1 && (g.records.length > 1 || now() - this.lastGood < 10000))) {
                this.groups.splice(this.groups.indexOf(g), 1);
                this.isolate(g.records, g, false, e);
            } else {
                g.due = now() + Math.min(5000, 200 * Math.pow(2, Math.min(5, g.failures++)));
            }
        }
        this.session.status();
    }

    isolate(records, parent, partial, error) {
        if (records.length > 1 || partial) {
            const parts = partial ? [records] : halves(records);
            for (const part of parts) {
                this.groups.push(group(part));
            }
        } else {
            const r = records[0];
            if (r.aggregate) {
                this.jobs.push({ type: 'release', did: r.did });
                const regular = r.fields.filter((f) => f.did !== undefined);
                const ram = r.fields.filter((f) => f.address !== undefined);
                this.direct(regular);
                if (ram.length) this.rejectedDefinition(r.fields, error);
            } else if (parent.memory && canSplit(r.fields) && sizeOrRange(error)) {
                for (const fields of splitFields(r.fields)) this.fallback(fields, true);
            } else this.fallback(r.fields, false);
        }
    }

    nextGroup(time) {
        // In split mode boost and correction get two turns for every general
        // turn when both are overdue. Within each class the oldest group wins.
        let fast = null, other = null;
        for (const g of this.groups) {
            if (g.due > time) continue;
            if (g.critical) { if (!fast || g.due < fast.due) fast = g; }
            else if (!other || g.due < other.due) other = g;
        }
        if (fast && other) {
            if (this.fastTurns < 2) { this.fastTurns++; return fast; }
            this.fastTurns = 0; return other;
        }
        return fast || other;
    }

    async run() {
        while (this.active()) {
            if (!this.groups.length && !this.jobs.length) return;
            const time = now(), g = this.nextGroup(time);
            const i = this.jobs.findIndex((job) => !job.due || job.due <= time);
            if (i >= 0 && (!g || !this.lastSetup)) {
                this.lastSetup = true;
                await this.setup(this.jobs.splice(i, 1)[0]);
            } else if (g) {
                this.lastSetup = false;
                await this.poll(g);
            } else {
                let next = time + 250;
                for (const item of this.groups) next = Math.min(next, item.due);
                for (const job of this.jobs) next = Math.min(next, job.due);
                await this.session.wait(Math.max(1, next - time));
            }
        }
    }

    async cleanup() {
        for (const did of Array.from(this.owned)) await this.release(did);
    }
}

module.exports = { Bank };
