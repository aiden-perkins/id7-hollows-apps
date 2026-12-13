'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Storage } = require('../../../apps/trip_data/storage');
const { openFlash } = require('../../../apps/trip_data/recording_store');
const { Recorder } = require('../../../apps/trip_data/recorder');
const { FuelMeasurements } = require('../../../apps/trip_data/fuel_intervals');
const V = require('../../../apps/trip_data/view');

function fixture(t) {
    const out = path.resolve(__dirname, '../../../out');
    fs.mkdirSync(out, { recursive: true });
    const dir = fs.mkdtempSync(path.join(out, 'trip-storage-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return new Storage(dir, '1.14.0');
}

function drive(t, storage, mph) {
    const live = value => ({ state: 'live', value, epoch: 1 });
    const fuel = { beginRecording(at) { this.measurements = new FuelMeasurements(at); }, endRecording() {} };
    const sources = { start() {}, stop() {}, close() {}, fuel, takeRpmPeak: () => null,
        sample: () => ({ speed: live(mph), gear: live('1'), rpm: live(800),
            gps: { state: 'unavailable' }, fuel: { state: 'unavailable' } }) };
    const recorder = new Recorder(storage, sources, () => {}, { warn() {} });
    t.after(() => recorder.close());
    const trip = recorder.start();
    clearInterval(recorder.timer);
    return { trip, recorder, advance(speed) {
        mph = speed;
        recorder.session.startedMono -= 1000;
        recorder.tick(false);
        assert.equal(recorder.checkpoint(recorder.session), true);
    } };
}

test('parked sessions never touch the archive, including on shutdown', t => {
    const storage = fixture(t), { recorder, advance } = drive(t, storage, 0);
    advance(0);
    recorder.close();
    assert.deepEqual(fs.readdirSync(storage.dir), []);
    assert.equal(recorder.pending.size, 0);
});

test('a fractional mile keeps lossless pre-motion samples and the original timeline', async t => {
    const storage = fixture(t), { trip, advance, recorder } = drive(t, storage, 0);
    advance(0);
    assert.equal(fs.existsSync(storage.trips), false);
    advance(0.01);
    recorder.finish('manual', false);
    assert.ok(trip.stats.distanceMiles > 0 && trip.stats.distanceMiles < 0.001);
    assert.ok(storage.chunkNames(trip.id).every(n => n.endsWith('.jsonl.gz')));
    const speeds = [];
    assert.equal(await storage.samples(trip.id, row => speeds.push(row.values.speed.value)), 0);
    assert.deepEqual(speeds, [0, 0, 0.01]);
    assert.equal(storage.read(trip.id).stats.distanceMiles, trip.stats.distanceMiles);
});

test('flash rolls the oldest eligible trip and keeps record winners across restart', t => {
    const storage = fixture(t);
    const save = (at, mph, flags) => {
        const trip = storage.create(storage.settings());
        Object.assign(trip, { startedAt: at, endedAt: at + 1000, status: 'finished' }, flags);
        Object.assign(trip.stats, { durationMs: 1000, distanceMs: 1000, speedMs: 1000, distanceMiles: mph / 3600, topSpeed: mph });
        storage.prepare(trip.id);
        storage.save(trip);
        return trip.id;
    };
    const favorite = save(1, 10, { favorite: true });
    const stale = save(2, 10, { status: 'recording', endedAt: null });
    const foreign = save(3, 10);
    const newer = save(5, 20), oldest = save(4, 70);
    fs.writeFileSync(path.join(storage.directory(foreign), 'notes.txt'), 'keep');
    const next = new Storage(storage.dir), flash = next.flashVolume();
    const active = next.create(next.settings());
    next.prepare(active.id);
    next.save(active);
    flash.limit = flash.used + 2 * 128 * 1024 - 1;
    next.prepare(next.create(next.settings()).id);
    const restored = new Storage(storage.dir), history = restored.history(null);
    assert.deepEqual(new Set(history.map(s => s.id)), new Set([favorite, stale, foreign, newer, active.id]));
    assert.equal(fs.readFileSync(path.join(restored.directory(foreign), 'notes.txt'), 'utf8'), 'keep');
    const winner = V.records(restored.recordHistory(history)).find(r => r.id === 'topSpeed');
    assert.equal(winner.trip.id, oldest);
    assert.equal(winner.value, 70);
    assert.equal(winner.trip.archived, true);
});

test('loss of HDD headroom preserves one drive and exports the HDD prefix with its flash tail', async t => {
    const storage = fixture(t), hdd = path.join(storage.trips, 'hdd');
    fs.mkdirSync(hdd, { recursive: true });
    // Exercise the volume budget in a local capture layout, without opening
    // the vehicle mount or borrowing a real HDD descriptor.
    const disk = openFlash(hdd);
    Object.assign(disk, { disk: true, free: 2 * 1024 ** 3, checkedAt: process.uptime(), check() {}, close() {} });
    storage.disk = disk;
    const { trip, recorder, advance } = drive(t, storage, 30);
    advance(40);
    assert.equal(storage.directory(trip.id), path.join(hdd, trip.id));
    disk.free = 1024 ** 3;
    advance(50);
    recorder.finish('manual', false);
    assert.equal(storage.history(null).length, 1);
    const capture = new Storage(storage.dir), saved = capture.read(trip.id);
    assert.equal(saved.hddChunks, 1);
    assert.equal(saved.sequence, 2);
    const speeds = [];
    assert.equal(await capture.samples(trip.id, row => speeds.push(row.values.speed.value)), 0);
    assert.deepEqual(speeds, [30, 40, 50]);
    storage.remove(trip.id, true, true);
    assert.equal(fs.existsSync(path.join(hdd, trip.id)), false);
    assert.equal(fs.existsSync(path.join(storage.trips, trip.id)), false);
});
