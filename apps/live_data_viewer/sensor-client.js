'use strict';

/* Node 8 compatible. All traffic stays at the configured address on the local network. */
const http = require('http');
const net = require('net');
const EventEmitter = require('events');

function monotonicMs() {
    const t = process.hrtime();
    return t[0] * 1000 + t[1] / 1000000;
}

function uint32(n) {
    return typeof n === 'number' && isFinite(n) && Math.floor(n) === n && n >= 0 && n <= 4294967295;
}

function finite(n) { return typeof n === 'number' && isFinite(n); }
function safeUnsigned(n) {
    return finite(n) && Math.floor(n) === n && n >= 0 && n <= 9007199254740991;
}

function addressFromSettings(settings) {
    const octets = [1, 2, 3, 4].map(function (i) { return settings.get('ip' + i); });
    if (!octets.every(function (n) { return uint32(n) && n <= 255; })) return null;
    const address = octets.join('.');
    // Do not send requests to an unset, loopback, multicast, or broadcast address.
    if (octets[0] === 0 || octets[0] === 127 || octets[0] >= 224 || address === '255.255.255.255') return null;
    return address;
}

function validatePayload(p) {
    if (!p || typeof p !== 'object' || Array.isArray(p) ||
        p.schema !== 1 || p.device !== 'bmw-ethanol-nano' ||
        !safeUnsigned(p.uptime_ms) || !uint32(p.sequence) || typeof p.valid !== 'boolean' ||
        ['ok', 'no_signal', 'out_of_range'].indexOf(p.status) === -1 ||
        !(p.signal_age_ms === null || safeUnsigned(p.signal_age_ms)) ||
        !(p.frequency_hz === null || (finite(p.frequency_hz) && p.frequency_hz >= 0)) ||
        !(p.ethanol_pct === null || finite(p.ethanol_pct))) return null;

    if (p.valid) {
        if (p.status !== 'ok' || !finite(p.frequency_hz) || p.frequency_hz < 50 || p.frequency_hz > 150 ||
            !finite(p.ethanol_pct) || p.ethanol_pct < 0 || p.ethanol_pct > 100 ||
            p.signal_age_ms === null || p.signal_age_ms >= 500 ||
            Math.abs((p.frequency_hz - 50) - p.ethanol_pct) > 0.2) return null;
    } else {
        if (p.status === 'ok' || p.ethanol_pct !== null) return null;
        if (p.status === 'out_of_range' && !finite(p.frequency_hz)) return null;
    }
    return p;
}

class SensorClient extends EventEmitter {
    constructor(options) {
        super();
        const o = options || {};
        this.now = o.now || monotonicMs;
        this.port = o.port || 80; // Alternate port is used by the local test harness only.
        this.pollMs = o.pollMs || 1000;
        this.timeoutMs = o.timeoutMs || 1000;
        this.staleMs = o.staleMs || 2500;
        this.address = null;
        this.running = false;
        this.request = null;
        this.generation = 0;
        this.lastSequence = null;
        this.lastUptime = null;
        this.lastAdvance = null;
        this.sampleAt = null;
        this.lastReported = null;
        this.state = this.empty('disabled');
    }

    empty(status) {
        return { status: status, valid: false, frequency_hz: null, ethanol_pct: null,
            signal_age_ms: null, address: this.address, receivedAt: null };
    }

    publish(state) {
        this.state = state;
        this.emit('update', this.snapshot());
    }

    invalidate(status) { this.publish(this.empty(status)); }

    configure(address, enabled) {
        this.stop();
        this.address = address;
        if (!enabled) { this.invalidate('disabled'); return; }
        if (!address || net.isIP(address) !== 4) { this.invalidate('set_ip'); return; }
        this.running = true;
        this.invalidate('connecting');
        this.pollTimer = setInterval(this.poll.bind(this), this.pollMs);
        this.watchdogTimer = setInterval(this.expire.bind(this), 100);
        this.poll();
    }

    stop() {
        this.running = false;
        this.generation++;
        clearInterval(this.pollTimer);
        clearInterval(this.watchdogTimer);
        clearTimeout(this.requestDeadline);
        if (this.request) this.request.destroy();
        this.request = null;
        this.lastSequence = null;
        this.lastUptime = null;
        this.lastAdvance = null;
        this.sampleAt = null;
    }

    retry() { this.configure(this.address, this.running); }

    expire() {
        if (this.state.valid && (this.sampleAt === null || this.lastAdvance === null ||
            this.now() - this.sampleAt >= this.staleMs || this.now() - this.lastAdvance >= this.staleMs)) {
            this.invalidate('stale');
        }
    }

    snapshot() {
        const s = Object.assign({}, this.state);
        if (s.valid && (this.sampleAt === null || this.lastAdvance === null ||
            this.now() - this.sampleAt >= this.staleMs || this.now() - this.lastAdvance >= this.staleMs)) {
            return this.empty('stale');
        }
        if (s.valid) s.signal_age_ms = Math.max(0, Math.round(this.now() - this.sampleAt));
        return s;
    }

    accept(payload, requestStartedAt) {
        const p = validatePayload(payload);
        if (!p) { this.invalidate('invalid_data'); return; }
        const now = this.now();
        const progressed = this.lastSequence === null || p.sequence !== this.lastSequence ||
            (this.lastUptime !== null && p.uptime_ms < this.lastUptime);
        if (progressed) this.lastAdvance = now;
        this.lastSequence = p.sequence;
        this.lastUptime = p.uptime_ms;
        // Conservatively include the entire request duration in the reported sample age.
        this.sampleAt = p.signal_age_ms === null ? null : now - p.signal_age_ms - Math.max(0, now - requestStartedAt);
        if (!p.valid) {
            const invalid = this.empty(p.status);
            // An out-of-range raw frequency is useful diagnostics; never derive E% from it.
            invalid.frequency_hz = p.status === 'out_of_range' ? p.frequency_hz : null;
            invalid.receivedAt = now;
            this.publish(invalid);
            return;
        }
        if (now - this.sampleAt >= this.staleMs || now - this.lastAdvance >= this.staleMs) {
            this.invalidate('stale');
            return;
        }
        // A tab can reopen the same sensor while it is still serving the
        // previous sequence. Keep the measurement identity across HTTP sessions.
        const previous = this.lastReported;
        if (progressed && (!previous || previous.address !== this.address ||
            previous.sequence !== p.sequence || p.uptime_ms < previous.uptime)) {
            this.emit('sample', Date.now() - Math.round(now - this.sampleAt), p);
        }
        this.lastReported = { address: this.address, sequence: p.sequence, uptime: p.uptime_ms };
        this.publish({ status: 'ok', valid: true, frequency_hz: p.frequency_hz,
            ethanol_pct: p.ethanol_pct, signal_age_ms: p.signal_age_ms, address: this.address, receivedAt: now });
    }

    poll() {
        if (!this.running || this.request) return; // Never overlap requests.
        const self = this;
        const generation = this.generation;
        const started = this.now();
        let done = false;
        let req;
        function finish(status, payload) {
            if (done || generation !== self.generation) return;
            done = true;
            clearTimeout(self.requestDeadline);
            self.request = null;
            if (status) self.invalidate(status);
            else self.accept(payload, started);
        }
        try {
            req = http.get({ hostname: this.address, port: this.port, path: '/api/ethanol', agent: false,
                headers: { Accept: 'application/json', 'Cache-Control': 'no-cache', Connection: 'close' } }, function (res) {
                if (res.statusCode !== 200) { res.resume(); finish('http_error'); req.destroy(); return; }
                let bytes = 0;
                const chunks = [];
                res.on('data', function (chunk) {
                    bytes += chunk.length;
                    if (bytes > 4096) { finish('invalid_data'); req.destroy(); return; }
                    chunks.push(chunk);
                });
                res.on('end', function () {
                    if (done) return;
                    let payload;
                    try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
                    catch (e) { finish('invalid_data'); return; }
                    finish(null, payload);
                });
                res.on('error', function () { finish('unavailable'); });
                res.on('aborted', function () { finish('unavailable'); });
            });
            this.request = req;
            req.on('error', function () { finish('unavailable'); });
            // Total deadline, including connection establishment and a response that never ends.
            this.requestDeadline = setTimeout(function () {
                finish('timeout');
                req.destroy();
            }, this.timeoutMs);
        } catch (e) {
            finish('unavailable');
            if (req) req.destroy();
        }
    }
}

module.exports = { SensorClient: SensorClient, validatePayload: validatePayload, addressFromSettings: addressFromSettings };
