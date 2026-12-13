'use strict';
const C = require('./calculations');
const { finishFuel } = require('./fuel_accounting');
const { mono } = require('./sources');
const { bulkDeletable, ended, CHUNK_LIMIT, storageFull, pack } = require('./storage');

const CHECKPOINT_MS = 5000;
const MAX_BUFFERED_ROWS = 600, MAX_BUFFERED_BYTES = 4 * CHUNK_LIMIT, MAX_PENDING_BYTES = 8 * CHUNK_LIMIT;
const ENGINE_SESSION = {
    source: 'VehicleCondition.statusConditionVehicle; CDS.statusEngineStatus fallback',
    startMs: 2000, stopMs: 3000,
};

function trimBuffer(session, maxRows, maxBytes) {
    let count = 0, bytes = session.bufferBytes, staged = 0;
    while (session.staged.length && (bytes > maxBytes || session.buffer.length > maxRows)) {
        const batch = session.staged.shift();
        bytes -= batch.data.length;
        staged += batch.count;
    }
    while (session.buffer.length - count > maxRows || bytes > maxBytes) {
        bytes -= session.buffer[count++].size;
    }
    if (!count && !staged) return 0;
    session.buffer.splice(0, count);
    const dropped = session.bufferBytes - bytes;
    session.bufferBytes = bytes;
    session.summary.samplesOmitted = (session.summary.samplesOmitted || 0) + count + staged;
    if (!session.staged.length) {
        if (session.buffer.length) session.buffer[0].row.gapBefore = true;
        else session.gapBefore = true;
    }
    return dropped;
}

// Keep the initial idle period for fuel and graph replay without writing
// parked sessions to disk. These are the same lossless batches used on disk.
function stage(session) {
    while (session.buffer.length) {
        const rows = [];
        let bytes = 0;
        for (const sample of session.buffer) {
            if (rows.length === 64 || bytes + sample.size > CHUNK_LIMIT) break;
            rows.push(sample.row);
            bytes += sample.size;
        }
        const batch = pack(rows);
        session.staged.push(batch);
        session.buffer.splice(0, rows.length);
        session.bufferBytes += batch.data.length - bytes;
    }
}

class Recorder {
    constructor(storage, sources, changed, log) {
        this.storage = storage;
        this.sources = sources;
        this.changed = changed;
        this.log = log;
        this.settings = storage.settings();
        this.session = null;
        this.pending = new Map();
        this.storedHistory = [];
        this.historyError = '';
        this.settingsError = '';
        this.timer = null;
        this.closed = false;
        this.vehicleEnabled = false;
        this.automaticHold = false;
        this.engineCandidate = null;
        this.powerOff = false;
        this.driveState = null;
        this.retryAt = 0;
        this.nextAutomaticStart = 0;
        this.indexDirty = false;
        this.storage.onRoll = (id) => {
            this.indexDirty = true;
            this.storedHistory = this.storedHistory.filter((trip) => trip.id !== id);
            this.changed({ type: 'rolled', id });
        };
        this.serviceTimer = setInterval(() => this.service(), 250);
        if (this.serviceTimer.unref) this.serviceTimer.unref();
    }
    get active() { return this.session ? this.session.summary : null; }

    configure(key, value) {
        this.settings = Object.assign({}, this.settings, { [key]: value });
        if (key === 'automatic') {
            this.engineCandidate = null;
            if (!value) this.automaticHold = false;
        }
        try {
            this.storage.saveSettings(this.settings);
            this.settingsError = '';
        } catch (error) {
            this.settingsError = 'Setting applied for this session. Could not save it.';
            this.log.warn(error);
        }
        this.changed();
    }
    setVehicleEnabled(enabled) {
        if (this.vehicleEnabled === enabled) return;
        this.vehicleEnabled = enabled;
        this.engineCandidate = null;
        this.driveState = null;
        this.powerOff = false;
        this.syncSources();
        this.changed();
    }
    syncSources() {
        if (this.closed) return;
        try {
            if (this.session) this.sources.start();
            else if (this.vehicleEnabled) this.sources.monitor();
            else this.sources.stop();
        } catch (error) { this.log.warn(error); }
    }
    retrySources() {
        this.engineCandidate = null;
        this.nextAutomaticStart = 0;
        this.sources.retry();
        this.changed();
    }
    automaticStatus() {
        if (!this.settings.automatic) return 'Off';
        if (!this.vehicleEnabled) return 'Paused';
        if (this.session) return 'On / recording';
        return this.automaticHold ? 'On / waiting for the next drive' : 'On / waiting for drive readiness';
    }

    observeVehicle(now) {
        if (!this.vehicleEnabled) return;
        const { driveState, power, engine } = this.sources.lifecycle(now);
        const session = this.session, ready = driveState === 'ready';
        const ending = driveState === 'ending' && this.driveState !== 'ending';
        this.driveState = driveState;
        if (session && ready) session.sawReady = true;
        if (power !== null) {
            const powerOff = power === 'off';
            const justPoweredOff = powerOff && !this.powerOff;
            this.powerOff = powerOff;
            if (powerOff) {
                this.automaticHold = false;
                this.engineCandidate = null;
                if (session && justPoweredOff) this.finish('head unit powered off', false);
                return;
            }
        }
        if (driveState !== null) {
            this.engineCandidate = null;
            if (driveState === 'parked' || driveState === 'ending') {
                this.automaticHold = false;
                if (session && (session.sawReady || ending)) this.finish('drive ended', false);
            } else if (ready) this.maybeStart('drive ready', now);
            return;
        }
        if (!this.settings.automatic) return;
        const state = engine.state === 'live' && ['off', 'running'].includes(engine.value) ? engine.value : null;
        if (!state) { this.engineCandidate = null; return; }
        if (session && state === 'running') session.sawEngineRunning = true;
        const candidate = this.engineCandidate;
        if (!candidate || candidate.state !== state || candidate.epoch !== engine.epoch) {
            this.engineCandidate = { state, since: now, epoch: engine.epoch, receivedMono: engine.receivedMono };
            return;
        }
        const delay = state === 'off' ? ENGINE_SESSION.stopMs : ENGINE_SESSION.startMs;
        if (now - candidate.since < delay || engine.receivedMono <= candidate.receivedMono) return;
        if (state === 'off') {
            this.automaticHold = false;
            if (session && session.sawEngineRunning) this.finish('engine stopped', false);
        } else this.maybeStart('engine running', now);
    }
    maybeStart(reason, now) {
        if (this.session || !this.settings.automatic || this.automaticHold || now < this.nextAutomaticStart) return;
        this.nextAutomaticStart = now + CHECKPOINT_MS;
        this.start(reason);
    }
    service() {
        if (this.closed) return;
        const now = mono();
        try { this.observeVehicle(now); } catch (error) { this.log.warn(error); }
        if (!this.pending.size || now < this.retryAt) return;
        this.retryAt = now + CHECKPOINT_MS;
        const session = this.pending.values().next().value, trip = session.summary;
        this.pending.delete(trip.id);
        if (this.checkpoint(session)) {
            this.indexDirty = true;
            this.changed({ type: 'stored', trip });
        } else {
            // Rotate the queue so a bad trip directory cannot delay the other saves.
            this.pending.set(trip.id, session);
        }
    }

    start(reason = 'manual') {
        if (this.closed) throw new Error('Recorder is closed');
        if (this.session) return this.session.summary;
        const summary = this.storage.create(this.settings), now = mono();
        summary.startReason = reason;
        if (this.settings.automatic) summary.engineSessionPolicy = Object.assign({}, ENGINE_SESSION);
        const session = {
            summary, startedMono: now, lastFlush: now, previous: null, buffer: [], staged: [], bufferBytes: 0,
            segment: 0, gapBefore: false, initialized: false, sampleStorageFull: false, saveError: '', sampleError: '',
            sawReady: this.driveState === 'ready', sawEngineRunning: reason === 'engine running',
        };
        this.session = session;
        this.engineCandidate = null;
        this.sources.fuel.beginRecording(now);
        this.syncSources();
        this.timer = setInterval(() => this.tick(), C.SAMPLE_MS);
        if (this.timer.unref) this.timer.unref();
        this.changed({ type: 'start', trip: summary });
        this.tick();
        return summary;
    }
    tick(flush = true) {
        const session = this.session;
        if (!session) return;
        const now = mono(), s = session.summary;
        try {
            const recordedMs = Math.max(0, now - session.startedMono);
            const row = { schemaVersion: 2, segment: s.id + ':' + session.segment, recordedMs, elapsedMs: recordedMs, wallAt: Date.now() };
            this.sources.fuel.measurements.drain(row);
            row.values = this.sources.sample(now, false);
            const peak = this.sources.takeRpmPeak();
            if (peak !== null) row.values.rpm.peak = peak;
            const interval = C.accept(s.stats, session.previous, row, s.policy);
            row.distanceMiles = interval.distance !== null ? s.stats.distanceMiles : null;
            if (interval.distance !== null && interval.distanceMs > 0) {
                row.distanceStartMs = interval.distanceStartMs;
                row.distanceEndMs = interval.distanceEndMs;
                row.distanceIntervals = interval.distanceIntervals;
            }
            const points = interval.fuelPoints, latest = points && points[points.length - 1];
            row.mpg = latest ? latest.mpg : null;
            if (latest) { row.mpgRecordedMs = latest.recordedMs; row.mpgWindowMs = latest.windowMs; }
            session.previous = row;
            // Leave room to mark this as a gap if older buffered samples are dropped.
            let size = Infinity;
            try { size = Buffer.byteLength(JSON.stringify(row)) + 32; }
            catch (error) { if (!session.gapBefore) this.log.warn(error); }
            if (size <= CHUNK_LIMIT) {
                s.lastWallAt = row.wallAt;
                s.timelineMs = row.elapsedMs;
                if (session.gapBefore) row.gapBefore = true;
                session.buffer.push({ row, size });
                session.bufferBytes += size;
                session.gapBefore = false;
                trimBuffer(session, MAX_BUFFERED_ROWS, MAX_BUFFERED_BYTES);
            } else {
                s.samplesOmitted = (s.samplesOmitted || 0) + 1;
                session.gapBefore = true;
            }
            session.sampleError = '';
            this.changed({ type: 'sample', trip: s, row, fuelPoints: points });
        } catch (error) {
            if (session.sampleError !== error.message) this.log.warn(error);
            session.sampleError = error.message;
            session.segment++;
            s.samplesOmitted = (s.samplesOmitted || 0) + 1;
            this.changed();
        }
        if (flush && (session.buffer.length >= 64 && !session.saveError ||
            now - session.lastFlush >= CHECKPOINT_MS)) this.checkpoint(session);
    }
    flushSamples(session) {
        const s = session.summary;
        while (session.staged.length) {
            const batch = session.staged[0];
            const sequence = s.sequence + 1;
            if (this.storage.chunk(s.id, sequence, batch) === false) {
                if (!session.sampleStorageFull) this.log.warn('Trip sample storage full. Saving totals for ' + s.id);
                session.sampleStorageFull = true;
                trimBuffer(session, 0, 0);
                break;
            }
            session.sampleStorageFull = false;
            s.sequence = sequence;
            session.staged.shift();
            session.bufferBytes -= batch.data.length;
        }
    }
    checkpoint(session) {
        const s = session.summary;
        session.lastFlush = mono();
        try {
            stage(session);
            // Parked sessions never consume quota or evict a previous drive.
            if (!(s.stats.distanceMiles > 0)) return true;
            if (!session.initialized && s.status === 'recording' && this.storage.opening &&
                session.bufferBytes < MAX_BUFFERED_BYTES / 2 && session.lastFlush - session.startedMono < 30000) return true;
            try { this.persist(session); }
            catch (error) {
                if (!this.storage.fallback(s)) throw error;
                this.storage.reportFallback(error);
                session.initialized = false;
                this.persist(session);
            }
            session.saveError = '';
            return true;
        } catch (error) {
            const reason = storageFull(error) ? 'storage full' : error.code || error.message;
            if (session.saveError !== reason) this.log.warn(error);
            session.saveError = reason;
            return false;
        }
    }
    persist(session) {
        const s = session.summary;
        const snapshot = () => this.storage.save(Object.assign({}, s, { status: 'recording', endedAt: null,
            samplesOmitted: (s.samplesOmitted || 0) + session.staged.reduce((total, batch) => total + batch.count, 0) }));
        if (!session.initialized) {
            this.storage.prepare(s.id);
            // Make the measured totals recoverable even if power is lost
            // between the first sample write and the summary replacement.
            snapshot();
            session.initialized = true;
        }
        try { this.flushSamples(session); }
        catch (error) {
            // Only the on-disk snapshot counts the still-buffered rows as missing.
            snapshot();
            throw error;
        }
        this.storage.save(s);
    }
    finish(reason = 'manual', takeSample = true) {
        const session = this.session;
        if (!session) return null;
        clearInterval(this.timer);
        this.timer = null;
        const measurements = this.sources.fuel.measurements;
        if (takeSample || measurements.ready.length || measurements.readings.length || measurements.failures.length) this.tick(false);
        this.sources.fuel.endRecording();

        const s = session.summary;
        s.status = 'finished';
        s.endedAt = s.lastWallAt || s.startedAt;
        s.finishReason = reason;
        const fuelPoints = finishFuel(s.stats, s.policy);
        session.previous = null;
        this.session = null;
        this.engineCandidate = null;
        if (reason === 'manual' && this.settings.automatic) this.automaticHold = true;
        else this.nextAutomaticStart = mono() + 2000;

        if (!(s.stats.distanceMiles > 0)) {
            this.syncSources();
            this.changed({ type: 'discard' });
            return null;
        }
        if (this.checkpoint(session)) this.indexDirty = true;
        else {
            if (!this.pending.size) this.retryAt = mono() + CHECKPOINT_MS;
            this.pending.set(s.id, session);
            let excess = Array.from(this.pending.values()).reduce((total, item) => total + item.bufferBytes, 0) - MAX_PENDING_BYTES;
            for (const item of this.pending.values()) {
                if (excess <= 0) break;
                excess -= trimBuffer(item, MAX_BUFFERED_ROWS, Math.max(0, item.bufferBytes - excess));
            }
        }
        this.syncSources();
        this.changed({ type: 'finish', trip: s, reason, fuelPoints });
        return s;
    }
    notice() {
        const waiting = this.session && this.session.saveError ? this.session : this.pending.values().next().value;
        if (waiting) return 'Trip save pending (' + waiting.saveError + '). Retrying.';
        if (this.session && this.session.sampleStorageFull) return 'Sample storage full. Saving trip totals.';
        if (this.session && this.session.sampleError) return 'Some samples unavailable. Still recording.';
        return '';
    }

    history() {
        const activeId = this.active && this.active.id;
        try {
            this.storedHistory = this.storage.history(activeId, true);
            this.historyError = '';
            if (this.indexDirty) {
                this.indexDirty = false;
                this.storage.index(this.storedHistory);
            }
        } catch (error) {
            if (this.historyError !== error.message) this.log.warn(error);
            this.historyError = error.message;
        }
        const trips = new Map(this.storedHistory.map((s) => [s.id, s]));
        for (const session of this.pending.values()) trips.set(session.summary.id, session.summary);
        trips.delete(activeId);
        return Array.from(trips.values()).sort((a, b) => b.startedAt - a.startedAt);
    }
    pendingSamples(id) {
        const session = this.pending.get(id);
        return session ? { onDisk: session.initialized, staged: session.staged.slice(),
            rows: session.buffer.map((sample) => sample.row) } : { onDisk: true, rows: [] };
    }
    saved(id) {
        if (this.active && this.active.id === id) throw new Error('This trip is still recording');
        const pending = this.pending.get(id);
        return pending ? pending.summary : ended(this.storage.read(id));
    }
    updateSaved(id, change) {
        const summary = this.saved(id), next = Object.assign({}, summary, change(summary)), pending = this.pending.get(id);
        if (pending) pending.summary = next;
        else {
            this.storage.save(next);
            this.indexDirty = true;
            this.storedHistory = this.storedHistory.map((trip) => trip.id === id ? next : trip);
        }
        return next;
    }
    edit(id, name, annotation) {
        if (!name.trim() || name.length > 48 || annotation.length > 160) throw new Error('Enter a name of 1–48 characters and a note of up to 160');
        return this.updateSaved(id, () => ({ name: name.trim(), annotation: annotation.trim() }));
    }
    favorite(id) {
        return this.updateSaved(id, (trip) => ({ favorite: !trip.favorite }));
    }
    deleteTrips(ids, protectFavorites) {
        let deleted = 0;
        const failures = [];
        for (const id of new Set(ids)) {
            try {
                if (this.pending.has(id)) throw new Error('Trip is still being saved');
                const trip = this.saved(id);
                if (protectFavorites && !bulkDeletable(trip)) throw new Error('Trip is protected from bulk deletion');
                this.storage.remove(id, protectFavorites);
                this.storedHistory = this.storedHistory.filter((s) => s.id !== id);
                this.indexDirty = true;
                deleted++;
            } catch (error) { failures.push(error); }
        }
        return { deleted, failures };
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        clearInterval(this.serviceTimer);
        try {
            this.finish('app closed', false);
            for (const session of this.pending.values()) this.checkpoint(session);
        } finally {
            this.storage.close();
            this.sources.close();
        }
    }
}

module.exports = { Recorder };
