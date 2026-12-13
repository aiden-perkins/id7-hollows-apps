'use strict';
const { fuelSnapshot } = require('./fuel_accounting');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const C = require('./calculations');
const { validId, sampleFile, openFlash, openDisk } = require('./recording_store');

const bulkDeletable = (s) => !s.demo && s.status !== 'recording' && s.favorite !== true;
const CHUNK_LIMIT = 1024 * 1024;
const SUMMARY_RESERVE_BYTES = 2 * 1024 * 1024;
const WRITE_HEADROOM = 128 * 1024;
// Some Node/libuv versions expose Linux EDQUOT (-122) as an unknown system error.
const storageFull = (error) => error.code === 'ENOSPC' || error.code === 'EDQUOT' ||
    error.errno === -122 || error.code === 'Unknown system error -122';
const STALE_FINISH = 'recording interrupted';
function token() { return crypto.randomBytes(6).toString('hex'); }
function exists(file) {
    try { fs.lstatSync(file); return true; }
    catch (e) { if (e.code !== 'ENOENT') throw e; return false; }
}
function atomic(file, content) {
    const temporary = file + '.' + token() + '.tmp';
    const fd = fs.openSync(temporary, 'wx');
    try {
        try {
            fs.writeFileSync(fd, content);
            fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        fs.renameSync(temporary, file);
    } catch (error) {
        try { fs.unlinkSync(temporary); } catch (cleanupError) { /* Keep the original write error. */ }
        throw error;
    }
}
const writeJson = (file, value) => atomic(file, JSON.stringify(value, null, 2) + '\n');
const chunkSequence = (name) => Number(name.slice(8, 17));

function pack(rows) {
    const content = Buffer.from(rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    if (content.length > CHUNK_LIMIT) throw new Error('Sample batch exceeds 1 MiB');
    const packed = zlib.gzipSync(content, { level: 6 });
    const gzip = packed.length < content.length;
    return { gzip, data: gzip ? packed : content, count: rows.length };
}

async function unpack(batch) {
    const content = batch.gzip ? await gunzipChunk(batch.data) : batch.data.toString('utf8');
    return content.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function gunzipChunk(data) {
    // The head unit's Node 8 needs a streaming limit on decompressed output.
    return new Promise((resolve, reject) => {
        const unzip = zlib.createGunzip(), parts = [];
        let bytes = 0;
        unzip.on('error', reject);
        unzip.on('data', (part) => {
            bytes += part.length;
            if (bytes > CHUNK_LIMIT) {
                unzip.destroy();
                reject(new Error('Expanded sample batch exceeds 1 MiB'));
            } else parts.push(part);
        });
        unzip.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
        unzip.end(data);
    });
}

function ended(summary) {
    if (summary.status === 'finished') return summary;
    return Object.assign({}, summary, {
        status: 'finished',
        endedAt: summary.lastWallAt || summary.endedAt || summary.startedAt,
        finishReason: STALE_FINISH,
        interruptionReason: summary.interruptionReason || 'Recording ended before the final checkpoint',
    });
}

// History and Records need only these fields. Load the full policy, source
// notes, fuel tables and sample data when the driver opens a saved trip.
function overview(s) {
    const { id, name, favorite, demo, status, startedAt, endedAt, lastWallAt, finishReason, interruptionReason,
        missingWallMs, samplesOmitted, sequence, policy, stats, gaps } = s;
    const { durationMs, distanceMiles, speedMs, distanceMs, topSpeed, altitude, matchedMs, matchedMiles,
        matchedGallons, matchedMovement, movingMiles } = stats;
    return { id, name, favorite, demo, status, startedAt, endedAt, lastWallAt, finishReason, interruptionReason,
        missingWallMs, samplesOmitted, sequence, gaps, compact: true,
        policy: { calculationVersion: policy.calculationVersion, capabilities: { fuel: policy.capabilities && policy.capabilities.fuel } },
        stats: { durationMs, distanceMiles, speedMs, distanceMs, topSpeed, altitude, matchedMs, matchedMiles,
            matchedGallons, matchedMovement, movingMiles } };
}

class Storage {
    constructor(dir, appVersion) {
        this.dir = dir;
        this.appVersion = appVersion;
        this.trips = path.join(dir, 'trips');
        this.reserveFile = path.join(dir, '.trip-summary-reserve');
        this.recordFile = path.join(dir, 'trip-records.json');
        this.writing = new Map();
        this.flash = null;
        this.disk = null;
        this.errors = [];
        this.historyErrors = [];
        this.settingsBlocked = false;
        this.indexBlocked = false;
    }
    warn(message) {
        if (!this.errors.includes(message)) this.errors = this.errors.slice(-9).concat(message);
    }
    // Only the head-unit background recorder calls this. Reading an exported
    // trip on a computer must never create folders or probe the host's HDD.
    connect(log, changed) {
        this.log = log;
        const refresh = async () => {
            if (this.checking || this.closed) return;
            this.checking = true;
            try {
                if (!this.disk) {
                    this.opening = true;
                    const disk = await openDisk(this.dir);
                    this.scanning = disk;
                    if (!this.closed) await disk.scan((s, id) => overview(this.validate(s, id)));
                    if (this.closed) return;
                    disk.check();
                    this.disk = disk;
                    this.scanning = null;
                    if (this.flash) this.flash.candidates = null;
                    changed();
                }
                await this.disk.refresh();
                this.fallbackReason = '';
            } catch (error) {
                if (this.disk) {
                    this.disk.free = 0;
                    // A failed df still allows history reads. Retire a stale
                    // pin only after any in-progress writer has switched off it.
                    try { this.disk.check(); }
                    catch (e) {
                        if (!Array.from(this.writing.values()).includes(this.disk)) {
                            this.disk.close();
                            this.disk = null;
                            changed();
                        }
                    }
                }
                this.reportFallback(error);
            } finally {
                if (this.scanning) this.scanning.close();
                this.scanning = null;
                this.opening = this.checking = false;
            }
        };
        refresh();
        this.timer = setInterval(refresh, 60000);
        this.timer.unref();
    }
    reportFallback(error) {
        if (this.log && this.fallbackReason !== error.message) this.log.warn('Trip recording on flash: ' + error.message);
        this.fallbackReason = error.message;
    }
    close() {
        this.closed = true;
        if (this.timer) clearInterval(this.timer);
        if (this.disk) this.disk.close();
        if (this.scanning) this.scanning.close();
    }
    tripDirectory() {
        if (!fs.lstatSync(this.trips).isDirectory()) throw new Error('Trip storage is not a regular directory');
        return this.trips;
    }
    hasSummaryReserve() {
        try {
            const info = fs.lstatSync(this.reserveFile);
            if (!info.isFile() || info.nlink !== 1 || info.size !== SUMMARY_RESERVE_BYTES ||
                process.getuid && info.uid !== process.getuid()) throw new Error('Unexpected trip summary reserve');
            return true;
        } catch (error) {
            if (error.code === 'ENOENT') return false;
            throw error;
        }
    }
    writeFlash(write, { metadata = false, rolling = false } = {}) {
        // Other app files also consume the OS quota. Retry only after actually
        // freeing space, and never recursively prune to write a record winner.
        for (;;) {
            try { return write(); }
            catch (error) {
                if (!storageFull(error)) throw error;
                if (metadata && this.hasSummaryReserve()) fs.unlinkSync(this.reserveFile);
                else if (!rolling || !this.flash || !this.pruneOldest(this.flash)) throw error;
            }
        }
    }
    flashVolume() {
        if (this.flash) {
            this.flash.check();
            return this.flash;
        }
        this.writeFlash(() => {
            try { fs.mkdirSync(this.trips, 0o700); } catch (error) { if (error.code !== 'EEXIST') throw error; }
        }, { metadata: true });
        this.flash = openFlash(this.trips);
        return this.flash;
    }
    begin(volume, id) {
        volume.check();
        fs.accessSync(volume.dir, fs.constants.W_OK | fs.constants.X_OK);
        const dir = path.join(volume.dir, id);
        if (exists(dir)) throw new Error('Trip already exists; original preserved');
        this.reserve(volume, WRITE_HEADROOM, true);
        if (volume.disk) fs.mkdirSync(dir, 0o700);
        else this.writeFlash(() => fs.mkdirSync(dir, 0o700), { metadata: true, rolling: true });
        volume.created(id);
        this.writing.set(id, volume);
    }
    prepare(id) {
        if (!validId(id)) throw new Error('Invalid trip ID');
        if (this.writing.has(id)) return;
        if (exists(path.join(this.trips, id)) || this.disk && this.disk.entries.has(id))
            throw new Error('Trip already exists; original preserved');
        if (this.disk) {
            try { this.begin(this.disk, id); return; }
            catch (error) { this.reportFallback(error); }
        }
        this.begin(this.flashVolume(), id);
    }
    fallback(summary) {
        if (!this.disk || this.writing.get(summary.id) !== this.disk) return false;
        // Never move or truncate a live drive. Continue its sequence on flash,
        // keeping the original fuel ledger, timestamps and HDD prefix intact.
        this.begin(this.flashVolume(), summary.id);
        summary.hddChunks = summary.sequence;
        const prefix = this.disk.entries.get(summary.id);
        summary.hddSignature = prefix.samples;
        summary.hddSummary = prefix.summary || null;
        return true;
    }
    settings() {
        const defaults = { schemaVersion: 1, units: 'US', precision: 3, dateFormat: 'US12',
            automatic: true, smoothing: true, speedBands: Array.from({ length: 20 }, (_, i) => 10 + i * 10) };
        try {
            const file = path.join(this.dir, 'settings.json'), info = fs.lstatSync(file);
            if (!info.isFile() || info.size > CHUNK_LIMIT) throw new Error('Unsupported settings file');
            const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('Unsupported settings file');
            const s = Object.assign({}, defaults, saved);
            if (s.schemaVersion !== 1 || s.units !== 'US' || s.precision !== 3 || s.dateFormat !== 'US12' ||
                typeof s.automatic !== 'boolean' || typeof s.smoothing !== 'boolean' ||
                !Array.isArray(s.speedBands) || (s.speedBands.length < 1 || s.speedBands.length > 64) ||
                !s.speedBands.every((v, i) => Number.isFinite(v) && v > 1 && v <= 250 && (!i || v > s.speedBands[i - 1]))) throw new Error('Unsupported or invalid settings');
            // Apply the requested bands to future recordings; saved trip policies remain immutable.
            return Object.assign(defaults, { automatic: s.automatic, smoothing: s.smoothing });
        } catch (e) {
            if (e.code !== 'ENOENT') {
                this.settingsBlocked = !e.code;
                this.warn('Settings preserved: ' + e.message);
            }
            return defaults;
        }
    }
    saveSettings(value) {
        if (this.settingsBlocked) throw new Error('Saved settings are malformed or unsupported and have been preserved');
        const file = path.join(this.dir, 'settings.json');
        let saved = {};
        try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        writeJson(file, Object.assign({}, saved, value));
    }
    volume(id) {
        if (!validId(id)) throw new Error('Invalid trip ID');
        if (this.writing.has(id)) return this.writing.get(id);
        if (this.disk && this.disk.entries.has(id) && !exists(path.join(this.trips, id, 'summary.json'))) return this.disk;
        return this.flash;
    }
    directory(id, volume = this.volume(id)) {
        if (!validId(id)) throw new Error('Invalid trip ID');
        if (volume) volume.check();
        const dir = path.join(volume ? volume.dir : this.tripDirectory(), id);
        const st = fs.lstatSync(dir);
        if (!st.isDirectory() || volume && (st.dev !== volume.dev || process.getuid && st.uid !== process.getuid()))
            throw new Error('Unsafe trip storage path');
        return dir;
    }
    read(id, volume = this.volume(id)) {
        const dir = this.directory(id, volume);
        const file = path.join(dir, 'summary.json');
        const info = fs.lstatSync(file);
        if (!info.isFile() || info.size > CHUNK_LIMIT) throw new Error('Unsupported trip summary file');
        return this.validate(JSON.parse(fs.readFileSync(file, 'utf8')), id);
    }
    validate(s, id) {
        if (!s || ![1, 2].includes(s.schemaVersion) || s.id !== id || !s.policy || ![1, 2, 3, 4, 5, 6].includes(s.policy.calculationVersion) ||
            !s.stats || !Number.isFinite(s.stats.durationMs) || s.stats.durationMs < 0 ||
            !['recording', 'finished', 'interrupted'].includes(s.status) || typeof s.name !== 'string' ||
            s.favorite !== undefined && typeof s.favorite !== 'boolean' ||
            !Number.isFinite(s.startedAt) || !Array.isArray(s.gaps)) throw new Error('Invalid or unsupported trip summary; preserved');
        if (s.policy.calculationVersion === 2 && (!Number.isFinite(s.stats.distanceMs) || s.stats.distanceMs < 0 ||
            !Number.isFinite(s.stats.movingDistanceMs) || s.stats.movingDistanceMs < 0 ||
            !['gpsMaxGapMs', 'gpsMaxMph', 'gpsSpeedToleranceMph', 'gpsJumpSlackMeters'].every((k) => Number.isFinite(s.policy[k]) && s.policy[k] > 0) ||
            !Array.isArray(s.policy.speedBands))) throw new Error('Invalid GPS calculation policy; preserved');
        if (s.policy.calculationVersion >= 3 && (!Number.isFinite(s.stats.distanceMs) || s.stats.distanceMs < 0 ||
            !Number.isFinite(s.stats.movingDistanceMs) || s.stats.movingDistanceMs < 0 ||
            !Number.isFinite(s.policy.maxIntervalMs) || s.policy.maxIntervalMs <= 0 ||
            !Array.isArray(s.policy.speedBands))) throw new Error('Invalid vehicle-speed calculation policy; preserved');
        if (s.policy.calculationVersion >= 5 && (!(s.policy.fuelSettleMs > 0) || !Number.isFinite(s.policy.fuelSettleMs) ||
            s.policy.rollingMpgSeconds !== 60)) throw new Error('Invalid fuel calculation policy; preserved');
        if (s.hddChunks !== undefined && (!Number.isSafeInteger(s.hddChunks) || s.hddChunks < 0 ||
            !Number.isSafeInteger(s.sequence) || s.hddChunks > s.sequence)) throw new Error('Invalid HDD sample count');
        return s;
    }
    history(activeId, compact = false) {
        const result = [], errors = [];
        let names;
        try { names = fs.readdirSync(this.tripDirectory()); }
        catch (error) { if (error.code !== 'ENOENT') throw error; names = []; }
        const flashIds = new Set(names);
        const ids = new Set(flashIds);
        if (this.disk) for (const id of this.disk.entries.keys()) ids.add(id);
        for (const id of ids) {
            if (id === activeId || !validId(id)) continue;
            const cached = compact && this.disk && !flashIds.has(id) && this.disk.entries.get(id);
            try { result.push(ended(cached && cached.overview || this.read(id))); }
            catch (error) { if (error.code !== 'ENOENT') errors.push(id + ': ' + error.message); }
        }
        this.historyErrors = errors;
        return result.sort((a, b) => b.startedAt - a.startedAt);
    }
    archived() {
        if (!exists(this.recordFile)) return [];
        const info = fs.lstatSync(this.recordFile);
        if (!info.isFile() || info.nlink !== 1 || info.size > 8 * CHUNK_LIMIT ||
            process.getuid && info.uid !== process.getuid()) throw new Error('Unsupported records file');
        const saved = JSON.parse(fs.readFileSync(this.recordFile, 'utf8'));
        if (!saved || saved.schemaVersion !== 1 || !Array.isArray(saved.trips) || saved.trips.length > 7 ||
            !saved.trips.every((s) => s && validId(s.id) && this.validate(s, s.id).status === 'finished'))
            throw new Error('Unsupported trip records; preserved');
        return saved.trips;
    }
    preserveRecords(trip) {
        // Records used to depend entirely on History. Save only the winning
        // summaries of rolled trips, using the same coverage and tie rules.
        const archived = this.archived().filter((s) => s.id !== trip.id);
        const winners = require('./view').records(archived.concat(trip));
        const trips = Array.from(new Set(winners.map((r) => r.trip).filter(Boolean)));
        if (trips.includes(trip)) this.writeFlash(() =>
            atomic(this.recordFile, JSON.stringify({ schemaVersion: 1, trips }) + '\n'), { metadata: true });
    }
    recordHistory(history) {
        const present = new Set(history.map((s) => s.id));
        try {
            return history.concat(this.archived().filter((s) => !present.has(s.id)).map((s) => Object.assign(s, { archived: true })));
        } catch (error) {
            this.warn('Trip records unavailable: ' + error.message);
            return history;
        }
    }
    index(summaries) {
        if (this.indexBlocked) return;
        try {
            const file = path.join(this.flashVolume().dir, 'index.json');
            let previous;
            try {
                const info = fs.lstatSync(file);
                if (!info.isFile() || info.size > CHUNK_LIMIT) throw new Error('Unsupported index file');
                previous = fs.readFileSync(file, 'utf8');
            } catch (error) {
                if (error.code && error.code !== 'ENOENT') throw error;
                if (!error.code) {
                    this.indexBlocked = true;
                    this.warn('Trip index preserved: ' + error.message);
                    return;
                }
            }
            if (previous !== undefined) {
                try {
                    const index = JSON.parse(previous);
                    if (!index || ![1, 2].includes(index.schemaVersion) || !Array.isArray(index.trips)) throw new Error('Unsupported index schema');
                } catch (error) {
                    this.indexBlocked = true;
                    this.warn('Trip index preserved: ' + error.message);
                    return;
                }
            }
            const trips = summaries.map((s) => ({ id: s.id, name: s.name, startedAt: s.startedAt, status: s.status, favorite: s.favorite === true }));
            const content = JSON.stringify({ schemaVersion: 2, trips }) + '\n';
            if (Buffer.byteLength(content) <= CHUNK_LIMIT) atomic(file, content);
        } catch (error) { this.warn('Trip index update failed: ' + error.message); }
    }
    create(settings) {
        const startedAt = Date.now(), id = 'trip-' + startedAt.toString(36) + '-' + token();
        const summary = { schemaVersion: 2, id, name: 'Trip ' + new Date(startedAt).toISOString(), annotation: '', favorite: false,
            status: 'recording', startedAt, endedAt: null, updatedAt: startedAt, sequence: 0,
            policy: C.policy(settings), gaps: [], missingWallMs: 0, lastWallAt: null, timelineMs: 0,
            sources: require('./sources').DEFINITIONS, sourceNotes: require('./sources').NOTES };
        summary.stats = C.create(summary.policy);
        if (this.appVersion) summary.appVersion = this.appVersion;
        return summary;
    }
    pruneOldest(volume) {
        if (!volume.candidates) {
            const candidates = [];
            for (const [id, entry] of volume.entries) {
                if (!validId(id) || this.writing.has(id)) continue;
                try {
                    const s = !volume.disk ? this.read(id, volume) :
                        entry.overview && entry.overview.status === 'finished' ? entry.overview : this.read(id);
                    // ended() is for display only. A raw recording checkpoint
                    // or an interrupted drive is never a retention candidate.
                    if (s.status === 'finished' && bulkDeletable(s))
                        candidates.push({ id, startedAt: s.startedAt });
                } catch (e) { /* Leave unknown and unreadable trips alone. */ }
            }
            volume.candidates = candidates.sort((a, b) => b.startedAt - a.startedAt || b.id.localeCompare(a.id));
        }
        while (volume.candidates.length) {
            const { id } = volume.candidates.pop();
            if (!volume.entries.has(id) || this.writing.has(id)) continue;
            try {
                this.remove(id, true, true);
                return true;
            } catch (error) { this.warn('Trip protected: ' + error.message); }
        }
        return false;
    }
    reserve(volume, bytes, metadata = false) {
        // Leave enough space for directory growth and a simultaneous atomic
        // summary replacement. Low shared-disk space alone never prunes trips.
        const needed = bytes + WRITE_HEADROOM;
        if (!volume.hasSpace(needed)) throw new Error('Low or unverified HDD space');
        while (volume.used + needed > volume.limit) {
            if (this.pruneOldest(volume)) continue;
            if (metadata && !volume.disk) return; // the flash summary reserve
            throw Object.assign(new Error('No completed trip can be removed'), { code: 'ENOSPC' });
        }
    }
    save(summary) {
        const updatedAt = Date.now(), id = summary.id;
        const volume = this.volume(id) || this.flashVolume();
        const file = path.join(this.directory(id, volume), 'summary.json');
        const saved = Object.assign({}, summary, { updatedAt });
        const item = volume.entries.get(id);
        if (!item) throw new Error('Trip directory changed');
        if (volume.disk && saved.status === 'finished' && this.writing.has(id)) {
            saved.sampleUsage = { bytes: item.bytes - item.directoryBytes - item.summaryBytes, signature: item.samples };
        }
        // The rolling MPG window is scratch space for the active calculation.
        if (saved.policy.calculationVersion >= 5) saved.stats = fuelSnapshot(saved.stats);
        else if (saved.stats.economyWindow) saved.stats = Object.assign({}, saved.stats, { economyWindow: [] });
        const content = JSON.stringify(saved) + '\n', bytes = Buffer.byteLength(content);
        if (bytes > CHUNK_LIMIT) throw new Error('Summary exceeds 1 MiB');
        if (this.writing.has(id)) this.reserve(volume, bytes, true);
        else if (volume.disk && (volume.used + bytes > volume.limit || !volume.hasSpace(bytes + WRITE_HEADROOM)))
            throw new Error('Low or unverified HDD space');
        if (volume.disk) atomic(file, content);
        else this.writeFlash(() => atomic(file, content), { metadata: true, rolling: this.writing.has(id) });
        volume.written(id, 'summary.json');
        if (volume.disk) item.overview = overview(saved);
        if (saved.status === 'finished') {
            this.writing.delete(id);
            volume.candidates = null;
            if (this.disk && saved.hddChunks !== undefined) this.disk.candidates = null;
        }
        summary.updatedAt = updatedAt;
    }
    chunk(id, sequence, rows) {
        const volume = this.writing.get(id);
        if (!volume) throw new Error('Trip is not open for recording');
        if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > 999999999) throw new Error('Invalid sample sequence');
        const dir = this.directory(id, volume), name = 'samples-' + String(sequence).padStart(9, '0') + '.jsonl';
        const file = path.join(dir, name);
        if (exists(file) || exists(file + '.gz')) throw new Error('Sample chunk already exists; original preserved');
        const { gzip, data } = Array.isArray(rows) ? pack(rows) : rows;
        const target = gzip ? name + '.gz' : name;
        const write = () => {
            if (!volume.disk && !this.hasSummaryReserve()) atomic(this.reserveFile, Buffer.alloc(SUMMARY_RESERVE_BYTES));
            atomic(path.join(dir, target), data);
        };
        try {
            this.reserve(volume, data.length);
            if (volume.disk) write();
            else this.writeFlash(write, { rolling: true });
        } catch (error) {
            if (volume.disk || !storageFull(error)) throw error;
            return false;
        }
        volume.written(id, target);
        return true;
    }
    samplePaths(id) {
        const dir = this.directory(id), paths = new Map();
        for (const name of fs.readdirSync(dir)) if (sampleFile.test(name)) paths.set(name, dir);
        const trip = this.read(id);
        if (trip.hddChunks) {
            try {
                let prefix;
                if (this.disk) {
                    const info = this.disk.entries.get(id);
                    if (!info || info.samples !== trip.hddSignature) throw new Error('HDD portion changed');
                    prefix = this.directory(id, this.disk);
                } else if (!this.timer && fs.lstatSync(path.join(this.trips, 'hdd')).isDirectory()) {
                    // mgu download places the private HDD root beside flash trips.
                    prefix = path.join(this.trips, 'hdd', id);
                    if (!fs.lstatSync(prefix).isDirectory()) throw new Error('Unsafe exported HDD trip');
                }
                if (prefix) for (const name of fs.readdirSync(prefix)) {
                    if (sampleFile.test(name) && chunkSequence(name) <= trip.hddChunks) paths.set(name, prefix);
                }
            } catch (error) { this.warn('HDD samples unavailable: ' + error.message); }
        }
        return { paths, expected: trip.sequence };
    }
    chunkNames(id) {
        return Array.from(this.samplePaths(id).paths.keys()).sort();
    }
    async samples(id, visit, names, cancelled = () => false) {
        const { paths, expected } = this.samplePaths(id);
        if (!names) names = Array.from(paths.keys()).sort();
        let last = null, skipped = 0, sequence = 0, gap = false;
        for (const name of names) {
            await new Promise((resolve) => setImmediate(resolve));
            if (cancelled()) break;
            const next = chunkSequence(name);
            if (last && next === sequence && !gap) continue;
            if (next > sequence + 1) {
                skipped += next - sequence - 1;
                gap = true;
            }
            sequence = next;
            let rows;
            try {
                if (!paths.has(name)) throw new Error('Missing sample chunk');
                const file = path.join(paths.get(name), name);
                const info = fs.lstatSync(file);
                if (!info.isFile() || info.size > CHUNK_LIMIT) throw new Error('Unsupported sample chunk');
                const data = fs.readFileSync(file);
                rows = await unpack({ data, gzip: name.endsWith('.gz') });
                if (cancelled()) break;
                if (!rows.length) throw new Error('Empty sample chunk');
                let previous = last;
                for (const row of rows) {
                    if (!row || ![1, 2].includes(row.schemaVersion) || !Number.isFinite(row.recordedMs) || !Number.isFinite(row.elapsedMs) ||
                        !Number.isFinite(row.wallAt) || typeof row.segment !== 'string' || !row.values ||
                        !['gps', 'speed', 'rpm', 'gear', 'fuel'].every((k) => row.values[k] && typeof row.values[k].state === 'string') ||
                        row.recordedMs < 0 || previous && (row.recordedMs < previous.recordedMs || row.elapsedMs < previous.elapsedMs)) throw new Error('Invalid sample timeline');
                    previous = row;
                }
            } catch (error) {
                skipped++;
                gap = true;
                continue;
            }
            for (const row of rows) {
                if (gap) row.gapBefore = true;
                visit(row);
                last = row;
                gap = false;
            }
        }
        if (!cancelled() && Number.isSafeInteger(expected) && expected > sequence) skipped += expected - sequence;
        return skipped;
    }
    remove(id, protectFavorites, rolling = false) {
        if (this.writing.has(id)) throw new Error('Trip is still being saved');
        const volume = this.volume(id) || this.flashVolume(), summary = this.read(id, volume);
        if (summary.status === 'recording') throw new Error('Trip has an open recording checkpoint');
        if (rolling && (summary.status !== 'finished' || summary.finishReason === STALE_FINISH ||
            summary.interruptionReason || !Number.isFinite(summary.endedAt) ||
            !Number.isSafeInteger(summary.sequence) || summary.sequence < 0)) throw new Error('Trip is not complete');
        if (protectFavorites && !bulkDeletable(summary)) throw new Error('Trip is protected from bulk deletion');
        const parts = [volume.inspect(id, rolling)];
        if (rolling) {
            const samples = parts[0].names.filter((n) => sampleFile.test(n)), offset = summary.hddChunks || 0;
            if (samples.length + offset !== summary.sequence || samples.some((n, i) => chunkSequence(n) !== offset + i + 1))
                throw new Error('Unexpected sample sequence');
        }
        if (summary.hddChunks !== undefined) {
            // Only the final flash summary can authorize removing a split drive.
            // Never drop its prefix while the other half cannot be verified.
            if (!this.disk || volume.disk) throw new Error('HDD portion unavailable');
            const prefix = this.disk.inspect(id, rolling);
            if (prefix.info.samples !== summary.hddSignature || (prefix.info.summary || null) !== summary.hddSummary)
                throw new Error('HDD portion changed');
            if (prefix.info.summary) {
                const s = this.read(id, this.disk);
                if (s.status !== 'recording' || s.startedAt !== summary.startedAt || s.favorite || s.demo ||
                    s.sequence > summary.hddChunks) throw new Error('Conflicting HDD trip');
            }
            if (prefix.names.some((n) => sampleFile.test(n) && chunkSequence(n) > summary.hddChunks))
                throw new Error('HDD trip has newer samples');
            parts.unshift(prefix);
        } else if (volume.disk ? exists(path.join(this.trips, id)) : this.disk && this.disk.entries.has(id)) {
            throw new Error('Duplicate trip ID');
        }
        if (rolling) this.preserveRecords(summary);
        // Hide each verified directory first. If the second rename fails,
        // restore the first before attempting any file cleanup.
        const moved = [];
        try {
            for (const part of parts) {
                part.removed = path.join(part.volume.dir, '.deleted-' + id + '-' + token());
                fs.renameSync(part.dir, part.removed);
                moved.push(part);
            }
        } catch (error) {
            for (const part of moved) fs.renameSync(part.removed, part.dir);
            throw error;
        }
        for (const part of parts) {
            let removed = false;
            try {
                for (const name of part.names) fs.unlinkSync(path.join(part.removed, name));
                fs.rmdirSync(part.removed);
                removed = true;
            } catch (e) {
                this.warn('Trip removed from History. File cleanup incomplete: ' + e.message);
            }
            part.volume.forget(id, removed);
        }
        if (rolling && this.onRoll) this.onRoll(id);
    }
    usage() {
        this.usageIncomplete = !!this.opening;
        const flash = exists(this.trips) ? this.flashVolume().used : 0;
        return flash + (this.disk ? this.disk.used : 0);
    }
}
module.exports = { Storage, validId, bulkDeletable, ended, STALE_FINISH, chunkSequence, CHUNK_LIMIT, storageFull, pack, unpack };
