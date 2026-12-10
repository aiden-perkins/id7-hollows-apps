'use strict';
const { COUNTER_SOURCE, FRESH_MS, SETTLE_MS, interpolate, rateAt } = require('./fuel_intervals');

const ledgers = new WeakMap();
const HOUR = 3600000;

function valid(span, now) {
    return span && typeof span.source === 'string' && span.source.length > 0 && Number.isInteger(span.epoch) &&
        Number.isFinite(span.startMs) && Number.isFinite(span.endMs) && span.startMs < span.endMs &&
        span.endMs <= now && span.endMs - span.startMs <= FRESH_MS &&
        Number.isFinite(span.startGph) && span.startGph >= 0 && Number.isFinite(span.endGph) && span.endGph >= 0;
}

function newLedger(stats, segmentStartMs, version) {
    const state = { parts: [], primary: [], counter: [], window: [], segmentStartMs, version };
    ledgers.set(stats, state);
    return state;
}

function addEvidence(state, row) {
    if (!Array.isArray(row.fuelIntervals)) return;
    for (const span of row.fuelIntervals) {
        if (!valid(span, row.recordedMs) || span.endMs <= state.segmentStartMs) continue;
        // v5 dropped the entire measurement if it began before the first recorder tick.
        // applyPart clips both rates and speed to the actual overlap with this segment.
        if (state.version === 5 && span.startMs < state.segmentStartMs) continue;
        const list = span.source === COUNTER_SOURCE ? state.counter : state.primary;
        const last = list[list.length - 1];
        if (!last || span.startMs >= last.endMs) list.push(span);
    }
}

function fullyCovered(spans, part) {
    let through = part.startMs;
    for (const span of spans) {
        if (span.startMs > through) return false;
        through = Math.max(through, span.endMs);
        if (through >= part.endMs) return true;
    }
    return false;
}

// Split a vehicle interval at actual measurement boundaries. A calibrated
// counter contributes only over time without diagnostic coverage.
function applyPart(stats, state, part, rolling) {
    const overlaps = (s) => s.startMs < part.endMs && s.endMs > part.startMs;
    const primary = state.primary.filter(overlaps);
    const counter = fullyCovered(primary, part) ? [] : state.counter.filter(overlaps);
    const edges = new Set([part.startMs, part.endMs]);
    const targets = [stats, stats.gears[part.gear], stats.bands[part.band]];
    const speedAt = (t) => interpolate(part.speedA, part.speedB, (t - part.startMs) / (part.endMs - part.startMs));
    for (const s of primary.concat(counter)) {
        edges.add(Math.max(part.startMs, s.startMs)); edges.add(Math.min(part.endMs, s.endMs));
    }
    const times = Array.from(edges).sort((a, b) => a - b);
    for (let i = 1; i < times.length; i++) {
        const startMs = times[i - 1], endMs = times[i], dt = endMs - startMs;
        const covers = (s) => s.startMs <= startMs && endMs <= s.endMs;
        const span = primary.find(covers) || counter.find(covers);
        if (!span) { if (rolling) rolling.length = 0; continue; }
        const gphA = rateAt(span, startMs), gphB = rateAt(span, endMs);
        const gallons = (gphA + gphB) * 0.5 * dt / HOUR;
        if (!stats.fuelBySource[span.source]) {
            const entry = { gallons: 0, durationMs: 0 };
            if (state.version >= 6) Object.assign(entry, { matchedMiles: 0, matchedGallons: 0, matchedMs: 0 });
            stats.fuelBySource[span.source] = entry;
        }
        const source = stats.fuelBySource[span.source];
        source.gallons += gallons; source.durationMs += dt;
        for (const b of targets) { b.fuelGallons += gallons; b.fuelMs += dt; }
        if (part.speedA === null) { if (rolling) rolling.length = 0; continue; }
        const mphA = speedAt(startMs), mphB = speedAt(endMs);
        const miles = (mphA + mphB) * 0.5 * dt / HOUR;
        for (const b of targets) { b.matchedMiles += miles; b.matchedGallons += gallons; b.matchedMs += dt; }
        if (state.version >= 6) { source.matchedMiles += miles; source.matchedGallons += gallons; source.matchedMs += dt; }
        if (Math.max(mphA, mphB) > part.movingMph) stats.matchedMovement = true;
        if (rolling) {
            const last = rolling[rolling.length - 1];
            if (last && (last.endMs !== startMs || last.source !== span.source || last.epoch !== span.epoch))
                rolling.length = 0;
            rolling.push({ startMs, endMs, mphA, mphB, gphA, gphB, miles, gallons, source: span.source, epoch: span.epoch });
        }
    }
}

function windowPoint(window, part, windowMs) {
    const endMs = part.endMs, cutoff = endMs - windowMs;
    while (window.length && window[0].endMs <= cutoff) window.shift();
    const first = window[0], coveredMs = first ? Math.min(windowMs, endMs - first.startMs) : 0;
    let mpg = null;
    if (coveredMs >= windowMs) {
        let miles = 0, gallons = 0;
        for (const span of window) {
            if (span.startMs >= cutoff) { miles += span.miles; gallons += span.gallons; continue; }
            // Integrate just the portion of the first span inside the minute.
            const fraction = (cutoff - span.startMs) / (span.endMs - span.startMs);
            const hours = (span.endMs - cutoff) / HOUR;
            miles += (interpolate(span.mphA, span.mphB, fraction) + span.mphB) * 0.5 * hours;
            gallons += (interpolate(span.gphA, span.gphB, fraction) + span.gphB) * 0.5 * hours;
        }
        if (gallons > 0) mpg = miles / gallons;
    }
    return { recordedMs: endMs, elapsedMs: part.elapsedMs, distance: part.distance, windowMs: coveredMs, mpg };
}

function settle(stats, state, through, windowMs) {
    const points = [];
    while (state.parts.length) {
        const p = state.parts[0];
        // A whole primary interval is final immediately. Otherwise allow both
        // banks and clean counter windows to arrive before choosing the source.
        if (p.endMs > through && !fullyCovered(state.primary, p)) break;
        state.parts.shift();
        applyPart(stats, state, p, state.window);
        points.push(windowPoint(state.window, p, windowMs));
        while (state.primary.length && state.primary[0].endMs <= p.endMs) state.primary.shift();
        while (state.counter.length && state.counter[0].endMs <= p.endMs) state.counter.shift();
    }
    return points;
}

function accountFuel(stats, previous, row, policy, part) {
    const windowMs = policy.rollingMpgSeconds * 1000;
    const state = ledgers.get(stats);
    if (!part) {
        // Evidence delivered at a boundary may still close a span before the
        // break. Never assign the gap itself to speed, fuel or a gear.
        if (state && previous && previous.segment === row.segment && !row.gapBefore) addEvidence(state, row);
        const points = state ? settle(stats, state, Infinity, windowMs) : [];
        newLedger(stats, row.recordedMs, policy.calculationVersion);
        points.push({ recordedMs: row.recordedMs, elapsedMs: row.elapsedMs, distance: null, windowMs: 0, mpg: null });
        return points;
    }
    const current = state || newLedger(stats, part.startMs, policy.calculationVersion);
    addEvidence(current, row);
    current.parts.push(part);
    return settle(stats, current, row.recordedMs - policy.fuelSettleMs, windowMs);
}

function finishFuel(stats, policy) {
    const state = ledgers.get(stats);
    if (!state) return [];
    const points = settle(stats, state, Infinity, policy.rollingMpgSeconds * 1000);
    ledgers.delete(stats);
    return points;
}

// A checkpoint can become the final trip summary on power loss. Include all
// evidence already received without committing the live recorder's open tail.
function fuelSnapshot(stats) {
    const state = ledgers.get(stats);
    if (!state || !state.parts.length) return stats;
    const copy = (entries) => {
        const result = Object.create(null);
        for (const k of Object.keys(entries)) result[k] = Object.assign({}, entries[k]);
        return result;
    };
    const snapshot = Object.assign({}, stats, { gears: copy(stats.gears), bands: stats.bands.map((b) => Object.assign({}, b)),
        fuelBySource: copy(stats.fuelBySource) });
    for (const p of state.parts) applyPart(snapshot, state, p, null);
    return snapshot;
}

module.exports = { accountFuel, finishFuel, fuelSnapshot, SETTLE_MS };
