'use strict';

const { TARGETS, fault } = require('./link');
const profile = require('./profile');
const alternatives = require('./did_fallbacks');
const { word, address, sizeOf, record, unpack, publish } = require('./records');
const now = require('./clock');

// One complete sample every 65 ms if the selected transport and ECU can deliver it.
// The CSVs' median row interval is 90 ms. Account for request time in this budget.
const INTERVAL = 65, SLOT_FIRST = 0xf300, SLOT_LAST = 0xf30f;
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

function group(records) {
    return { records, due: 0, failures: 0, critical: records.some((r) => r.fields.some((f) => CRITICAL.test(f.name))) };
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
        const ids = [];
        for (const r of records) ids.push(...word(r.did));
        const first = new Set(records.map((r) => r.did));
        const reply = await this.link.request(this.target, 0x22, ids, (u) => first.has(u[1] * 256 + u[2]));
        return { samples: unpack(reply.uds, records), time: reply.time };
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
            g.records = g.records.filter((r) => r.aggregate || !r.fields.every((f) => names.has(f.name)));
            if (!g.records.length) this.groups.splice(this.groups.indexOf(g), 1);
            else g.critical = g.records.some((r) => r.fields.some((f) => CRITICAL.test(f.name)));
        }
    }

    async vacant(preferRamSlot) {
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
        }
        throw fault('Measurement blocks occupied', 'occupied');
    }

    async define(job) {
        const { fields } = job;
        if (!fields.length) return;
        const did = await this.vacant(job.preferRamSlot);
        if (!this.active()) return;
        const id = word(did), byDid = fields.filter((f) => f.did !== undefined);
        const byAddress = fields.filter((f) => f.address !== undefined);
        const block = record(did, byDid.concat(byAddress), true);
        this.slots.add(did);
        try {
            for (const source of [byDid, byAddress]) {
                if (!source.length) continue;
                const mode = source === byDid ? 1 : 2;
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
                // A confirmed first definition establishes ownership even if the append fails.
                this.owned.add(did);
                if (!this.active()) return;
            }
            // Some DMEs reject or replace an existing definition. Trust the
            // mixed layout only after the ECU returns its full concatenated width.
            const result = await this.read([block]);
            if (!this.active()) return;
            this.lastGood = result.time;
            publish(result.samples, this, result.time);
        } catch (e) {
            if (this.owned.has(did)) await this.release(did);
            else if (e.kind === 'nrc' || e.kind === 'busy') this.slots.delete(did);
            throw e;
        }
        this.dropNames(fields);
        const packed = this.groups.find((g) => !g.divided && g.records.every((r) => r.aggregate) &&
            g.records.reduce((n, r) => n + r.length + 2, block.length + 3) <= 240);
        if (packed) {
            packed.records.push(block);
            packed.critical = packed.critical || fields.some((f) => CRITICAL.test(f.name));
            packed.due = 0;
        } else this.groups.push(group([block]));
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
            if (!this.active()) return;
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

    async poll(g) {
        const started = now();
        try {
            let result;
            if (g.memory) {
                const f = g.memory, len = sizeOf(f);
                const reply = await this.link.request(this.target, 0x23, [0x14, ...address(f.address), len],
                    (u) => u.length === len + 1);
                result = { samples: [{ entry: g.records[0], bytes: reply.uds.slice(1) }], time: reply.time };
            } else result = await this.read(g.records);
            if (!this.active()) return;
            const samples = result.samples;
            this.lastGood = result.time;
            publish(samples, this, result.time);
            g.failures = 0;
            this.badReads = 0;
            if (samples.length < g.records.length) {
                const present = new Set(samples.map((s) => s.entry));
                this.isolate(g.records.filter((r) => !present.has(r)), g, true);
                g.records = samples.map((s) => s.entry);
                g.critical = g.records.some((r) => r.fields.some((f) => CRITICAL.test(f.name)));
            }
            g.due = started + INTERVAL;
        } catch (e) {
            if (!this.active()) return;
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
            const parts = records.length > 1 ? halves(records) : [records];
            for (const part of parts) {
                const next = group(part);
                next.divided = true;
                this.groups.push(next);
            }
            parent.divided = true;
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
        const due = this.groups.filter((g) => g.due <= time).sort((a, b) => a.due - b.due);
        if (!due.length) return null;
        // In split mode boost and correction get two turns for every general
        // turn when both are overdue. Within each class the oldest group wins.
        const fast = due.find((g) => g.critical), other = due.find((g) => !g.critical);
        if (fast && other) {
            if (this.fastTurns < 2) { this.fastTurns++; return fast; }
            this.fastTurns = 0; return other;
        }
        return due[0];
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
                const next = this.groups.map((item) => item.due).concat(this.jobs.map((job) => job.due));
                await this.session.wait(Math.max(1, Math.min(250, Math.min.apply(null, next) - time)));
            }
        }
    }

    async cleanup() {
        for (const did of Array.from(this.owned)) await this.release(did);
    }
}

module.exports = { Bank };
