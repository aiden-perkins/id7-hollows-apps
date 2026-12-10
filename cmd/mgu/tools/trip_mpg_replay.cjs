'use strict';

// Host-side integration directly from an export. Keep this independent of the
// recorder's settling queue, original summary and already-calculated MPG.
const { COUNTER_SOURCE, FRESH_MS } = require('../../../apps/trip_data/fuel_intervals');
const HOUR = 3600000, LITRES_PER_GALLON = 3.785411784;
const BANKS = 'DME0x12+0x13/5656';
const OBD = 'DME0x12/OBD01/5E', F45E = 'DME0x12/F45E';
// DME8FF_R 5656, unsigned 16-bit bank-local volume in ml/s. The upstream
// Redline 150 L/h plausibility limit is reported only as an observation.
const BANK_LPH = 0.00119209 * 3.6;
const live = s => s && s.state === 'live' && Number.isFinite(s.value);
const totals = () => ({ distanceMiles: 0, distanceMs: 0, fuelGallons: 0, fuelMs: 0,
    matchedMiles: 0, matchedGallons: 0, matchedMs: 0, movingZeroFuelMiles: 0 });
const ramp = (start, end, x, y) => ({ start, end, x, y });
const valueAt = (s, t) => s.x + (s.y - s.x) * ((t - s.start) / (s.end - s.start));
const integral = (s, a, b) => (valueAt(s, a) + valueAt(s, b)) * 0.5 * (b - a) / HOUR;
const rate = (source, raw) => raw * (source === BANKS ? BANK_LPH : 0.05) / LITRES_PER_GALLON;
const fraction = (n, d) => d > 0 ? n / d : null;

function condition(previous, row, speed, threshold) {
    if (!speed) return 'unknownSpeed';
    if (Math.max(speed.x, speed.y) <= threshold) {
        const running = v => v.engine && v.engine.state === 'live' && v.engine.value === 'running';
        return running(previous.values) && running(row.values) ? 'idle' : 'stationary';
    }
    const change = (speed.y - speed.x) * 1000 / (speed.end - speed.start);
    if (change > 1) return 'accelerating';
    if (change < -1) return 'decelerating';
    return 'cruise';
}

function account(out, speed, fuel, a, b) {
    const dt = b - a;
    const miles = speed ? integral(speed, a, b) : 0;
    const gallons = fuel ? integral(fuel, a, b) : 0;
    if (speed) { out.distanceMiles += miles; out.distanceMs += dt; }
    if (fuel) { out.fuelGallons += gallons; out.fuelMs += dt; }
    if (speed && fuel) {
        out.matchedMiles += miles; out.matchedGallons += gallons; out.matchedMs += dt;
        if (fuel.x === 0 && fuel.y === 0) out.movingZeroFuelMiles += miles;
    }
}

// Each list is scanned once, in time order. All its edges are in the sweep,
// so a span covering the midpoint covers the entire integration slice.
function cursor(spans) {
    spans.sort((a, b) => a.start - b.start);
    let i = 0;
    return t => {
        while (i < spans.length && spans[i].end <= t) i++;
        return i < spans.length && spans[i].start <= t ? spans[i] : null;
    };
}

function snapshotReading(row) {
    const f = row.values.fuel;
    if (!live(f) || ![BANKS, OBD, F45E].includes(f.source) || !Number.isFinite(f.ageMs) ||
        !Number.isFinite(f.receivedMono)) return null;
    const diagnostic = f.raw && f.raw.diagnostic;
    if (!diagnostic) return null;
    const packets = f.source === BANKS ? diagnostic.banks : [diagnostic];
    const prefix = f.source === BANKS ? [0x62, 0x56, 0x56] : f.source === OBD ? [0x41, 0x5e] : [0x62, 0xf4, 0x5e];
    if (!Array.isArray(packets) || packets.length !== (f.source === BANKS ? 2 : 1)) return null;
    const points = [];
    for (const p of packets) {
        const bytes = p && p.uds;
        if (!Array.isArray(bytes) || bytes.length !== prefix.length + 2 || !prefix.every((n, i) => bytes[i] === n) ||
            !bytes.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) return null;
        const raw = bytes[prefix.length] * 256 + bytes[prefix.length + 1];
        const pairAt = row.recordedMs - f.ageMs;
        const atMs = Number.isFinite(p.receivedMono) ? pairAt + (p.receivedMono - f.receivedMono) :
            points.length === 0 ? pairAt : null; // Older v4 saves only timestamped the first bank.
        points.push({ ecu: p.ecu, raw, atMs });
    }
    return { source: f.source, epoch: f.epoch, identity: f.identity, points };
}

function validReading(r, allowUntimedSecondBank = false) {
    if (!r || ![BANKS, OBD, F45E].includes(r.source) || !Number.isInteger(r.epoch) ||
        !Array.isArray(r.points) || r.points.length !== (r.source === BANKS ? 2 : 1)) return false;
    return r.points.every((p, i) => p && p.ecu === 0x12 + i &&
        (Number.isFinite(p.atMs) || allowUntimedSecondBank && i === 1 && p.atMs === null) &&
        Number.isInteger(p.raw) && p.raw >= 0 && p.raw < 0xffff);
}

function block() { return { parts: [], primary: [], counter: [], raw: [[], []], lastReading: null }; }

class TripReplay {
    constructor(policy) {
        this.policy = policy; this.version = policy.calculationVersion;
        this.block = block(); this.previous = null; this.previousRaw = null;
        this.total = totals(); this.byCondition = {}; this.bySource = Object.create(null);
        this.rows = 0; this.breaks = 0; this.invalidEvidence = 0; this.failures = Object.create(null);
        this.identities = new Set(); this.lastSnapshotKey = null;
        this.diagnostic = { pairedBankReadings: 0, pairsAbove150Lph: 0, maxBankLph: [null, null],
            highestPair: null, observedMs: 0, rawCoveredMs: 0, rawGallons: 0, recordedGallonsOnRawIntervals: 0,
            absoluteDifferenceGallons: 0, bank1Gallons: 0, bank2Gallons: 0, gallonsWeightedAtHighFlowEndpoints: 0 };
    }

    reading(r, row, count) {
        if (!validReading(r, this.version === 4)) { if (count) this.invalidEvidence++; return; }
        const d = this.diagnostic, prior = this.block.lastReading;
        if (count && r.identity) this.identities.add(r.identity);
        if (count && r.source === BANKS) {
            const lph = r.points.map(p => p.raw * BANK_LPH);
            d.pairedBankReadings++;
            if (lph.some(n => n > 150)) d.pairsAbove150Lph++;
            lph.forEach((n, i) => { d.maxBankLph[i] = Math.max(d.maxBankLph[i] || 0, n); });
            const sumLph = lph[0] + lph[1];
            if (!d.highestPair || sumLph > d.highestPair.sumLph) {
                d.highestPair = { sumLph, points: r.points, speedMphAtRecorderTick: row.values.speed.value,
                    rpmAtRecorderTick: row.values.rpm.value };
            }
        }
        // v4 recorded held rate snapshots. Its per-bank integral uses those same
        // endpoints below. Only v5+ can bracket the banks at individual receipts.
        if (this.version >= 5 && prior && prior.epoch === r.epoch && prior.source === r.source &&
            r.points.every((p, i) => p.atMs > prior.points[i].atMs && p.atMs - prior.points[i].atMs <= FRESH_MS)) {
            r.points.forEach((p, i) => {
                const prev = prior.points[i];
                this.block.raw[i].push(Object.assign(ramp(prev.atMs, p.atMs, rate(r.source, prev.raw), rate(r.source, p.raw)),
                    { source: r.source, epoch: r.epoch }));
            });
        }
        this.block.lastReading = r;
    }

    evidence(row) {
        const v5 = this.version === 5;
        if (!Array.isArray(row.fuelIntervals)) { this.invalidEvidence++; return; }
        for (const s of row.fuelIntervals) {
            if (!s || typeof s.source !== 'string' || !s.source || !Number.isInteger(s.epoch) ||
                ![s.startMs, s.endMs, s.startGph, s.endGph].every(Number.isFinite) ||
                s.startGph < 0 || s.endGph < 0 || s.startMs >= s.endMs || s.endMs > row.recordedMs ||
                s.endMs - s.startMs > FRESH_MS) { this.invalidEvidence++; continue; }
            if (s.endMs <= this.start || (v5 && s.startMs < this.start)) continue;
            const list = s.source === COUNTER_SOURCE ? this.block.counter : this.block.primary;
            const last = list[list.length - 1];
            if (last && s.startMs < last.end) { this.invalidEvidence++; continue; }
            list.push(Object.assign(ramp(s.startMs, s.endMs, s.startGph, s.endGph), { source: s.source, epoch: s.epoch }));
        }
    }

    add(row) {
        const prev = this.previous, same = prev && !row.gapBefore && row.segment === prev.segment;
        const dt = prev && row.recordedMs - prev.recordedMs;
        const continuous = same && dt > 0 && dt <= this.policy.maxIntervalMs;
        const legacy = this.version < 6 ? snapshotReading(row) : null;
        const f = row.values.fuel, key = legacy && f.source + '/' + f.receivedMono;
        const readings = this.version >= 6 ? row.fuelReadings || [] :
            legacy && (!continuous || this.lastSnapshotKey !== key) ? [legacy] : [];
        const count = this.version >= 6 || this.lastSnapshotKey !== key;
        this.rows++;
        for (const f of row.fuelFailures || []) {
            const key = [f.ecu, f.sid, (f.params || []).join(','), f.reason].join(' / ');
            this.failures[key] = (this.failures[key] || 0) + 1;
        }
        if (!continuous) {
            if (prev) {
                // A late tick can deliver raw observations that explain the last
                // interval before the gap as well as the first one after it.
                if (same && this.version >= 5) {
                    this.evidence(row);
                    for (const r of readings) this.reading(r, row, false);
                }
                this.finishBlock(); this.breaks++;
            }
            this.start = row.recordedMs;
        }
        for (const r of readings) this.reading(r, row, count);
        if (legacy) this.lastSnapshotKey = key;
        if (continuous) {
            const a = prev.values.speed, b = row.values.speed, t = row.recordedMs;
            const speed = live(a) && live(b) && a.epoch === b.epoch ? ramp(prev.recordedMs, t, a.value, b.value) : null;
            this.block.parts.push({ start: prev.recordedMs, end: t, speed, phase: condition(prev, row, speed, this.policy.movingMph) });
            if (this.version === 4) {
                const old = prev.values.fuel;
                if (live(old) && live(f) && old.value >= 0 && f.value >= 0 && f.source && f.source === old.source &&
                    f.epoch != null && f.epoch === old.epoch) {
                    const span = Object.assign(ramp(prev.recordedMs, t, old.value, f.value), { source: f.source });
                    this.block.primary.push(span);
                    if (validReading(legacy, true) && validReading(this.previousRaw, true)) {
                        legacy.points.forEach((p, i) => {
                            const first = this.previousRaw.points[i];
                            this.block.raw[i].push(Object.assign(ramp(span.start, span.end, rate(f.source, first.raw), rate(f.source, p.raw)),
                                { source: f.source }));
                        });
                    }
                }
            } else this.evidence(row);
        }
        this.previous = row; this.previousRaw = legacy;
    }

    finishBlock() {
        const b = this.block;
        const series = [b.parts, b.primary, b.counter, ...b.raw];
        const edges = new Set();
        for (const list of series) for (const s of list) { edges.add(s.start); edges.add(s.end); }
        const [vehicle, primary, counter, bank1, bank2] = series.map(cursor);
        const times = Array.from(edges).sort((a, b) => a - b);
        for (let i = 1; i < times.length; i++) {
            const a = times[i - 1], end = times[i], mid = a + (end - a) / 2;
            const part = vehicle(mid);
            if (!part) continue;
            const fuel = primary(mid) || counter(mid);
            const phase = this.byCondition[part.phase] || (this.byCondition[part.phase] = totals());
            account(this.total, part.speed, fuel, a, end);
            account(phase, part.speed, fuel, a, end);
            if (!fuel) continue;
            const out = this.bySource[fuel.source] || (this.bySource[fuel.source] = totals());
            account(out, part.speed, fuel, a, end);
            if (![BANKS, OBD, F45E].includes(fuel.source)) continue;
            const d = this.diagnostic;
            d.observedMs += end - a;
            const raw = fuel.source === BANKS ? [bank1(mid), bank2(mid)] : [bank1(mid)];
            if (raw.some(s => !s || s.source !== fuel.source || this.version >= 6 && s.epoch !== fuel.epoch)) continue;
            const gallons = raw.map(s => integral(s, a, end)), total = gallons.reduce((x, y) => x + y, 0);
            const recorded = integral(fuel, a, end);
            d.rawCoveredMs += end - a; d.rawGallons += total;
            d.recordedGallonsOnRawIntervals += recorded; d.absoluteDifferenceGallons += Math.abs(total - recorded);
            if (fuel.source === BANKS) {
                d.bank1Gallons += gallons[0]; d.bank2Gallons += gallons[1];
                for (const at of [a, end]) {
                    const rates = raw.map(s => valueAt(s, at));
                    if (Math.max(...rates) * LITRES_PER_GALLON > 150)
                        d.gallonsWeightedAtHighFlowEndpoints += (rates[0] + rates[1]) * 0.5 * (end - a) / HOUR;
                }
            }
        }
        this.block = block();
    }

    finish() {
        this.finishBlock();
        for (const entry of [this.total, ...Object.values(this.byCondition)]) {
            entry.milesWithoutFuel = Math.max(0, entry.distanceMiles - entry.matchedMiles);
            entry.speedMsWithoutFuel = Math.max(0, entry.distanceMs - entry.matchedMs);
        }
        return { rows: this.rows, recordingBreaks: this.breaks, invalidEvidence: this.invalidEvidence, diagnosticFailures: this.failures,
            totals: this.total, usMpg: fraction(this.total.matchedMiles, this.total.matchedGallons),
            byCondition: this.byCondition, bySource: this.bySource, engineIdentities: [...this.identities], diagnostic: this.diagnostic };
    }
}

module.exports = { TripReplay };
