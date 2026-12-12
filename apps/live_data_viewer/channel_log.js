'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const { definitions, sourceKey } = require('./definitions');
const { openStore, emergencyStore } = require('./recording_store');

const SAMPLE_HEADER = 'timestamp_ms,channel,source,delivery,state,raw_value,value,unit\n';
const SUMMARY_HEADER = 'channel,name,source,unit,valid_samples,rejected_samples,min,max,raw_min,raw_max\n';
const FLUSH_BYTES = 256 * 1024, MAX_PENDING_BYTES = 1024 * 1024;
const MOTION_GRACE_SECONDS = 15;
const zipOptions = { level: 6 };
const gzip = promisify(zlib.gzip), write = promisify(fs.write), writeFile = promisify(fs.writeFile);
const names = new Map(definitions.map((d) => [d.id, d.name]));
names.set('ethanolPct', 'Ethanol content');
names.set('frequency_hz', 'Ethanol sensor frequency');

function csv(value) {
    if (value == null) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}
function row(fields) { return fields.map(csv).join(',') + '\n'; }
function hex(value) { return '0x' + value.toString(16).toUpperCase(); }

class ChannelLog {
    constructor(dataDir, onError, appId, report = () => {}) {
        this.dataDir = dataDir;
        this.onError = onError;
        this.report = report;
        this.store = null;
        this.closed = false;
        this.failed = false;
        this.flushing = false;
        this.keep = false;
        this.lastStationary = null;
        this.distances = new Map();
        this.started = null;
        this.resetPart();
        openStore(dataDir, appId, () => this.closed || this.stagedBytes >= MAX_PENDING_BYTES).then((store) => {
            if (this.closed) { store.close(); return; }
            this.store = store;
            if (store.fallback) this.reportFlash(store.fallback);
            else if (store.disk) report('Channel recording: HDD, 10 GiB limit');
            this.flush();
        }).catch((e) => this.fail(e));
        this.timer = setInterval(() => this.flush(), 2000);
        this.timer.unref();
    }
    resetPart() {
        this.fd = null;
        this.groups = new Map();
        this.pending = [SAMPLE_HEADER];
        this.pendingBytes = SAMPLE_HEADER.length;
        this.staged = [];
        this.staging = null;
        this.stagedBytes = 0;
        this.position = 0;
        this.batch = null;
        this.summaryDue = 0;
        this.summaryDirty = false;
    }
    reportFlash(reason) {
        this.report('Channel recording: flash, 96 MiB limit. ' + reason, true);
    }
    openPart() {
        if (this.fd !== null) return;
        try {
            this.dir = this.store.begin();
            this.summaryFile = path.join(this.dir, 'min-max.csv');
            this.fd = fs.openSync(path.join(this.dir, 'samples.csv.gz'), 'wx', 0o600);
        } catch (e) {
            if (!this.store.disk) throw e;
            this.store.useFlash();
            this.reportFlash(e.message);
            this.openPart();
        }
    }
    motion(id, value, raw, now) {
        if (!Number.isFinite(value)) return;
        if (id === 'speed' || id.startsWith('wheelSpeed')) {
            // Wheel speeds are signed. A reverse-only trip counts too.
            if (value !== 0) this.keep = true;
            else this.lastStationary = now;
        } else if (id === 'odometer2' || id === 'odometer3') {
            // Compare the same physical source across readings, never a switch
            // between the two odometers or a change in the display units.
            const key = id + '/' + (raw && raw.unit);
            const start = this.distances.get(key);
            if (start === undefined || value < start) this.distances.set(key, value);
            else if (value > start) this.keep = true;
            else this.lastStationary = now;
        }
    }
    reading(d, r, at, model) {
        if (this.failed) return;
        try {
            const decoded = r.decoded, raw = r.raw;
            let source, rawValue, unit = decoded.unit || (decoded.state === 'live' ? '' : d.unit || '');
            if (d.dependsOn) {
                source = decoded.sampleInputs ? decoded.sampleInputs.join('+') : decoded.sourceId || d.dependsOn.join('+');
            } else {
                const address = d.diag && raw && [raw.ecu, raw.sid, raw.identifier];
                source = address && address.every(Number.isInteger) ? address.map(hex).join('/') :
                    sourceKey(d) + '/' + d.field + (d.member ? '.' + d.member : '');
                // Keep the factory trip row and its reported units together.
                rawValue = d.decoder !== 'tripComputer' && raw && d.member && raw[d.member] !== undefined ? raw[d.member] : raw;
                if (unit === 'vehicle pressure' || unit === 'vehicle temperature') {
                    const ref = unit === 'vehicle pressure' ? 'tyrePressureUnit' : 'tyreTemperatureUnit';
                    const current = model.state(model.definitions[ref]);
                    if (current.state === 'live') unit = current.value;
                }
            }
            this.sample(at, d.id, source, r.arrivalKind, rawValue, decoded.value, unit, decoded.state);
        } catch (e) { this.fail(e); }
    }
    sample(at, id, source, delivery, raw, value, unit, state = 'live') {
        if (this.closed || this.failed) return;
        try {
            if (!this.keep) {
                const now = process.uptime();
                if (this.started === null) this.started = now;
                if (state === 'live') this.motion(id, value, raw, now);
                // Keep recording if other data continues without motion evidence.
                // An idle shutdown timer alone cannot turn a parked run into a drive.
                const since = this.lastStationary === null ? this.started : this.lastStationary;
                if (now - since >= MOTION_GRACE_SECONDS) this.keep = true;
                // A bounded parked lead-in never evicts a saved drive.
                if (!this.keep && this.lastStationary !== null && this.pendingBytes >= FLUSH_BYTES) this.resetPart();
            }
            const line = row([at, id, source, delivery, state, raw, value, unit]);
            const bytes = Buffer.byteLength(line);
            if (this.pendingBytes + bytes > MAX_PENDING_BYTES) throw new Error('Storage cannot keep up with channel readings');
            this.pending.push(line);
            this.pendingBytes += bytes;
            const key = id + '\t' + source + '\t' + unit;
            let g = this.groups.get(key);
            if (!g) {
                g = { id, source, unit, valid: 0, rejected: 0, min: null, max: null, rawMin: null, rawMax: null };
                this.groups.set(key, g);
            }
            if (state === 'live') {
                g.valid++;
                if (Number.isFinite(value)) {
                    if (g.min === null || value < g.min) g.min = value;
                    if (g.max === null || value > g.max) g.max = value;
                }
                if (Number.isFinite(raw)) {
                    if (g.rawMin === null || raw < g.rawMin) g.rawMin = raw;
                    if (g.rawMax === null || raw > g.rawMax) g.rawMax = raw;
                }
            } else g.rejected++;
            this.summaryDirty = true;
            if (this.pendingBytes >= FLUSH_BYTES) this.flush();
        } catch (e) { this.fail(e); }
    }
    summary() {
        const rows = [SUMMARY_HEADER];
        for (const g of this.groups.values()) rows.push(row([g.id, names.get(g.id), g.source, g.unit, g.valid, g.rejected,
            g.min, g.max, g.rawMin, g.rawMax]));
        return rows.join('');
    }
    takePending() {
        const buffer = Buffer.from(this.pending.join(''));
        this.pending = [];
        this.pendingBytes = 0;
        return buffer;
    }
    // A cold HDD can take a while to enumerate thousands of sessions. Pack
    // complete batches off the main thread until the budget is known.
    async stage() {
        const plain = this.takePending();
        this.staging = plain;
        try {
            const packed = await gzip(plain, zipOptions);
            if (this.closed || this.staging !== plain) return;
            this.staged.push(packed);
            this.stagedBytes += packed.length;
            this.staging = null;
            if (this.stagedBytes > 2 * MAX_PENDING_BYTES) throw new Error('Channel storage took too long to open');
            this.flush();
        } catch (e) { this.fail(e); }
    }
    async writePending() {
        const batch = { plain: this.takePending(), packed: null };
        this.batch = batch;
        // Each batch is a complete gzip member. A standard gunzip reads them as one CSV.
        batch.packed = batch.plain.length ? await gzip(batch.plain, zipOptions) : Buffer.alloc(0);
        if (this.closed) return;
        if (this.staged.length) {
            batch.packed = Buffer.concat(this.staged.concat(batch.packed));
            this.staged = [];
            this.stagedBytes = 0;
        }
        const data = batch.packed;
        this.store.reserve(this.position, data.length);
        batch.reserved = true;
        let offset = 0;
        while (!this.closed && offset < data.length) {
            const { bytesWritten } = await write(this.fd, data, offset, data.length - offset, this.position + offset);
            if (!bytesWritten) throw new Error('Empty sample file write');
            offset += bytesWritten;
        }
        if (this.closed) return;
        this.position += data.length;
        this.batch = null;
    }
    async flush() {
        if (this.closed || this.failed || this.flushing || this.staging || !this.groups.size) return;
        if (!this.keep || !this.store) {
            if (this.pendingBytes >= FLUSH_BYTES && (this.keep || this.lastStationary === null)) this.stage();
            return;
        }
        const due = this.summaryDirty && process.uptime() >= this.summaryDue;
        if (!due && !this.pending.length && !this.staged.length) return;
        this.flushing = true;
        let fallback;
        try {
            this.openPart();
            const checkpoint = due ? this.summary() : null;
            if (due) this.summaryDirty = false;
            if (this.pending.length || this.staged.length) await this.writePending();
            if (!this.closed && checkpoint !== null) {
                const tmp = this.summaryFile + '.tmp';
                await writeFile(tmp, checkpoint);
                if (this.closed) { fs.unlinkSync(tmp); return; }
                fs.renameSync(tmp, this.summaryFile);
                this.summaryDue = process.uptime() + 10;
            }
            if (!this.closed && this.store.disk) {
                try { await this.store.refresh(); }
                catch (e) { fallback = e; }
            }
        } catch (e) { this.fail(e); }
        finally {
            this.flushing = false;
            if (this.closed) {
                if (this.tailFailed) fs.ftruncate(this.fd, this.position, () => fs.close(this.fd, () => {}));
                else fs.close(this.fd, () => {});
                this.store.close();
            } else if (!this.failed && (fallback || this.position >= this.store.partLimit)) {
                // Each part is independently downloadable. Even a single drive
                // longer than the entire budget can keep recording.
                try {
                    this.finishPart();
                    if (fallback) {
                        this.store.useFlash();
                        this.reportFlash(fallback.message);
                    } else this.store.finish(this.dir);
                    this.resetPart();
                } catch (e) { this.fail(e); }
            } else if (this.pendingBytes >= FLUSH_BYTES) this.flush();
        }
    }
    fail(error) {
        if (this.failed || this.closed) return;
        this.failed = true;
        setImmediate(() => { if (!this.closed) this.onError(error); });
    }
    close() {
        if (this.closed) return;
        this.closed = true;
        clearInterval(this.timer);
        try {
            if (this.fd === null) {
                if (this.failed || !this.groups.size) return;
                if (!this.keep && this.lastStationary !== null) return;
                if (!this.store) this.store = emergencyStore(this.dataDir);
                this.openPart();
            }
            this.finishPart();
        } finally {
            if (this.store && !this.flushing) this.store.close();
        }
    }
    finishPart() {
        try {
            // The kit can force process.exit shortly after shutdown. Finish the
            // bounded tail here. Rewriting an in-flight range at the same offset
            // is idempotent. Its callback owns the final close of that descriptor.
            const batches = this.staged.map((packed) => ({ packed }));
            if (this.staging) batches.push({ plain: this.staging });
            if (this.batch) batches.push(this.batch);
            if (this.pending.length) batches.push({ plain: this.takePending() });
            for (const batch of batches) {
                const buffer = batch.packed || zlib.gzipSync(batch.plain, zipOptions);
                if (!batch.reserved) this.store.reserve(this.position, buffer.length, true);
                let offset = 0;
                while (offset < buffer.length) {
                    const n = fs.writeSync(this.fd, buffer, offset, buffer.length - offset, this.position + offset);
                    if (!n) throw new Error('Empty sample file write');
                    offset += n;
                }
                this.position += buffer.length;
            }
        } catch (e) {
            this.tailFailed = true;
            // A short write or quota failure must leave the earlier gzip members readable.
            fs.ftruncateSync(this.fd, this.position);
            throw e;
        } finally {
            if (!this.flushing) {
                const fd = this.fd;
                this.fd = null;
                fs.closeSync(fd);
            }
            const tmp = this.summaryFile + '.final';
            fs.writeFileSync(tmp, this.summary());
            fs.renameSync(tmp, this.summaryFile);
        }
    }
}

module.exports = { ChannelLog };
