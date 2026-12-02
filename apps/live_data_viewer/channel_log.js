'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const { definitions, sourceKey } = require('./definitions');

const SAMPLE_HEADER = 'timestamp_ms,channel,source,delivery,state,raw_value,value,unit\n';
const SUMMARY_HEADER = 'channel,name,source,unit,valid_samples,rejected_samples,min,max,raw_min,raw_max\n';
const FLUSH_BYTES = 64 * 1024, MAX_PENDING_BYTES = 1024 * 1024;
// Leave room within the app's 128 MiB allowance for settings, summaries and the final batch.
const SAMPLE_BUDGET = 96 * 1024 * 1024;
const LIMIT_MESSAGE = '96 MiB of channel logs saved. Download and remove old recordings to continue.';
const zipOptions = { level: 1 };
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
function remainingBytes(root) {
    let remaining = SAMPLE_BUDGET;
    for (const name of fs.readdirSync(root)) {
        try { remaining -= fs.statSync(path.join(root, name, 'samples.csv.gz')).size; }
        catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e; }
    }
    if (remaining <= 0) throw new Error(LIMIT_MESSAGE);
    return remaining;
}

class ChannelLog {
    constructor(dataDir, onError) {
        const root = path.join(dataDir, 'channel-logs');
        try { fs.mkdirSync(root); } catch (e) { if (e.code !== 'EEXIST') throw e; }
        this.sampleBudget = remainingBytes(root);
        const stamp = new Date().toISOString().toLowerCase().replace(/:/g, '-');
        const dir = fs.mkdtempSync(path.join(root, stamp + '-'));
        this.summaryFile = path.join(dir, 'min-max.csv');
        this.fd = fs.openSync(path.join(dir, 'samples.csv.gz'), 'wx');
        this.onError = onError;
        this.groups = new Map();
        this.pending = [SAMPLE_HEADER];
        this.pendingBytes = SAMPLE_HEADER.length;
        this.position = 0;
        this.batch = null;
        this.closed = false;
        this.failed = false;
        this.flushing = false;
        this.summaryDue = 0;
        this.summaryDirty = true;
        this.timer = setInterval(() => this.flush(), 1000);
        this.timer.unref();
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
    async writePending() {
        const batch = { plain: this.takePending(), packed: null };
        this.batch = batch;
        // Each batch is a complete gzip member. A standard gunzip reads them as one CSV.
        batch.packed = await gzip(batch.plain, zipOptions);
        const data = batch.packed;
        let offset = 0;
        while (!this.closed && offset < data.length) {
            const { bytesWritten } = await write(this.fd, data, offset, data.length - offset, this.position + offset);
            if (!bytesWritten) throw new Error('Empty sample file write');
            offset += bytesWritten;
        }
        if (this.closed) return;
        this.position += data.length;
        this.batch = null;
        if (this.position >= this.sampleBudget) throw new Error(LIMIT_MESSAGE);
    }
    async flush() {
        if (this.closed || this.failed || this.flushing) return;
        const due = this.summaryDirty && process.uptime() >= this.summaryDue;
        if (!due && !this.pending.length) return;
        this.flushing = true;
        try {
            const checkpoint = due ? this.summary() : null;
            if (due) this.summaryDirty = false;
            if (this.pending.length) await this.writePending();
            if (!this.closed && checkpoint !== null) {
                const tmp = this.summaryFile + '.tmp';
                await writeFile(tmp, checkpoint);
                if (this.closed) { fs.unlink(tmp, () => {}); return; }
                fs.renameSync(tmp, this.summaryFile);
                this.summaryDue = process.uptime() + 10;
            }
        } catch (e) { this.fail(e); }
        finally {
            this.flushing = false;
            if (this.closed && this.tailFailed) fs.ftruncate(this.fd, this.position, () => fs.close(this.fd, () => {}));
            else if (this.closed) fs.close(this.fd, () => {});
            else if (this.pendingBytes >= FLUSH_BYTES) this.flush();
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
            // The kit can force process.exit shortly after shutdown. Finish the
            // bounded tail here. Rewriting an in-flight range at the same offset
            // is idempotent. Its callback owns the final close of that descriptor.
            const batches = [];
            if (this.batch) batches.push(this.batch);
            if (this.pending.length) batches.push({ plain: this.takePending() });
            for (const batch of batches) {
                const buffer = batch.packed || zlib.gzipSync(batch.plain, zipOptions);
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
            if (!this.flushing) fs.closeSync(this.fd);
            const tmp = this.summaryFile + '.final';
            fs.writeFileSync(tmp, this.summary());
            fs.renameSync(tmp, this.summaryFile);
        }
    }
}

module.exports = { ChannelLog };
