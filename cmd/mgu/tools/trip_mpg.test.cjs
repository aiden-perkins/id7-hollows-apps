'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const C = require('../../../apps/trip_data/calculations');
const F = require('../../../apps/trip_data/fuel_accounting');
const { FuelMeasurements, COUNTER_SOURCE } = require('../../../apps/trip_data/fuel_intervals');
const { Storage } = require('../../../apps/trip_data/storage');
const { Recorder } = require('../../../apps/trip_data/recorder');
const V = require('../../../apps/trip_data/view');
const { TripReplay } = require('./trip_mpg_replay.cjs');
const { inspectTrip, tripComparison, tankComparison } = require('./trip_mpg.cjs');

const BANKS = 'DME0x12+0x13/5656', OBD = 'DME0x12/OBD01/5E', HOUR = 3600000;
const gphPerBankCount = 0.00119209 * 3.6 / 3.785411784;
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + ' differs from ' + b);
const live = value => ({ state: 'live', value, epoch: 1 });
const span = (startMs, endMs, startGph, endGph, source = OBD) => ({ source, epoch: 1, startMs, endMs, startGph, endGph });
function row(t, mph = 60, spans = []) {
    return { schemaVersion: 2, segment: 'drive', recordedMs: t, elapsedMs: t, wallAt: 1700000000000 + t,
        values: { speed: live(mph), engine: live('running'), rpm: live(800), gear: live('1'),
            gps: { state: 'unavailable' }, fuel: { state: 'unavailable' } }, fuelIntervals: spans };
}
function calculate(rows, version) {
    const p = Object.assign(C.policy({ speedBands: [30, 60] }), { calculationVersion: version });
    const stats = C.create(p), replay = new TripReplay(p), projection = new V.Projection(p);
    let previous = null;
    for (const r of rows) {
        const { fuelPoints } = C.accept(stats, previous, r, p);
        projection.add(r, !!r.gapBefore, fuelPoints);
        replay.add(r); previous = r;
    }
    projection.addFuel(F.finishFuel(stats, p));
    const report = replay.finish();
    for (const key of ['distanceMiles', 'fuelGallons', 'matchedMiles', 'matchedGallons', 'matchedMs']) close(stats[key], report.totals[key]);
    return { stats, report, projection };
}

test('v6 retains measured coasting after a recorder stall and leaves the gap empty; v5 reproduces the saved meaning', () => {
    const rows = [row(0), row(1000), row(10000), row(12000, 60, [span(9900, 12000, 0, 0)]),
        row(13000, 60, [span(12000, 13000, 0, 6)])];
    const old = calculate(rows, 5), current = calculate(rows, 6);
    close(old.stats.matchedMs, 1000); close(current.stats.matchedMs, 3000);
    close(old.report.usMpg, 20); close(current.report.usMpg, 60);
    close(current.stats.matchedGallons, old.stats.matchedGallons);
    close(current.report.totals.movingZeroFuelMiles, 60 * 2000 / HOUR);
    const sloped = calculate([row(1000), row(1100, 60, [span(900, 1100, 0, 10)])], 6);
    close(sloped.stats.fuelGallons, 7.5 * 100 / HOUR);
});

test('constant consumption, a full rolling minute, idle fuel and a disconnected speed reading', () => {
    const drive = [row(0)];
    for (let t = 1000; t <= 600000; t += 1000) drive.push(row(t, 60, [span(t - 1000, t, 3, 3)]));
    const { stats, projection } = calculate(drive, 6);
    close(stats.matchedMiles, 10); close(stats.matchedGallons, 0.5);
    close(projection.lastFuel.mpg, 20);
    assert.ok(projection.fuelPoints.filter(p => p.elapsedMs < 60000).every(p => p.mpg === null));
    const idle = row(601000, 0);
    idle.gapBefore = true;
    const end = row(602000, 0, [span(601000, 602000, 3, 3)]);
    const lost = row(603000, 0, [span(602000, 603000, 3, 3)]);
    lost.values.speed = { state: 'stale' };
    const extended = calculate([...drive, idle, end, lost], 6);
    close(extended.report.byCondition.idle.fuelGallons, 3000 / HOUR);
    close(extended.stats.fuelGallons - extended.stats.matchedGallons, 3000 / HOUR);
    assert.ok(extended.report.usMpg < 20);
    assert.equal(extended.projection.lastFuel.mpg, null);
});

test('each staggered bank is decoded from its own receipts; counter only fills uncovered time', () => {
    const m = new FuelMeasurements(0), rows = [];
    function pair(t, left, right) {
        m.diagnostic(BANKS, [{ at: t, raw: left, ecu: 0x12, gph: left * gphPerBankCount },
            { at: t + 100, raw: right, ecu: 0x13, gph: right * gphPerBankCount }], '0F26B8');
    }
    for (let t = 0; t <= 4000; t += 100) {
        if (t === 100) pair(0, 1000, 2000);
        if (t === 1100) pair(1000, 2000, 3000);
        if (t === 2100) pair(2000, 40000, 35000);
        if (t === 2400) m.breakDiagnostic();
        if (t && t <= 3000 && t % 1000 === 0) m.counter(t - 1000, t, 2, true);
        const r = row(t); m.drain(r); rows.push(r);
    }
    const { stats, report } = calculate(rows, 6), diag = report.diagnostic;
    close(stats.fuelBySource[BANKS].matchedMs, 1900); close(stats.fuelBySource[COUNTER_SOURCE].matchedMs, 1100);
    close(stats.matchedMs, 3000); close(report.totals.speedMsWithoutFuel, 1000);
    close(diag.bank1Gallons, (1550 * 900 + 21000 * 1000) * gphPerBankCount / HOUR);
    close(diag.bank2Gallons, (2500 * 1000 + 17400 * 900) * gphPerBankCount / HOUR);
    close(diag.bank1Gallons + diag.bank2Gallons, stats.fuelBySource[BANKS].gallons);
    close(diag.absoluteDifferenceGallons, 0);
    assert.equal(diag.pairedBankReadings, 3); assert.equal(diag.pairsAbove150Lph, 1);
    assert.equal(rows.filter(r => r.fuelReadings).length, 3);
});

test('recorder finish, checkpoints, History and both independent and alternate-policy replays agree', async t => {
    const out = path.resolve(__dirname, '../../../out');
    fs.mkdirSync(out, { recursive: true });
    const dir = fs.mkdtempSync(path.join(out, 'trip-mpg-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const storage = new Storage(dir, '1.13.0');
    const fuel = { beginRecording(origin) { this.measurements = new FuelMeasurements(origin); },
        endRecording() { this.measurements = null; } };
    const sources = { fuel, sample: () => row(0).values, takeRpmPeak: () => null,
        start() {}, stop() {}, close() {} };
    const recorder = new Recorder(storage, sources, () => {}, { warn: e => { throw new Error(String(e)); } });
    t.after(() => recorder.close());
    const trip = recorder.start(), session = recorder.session;
    clearInterval(recorder.timer);
    // Advance the test recording clock while leaving the host event loop and vehicle untouched.
    const firstTick = session.previous.recordedMs;
    session.startedMono -= 1000;
    fuel.measurements.ready.push(span(firstTick - 1, firstTick + 1000, 3, 3, COUNTER_SOURCE));
    recorder.tick(false);
    const checkpoint = F.fuelSnapshot(trip.stats);
    assert.ok(checkpoint.matchedGallons > 0); assert.equal(trip.stats.matchedGallons, 0);
    fuel.measurements.diagnostic(OBD, [{ at: fuel.measurements.origin + firstTick + 1000, raw: 0, ecu: 0x12, gph: 0 }], '0F26B8');
    const finished = recorder.finish('manual', false);
    const saved = storage.history(null).find(s => s.id === finished.id);
    assert.equal(saved.appVersion, '1.13.0'); assert.deepEqual(saved.stats, JSON.parse(JSON.stringify(finished.stats)));
    close(saved.stats.matchedGallons, checkpoint.matchedGallons);
    const history = await V.load(storage, saved, { onDisk: true, rows: [] }, () => false);
    assert.equal(history.skipped, 0); assert.ok(history.projection.fuelPoints.length >= 2);
    const report = await inspectTrip(storage.directory(saved.id));
    assert.equal(report.complete, true); assert.equal(report.replayAgreesWithSummary, true);
    assert.equal(report.alternateCalculation.calculationVersion, 5);
    assert.equal(report.alternateCalculation.matchedMs, 0);
    assert.deepEqual(report.replay.engineIdentities, ['0F26B8']);
    close(report.replay.usMpg, 20);
});

test('reference comparisons require coverage, complete trips, and distinct recordings between full fills', () => {
    const sample = { id: 'one', startedAt: 0, endedAt: 3600000, durationMs: 3600000, complete: true, finished: true,
        qualifiedForTripComparison: true, replayAgreesWithSummary: true, coverage: { fuelTime: 1 },
        replay: { usMpg: 20, totals: { distanceMiles: 60, distanceMs: 3600000, fuelGallons: 3, fuelMs: 3600000 } } };
    assert.equal(tripComparison(sample, 60, 20).result, 'within target');
    assert.equal(tripComparison(sample, 60, 22).result, 'outside target');
    assert.equal(tripComparison({ ...sample, qualifiedForTripComparison: false }, 60, 20).economy.result, 'insufficient evidence');
    const second = { ...sample, id: 'two', startedAt: 4000000, endedAt: 7600000 };
    close(tankComparison([second, sample], 1000, 1120, 6.1, true).differenceGallons, -0.1);
    assert.equal(tankComparison([sample], 1000, 1120, 6.1, true).qualified, false);
    assert.equal(tankComparison([sample], 1000, 1060, 3, false).differenceGallons, null);
    const unrelated = { ...sample, odometerEndpoints: { start: 100, end: 160 } };
    assert.equal(tankComparison([unrelated], 1000, 1060, 3, true).qualified, false);
    assert.throws(() => tankComparison([sample, sample], 1000, 1120, 6, true), /twice/);
});

test('exported city, highway and mixed trips can be compared end to end, including a fill and a missing chunk', async t => {
    const out = path.resolve(__dirname, '../../../out');
    fs.mkdirSync(out, { recursive: true });
    const dir = fs.mkdtempSync(path.join(out, 'trip-mpg-references-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const storage = new Storage(dir, '1.13.0'), refs = {}, paths = [];
    const start = 1700000000000, gph = 227 * 0.05 / 3.785411784;
    for (const [i, route] of ['city', 'highway', 'mixed'].entries()) {
        const trip = storage.create({ speedBands: [30, 60] }), m = new FuelMeasurements(0);
        storage.prepare(trip.id); trip.startedAt = start + 700000 * i;
        let previous = null, batch = [];
        for (let ms = 0; ms <= 600000; ms += 1000) {
            const r = row(ms);
            r.wallAt = trip.startedAt + ms;
            r.values.odometer = Object.assign(live(1000 + 10 * i + ms / 60000), { source: 'KombiIF.statusRangeTankStatus' });
            m.diagnostic(OBD, [{ at: ms, raw: 227, ecu: 0x12, gph }], '0F26B8');
            m.drain(r); C.accept(trip.stats, previous, r, trip.policy); previous = r;
            batch.push(r);
            if (batch.length === 64 || ms === 600000) { storage.chunk(trip.id, ++trip.sequence, batch); batch = []; }
        }
        F.finishFuel(trip.stats, trip.policy);
        trip.status = 'finished'; trip.finishReason = 'manual'; trip.endedAt = previous.wallAt;
        storage.save(trip); paths.push(storage.directory(trip.id));
        refs[route] = { trip: path.relative(dir, paths[i]), bmwMiles: 10, bmwMpg: 20 };
    }
    const file = path.join(dir, 'references.json'); fs.writeFileSync(file, JSON.stringify(refs));
    const run = (...args) => JSON.parse(execFileSync(process.execPath, [path.join(__dirname, 'trip_mpg.cjs'), ...args]));
    assert.equal(run('drives', file).withinTarget, true);
    assert.equal(run('tank', ...paths, '--odo-start', '1000', '--odo-end', '1030', '--pump-gallons', '1.5', '--full-interval').qualified, true);
    fs.unlinkSync(path.join(paths[0], storage.chunkNames(path.basename(paths[0]))[1]));
    const partial = await inspectTrip(paths[0]);
    assert.equal(partial.skippedChunks, 1); assert.equal(partial.qualifiedForTripComparison, false);
    assert.equal(run('drives', file).withinTarget, false);
});
