'use strict';
const { accountFuel, SETTLE_MS } = require('./fuel_accounting');

const SAMPLE_MS = 100, ALTITUDE_DEADBAND_FT = 10;
const HEIGHT_WINDOW_MS = 5000, MIN_HEIGHT_SPAN_MS = 3000;
const heightWindows = new WeakMap();

function bucket() { return { durationMs: 0, distanceMiles: 0, distanceMs: 0, fuelGallons: 0, fuelMs: 0, matchedMiles: 0, matchedGallons: 0, matchedMs: 0, shifts: 0 }; }
function create(policy) {
    const stats = { durationMs: 0, samples: 0, distanceMiles: 0, speedMs: 0, movingMs: 0, movingMiles: 0, topSpeed: null,
        fuelGallons: 0, fuelMs: 0, matchedMiles: 0, matchedGallons: 0, matchedMs: 0, coordinateMs: 0,
        rpm: { min: null, max: null, rpmMs: 0, coverageMs: 0 },
        altitude: { start: null, end: null, min: null, max: null, ascent: 0, descent: 0, coverageMs: 0, anchor: null, verticalFpm: null },
        gears: { unknown: bucket() }, bands: policy.speedBands.map(() => bucket()).concat([bucket(), bucket()]) };
    if (policy.calculationVersion >= 2) { stats.distanceMs = 0; stats.movingDistanceMs = 0; }
    if (policy.calculationVersion >= 4) {
        stats.odometer = { start: null, end: null, startSource: null, endSource: null, unit: 'mi' };
        stats.tank = { start: null, end: null, startSource: null, endSource: null, unit: 'US gal' };
        if (policy.calculationVersion === 4) stats.economyWindow = [];
        else { stats.fuelBySource = Object.create(null); stats.matchedMovement = false; }
    }
    return stats;
}
const live = (v) => v && v.state === 'live' && Number.isFinite(v.value);
const validRpm = (rpm) => Number.isFinite(rpm) && rpm >= 0 && rpm < 12000;
const liveRpm = (rpm) => live(rpm) && validRpm(rpm.value);
function paired(a, b) { return live(a) && live(b) && a.epoch === b.epoch; }
function extrema(stats, value) {
    stats.min = stats.min === null ? value : Math.min(stats.min, value);
    stats.max = stats.max === null ? value : Math.max(stats.max, value);
}
function rpmPeak(sample) {
    const current = liveRpm(sample) ? sample.value : null;
    return sample && validRpm(sample.peak) ? Math.max(current === null ? 0 : current, sample.peak) : current;
}
function trackRpm(stats, sample) {
    if (liveRpm(sample)) extrema(stats, sample.value);
    const peak = rpmPeak(sample);
    if (peak !== null && (stats.max === null || peak > stats.max)) stats.max = peak;
}
function verticalSpeed(fixes, row, continuous) {
    const gps = row.values.gps, at = gps.fixTimeMs, altitude = gps.altitudeFt;
    const valid = gps.state === 'live' && Number.isFinite(altitude) && Number.isFinite(at) &&
        row.wallAt - at <= HEIGHT_WINDOW_MS && at - row.wallAt <= 2000;
    const last = fixes[fixes.length - 1];
    if (!continuous || !valid || last && (last.epoch !== gps.epoch || last.heightEpoch !== gps.heightEpoch ||
        at < last.at || at - last.at > HEIGHT_WINDOW_MS)) fixes.length = 0;
    if (!valid) return null;
    if (!fixes.length || at > last.at) fixes.push({ at, altitude, epoch: gps.epoch, heightEpoch: gps.heightEpoch });
    while (at - fixes[0].at > HEIGHT_WINDOW_MS) fixes.shift();
    const span = at - fixes[0].at;
    return span >= MIN_HEIGHT_SPAN_MS ? (fixes[fixes.length - 1].altitude - fixes[0].altitude) * 60000 / span : null;
}
function updateVerticalSpeed(stats, row, continuous) {
    let window = heightWindows.get(stats);
    if (!window) { window = []; heightWindows.set(stats, window); }
    stats.altitude.verticalFpm = verticalSpeed(window, row, continuous);
}
function acceptLegacy(stats, previous, row, policy) {
    const values = row.values, old = previous && previous.values;
    stats.samples++; stats.durationMs = row.recordedMs;
    const altitude = values.gps.state === 'live' && Number.isFinite(values.gps.altitudeFt) ? values.gps.altitudeFt : null;
    if (altitude !== null) {
        const a = stats.altitude; if (a.start === null) a.start = altitude;
        a.end = altitude; extrema(a, altitude);
    }
    if (live(values.speed)) stats.topSpeed = stats.topSpeed === null ? values.speed.value : Math.max(stats.topSpeed, values.speed.value);
    trackRpm(stats.rpm, values.rpm);
    const dt = previous ? row.recordedMs - previous.recordedMs : row.recordedMs;
    const continuous = !!previous && !row.gapBefore && previous.segment === row.segment && dt > 0 && dt <= policy.maxIntervalMs;
    updateVerticalSpeed(stats, row, continuous);
    if (!continuous) {
        stats.altitude.anchor = altitude;
        if (dt > 0) { stats.gears.unknown.durationMs += dt; stats.bands[stats.bands.length - 1].durationMs += dt; }
        return { distance: null, fuel: null, dt, continuous: false };
    }
    let distance = null, fuel = null;
    const speedOK = paired(old.speed, values.speed);
    const gearOK = old.gear.state === 'live' && values.gear.state === 'live' && old.gear.epoch === values.gear.epoch;
    // Gear duration belongs to the previous observed state; shifts occur at the new sample.
    const gear = gearOK ? old.gear.value : 'unknown';
    if (!stats.gears[gear]) stats.gears[gear] = bucket();
    const target = stats.gears[gear]; target.durationMs += dt;
    if (gearOK && old.gear.value !== values.gear.value && /^[1-9]$/.test(old.gear.value) && /^[1-9]$/.test(values.gear.value)) {
        if (!stats.gears[values.gear.value]) stats.gears[values.gear.value] = bucket();
        stats.gears[values.gear.value].shifts++;
    }
    let band = stats.bands[stats.bands.length - 1];
    if (speedOK) {
        const mph = (old.speed.value + values.speed.value) / 2;
        distance = mph * dt / 3600000;
        stats.distanceMiles += distance; stats.speedMs += dt;
        const a = old.speed.value, b = values.speed.value, threshold = policy.movingMph;
        if (a > threshold && b > threshold) { stats.movingMs += dt; stats.movingMiles += distance; }
        else if (a > threshold || b > threshold) {
            const fraction = (threshold - a) / (b - a), movingDt = dt * (b > threshold ? 1 - fraction : fraction);
            stats.movingMs += movingDt;
            stats.movingMiles += (threshold + (b > threshold ? b : a)) / 2 * movingDt / 3600000;
        }
        const index = policy.speedBands.findIndex((limit) => mph < limit);
        band = stats.bands[index < 0 ? stats.bands.length - 2 : index];
        target.distanceMiles += distance; target.distanceMs += dt;
        band.distanceMiles += distance; band.distanceMs += dt;
    }
    band.durationMs += dt;
    if (paired(old.fuel, values.fuel) && values.fuel.value >= old.fuel.value) {
        fuel = values.fuel.value - old.fuel.value; stats.fuelGallons += fuel; stats.fuelMs += dt;
        target.fuelGallons += fuel; target.fuelMs += dt; band.fuelGallons += fuel; band.fuelMs += dt;
        if (distance !== null) {
            stats.matchedMiles += distance; stats.matchedGallons += fuel; stats.matchedMs += dt;
            [target, band].forEach((b) => { b.matchedMiles += distance; b.matchedGallons += fuel; b.matchedMs += dt; });
        }
    }
    if (liveRpm(old.rpm) && liveRpm(values.rpm) && old.rpm.epoch === values.rpm.epoch) {
        stats.rpm.rpmMs += (old.rpm.value + values.rpm.value) / 2 * dt; stats.rpm.coverageMs += dt;
    }
    const oldGPS = old.gps, gps = values.gps;
    if (oldGPS.state === 'live' && gps.state === 'live' && oldGPS.epoch === gps.epoch) {
        if (oldGPS.coordinates && gps.coordinates && oldGPS.coordinateEpoch === gps.coordinateEpoch) stats.coordinateMs += dt;
        if (Number.isFinite(oldGPS.altitudeFt) && altitude !== null && oldGPS.heightEpoch === gps.heightEpoch) {
            const a = stats.altitude; a.coverageMs += dt;
            if (a.anchor === null) a.anchor = oldGPS.altitudeFt;
            const delta = altitude - a.anchor;
            if (Math.abs(delta) >= policy.altitudeThresholdFt) {
                if (delta > 0) a.ascent += delta; else a.descent -= delta;
                a.anchor = altitude;
            }
        } else stats.altitude.anchor = altitude;
    } else stats.altitude.anchor = altitude;
    return { distance, fuel, dt, continuous: true };
}
const gpsStates = new WeakMap();
function movingTime(a, b, dt, threshold) {
    if (a > threshold && b > threshold) return dt;
    if (a <= threshold && b <= threshold) return 0;
    const fraction = (threshold - a) / (b - a);
    return dt * (b > threshold ? 1 - fraction : fraction);
}
function geodesic(a, b) {
    const radians = Math.PI / 180, lat = (b.latitude - a.latitude) * radians;
    const lon = ((b.longitude - a.longitude + 540) % 360 - 180) * radians;
    const h = Math.sin(lat / 2) ** 2 + Math.cos(a.latitude * radians) * Math.cos(b.latitude * radians) * Math.sin(lon / 2) ** 2;
    return 3958.7613 * 2 * Math.atan2(Math.sqrt(Math.max(0, Math.min(1, h))), Math.sqrt(Math.max(0, 1 - h)));
}
function gpsDistance(stats, previous, row, policy, part, continuous) {
    let state = gpsStates.get(stats);
    if (!state || !continuous) {
        state = { anchor: null, lastId: null, parts: [], segmentStart: row.recordedMs, utcOffset: row.recordedMs - row.wallAt };
        gpsStates.set(stats, state);
    }
    if (part) state.parts.push(part);
    state.parts = state.parts.filter((p) => p.endMs >= row.recordedMs - policy.gpsMaxGapMs * 2);
    const gps = row.values.gps, intervals = [];
    if (gps.positionState !== 'live') { state.anchor = null; return intervals; }
    if (state.anchor && state.anchor.coordinateEpoch !== gps.coordinateEpoch) state.anchor = null;
    for (const fix of gps.fixes || []) {
        if (!Number.isInteger(fix.id) || state.lastId !== null && fix.id <= state.lastId) continue;
        const at = fix.utcMs + state.utcOffset, receivedAt = row.recordedMs - fix.ageMs, point = fix.coordinates;
        if (Number.isFinite(at) && at > row.recordedMs) break;
        state.lastId = fix.id;
        if (!Number.isFinite(at) || !Number.isFinite(receivedAt) || !Number.isFinite(fix.utcMs) || at < state.segmentStart ||
            fix.ageMs < 0 || fix.ageMs > policy.gpsMaxGapMs || fix.coordinateEpoch !== gps.coordinateEpoch ||
            !point || !Number.isFinite(point.latitude) || Math.abs(point.latitude) > 90 ||
            !Number.isFinite(point.longitude) || Math.abs(point.longitude) > 180) continue;
        const next = Object.assign({}, fix, { at, receivedAt }), anchor = state.anchor;
        state.anchor = next;
        if (!anchor || anchor.coordinateEpoch !== fix.coordinateEpoch) continue;
        const dt = at - anchor.at, sourceDt = fix.utcMs - anchor.utcMs, receiptDt = receivedAt - anchor.receivedAt;
        if (dt <= 0 || dt > policy.gpsMaxGapMs || sourceDt <= 0 || sourceDt > policy.gpsMaxGapMs || receiptDt <= 0 || receiptDt > policy.gpsMaxGapMs) continue;
        const spans = [], miles = geodesic(anchor.coordinates, point);
        let covered = 0, moving = 0, maxSpeed = 0, speedOK = true;
        state.parts.forEach((p) => {
            const start = Math.max(anchor.at, p.startMs), end = Math.min(at, p.endMs);
            if (end <= start) return;
            const duration = end - start, span = { part: p, startMs: start, endMs: end, durationMs: duration, movingMs: 0 };
            covered += duration; speedOK = speedOK && p.speedOK;
            if (p.speedOK) {
                const a = p.speedA + (p.speedB - p.speedA) * (start - p.startMs) / (p.endMs - p.startMs);
                const b = p.speedA + (p.speedB - p.speedA) * (end - p.startMs) / (p.endMs - p.startMs);
                span.movingMs = movingTime(a, b, duration, policy.movingMph); moving += span.movingMs;
                maxSpeed = Math.max(maxSpeed, a, b);
            }
            spans.push(span);
        });
        if (!speedOK || Math.abs(covered - dt) > 0.001) continue;
        const maxMiles = Math.min(policy.gpsMaxMph, maxSpeed + policy.gpsSpeedToleranceMph) * sourceDt / 3600000 + policy.gpsJumpSlackMeters / 1609.344;
        if (!Number.isFinite(miles) || miles > maxMiles) { state.anchor = null; continue; }
        // Vehicle speed supplies motion evidence only, never distance. Stationary drift is zeroed.
        const distance = moving > 0 ? miles : 0;
        stats.distanceMiles += distance; stats.distanceMs += dt;
        stats.movingMiles += distance; stats.movingDistanceMs += moving;
        let allocated = 0;
        const movingSpans = spans.filter((s) => s.movingMs > 0), lastMoving = movingSpans[movingSpans.length - 1];
        spans.forEach((s) => {
            const amount = s.movingMs > 0 ? s === lastMoving ? distance - allocated : distance * s.movingMs / moving : 0;
            allocated += amount;
            const gear = stats.gears[s.part.gear], band = stats.bands[s.part.band];
            [gear, band].forEach((b) => { b.distanceMiles += amount; b.distanceMs += s.durationMs; });
        });
        intervals.push({ startMs: anchor.at, endMs: at, sourceStartMs: anchor.utcMs, sourceEndMs: fix.utcMs,
            distanceMiles: distance, distanceMs: dt, movingDistanceMs: moving });
    }
    return intervals;
}
function acceptContext(stats, values) {
    ['odometer', 'tank'].forEach((key) => {
        const sample = values[key], context = stats[key];
        if (!live(sample) || sample.value < 0) return;
        if (context.start === null) { context.start = sample.value; context.startSource = sample.source || null; }
        context.end = sample.value; context.endSource = sample.source || null;
    });
}
function acceptCurrent(stats, previous, row, policy) {
    const values = row.values, old = previous && previous.values;
    stats.samples++; stats.durationMs = row.recordedMs;
    if (policy.calculationVersion >= 4) acceptContext(stats, values);
    const altitude = values.gps.state === 'live' && Number.isFinite(values.gps.altitudeFt) ? values.gps.altitudeFt : null;
    if (altitude !== null) {
        const a = stats.altitude; if (a.start === null) a.start = altitude;
        a.end = altitude; extrema(a, altitude);
    }
    if (live(values.speed)) stats.topSpeed = stats.topSpeed === null ? values.speed.value : Math.max(stats.topSpeed, values.speed.value);
    trackRpm(stats.rpm, values.rpm);
    const dt = previous ? row.recordedMs - previous.recordedMs : row.recordedMs;
    const continuous = !!previous && !row.gapBefore && previous.segment === row.segment && dt > 0 && dt <= policy.maxIntervalMs;
    updateVerticalSpeed(stats, row, continuous);
    if (!continuous) {
        stats.altitude.anchor = altitude;
        if (policy.calculationVersion === 4) stats.economyWindow = [];
        if (dt > 0) { stats.gears.unknown.durationMs += dt; stats.bands[stats.bands.length - 1].durationMs += dt; }
        if (policy.calculationVersion === 2) gpsDistance(stats, previous, row, policy, null, false);
        const fuelPoints = policy.calculationVersion >= 5 ? accountFuel(stats, previous, row, policy, null) : null;
        return { distance: null, fuel: null, fuelPoints, dt, continuous: false, distanceMs: 0, distanceStartMs: null, distanceEndMs: null, distanceIntervals: [] };
    }
    const speedOK = paired(old.speed, values.speed);
    const gearOK = old.gear.state === 'live' && values.gear.state === 'live' && old.gear.epoch === values.gear.epoch && old.gear.source === values.gear.source;
    const gear = gearOK ? old.gear.value : 'unknown';
    if (!stats.gears[gear]) stats.gears[gear] = bucket();
    stats.gears[gear].durationMs += dt;
    if (gearOK && old.gear.value !== values.gear.value && /^([1-9]|10)$/.test(old.gear.value) && /^([1-9]|10)$/.test(values.gear.value)) {
        if (!stats.gears[values.gear.value]) stats.gears[values.gear.value] = bucket();
        stats.gears[values.gear.value].shifts++;
    }
    let band = stats.bands.length - 1;
    if (speedOK) {
        stats.speedMs += dt;
        stats.movingMs += movingTime(old.speed.value, values.speed.value, dt, policy.movingMph);
        const mph = (old.speed.value + values.speed.value) / 2, index = policy.speedBands.findIndex((limit) => mph < limit);
        band = index < 0 ? stats.bands.length - 2 : index;
    }
    stats.bands[band].durationMs += dt;
    if (liveRpm(old.rpm) && liveRpm(values.rpm) && old.rpm.epoch === values.rpm.epoch) {
        stats.rpm.rpmMs += (old.rpm.value + values.rpm.value) / 2 * dt; stats.rpm.coverageMs += dt;
    }
    const oldGPS = old.gps, gps = values.gps;
    if (oldGPS.state === 'live' && gps.state === 'live' && oldGPS.epoch === gps.epoch) {
        if (oldGPS.positionState === 'live' && gps.positionState === 'live' && oldGPS.coordinates && gps.coordinates && oldGPS.coordinateEpoch === gps.coordinateEpoch) stats.coordinateMs += dt;
        if (Number.isFinite(oldGPS.altitudeFt) && altitude !== null && oldGPS.heightEpoch === gps.heightEpoch) {
            const a = stats.altitude; a.coverageMs += dt;
            if (a.anchor === null) a.anchor = oldGPS.altitudeFt;
            const delta = altitude - a.anchor;
            if (Math.abs(delta) >= policy.altitudeThresholdFt) {
                if (delta > 0) a.ascent += delta; else a.descent -= delta;
                a.anchor = altitude;
            }
        } else stats.altitude.anchor = altitude;
    } else stats.altitude.anchor = altitude;
    let intervals;
    if (policy.calculationVersion >= 3) {
        intervals = [];
        if (speedOK) {
            const a = old.speed.value, b = values.speed.value, threshold = policy.movingMph;
            const distance = (a + b) / 2 * dt / 3600000;
            const movingMs = movingTime(a, b, dt, threshold);
            const movingMiles = a > threshold && b > threshold ? distance :
                movingMs > 0 ? (threshold + Math.max(a, b)) / 2 * movingMs / 3600000 : 0;
            stats.distanceMiles += distance; stats.distanceMs += dt;
            stats.movingMiles += movingMiles; stats.movingDistanceMs += movingMs;
            [stats.gears[gear], stats.bands[band]].forEach((target) => {
                target.distanceMiles += distance; target.distanceMs += dt;
            });
            intervals.push({ startMs: previous.recordedMs, endMs: row.recordedMs,
                distanceMiles: distance, distanceMs: dt, movingDistanceMs: movingMs });
        }
    } else {
        intervals = gpsDistance(stats, previous, row, policy, { startMs: previous.recordedMs, endMs: row.recordedMs,
            gear, band, speedOK, speedA: old.speed.value, speedB: values.speed.value }, true);
    }
    const distance = intervals.length ? intervals.reduce((sum, i) => sum + i.distanceMiles, 0) : null;
    let fuel = null;
    if (policy.calculationVersion === 4 && paired(old.fuel, values.fuel) &&
        old.fuel.epoch !== undefined && old.fuel.epoch !== null &&
        typeof old.fuel.source === 'string' && old.fuel.source.length > 0 && old.fuel.source === values.fuel.source &&
        old.fuel.value >= 0 && values.fuel.value >= 0) {
        fuel = (old.fuel.value + values.fuel.value) / 2 * dt / 3600000;
        stats.fuelGallons += fuel; stats.fuelMs += dt;
        [stats.gears[gear], stats.bands[band]].forEach((target) => {
            target.fuelGallons += fuel; target.fuelMs += dt;
            if (distance !== null) {
                target.matchedMiles += distance; target.matchedGallons += fuel; target.matchedMs += dt;
            }
        });
        if (distance !== null) {
            stats.matchedMiles += distance; stats.matchedGallons += fuel; stats.matchedMs += dt;
        }
    }
    let mpg = null;
    let fuelPoints = null;
    if (policy.calculationVersion >= 5) {
        const beforeGallons = stats.fuelGallons, beforeMs = stats.fuelMs;
        fuelPoints = accountFuel(stats, previous, row, policy, { startMs: previous.recordedMs, endMs: row.recordedMs,
            elapsedMs: row.elapsedMs, gear, band, speedA: speedOK ? old.speed.value : null,
            speedB: speedOK ? values.speed.value : null, movingMph: policy.movingMph,
            distance: speedOK ? stats.distanceMiles : null });
        if (stats.fuelMs > beforeMs) fuel = stats.fuelGallons - beforeGallons;
        if (fuelPoints.length) mpg = fuelPoints[fuelPoints.length - 1].mpg;
    }
    if (policy.calculationVersion === 4) {
        if (distance === null || fuel === null) stats.economyWindow = [];
        else {
            const cutoff = row.recordedMs - policy.rollingMpgSeconds * 1000, window = stats.economyWindow;
            window.push({ startMs: previous.recordedMs, endMs: row.recordedMs, distance, fuel });
            while (window.length && window[0].endMs <= cutoff) window.shift();
            let miles = 0, gallons = 0;
            window.forEach((part) => {
                const fraction = (part.endMs - Math.max(part.startMs, cutoff)) / (part.endMs - part.startMs);
                miles += part.distance * fraction; gallons += part.fuel * fraction;
            });
            if (gallons > 0) mpg = miles / gallons;
        }
    }
    return { distance, fuel, mpg, fuelPoints, dt, continuous: true,
        distanceMs: intervals.reduce((sum, i) => sum + i.distanceMs, 0),
        distanceStartMs: intervals.length ? intervals[0].startMs : null, distanceEndMs: intervals.length ? intervals[intervals.length - 1].endMs : null,
        distanceIntervals: intervals };
}
function accept(stats, previous, row, policy) {
    if (policy.calculationVersion === 1) return acceptLegacy(stats, previous, row, policy);
    if ([2, 3, 4, 5, 6].includes(policy.calculationVersion)) return acceptCurrent(stats, previous, row, policy);
    throw new Error('Unsupported calculation policy');
}
function policy(settings) {
    return { calculationVersion: 6, sampleMs: SAMPLE_MS, movingMph: 1,
        maxIntervalMs: 5000, altitudeThresholdFt: ALTITUDE_DEADBAND_FT,
        speedBands: settings.speedBands.slice(), rollingMpgSeconds: 60, fuelSettleMs: SETTLE_MS,
        distance: 'Trapezoidal integration of live Vehicle2.statusCarSpeed2 in mph over bounded monotonic sample intervals, as upstream trip computers integrate vehicle speed. GPS is not required for distance.',
        distanceTiming: 'Both endpoint speeds must be live and from the same provider epoch, with no recording-segment change or interval over the configured gap limit. Missing/stale data and interruptions contribute no distance or coverage. Getter cadence is not a sensor-rate claim.',
        distanceAllocation: 'Each accepted interval belongs to the previous connected gear and the trapezoidal-mean speed band. Moving distance integrates only the above-1-mph portion of the interval. MPG uses only intervals with both speed distance and measured fuel coverage.',
        speedBandsRule: 'Each bounded app interval uses its trapezoidal-mean vehicle-speed band; unknown speed has its own bucket. Distance and coverage use exactly the same accepted speed intervals.',
        fuel: 'Integrate each bank at its own diagnostic receipt times and sum the overlapping spans, or integrate the whole-engine OBD rate. Apply calibrated injection-counter increments only to uncovered time. Units are US gallons.',
        fuelTiming: 'Same-source diagnostic readings bracket at most three seconds. Counter deltas require a clean calibrated window. Count only the portion of a measured span inside a continuous recording segment, including measured zero flow. Missing fuel is unknown.',
        fuelAllocation: 'Fuel belongs to the previous connected gear and mean-speed band, or their unknown buckets. Matched miles, gallons and duration require both fuel and speed coverage for the identical interval; unmatched fuel remains in the observed fuel total.',
        fuelEconomy: 'Show rolling MPG after a full continuous minute of matched miles and gallons. Gaps and source or epoch changes restart the window. Speeds and flow are integrated at the exact window boundaries.',
        context: 'First and last live odometer (miles) and tank (US gallons) values retain their sources as optional context only. Neither tank differences nor odometer differences derive consumption or trip distance.',
        gear: 'Previous valid connected state holds for each bounded interval; actual gearbox precedes explicit selector fallback. Count direct forward 1–10 changes only within one source/connection; gaps, source changes and P/R/N/NP do not count as shifts.',
        elevation: 'First/last accepted altitude; ascent/descent use a deadband anchor, reset at gaps. Vertical speed uses distinct UTC-stamped GPS heights over a 3–5 second window.',
        duration: 'Monotonic recorded duration includes stationary periods and in-process sample gaps; recovery downtime is separate.',
        capabilities: { speed: true, rpm: true, engine: true, fuel: true, ignition: false, gps: true,
            fuelUnit: 'US gal/h', fuelTotalUnit: 'US gal', fuelCoverage: 'Bracketed diagnostic readings or validated calibrated counter increments',
            odometer: 'optional live miles; context only', tank: 'optional live US gallons; context only',
            gear: 'actual gearbox enum, explicit selector fallback; no guessed gears' } };
}
module.exports = { bucket, create, accept, policy, SAMPLE_MS, validRpm, rpmPeak, verticalSpeed };
