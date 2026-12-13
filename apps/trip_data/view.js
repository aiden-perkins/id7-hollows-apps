'use strict';
const { accept, create, rpmPeak, verticalSpeed, SAMPLE_MS } = require('./calculations');
const { finishFuel } = require('./fuel_accounting');
const { STALE_FINISH, chunkSequence, unpack } = require('./storage');
const finite = (v) => Number.isFinite(v);
const MIN_COVERAGE = 0.95;
function number(v, unit) { return finite(v) ? v.toFixed(3) + (unit ? ' ' + unit : '') : 'Unavailable'; }
function date(at) {
    if (!finite(at) || !finite(new Date(at).getTime())) return 'Unknown';
    const d = new Date(at), h = d.getHours(), pad = (v) => String(v).padStart(2, '0');
    return (h % 12 || 12) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + (h >= 12 ? ' PM ' : ' AM ') +
        (d.getMonth() + 1) + '-' + d.getDate() + '-' + d.getFullYear();
}
function tripTitle(trip) {
    return /^Trip \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(trip.name) ? date(trip.startedAt) : trip.name;
}
function tripStatus(trip, pending) {
    if (pending) return 'Save pending';
    if (trip.finishReason === STALE_FINISH || trip.finishReason === 'Closed after interruption') return 'Ended at last saved sample';
    if (trip.samplesOmitted && trip.sequence === 0) return 'Trip totals only';
    if (trip.samplesOmitted || trip.missingWallMs || trip.gaps && trip.gaps.length) return 'Some samples missing';
    return '';
}
function coverage(ms, duration) { return duration > 0 ? number(ms / duration * 100, '%') : 'No observed interval yet'; }
function mpg(miles, gallons, covered) {
    return !covered ? 'Unavailable' : gallons > 0 ? number(miles / gallons, 'US MPG') : miles > 0 ? 'Coasting / zero matched fuel' : 'Undefined (zero matched distance and fuel)';
}
function coverageDuration(trip) {
    if (!trip || !trip.stats) return 0;
    const missing = finite(trip.missingWallMs) ? Math.max(0, trip.missingWallMs) : 0;
    return trip.stats.durationMs + missing;
}
function tripMpgCovered(trip) {
    const duration = coverageDuration(trip);
    if (!(duration > 0)) return false;
    const a = trip.stats;
    return finite(a.matchedMs) && a.matchedMs >= duration * MIN_COVERAGE &&
        finite(a.distanceMiles) && finite(a.matchedMiles) && a.matchedMiles >= a.distanceMiles * MIN_COVERAGE;
}
function distanceCoverage(summary) {
    if (!summary || !summary.stats || !summary.policy) return 0;
    const ms = summary.policy.calculationVersion === 1 ? summary.stats.speedMs : summary.stats.distanceMs;
    return finite(ms) && ms > 0 ? ms : 0;
}
function movingDistanceCoverage(summary) {
    if (!summary || !summary.stats || !summary.policy) return 0;
    const ms = summary.policy.calculationVersion === 1 ? summary.stats.movingMs : summary.stats.movingDistanceMs;
    return finite(ms) && ms > 0 ? ms : 0;
}
function distanceSource(summary) {
    const version = summary && summary.policy && summary.policy.calculationVersion;
    return version === 1 ? 'Legacy vehicle-speed integration' : version >= 3 ? 'Vehicle-speed integration' :
        'GPS / WGS84 degrees assumed / unverified on-car';
}
function records(history) {
    const trips = (history || []).filter((s) => s && !s.demo && s.status === 'finished' && s.finishReason !== STALE_FINISH && s.stats && s.policy &&
        [1, 2, 3, 4, 5, 6].includes(s.policy.calculationVersion) && finite(s.stats.durationMs) && s.stats.durationMs > 0)
        .slice().sort((a, b) => a.startedAt - b.startedAt || String(a.id).localeCompare(String(b.id)));
    const complete = (s) => !s.missingWallMs && !s.samplesOmitted && !(s.gaps && s.gaps.length) && !s.interruptionReason &&
        !/interrupt|recover/i.test(s.finishReason || '');
    const definitions = [
        { id: 'topSpeed', label: 'Top vehicle speed', unit: 'mph', high: true,
            value: (s) => s.stats.topSpeed, covered: (s) => s.stats.speedMs,
            detail: () => 'Vehicle speed / raw 64 km/h units converted to mph' },
        { id: 'highestElevation', label: 'Highest elevation', unit: 'ft', high: true,
            value: (s) => s.stats.altitude && s.stats.altitude.max, covered: (s) => s.stats.altitude && s.stats.altitude.coverageMs,
            detail: () => 'GPS height / reference, accuracy and response unverified' },
        { id: 'lowestElevation', label: 'Lowest elevation', unit: 'ft', high: false,
            value: (s) => s.stats.altitude && s.stats.altitude.min, covered: (s) => s.stats.altitude && s.stats.altitude.coverageMs,
            detail: () => 'GPS height / reference, accuracy and response unverified' },
        { id: 'longestDistance', label: 'Longest observed distance', unit: 'mi', high: true, full: true,
            value: (s) => s.stats.distanceMiles, covered: distanceCoverage, detail: distanceSource },
        { id: 'shortestDistance', label: 'Shortest observed distance', unit: 'mi', high: false, full: true,
            value: (s) => s.stats.distanceMiles, covered: distanceCoverage, detail: distanceSource },
        { id: 'bestMpg', label: 'Best trip-average MPG', unit: 'US MPG', high: true, full: true, fuel: true,
            value: (s) => finite(s.stats.matchedGallons) && s.stats.matchedGallons > 0 && finite(s.stats.matchedMiles) ?
                s.stats.matchedMiles / s.stats.matchedGallons : null,
            covered: (s) => s.stats.matchedMs, detail: (s) => 'Matched validated consumption / ' + distanceSource(s) },
        { id: 'worstMpg', label: 'Worst trip-average MPG', unit: 'US MPG', high: false, full: true, fuel: true,
            value: (s) => finite(s.stats.matchedGallons) && s.stats.matchedGallons > 0 && finite(s.stats.matchedMiles) ?
                s.stats.matchedMiles / s.stats.matchedGallons : null,
            covered: (s) => s.stats.matchedMs, detail: (s) => 'Matched validated consumption / ' + distanceSource(s) },
    ];
    return definitions.map((d) => {
        let winner = null;
        trips.forEach((s) => {
            if (d.full && !complete(s) || d.fuel && (!s.policy.capabilities || s.policy.capabilities.fuel !== true || !tripMpgCovered(s))) return;
            if (d.fuel && (!(s.stats.matchedMiles > 0) ||
                !(s.policy.calculationVersion >= 5 ? s.stats.matchedMovement : s.stats.movingMiles > 0))) return;
            const value = d.value(s), covered = d.covered(s), durationMs = coverageDuration(s);
            if (!finite(value) || d.unit !== 'ft' && value < 0 || !finite(covered) || covered < durationMs * MIN_COVERAGE) return;
            if (!winner || (d.high ? value > winner.value : value < winner.value)) {
                winner = { id: d.id, label: d.label, value, unit: d.unit, trip: s, coverageMs: covered, durationMs, detail: d.detail(s) };
            }
        });
        return winner || { id: d.id, label: d.label, value: null, unit: d.unit, trip: null, coverageMs: 0, durationMs: 0,
            detail: d.fuel ? 'Requires movement and matched fuel and speed for 95% of trip time and distance' :
                'Requires a finished real trip with at least 95% relevant coverage' };
    });
}
function gearNames(stats) {
    const gears = stats && stats.gears || {};
    const names = ['1', '2', '3', '4', '5', '6', '7', '8'];
    const active = (key) => gears[key] && (gears[key].durationMs > 0 || gears[key].fuelMs > 0 || gears[key].shifts > 0);
    names.push(...['9', '10'].filter(active), 'R');
    return names.concat(Object.keys(gears).filter((key) => !names.includes(key) && active(key)));
}
function project(row) {
    return { elapsedMs: row.elapsedMs, recordedMs: row.recordedMs, wallAt: row.wallAt, segment: row.segment,
        distance: finite(row.distanceMiles) ? row.distanceMiles : null,
        speed: row.values.speed.state === 'live' && finite(row.values.speed.value) ? row.values.speed.value : null,
        altitude: row.values.gps.state === 'live' && finite(row.values.gps.altitudeFt) ? row.values.gps.altitudeFt : null,
        mpg: finite(row.mpg) ? row.mpg : null, runs: {} };
}

const GRAPH_METRICS = ['speed', 'altitude', 'mpg'];
const MAX_BUCKETS = 256;
// Each time bucket contributes its endpoints and at most two extrema per metric.
const MAX_POINTS = MAX_BUCKETS * (2 + 2 * GRAPH_METRICS.length);

function bucketPoints(bucket) {
    const kept = new Set([bucket.first, bucket.last]);
    for (const key of GRAPH_METRICS) {
        if (bucket.min[key]) {
            kept.add(bucket.min[key]);
            kept.add(bucket.max[key]);
        }
    }
    return Array.from(kept).sort((a, b) => a.elapsedMs - b.elapsedMs);
}

class GraphSeries {
    constructor() {
        this.completed = [];
        this.bucketMs = 0;
        this.bucket = null;
        this.cached = null;
    }
    points() {
        if (!this.bucket) return this.completed;
        if (!this.cached) this.cached = this.completed.concat(bucketPoints(this.bucket));
        return this.cached;
    }
    add(point) {
        if (!this.bucketMs && this.completed.length < MAX_POINTS) {
            this.completed.push(point);
            return;
        }
        // Anchor buckets at trip start. Doubling merges whole adjacent buckets,
        // so their endpoints and extrema suffice to rebuild at the new scale.
        let width = this.bucketMs || SAMPLE_MS;
        while (point.elapsedMs >= width * MAX_BUCKETS) width *= 2;
        if (width !== this.bucketMs) {
            const previous = this.points();
            this.bucketMs = width;
            this.completed = [];
            this.bucket = null;
            for (const p of previous) this.collect(p);
        }
        this.collect(point);
    }
    collect(point) {
        const index = Math.floor(point.elapsedMs / this.bucketMs);
        if (!this.bucket || this.bucket.index !== index) {
            if (this.bucket) this.completed.push(...bucketPoints(this.bucket));
            this.bucket = { index, first: point, min: {}, max: {} };
        }
        const bucket = this.bucket;
        bucket.last = point;
        for (const key of GRAPH_METRICS) {
            if (point[key] === null) continue;
            if (!bucket.min[key] || point[key] < bucket.min[key][key]) bucket.min[key] = point;
            if (!bucket.max[key] || point[key] >= bucket.max[key][key]) bucket.max[key] = point;
        }
        this.cached = null;
    }
}

class Projection {
    constructor(policy) {
        this.policy = policy;
        this.byTime = new GraphSeries();
        this.byDistance = new GraphSeries();
        this.byFuel = policy && policy.calculationVersion >= 5 ? new GraphSeries() : null;
        this.fuelWindowMs = 0; this.lastFuel = null; this.legacyFuelInputs = null;
        this.lastPoint = null; this.lastDistance = null;
        this.rpmMax = null; this.heightFixes = []; this.verticalFpm = null;
    }
    get points() { return this.byTime.points(); }
    get distancePoints() { return this.byDistance.points(); }
    get fuelPoints() { return this.byFuel && this.byFuel.points(); }
    addFuel(points) {
        if (!this.byFuel || !points) return;
        for (const p of points) {
            const last = this.lastFuel;
            if (last && p.elapsedMs <= last.elapsedMs) continue;
            const point = Object.assign({ speed: null, altitude: null, runs: {} }, p);
            point.runs.mpg = last && last.mpg !== null && p.mpg !== null ? last.runs.mpg : p.elapsedMs;
            point.runs.distance = last && last.distance !== null && p.distance !== null ? last.runs.distance : p.elapsedMs;
            this.fuelWindowMs = p.windowMs;
            this.byFuel.add(point); this.lastFuel = point;
        }
    }
    add(row, gapBefore = row.gapBefore, fuelPoints) {
        const previous = this.lastPoint;
        if (!finite(row.elapsedMs) || row.elapsedMs < 0 || previous && row.elapsedMs <= previous.elapsedMs) return;
        const point = project(row);
        const peak = rpmPeak(row.values.rpm);
        if (peak !== null) this.rpmMax = this.rpmMax === null ? peak : Math.max(this.rpmMax, peak);
        const elapsed = previous && row.recordedMs - previous.recordedMs;
        const continuous = previous && !gapBefore && previous.segment === row.segment && elapsed > 0 && elapsed <= 5000;
        if (this.byFuel) {
            point.mpg = null; // Its confirmed measurement time can precede this recorder tick.
            this.addFuel(fuelPoints);
        } else if (this.policy && this.policy.calculationVersion === 4) {
            // Recorded v4 points include short averages. Recover their window
            // duration from the original endpoint validity, including zero flow.
            const { fuel, speed } = row.values, old = this.legacyFuelInputs;
            const valid = (s) => s.state === 'live' && finite(s.value);
            const paired = continuous && old && valid(speed) && valid(old.speed) && speed.epoch === old.speed.epoch &&
                valid(fuel) && valid(old.fuel) && fuel.value >= 0 && old.fuel.value >= 0 && fuel.epoch != null &&
                fuel.epoch === old.fuel.epoch && fuel.source && fuel.source === old.fuel.source;
            const target = this.policy.rollingMpgSeconds * 1000;
            this.fuelWindowMs = paired ? Math.min(target, row.recordedMs - this.legacyWindowStart) : 0;
            if (!paired) this.legacyWindowStart = row.recordedMs;
            if (this.fuelWindowMs < target) point.mpg = null;
            this.legacyFuelInputs = { fuel, speed };
        }
        this.verticalFpm = verticalSpeed(this.heightFixes, row, continuous);
        // Retained points from different runs must never be joined, even when
        // compaction drops the intervening missing sample.
        for (const key of GRAPH_METRICS) {
            point.runs[key] = continuous && previous[key] !== null && point[key] !== null ?
                previous.runs[key] : point.elapsedMs;
        }
        if (point.distance !== null) {
            const spans = row.distanceIntervals && row.distanceIntervals.length ? row.distanceIntervals : null;
            const joined = continuous && this.lastDistance && this.lastDistance.segment === row.segment &&
                (spans ? this.lastDistance.endMs === spans[0].startMs &&
                    spans.every((span, i) => !i || spans[i - 1].endMs === span.startMs) : previous.distance !== null);
            point.runs.distance = joined ? this.lastDistance.run : point.elapsedMs;
            this.lastDistance = { segment: row.segment, endMs: spans ? spans[spans.length - 1].endMs : null, run: point.runs.distance };
            this.byDistance.add(point);
        }
        this.byTime.add(point);
        this.lastPoint = point;
    }
}
async function load(storage, trip, pending, cancelled) {
    const projection = new Projection(trip.policy);
    let last = null, restored = null, skipped = 0;
    const names = pending.onDisk ? storage.chunkNames(trip.id) : [];
    const hasLaterChunk = names.length && chunkSequence(names[names.length - 1]) > (trip.sequence || 0);
    const incomplete = trip.finishReason === STALE_FINISH && hasLaterChunk;
    const intervalFuel = trip.policy.calculationVersion >= 5;
    const recoverStats = incomplete && !trip.samplesOmitted && [2, 3, 4, 5, 6].includes(trip.policy.calculationVersion);
    let stats = intervalFuel || recoverStats ? create(trip.policy) : null;
    let calculationFailed = false;
    const add = (row) => {
        let points;
        if (stats) {
            try { points = accept(stats, last, row, trip.policy).fuelPoints; }
            catch (error) {
                stats = intervalFuel ? create(trip.policy) : null;
                calculationFailed = true;
                projection.add(row, true);
                if (intervalFuel) projection.addFuel([{ recordedMs: row.recordedMs, elapsedMs: row.elapsedMs, distance: null, windowMs: 0, mpg: null }]);
                last = null;
                return;
            }
        }
        projection.add(row, row.gapBefore || !last, points);
        last = row;
    };
    if (pending.onDisk) skipped = await storage.samples(trip.id, add, names, cancelled);
    for (const batch of pending.staged || []) {
        if (cancelled()) break;
        (await unpack(batch)).forEach(add);
    }
    if (!cancelled()) {
        pending.rows.forEach(add);
        if (intervalFuel && stats) projection.addFuel(finishFuel(stats, trip.policy));
        if (incomplete && last && last.recordedMs >= trip.stats.durationMs) {
            restored = { endedAt: last.wallAt, lastWallAt: last.wallAt, timelineMs: last.elapsedMs };
            if (stats && !skipped && !calculationFailed && !trip.samplesOmitted) restored.stats = stats;
        }
    }
    return { projection, restored, skipped: skipped + (calculationFailed ? 1 : 0) };
}
const unit = (metric) => metric === 'speed' ? 'mph' : metric === 'altitude' ? 'ft' : 'US MPG';
function windowPoints(projection, config) {
    if (!projection) return [];
    const byDistance = config.axis === 'distance';
    const fuel = config.metric === 'mpg' && projection.fuelPoints;
    let points;
    if (fuel) points = byDistance ? fuel.filter((p) => finite(p.distance)) : fuel;
    else points = byDistance ? projection.distancePoints : projection.points;
    if (!config.zoomSeconds) return points.slice();
    const timeline = byDistance ? projection.points : points;
    const end = timeline.length ? timeline[timeline.length - 1].elapsedMs : 0;
    const start = Math.max(0, end - config.zoomSeconds * 1000);
    return points.filter((p) => p.elapsedMs >= start);
}

function selectedPoint(projection, config) {
    const points = windowPoints(projection, config);
    if (!points.length) return null;
    if (config.cursorAt === null || config.cursorAt === undefined) return points[points.length - 1];
    return points.reduce((best, point) => Math.abs(point.elapsedMs - config.cursorAt) < Math.abs(best.elapsedMs - config.cursorAt) ? point : best, points[0]);
}
function moveCursor(projection, config, steps) {
    const points = windowPoints(projection, config), point = selectedPoint(projection, config);
    if (!point) return;
    const index = points.indexOf(point);
    config.cursorAt = points[Math.max(0, Math.min(points.length - 1, index + steps))].elapsedMs;
}
function duration(ms) {
    if (!finite(ms)) return '--:--:--';
    const seconds = Math.floor(ms / 1000), h = Math.floor(seconds / 3600);
    return String(h).padStart(2, '0') + ':' + String(Math.floor(seconds / 60) % 60).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
}
module.exports = { number, date, tripTitle, tripStatus, coverage, coverageDuration, mpg, tripMpgCovered, duration, distanceCoverage, movingDistanceCoverage, distanceSource, records,
    Projection, load, unit, windowPoints, selectedPoint, moveCursor, gearNames };
