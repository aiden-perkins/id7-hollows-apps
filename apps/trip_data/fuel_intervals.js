'use strict';

const FRESH_MS = 3000, REQUEST_MS = 1500;
const COUNTER_SOURCE = 'CDS2/injectionVolumeFuelEngine/calibrated';
// A bank interval can arrive after the next bank and its transport acknowledgement.
// This also covers the counter's one-second reacquisition window plus one fresh delta.
const SETTLE_MS = FRESH_MS + 2 * REQUEST_MS;

function interpolate(start, end, fraction) { return start + (end - start) * fraction; }
function rateAt(span, at) {
    return interpolate(span.startGph, span.endGph, (at - span.startMs) / (span.endMs - span.startMs));
}

// Only the recorder drains this queue. Reading the dashboard never consumes evidence.
class FuelMeasurements {
    constructor(origin) {
        this.origin = origin;
        this.ready = []; this.readings = []; this.failures = []; this.counterWarmup = [];
        this.counterEpoch = 0; this.diagnosticEpoch = 0;
        this.breakDiagnostic();
    }
    breakDiagnostic() {
        this.diagnosticEpoch++;
        this.previous = null; this.diagnosticSource = null;
        this.banks = [[], []];
    }
    breakCounter() { this.counterEpoch++; this.counterWarmup = []; }
    diagnostic(source, points, identity) {
        if (source !== this.diagnosticSource || this.previous && points.some((point, i) => {
            const dt = point.at - this.previous[i].at;
            return dt <= 0 || dt > FRESH_MS;
        })) this.breakDiagnostic();
        const previous = this.previous;
        this.previous = points; this.diagnosticSource = source;
        // A slow recorder tick may see several accepted replies. Retain each original
        // count and bank receipt time once so an export can independently decode it.
        this.readings.push({ source, epoch: this.diagnosticEpoch, identity,
            points: points.map((p) => ({ ecu: p.ecu, raw: p.raw, atMs: p.at - this.origin })) });
        if (!previous) return;
        const spans = points.map((point, i) => ({
            startMs: previous[i].at - this.origin, endMs: point.at - this.origin,
            startGph: previous[i].gph, endGph: point.gph, source, epoch: this.diagnosticEpoch,
        }));
        if (spans.length === 1) { this.ready.push(spans[0]); return; }

        // The two banks arrive at different times. Keep the unused tail of the
        // later bank for the next pair, and sum only where both are bracketed.
        const [left, right] = this.banks;
        left.push(spans[0]); right.push(spans[1]);
        while (left.length && right.length) {
            const a = left[0], b = right[0];
            const startMs = Math.max(a.startMs, b.startMs), endMs = Math.min(a.endMs, b.endMs);
            if (startMs < endMs) this.ready.push({ startMs, endMs, source, epoch: this.diagnosticEpoch,
                startGph: rateAt(a, startMs) + rateAt(b, startMs), endGph: rateAt(a, endMs) + rateAt(b, endMs) });
            if (a.endMs <= endMs) left.shift();
            if (b.endMs <= endMs) right.shift();
        }
    }
    counter(start, end, gph, ready) {
        const span = { startMs: start - this.origin, endMs: end - this.origin,
            startGph: gph, endGph: gph, source: COUNTER_SOURCE, epoch: this.counterEpoch };
        if (!ready) { this.counterWarmup.push(span); return; }
        for (const pending of this.counterWarmup) this.ready.push(pending);
        this.counterWarmup = [];
        this.ready.push(span);
    }
    drain(row) {
        row.fuelIntervals = this.ready;
        this.ready = [];
        if (this.readings.length) { row.fuelReadings = this.readings; this.readings = []; }
        if (this.failures.length) { row.fuelFailures = this.failures; this.failures = []; }
    }
}

module.exports = { FuelMeasurements, FRESH_MS, REQUEST_MS, SETTLE_MS, COUNTER_SOURCE, interpolate, rateAt };
