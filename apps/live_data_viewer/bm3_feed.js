'use strict';
const { NRC, hex } = require('./kit/diag');
const catalog = require('./bm3_catalog');
const { M850I_CALIBRATION, matchesSoftware, calibrationIds } = require('./dme_identity');

// Exact ROM IDs from the M850i logs and upstream's G05 B58 and G87 S58 captures.
const calibrationFamilies = new Map([
    [M850I_CALIBRATION, 'N63T3'], ['R4C9F4P03', 'B58'], ['F4C9L8R02', 'S58'],
]);
function calibrationFamily(reply) {
    const families = new Set(calibrationIds(reply).map((id) => calibrationFamilies.get(id)).filter(Boolean));
    return families.size === 1 ? families.values().next().value : null;
}
const engineIdReads = [
    { name: 'DME software ID', sid: 0x22, data: [0xF1, 0x01], family: (uds) => matchesSoftware(uds.slice(3)) ? 'N63T3' : null },
    { name: 'DME calibration ID', sid: 0x09, data: [0x04], family: calibrationFamily },
];

// Recovered from Mobile_amd64.dll, SHA-256 recorded in bm3_catalog.js:
// 18103d2e0: address/size; 181049c20..18104a700: 2C/22; 18103e5a0: RAM endianness.
const POLL_DEADLINE_MS = 1200, SETUP_DEADLINE_MS = 4500;
const MIN_FRESH_MS = 1500, MAX_FRESH_MS = 6000;
const RETRY_MS = 250, MAX_RETRY_MS = 5000;
const RAM_DIDS = [0xF301, 0xF302];
const ROM_MARKER_BYTES = 255;
const ROM_READ_FALLBACK_NRCS = [0x11, 0x12, 0x13, 0x31];
const LOCAL_CYLINDERS = [1, 2, 3, 4], STATUS_POLL_MS = 500;
const normalize = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
const word = (n) => [Math.floor(n / 256) & 255, n & 255];
const address = (n) => [Math.floor(n / 16777216) & 255, Math.floor(n / 65536) & 255,
    Math.floor(n / 256) & 255, n & 255];
function timingFresh(sample, now) { return !!sample && now <= sample.expiresAt && Math.abs(sample.value) <= 90; }
function fault(message, kind, phase) { return Object.assign(new Error(message), { kind, phase }); }
function retryable(error) {
    return error.busy || ['queue', 'timeout', 'occupied'].includes(error.kind) || [0x21, 0x22].includes(error.nrc) ||
        /TEMPORARILY_NOT_ACCEPTED|BUSY|TIMED OUT|TIMEOUT/i.test(error.message);
}
function retryDelay(failures, error) {
    if (error.kind === 'occupied') return MAX_RETRY_MS;
    return Math.min(MAX_RETRY_MS, RETRY_MS * Math.pow(2, Math.min(5, failures - 1)));
}
const knownRom = (key) => Object.prototype.hasOwnProperty.call(catalog.roms, key);
function requireRom(key) {
    if (!key) throw fault('Malformed BM3 CustomROM marker', 'marker', 'Parse ROM');
    if (!knownRom(key)) throw fault('No RAM catalog for ROM ' + key, 'catalog', 'Parse ROM');
    return key;
}
function customRom(marker) {
    if (marker.startsWith('BM3_')) {
        // MG1 captures in live_adjustments have a 64- or 80-byte binary block, then ROM + five build characters.
        const delimiter = [68, 84].find((offset) => marker.startsWith('~|~', offset));
        if (delimiter !== undefined) {
            const tag = /^_+#([A-Z0-9]+)[A-Z0-9]{5}\x00/.exec(marker.slice(delimiter + 3));
            return requireRom(tag && tag[1]);
        }
        // The G87 S58 capture has its only '#' at byte 101, followed by ROM, build and vehicle fields.
        if (marker.indexOf('#') === 101 && marker.lastIndexOf('#') === 101) {
            const tag = /^#([A-Z0-9]{9})[A-Z0-9]{5}_[A-Z0-9_]*\x00/.exec(marker.slice(101));
            if (tag) return requireRom(tag[1]);
        }
    }
    if (marker.includes('BM3_R')) {
        const tags = Array.from(new Set(marker.match(/#[A-Za-z0-9]+/g) || []));
        if (tags.length !== 1) throw fault('CustomROM marker has no unique ROM tag', 'marker', 'Parse ROM');
        const tag = tags[0].slice(1), key = tag.slice(0, -5);
        if (!knownRom(tag) && knownRom(key) && /^[A-Z0-9]{5}$/.test(tag.slice(-5))) return key;
        return requireRom(tag);
    }
    if (marker.startsWith('BM3_')) throw fault('Unrecognized BM3 CustomROM marker layout', 'marker', 'Parse ROM');
    return null;
}
function supportedConversion(cm) {
    const c = cm && cm.coeffs;
    return cm && cm.type === 'RAT_FUNC' && Array.isArray(c) && c.length === 6 &&
        c.every(Number.isFinite) && c[0] === 0 && c[3] === 0 && c[4] === 0 && c[1] !== 0;
}
function rawValue(bytes, at, d) {
    let value = 0;
    const little = !d.cm.bigEndian;
    for (let i = 0; i < d.bytes; i++) value = value * 256 + bytes[at + (little ? d.bytes - 1 - i : i)];
    if (d.signed && value >= Math.pow(2, d.bytes * 8 - 1)) value -= Math.pow(2, d.bytes * 8);
    // JS bitwise operations are signed; restore the full unsigned mask result.
    if (d.bitmask) value = ((value >>> 0) & (d.bitmask >>> 0)) >>> 0;
    return (value * d.cm.coeffs[5] - d.cm.coeffs[2]) / d.cm.coeffs[1];
}
function correctionEntries(definitions, allowSixSlots) {
    const candidates = definitions.filter((d) => normalize(d.name) === '(ram) ignition timing corr. cyl.');
    if (candidates.length !== 1) return [];
    const d = candidates[0], m = d.m, start = parseInt(d.pid, 16);
    if (!m || m.label !== 'Dzw_kr' || m.dataType !== 'SWORD' || m.matrixDim !== m.arraySize + ' 1 1' ||
        d.bytes !== 2 || !d.signed || !supportedConversion(d.cm) ||
        !['deg', '°'].includes(d.cm.unit) || !Number.isSafeInteger(start) || start < 0) return [];
    // The N63TU3 has four cylinders per DME. The V8 BM3 log shows
    // correction streams for local slots 1–4 on both DMEs.
    if (m.arraySize !== 4 && !(allowSixSlots && m.arraySize === 6)) return [];
    if (start + m.arraySize * d.bytes > 0x100000000) return [];
    return LOCAL_CYLINDERS.map((id, index) => ({ id,
        d: Object.assign({}, d, { pid: (start + index * d.bytes).toString(16) }) }));
}

class StatusTiming {
    constructor(ctx, diagnostic, changed, onValidSample, onEngineFamily) {
        this.ctx = ctx; this.diagnostic = diagnostic; this.changed = changed; this.onValidSample = onValidSample;
        this.onEngineFamily = onEngineFamily;
        this.run = null; this.task = null; this.timingEngine = null;
        this.identities = new Map(); this.uncertainSlots = new Map();
        this.banks = [0x12, 0x13].map((target) => ({ target, timingPeaks: {}, timingRom: null }));
        this._resetBanks();
    }
    _resetBanks() {
        this.banks.forEach((bank) => Object.assign(bank, {
            rom: null, samples: {}, reasons: {}, issues: new Map(),
        }));
    }
    start() {
        if (this.task) throw new Error('Previous Car Status timing session has not drained');
        const run = { active: true, connection: null, waiters: new Set() };
        this.run = run;
        this._resetBanks();
        this.task = this._run(run).catch((error) => {
            if (run.active) {
                this._resetBanks();
                this.ctx.log.warn('Car Status timing: ' + error.message);
            }
        }).then(() => {
            run.active = false;
            this.task = null;
            this.changed();
        });
        this.changed();
    }
    async stop() {
        if (this.run) {
            this.run.active = false;
            this._wake(this.run);
        }
        this._resetBanks();
        this.onEngineFamily(null);
        if (this.task) await this.task;
        this.changed();
    }
    cylinderTiming(cylinder, now) {
        // Cylinders 1–4 and 5–8 use slots 1–4 on their respective DMEs.
        const bank = this.banks[cylinder <= 4 ? 0 : 1], id = LOCAL_CYLINDERS[(cylinder - 1) % 4];
        if (!bank.rom || bank.rom !== bank.timingRom) return { peak: null, fresh: false };
        const peak = bank.timingPeaks[id], sample = bank.samples[id];
        const fresh = this.run && this.run.active && timingFresh(sample, now);
        return { peak: Number.isFinite(peak) ? peak : null, fresh: !!fresh };
    }
    _issue(bank, key, error, retry) {
        if (!error) {
            if (bank.issues.delete(key)) {
                this.ctx.log.info('Car Status DME 0x' + hex(bank.target) + ' / ' + key + ' recovered');
                this.changed();
            }
            return;
        }
        const message = (error.phase ? error.phase + ': ' : '') + error.message;
        const previous = bank.issues.get(key);
        if (previous && previous.message === message && previous.retry === retry) return;
        bank.issues.set(key, { message, retry });
        const details = [
            error.service && 'UDS ' + error.service,
            error.verdict !== undefined && 'TASU ' + error.verdict,
            error.expectedLength !== undefined && 'expected ' + error.expectedLength + ' bytes',
            error.actualLength !== undefined && 'received ' + error.actualLength + ' bytes',
            error.queueMs !== undefined && 'queued ' + error.queueMs + ' ms',
            error.elapsedMs !== undefined && 'elapsed ' + error.elapsedMs + ' ms',
        ].filter(Boolean);
        this.ctx.log.info('Car Status DME 0x' + hex(bank.target) + ' / ' + message +
            (details.length ? ' (' + details.join(', ') + ')' : '') + (retry ? ' / retrying' : ''));
        this.changed();
    }
    _reason(bank, id, kind, message) {
        const previous = bank.reasons[id];
        if (previous && previous.kind === kind && previous.message === message) return;
        bank.reasons[id] = { kind, message };
        this.ctx.log.info('Car Status DME 0x' + hex(bank.target) + ' / timing correction, local cylinder ' + id + ': ' + message);
    }
    _active(session) { return session.run.active && session.run.connection === session.connection; }
    _wake(run) { Array.from(run.waiters).forEach((done) => done()); }
    _wait(run, ms, cleanup = false) {
        if ((!run.active && !cleanup) || ms <= 0) return Promise.resolve();
        return new Promise((resolve) => {
            let timer;
            const done = () => { clearTimeout(timer); run.waiters.delete(done); resolve(); };
            run.waiters.add(done);
            if (Number.isFinite(ms)) timer = setTimeout(done, ms);
        });
    }
    async _request(session, bank, phase, sid, data, options = {}) {
        const { timeoutMs = SETUP_DEADLINE_MS, length, allowRefusal = [], cleanup = false } = options;
        const service = hex(sid) + (sid === 0x22 ? ' ' + data.map((value) => hex(value)).join('') :
            sid === 0x2C ? ' ' + hex(data[0]) + ' ' + hex(data[1]) + hex(data[2]) : '');
        try {
            const reply = await this.diagnostic.requestTiming(session.connection, bank.target, sid, data, timeoutMs,
                () => cleanup ? session.run.connection === session.connection : this._active(session),
                cleanup ? () => !session.run.active : null, options.engineIdentification);
            const uds = reply.uds;
            if (uds[0] === 0x7F) {
                const nrc = uds[2];
                if (allowRefusal.includes(nrc)) return reply;
                throw Object.assign(fault('NRC 0x' + hex(nrc) + ' (' + (NRC[nrc] || 'refused') + ')', 'nrc'),
                    { nrc, verdict: reply.verdict, queueMs: reply.queueMs, elapsedMs: reply.elapsedMs, actualLength: uds.length });
            }
            if (length !== undefined && uds.length !== length) {
                throw Object.assign(fault('Unexpected reply length ' + uds.length + '/' + length, 'payload'),
                    { dispatched: true, verdict: reply.verdict, queueMs: reply.queueMs,
                        elapsedMs: reply.elapsedMs, actualLength: uds.length });
            }
            return reply;
        } catch (error) {
            throw Object.assign(error, { phase, service, expectedLength: length });
        }
    }
    _slot(bank, did) { return bank.target + ':' + did; }
    async _vacant(session, bank, dids, phase) {
        let lastError, availableToCheck = false;
        for (const did of dids) {
            const key = this._slot(bank, did);
            if (session.owned.has(key) || this.uncertainSlots.get(key) === session.connection) continue;
            availableToCheck = true;
            try {
                const { uds } = await this._request(session, bank, phase, 0x22, word(did),
                    { timeoutMs: POLL_DEADLINE_MS, allowRefusal: [0x31] });
                if (uds[0] === 0x7F) {
                    this.uncertainSlots.delete(key);
                    return did;
                }
            } catch (error) {
                if (!this._active(session)) throw error;
                if (!lastError || retryable(error)) lastError = error;
            }
        }
        if (lastError) throw lastError;
        if (!availableToCheck && dids.some((did) => this.uncertainSlots.get(this._slot(bank, did)) === session.connection)) {
            throw fault('Temporary identifier ownership uncertain', 'ownership', phase);
        }
        throw fault('No free identifier (' + dids.map((did) => hex(did, 4)).join('/') + ')', 'occupied', phase);
    }
    _quarantine(session, bank, did) {
        const key = this._slot(bank, did);
        session.owned.delete(key);
        this.uncertainSlots.set(key, session.connection);
    }
    async _clear(session, bank, did) {
        const key = this._slot(bank, did);
        if (!session.owned.has(key)) return;
        const label = 'Clear ' + hex(did, 4);
        for (let attempt = 0; ; attempt++) {
            try {
                await this._request(session, bank, label, 0x2C, [3].concat(word(did)), { cleanup: true, length: 4 });
                session.owned.delete(key);
                this._issue(bank, label, null);
                return;
            } catch (error) {
                // Repeat only when the clear was explicitly refused or never dispatched.
                const refused = error.kind === 'nrc' || error.kind === 'verdict' && error.busy;
                const retry = attempt < 2 && session.run.connection === session.connection &&
                    retryable(error) && (refused || !error.dispatched);
                this._issue(bank, label, error, retry);
                if (!retry) { this._quarantine(session, bank, did); return; }
                await this._wait(session.run, retryDelay(attempt + 1, error), true);
            }
        }
    }
    async _define(session, bank, did, entries, phase, marker = false) {
        const identifier = /^[0-9a-f]{1,8}$/i;
        if (entries.some(({ d }) => !identifier.test(d.pid))) throw fault('Invalid measurement identifier', 'catalog', phase);
        const data = [2].concat(word(did), [0x24]);
        entries.forEach(({ d }) => {
            const id = parseInt(d.pid, 16);
            data.push(...address(id), ...word(d.bytes));
        });
        if (data.length > 240 || entries.reduce((sum, entry) => sum + entry.d.bytes, 0) > (marker ? ROM_MARKER_BYTES : 96)) {
            throw fault('Group exceeds payload budget', 'budget', phase);
        }
        try {
            await this._request(session, bank, phase, 0x2C, data, { length: 4 });
            session.owned.set(this._slot(bank, did), { bank, did });
        } catch (error) {
            // A lost acknowledgement can leave a definition behind. Only confirmed
            // definitions are cleared, and an uncertain slot stays out of this connection's rotation.
            if (error.dispatched && !(error.kind === 'verdict' && error.busy)) this._quarantine(session, bank, did);
            throw error;
        }
    }
    async _readRomMarker(session, bank, custom) {
        const label = custom ? 'CustomROM marker' : 'stock ROM marker';
        const pid = custom ? '807FFE50' : '8005FE1E';
        const did = await this._vacant(session, bank, RAM_DIDS, 'Find slot for ' + label);
        const readPhase = 'Read ' + label;
        let dynamicError;
        try {
            await this._define(session, bank, did, [{ d: { pid, bytes: ROM_MARKER_BYTES } }], 'Define ' + label, true);
            const { uds } = await this._request(session, bank, readPhase, 0x22, word(did), { length: ROM_MARKER_BYTES + 3 });
            return Buffer.from(uds.slice(3)).toString('latin1');
        } catch (error) {
            const incomplete = error.phase === readPhase && ['timeout', 'payload'].includes(error.kind);
            if (error.kind === 'payload') this._quarantine(session, bank, did);
            if (!this._active(session) || !(incomplete || ROM_READ_FALLBACK_NRCS.includes(error.nrc))) throw error;
            dynamicError = error;
        } finally {
            await this._clear(session, bank, did);
        }
        this._issue(bank, label, dynamicError, false);
        const data = [0x14].concat(address(parseInt(pid, 16)), [ROM_MARKER_BYTES]);
        try {
            const { uds } = await this._request(session, bank, 'Direct ' + label, 0x23, data, { length: ROM_MARKER_BYTES + 1 });
            return Buffer.from(uds.slice(1)).toString('latin1');
        } catch (error) {
            if (custom && (error.nrc === 0x31 || (dynamicError.nrc === 0x31 && ROM_READ_FALLBACK_NRCS.includes(error.nrc)))) return '';
            throw error;
        } finally {
            bank.issues.delete(label);
        }
    }
    async _identifyRom(session, bank) {
        const cached = this.identities.get(bank.target);
        if (cached && cached.connection === session.connection && cached.engine === session.engine) return cached.rom;
        let rom = customRom(await this._readRomMarker(session, bank, true));
        if (!rom) {
            const stock = await this._readRomMarker(session, bank, false);
            const keys = Array.from(new Set((stock.match(/[A-Za-z0-9]+/g) || []).filter(knownRom)));
            if (keys.length !== 1) throw fault('No unique supported stock ROM', 'catalog', 'Parse ROM');
            rom = keys[0];
        }
        if (this._active(session)) this.identities.set(bank.target, { connection: session.connection, engine: session.engine, rom });
        return rom;
    }
    async _setup(session, bank, key, prepare) {
        for (let failures = 0; this._active(session); failures++) {
            try {
                const result = await prepare();
                this._issue(bank, key, null);
                return result;
            } catch (error) {
                if (!this._active(session)) return null;
                const retry = retryable(error);
                this._issue(bank, key, error, retry);
                if (!retry) return null;
                await this._wait(session.run, retryDelay(failures + 1, error));
            }
        }
        return null;
    }
    async _selectRamGroup(session, bank, candidates, name) {
        while (candidates.length && this._active(session)) {
            const entries = candidates.shift();
            const did = await this._vacant(session, bank, RAM_DIDS, 'Find slot for ' + name);
            try {
                return await this._install(session, bank, did, entries, name);
            } catch (error) {
                if (!this._active(session)) return null;
                // Isolate an entry or a group-size limit after an explicit length/range
                // refusal. Access denials and ambiguous writes never trigger splitting.
                if (error.kind !== 'budget' && ![0x13, 0x31].includes(error.nrc)) throw error;
                this._issue(bank, name, error, false);
                if (entries.length === 1) this._reason(bank, entries[0].id, 'unsupported', error.message);
                else {
                    const mid = Math.ceil(entries.length / 2);
                    candidates.unshift(entries.slice(0, mid), entries.slice(mid));
                }
            }
        }
        return null;
    }
    async _ram(session, bank) {
        const start = await this._setup(session, bank, 'ram', async () => {
            const rom = await this._identifyRom(session, bank);
            if (!this._active(session)) return null;
            if (bank.rom !== rom) {
                bank.rom = rom;
                this.ctx.log.info('Car Status DME 0x' + hex(bank.target) + ' / identified ROM ' + rom);
                this.changed();
            }
            if (bank.timingRom !== bank.rom) {
                bank.timingRom = bank.rom; bank.timingPeaks = {};
            }
            const definitions = catalog.roms[rom].map((id) => catalog.definitions[id]);
            const entries = correctionEntries(definitions, session.engine === 'N63T3');
            if (!entries.length) throw fault('No verified correction slot layout for this ROM and engine', 'catalog', 'Select timing corrections');
            const group = await this._selectRamGroup(session, bank, [entries], 'RAM seed');
            if (!group) throw fault('DME refused the available RAM entries', 'catalog', 'Verify RAM seed');
            const remaining = entries.filter((entry) => !group.entries.includes(entry) &&
                (!bank.reasons[entry.id] || bank.reasons[entry.id].kind !== 'unsupported'));
            return { group, remaining };
        });
        if (!start) return;
        const poll = this._serve(session, bank, start.group);
        const expand = start.remaining.length ? this._expand(session, bank, start.remaining) : null;
        await Promise.all([poll, expand]);
    }
    async _expand(session, bank, entries) {
        const group = await this._setup(session, bank, 'expansion', async () => {
            const accepted = await this._selectRamGroup(session, bank, [entries], 'RAM expansion');
            if (!accepted) throw fault('DME refused the remaining RAM entries', 'catalog', 'Verify RAM expansion');
            entries.filter((entry) => !accepted.entries.includes(entry) && !bank.reasons[entry.id]).forEach((entry) => {
                this._reason(bank, entry.id, 'unsupported', 'Group was reduced after rejection; no additional verified slot');
            });
            return accepted;
        });
        if (group) await this._serve(session, bank, group);
    }
    async _install(session, bank, did, entries, name) {
        const group = { did, entries, name, bytes: entries.reduce((n, entry) => n + entry.d.bytes, 0),
            lastAt: 0, failures: 0 };
        await this._define(session, bank, did, entries, 'Define ' + name);
        try {
            const reply = await this._readGroup(session, bank, group, 'Verify ' + name, SETUP_DEADLINE_MS);
            if (!this._active(session)) throw fault('Acquisition stopped', 'cancelled', 'Verify ' + name);
            this._publish(bank, group, reply.uds, reply.receivedAt);
            this._issue(bank, name, null);
            this.ctx.log.info('Car Status DME 0x' + hex(bank.target) + ' / ' + (bank.rom || session.engine) +
                ' / verified ' + name + ' ' + hex(did, 4) + ' (' + entries.length + ' channels, ' + group.bytes + ' bytes)');
            return group;
        } catch (error) {
            if (error.kind === 'payload') this._quarantine(session, bank, did);
            await this._clear(session, bank, did);
            throw error;
        }
    }
    async _readGroup(session, bank, group, phase, timeoutMs) {
        const reply = await this._request(session, bank, phase, 0x22, word(group.did), { timeoutMs, length: group.bytes + 3 });
        const slot = group.nextAt || reply.startedAt;
        group.nextAt = slot + (Math.max(0, Math.floor((reply.startedAt - slot) / STATUS_POLL_MS)) + 1) * STATUS_POLL_MS;
        group.timeoutMs = Math.min(SETUP_DEADLINE_MS, Math.max(POLL_DEADLINE_MS, Math.ceil(reply.elapsedMs * 1.5)));
        return reply;
    }
    _publish(bank, group, uds, now) {
        const period = group.lastAt && !group.failures ? now - group.lastAt : 0;
        const expiresAt = now + Math.max(MIN_FRESH_MS, Math.min(MAX_FRESH_MS, period * 1.5));
        group.lastAt = now;
        let offset = 3, redraw = false;
        for (const { id, d } of group.entries) {
            const value = rawValue(uds, offset, d);
            const wasFresh = timingFresh(bank.samples[id], now), priorPeak = bank.timingPeaks[id];
            offset += d.bytes;
            if (!Number.isFinite(value)) {
                delete bank.samples[id];
                if (wasFresh) redraw = true;
                this._reason(bank, id, 'unsupported', 'Invalid timing correction conversion');
                continue;
            }
            bank.samples[id] = { value, expiresAt };
            delete bank.reasons[id];
            if (Math.abs(value) <= 90) {
                bank.timingPeaks[id] = Math.max(bank.timingPeaks[id] || 0, Math.abs(value));
                if (this.onValidSample) this.onValidSample('timingCorrection' + (bank.target === 0x12 ? id : id + 4),
                    now, value, bank, d.pid);
            }
            if (priorPeak !== bank.timingPeaks[id] || wasFresh !== timingFresh(bank.samples[id], now)) redraw = true;
        }
        if (redraw) this.changed();
    }
    async _serve(session, bank, group) {
        try {
            while (this._active(session)) {
                const due = group.retryAt || group.nextAt;
                await this._wait(session.run, due - Date.now());
                if (!this._active(session)) break;
                if (Date.now() < due) continue;
                try {
                    const reply = await this._readGroup(session, bank, group, 'Poll ' + group.name, group.timeoutMs);
                    if (!this._active(session)) break;
                    this._publish(bank, group, reply.uds, reply.receivedAt);
                    group.failures = 0; group.retryAt = 0;
                    this._issue(bank, group.name, null);
                } catch (error) {
                    if (!this._active(session)) break;
                    const retry = retryable(error);
                    this._issue(bank, group.name, error, retry);
                    if (!retry) {
                        group.entries.forEach(({ id }) => {
                            delete bank.samples[id];
                            this._reason(bank, id, 'error', error.message);
                        });
                        if (error.kind === 'payload') this._quarantine(session, bank, group.did);
                        this.identities.delete(bank.target);
                        break;
                    }
                    group.retryAt = Date.now() + retryDelay(++group.failures, error);
                }
            }
        } finally {
            await this._clear(session, bank, group.did);
            this.changed();
        }
    }
    async _detectEngine(session) {
        const master = this.banks[0];
        let reads = engineIdReads, delay = 5000;
        while (this._active(session)) {
            const retry = [];
            for (const read of reads) {
                if (!this._active(session)) return null;
                try {
                    const { uds } = await this._request(session, master, read.name, read.sid, read.data,
                        { timeoutMs: POLL_DEADLINE_MS, engineIdentification: true });
                    if (!this._active(session)) return null;
                    this._issue(master, read.name, null);
                    const family = read.family(uds);
                    if (family) return family;
                } catch (error) {
                    if (!this._active(session)) return null;
                    const transient = retryable(error) || ['send', 'transport'].includes(error.kind);
                    this._issue(master, read.name, error, transient);
                    if (transient) retry.push(read);
                }
            }
            if (!retry.length) return null;
            // The DME can still be waking up. Only retry reads that failed transiently.
            reads = retry;
            await this._wait(session.run, delay);
            delay = Math.min(delay * 2, 60000);
        }
        return null;
    }
    async _run(run) {
        if (this.ctx.preview || !this.ctx.signals.hasNative()) throw new Error('Vehicle diagnostic transport unavailable');
        const unwatch = this.diagnostic.watchTiming((connection, status) => {
            run.connection = connection;
            if (!connection && run.active) {
                this.identities.clear();
                this._resetBanks();
                this.onEngineFamily(null);
                this.ctx.log.info('Car Status timing provider: ' + status);
            }
            this._wake(run);
            this.changed();
        });
        try {
            while (run.active) {
                if (!run.connection) { await this._wait(run, Infinity); continue; }
                const session = { run, connection: run.connection, owned: new Map() };
                this._resetBanks();
                session.engine = await this._detectEngine(session);
                if (!this._active(session)) continue;
                this.ctx.log.info('Car Status engine family: ' + (session.engine || 'unrecognized'));
                if (this.timingEngine !== session.engine) {
                    this.timingEngine = session.engine;
                    this.banks.forEach((bank) => { bank.timingPeaks = {}; bank.timingRom = null; });
                }
                this.onEngineFamily(session.engine);
                if (!/^[NS]63/.test(session.engine) || !Object.prototype.hasOwnProperty.call(catalog.engines, session.engine)) {
                    if (this._active(session)) await this._wait(run, Infinity);
                    continue;
                }
                const work = this.banks.map((bank) =>
                    this._ram(session, bank).catch((error) => this._issue(bank, 'ram', error, false)));
                try {
                    await Promise.all(work);
                } finally {
                    for (const { bank, did } of session.owned.values()) await this._clear(session, bank, did);
                }
                if (this._active(session)) await this._wait(run, Infinity);
            }
        } finally { unwatch(); }
    }
}
module.exports = { StatusTiming };
