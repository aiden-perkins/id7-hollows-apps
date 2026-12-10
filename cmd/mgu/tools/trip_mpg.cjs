#!/usr/bin/env node
'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { parseArgs } = require('node:util');
const { Storage, STALE_FINISH, chunkSequence } = require('../../../apps/trip_data/storage');
const { coverageDuration, tripMpgCovered } = require('../../../apps/trip_data/view');
const calculations = require('../../../apps/trip_data/calculations');
const { finishFuel } = require('../../../apps/trip_data/fuel_accounting');
const { TripReplay } = require('./trip_mpg_replay.cjs');

const HELP = `Read-only Trip Recorder fuel replay (Node 18+)

  node cmd/mgu/tools/trip_mpg.cjs trip <trip-directory> [--bmw-miles N --bmw-mpg N]
  node cmd/mgu/tools/trip_mpg.cjs drives <references.json>
  node cmd/mgu/tools/trip_mpg.cjs tank <trip-directory>... --odo-start N --odo-end N --pump-gallons N [--full-interval]

Use the exported trip-... directory containing summary.json and its samples-*.jsonl[.gz] files.
Trip compares the recorder with a BMW trip reset at the same start and stop, in miles and US MPG.
For drives, give city, highway, and mixed entries, each with "trip" (a directory relative to the JSON),
"bmwMiles", and "bmwMpg". Use three distinct trips from the same app version.
Tank takes the miles on the odometer at consecutive full fills and the US gallons at the ending fill.
Supply --full-interval only when all driving and idling between those fills was recorded.
The JSON output includes source totals, raw bank checks, and coverage by driving condition.
Idle requires an observed running engine. Cruise uses speed changes within 1 mph/s while moving.`;

const ODOMETER_INCREMENT_MI = 1 / 1.609344;
const numeric = n => typeof n === 'number' && Number.isFinite(n);
const ratio = (n, d) => numeric(n) && numeric(d) && d > 0 ? n / d : null;
const sum = (items, value) => items.reduce((n, item) => n + value(item), 0);
const tolerance = (reference, increment) => Math.max(reference * 0.02, increment);

function comparison(observed, reference, allowance, qualified) {
    if (!numeric(observed) || !numeric(reference) || reference <= 0) return null;
    const difference = observed - reference;
    return { observed, reference, difference, differencePercent: difference / reference * 100,
        tolerance: allowance, result: !qualified ? 'insufficient evidence' :
            Math.abs(difference) <= allowance ? 'within target' : 'outside target' };
}

async function inspectTrip(input) {
    const dir = path.resolve(path.basename(input) === 'summary.json' ? path.dirname(input) : input);
    const id = path.basename(dir), storage = new Storage(path.dirname(path.dirname(dir)));
    // An exported trip can also be copied directly under any host directory.
    storage.trips = path.dirname(dir);
    const trip = storage.read(id), stats = trip.stats;
    if (![4, 5, 6].includes(trip.policy.calculationVersion)) {
        throw new Error(id + ' predates the recorded fuel-rate policies (4–6)');
    }
    const replay = new TripReplay(trip.policy), names = storage.chunkNames(id);
    const alternatePolicy = trip.policy.calculationVersion >= 5 ?
        Object.assign({}, trip.policy, { calculationVersion: trip.policy.calculationVersion === 5 ? 6 : 5 }) : null;
    const alternate = alternatePolicy && calculations.create(alternatePolicy);
    let previous = null;
    const skipped = await storage.samples(id, row => {
        replay.add(row);
        if (alternate) calculations.accept(alternate, previous, row, alternatePolicy);
        previous = row;
    }, names);
    if (alternate) finishFuel(alternate, alternatePolicy);
    const result = replay.finish();
    const observed = result.totals, differences = {};
    for (const key of ['distanceMiles', 'distanceMs', 'fuelGallons', 'fuelMs', 'matchedMiles', 'matchedGallons', 'matchedMs']) {
        differences[key] = numeric(stats[key]) ? observed[key] - stats[key] : null;
    }
    const agrees = Object.entries(differences).every(([key, difference]) => numeric(difference) &&
        Math.abs(difference) <= Math.max(1e-8, Math.abs(stats[key]) * 1e-9));
    const lastChunk = names.length ? chunkSequence(names[names.length - 1]) : 0;
    const complete = lastChunk === trip.sequence && !skipped && !trip.samplesOmitted &&
        result.rows > 0 && result.rows === stats.samples && !result.invalidEvidence;
    const finished = !trip.demo && trip.status === 'finished' && trip.finishReason !== STALE_FINISH &&
        numeric(trip.endedAt) && trip.endedAt >= trip.startedAt;
    const durationMs = coverageDuration(trip), odo = stats.odometer;
    const odometerMiles = odo && odo.startSource && odo.startSource === odo.endSource &&
        numeric(odo.start) && numeric(odo.end) && odo.end >= odo.start ? odo.end - odo.start : null;
    const qualified = finished && complete && agrees && tripMpgCovered(trip) && stats.matchedMiles > 0 && stats.matchedGallons > 0;
    const alternateCalculation = alternate ? { calculationVersion: alternatePolicy.calculationVersion,
        matchedMiles: alternate.matchedMiles, matchedGallons: alternate.matchedGallons, matchedMs: alternate.matchedMs,
        usMpg: ratio(alternate.matchedMiles, alternate.matchedGallons), sameCompleteRecording: complete && agrees } :
        { available: false, reason: 'v4 did not save the bank receipt intervals and calibrated counter deltas required for v5/v6.' };
    return { id, appVersion: trip.appVersion || null, calculationVersion: trip.policy.calculationVersion,
        startedAt: trip.startedAt, endedAt: trip.endedAt, durationMs, finished, complete,
        skippedChunks: skipped, omittedRows: trip.samplesOmitted || 0, lastChunk, summarySequence: trip.sequence,
        saved: { distanceMiles: stats.distanceMiles, observedGallons: stats.fuelGallons, matchedMiles: stats.matchedMiles,
            matchedGallons: stats.matchedGallons, usMpg: ratio(stats.matchedMiles, stats.matchedGallons),
            fuelBySource: stats.fuelBySource || null },
        replay: result, differences, replayAgreesWithSummary: agrees, alternateCalculation,
        coverage: { time: ratio(observed.matchedMs, durationMs), distance: ratio(observed.matchedMiles, observed.distanceMiles),
            fuelTime: ratio(observed.fuelMs, durationMs) },
        qualifiedForTripComparison: qualified,
        odometerEndpoints: odometerMiles === null ? null : { start: odo.start, end: odo.end, source: odo.startSource },
        odometer: comparison(observed.distanceMiles, odometerMiles, tolerance(odometerMiles, ODOMETER_INCREMENT_MI),
            finished && complete && agrees && ratio(observed.distanceMs, durationMs) >= 0.95) };
}

function tripComparison(trip, miles, mpg) {
    const qualified = trip.qualifiedForTripComparison;
    const distance = comparison(trip.replay.totals.distanceMiles, miles, tolerance(miles, 0.1), qualified);
    const economy = comparison(trip.replay.usMpg, mpg, mpg * 0.05, qualified);
    const distanceChecks = [trip.odometer, distance].filter(Boolean);
    const checks = [...distanceChecks, economy].filter(Boolean);
    let result = 'awaiting same-trip reference';
    if (!qualified) result = 'insufficient coverage or incomplete replay';
    else if (checks.some(c => c.result === 'outside target')) result = 'outside target';
    else if (distance && economy && checks.every(c => c.result === 'within target')) result = 'within target';
    return { distance, economy, result };
}

function tankComparison(trips, start, end, gallons, fullInterval) {
    if (end <= start) throw new Error('Ending odometer must exceed starting odometer');
    trips = trips.slice().sort((a, b) => a.startedAt - b.startedAt);
    if (new Set(trips.map(t => t.id)).size !== trips.length) throw new Error('A trip was supplied twice');
    const overlap = trips.some((t, i) => i && trips[i - 1].endedAt > t.startedAt);
    const miles = sum(trips, t => t.replay.totals.distanceMiles), fuel = sum(trips, t => t.replay.totals.fuelGallons);
    const duration = sum(trips, t => t.durationMs), observedMs = sum(trips, t => t.replay.totals.fuelMs);
    const eligible = trips.every(t => t.finished && t.complete && t.replayAgreesWithSummary &&
        t.coverage.fuelTime >= 0.95 && ratio(t.replay.totals.distanceMs, t.durationMs) >= 0.95);
    const first = trips[0].odometerEndpoints, last = trips[trips.length - 1].odometerEndpoints;
    // The manual dashboard odometer may display whole miles; the captured one displays whole km.
    const endpointsDisagree = !!(first && Math.abs(first.start - start) > 1 || last && Math.abs(last.end - end) > 1);
    const odometerGaps = [];
    for (let i = 1; i < trips.length; i++) {
        const a = trips[i - 1].odometerEndpoints, b = trips[i].odometerEndpoints;
        if (a && b && Math.abs(b.start - a.end) > ODOMETER_INCREMENT_MI + 1e-7)
            odometerGaps.push({ before: trips[i - 1].id, after: trips[i].id, miles: b.start - a.end });
    }
    const distance = comparison(miles, end - start, tolerance(end - start, ODOMETER_INCREMENT_MI), eligible && !overlap);
    const qualified = !!fullInterval && eligible && !overlap && !endpointsDisagree && !odometerGaps.length && distance.result === 'within target';
    return { trips: trips.map(t => t.id), fullIntervalConfirmed: !!fullInterval, overlap,
        endpointsAvailable: !!(first && last), endpointsDisagree, odometerGaps, distance, observedGallons: fuel, pumpGallons: gallons,
        uncoveredFuelSeconds: Math.max(0, duration - observedMs) / 1000,
        qualified, differenceGallons: qualified ? fuel - gallons : null,
        differencePercent: qualified ? (fuel / gallons - 1) * 100 : null,
        result: qualified ? 'compared observed fuel with pump' : 'incomplete fill-to-fill evidence' };
}

async function compareDrives(file) {
    const refs = JSON.parse(fs.readFileSync(file, 'utf8')), drives = [], ids = new Set();
    for (const route of ['city', 'highway', 'mixed']) {
        const ref = refs[route];
        if (!ref || typeof ref.trip !== 'string' || !ref.trip || !numeric(ref.bmwMiles) || ref.bmwMiles <= 0 ||
            !numeric(ref.bmwMpg) || ref.bmwMpg <= 0) throw new Error('Missing trip or positive BMW readings for ' + route);
        const trip = await inspectTrip(path.resolve(path.dirname(file), ref.trip));
        if (ids.has(trip.id)) throw new Error('Select a distinct trip for each driving condition');
        ids.add(trip.id);
        drives.push({ route, id: trip.id, appVersion: trip.appVersion, calculationVersion: trip.calculationVersion,
            distanceResolvesTwoPercent: ref.bmwMiles * 0.02 >= 0.1,
            coverage: trip.coverage, odometer: trip.odometer, bmw: tripComparison(trip, ref.bmwMiles, ref.bmwMpg) });
    }
    const first = drives[0];
    const sameBuild = !!first.appVersion && drives.every(t => t.appVersion === first.appVersion &&
        t.calculationVersion === first.calculationVersion);
    const withinTarget = sameBuild && drives.every(t => t.distanceResolvesTwoPercent && t.bmw.result === 'within target');
    return { sameBuild, withinTarget, drives };
}

async function main(args) {
    if (!args.length || args.includes('--help')) { console.log(HELP); return; }
    const [mode, ...rest] = args;
    if (mode === 'drives' && rest.length === 1) {
        console.log(JSON.stringify(await compareDrives(rest[0]), null, 2));
        return;
    }
    if (!['trip', 'tank'].includes(mode)) throw new Error(HELP);
    const keys = mode === 'trip' ? ['bmw-miles', 'bmw-mpg'] : ['odo-start', 'odo-end', 'pump-gallons'];
    const options = Object.fromEntries(keys.map(k => [k, { type: 'string' }]));
    if (mode === 'tank') options['full-interval'] = { type: 'boolean' };
    const { values, positionals } = parseArgs({ args: rest, options, allowPositionals: true });
    if (!positionals.length || (mode === 'trip' && positionals.length !== 1)) throw new Error(HELP);
    const numbers = keys.map(k => {
        if (values[k] === undefined && mode === 'trip') return null;
        const n = Number(values[k]);
        if (!values[k] || !values[k].trim() || !Number.isFinite(n) || (k === 'odo-start' ? n < 0 : n <= 0)) {
            throw new Error('Supply a valid number for --' + k);
        }
        return n;
    });
    const trips = [];
    for (const input of positionals) trips.push(await inspectTrip(input));
    const report = mode === 'tank' ? tankComparison(trips, ...numbers, values['full-interval']) :
        Object.assign(trips[0], { bmw: tripComparison(trips[0], ...numbers) });
    console.log(JSON.stringify(report, null, 2));
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { inspectTrip, tripComparison, tankComparison };
