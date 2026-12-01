'use strict';

const net = require('net');
const fs = require('fs');
const path = require('path');
const { toBytes } = require('./kit/diag');
const milliseconds = require('./clock');

const TASU = 'com.harman.infotainment.systemfunctions.tasu.tasu.InternalTasu';
const TARGETS = [0x12, 0x13];
const ENET_TESTER = 0xf4;

function fault(message, kind, code) {
    return Object.assign(new Error(message), { kind, code });
}

// Each DME has one outstanding service. Keep a reply that arrives before the
// transport verdict, but only deliver it once the request was accepted.
class Link {
    constructor() {
        this.pending = new Map();
        this.queue = [];
        this.limit = 2;
        this.closed = false;
        this.ready = false;
        this.name = '';
    }

    request(target, sid, data, accepts) {
        if (this.closed || !this.ready) return Promise.reject(fault('Link unavailable', 'link'));
        if (!TARGETS.includes(target) || ![0x22, 0x23, 0x2c, 0x09].includes(sid)) {
            return Promise.reject(fault('Unknown measurement request', 'format'));
        }
        return new Promise((resolve, reject) => {
            this.queue.push({ target, sid, data, accepts, resolve, reject });
            this.pump();
        });
    }

    pump() {
        while (this.ready && !this.closed && this.pending.size < this.limit) {
            const i = this.queue.findIndex((op) => !this.pending.has(op.target));
            if (i < 0) break;
            const op = this.queue.splice(i, 1)[0];
            this.pending.set(op.target, op);
            const timeLimit = op.sid === 0x2c ? 1600 : 1000;
            const expire = () => {
                // The native SDK serializes method calls. Waiting for the
                // other DME's verdict must not consume this DME's reply window.
                if (op.sentAt === undefined) return this.finish(op, fault('Diagnostic queue busy', 'busy'));
                const remaining = op.sentAt + timeLimit - milliseconds();
                if (remaining > 0) op.timer = setTimeout(expire, Math.ceil(remaining));
                else this.finish(op, fault('Response timed out', 'timeout'));
            };
            op.timer = setTimeout(expire, timeLimit);
            this.send(op, timeLimit).then(() => {
                op.accepted = true;
                if (op.reply) this.finish(op, null, op.reply);
            }, (error) => this.finish(op, error));
        }
    }

    finish(op, error, result) {
        if (this.pending.get(op.target) !== op) return;
        clearTimeout(op.timer);
        this.pending.delete(op.target);
        if (error && error.kind === 'busy' && op.sid === 0x22 && !op.deferred && this.pending.size && this.limit === 1) {
            // The other DME still has the gateway. Keep the refused read's FIFO
            // place and retry it once after that reply, with a fresh timeout.
            const { target, sid, data, accepts, resolve, reject } = op;
            this.queue.unshift({ target, sid, data, accepts, resolve, reject, deferred: true });
        } else if (error) op.reject(error);
        else if (result.uds[0] === 0x7f) {
            op.reject(fault('NRC ' + result.uds[2].toString(16).toUpperCase(), 'nrc', result.uds[2]));
        } else {
            if (op.sid === 0x22 && this.noteRead) this.noteRead(op, result.time);
            op.resolve(result);
        }
        this.pump();
    }

    receive(target, uds) {
        const op = this.pending.get(target);
        if (!op || op.sentAt === undefined || !uds.length) return;
        if (uds[0] === 0x7f) {
            if (uds.length !== 3 || uds[1] !== op.sid) return;
            if (uds[2] === 0x78) {
                // Allow one extension; a stream of pending replies cannot stall the other bank.
                if (!op.extended) {
                    op.extended = true;
                    clearTimeout(op.timer);
                    op.timer = setTimeout(() => this.finish(op, fault('DME still pending', 'timeout')), 1400);
                }
                return;
            }
        } else if (uds[0] !== op.sid + 0x40 || !op.accepts(uds)) return;
        const time = milliseconds();
        const result = { uds, time, roundTrip: time - op.sentAt };
        if (op.accepted) this.finish(op, null, result);
        else if (!op.reply) op.reply = result;
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        this.ready = false;
        const error = fault('Link disconnected', 'link');
        this.queue.splice(0).forEach((op) => op.reject(error));
        Array.from(this.pending.values()).forEach((op) => this.finish(op, error));
        if (this.onClose) this.onClose();
    }
}

class TasuLink extends Link {
    constructor(ctx) {
        super();
        this.ctx = ctx;
        this.name = 'Head unit';
        this.parallelDelay = 2000;
        this.serialReads = 0;
        this.parallelReads = 0;
    }

    async open() {
        const signals = this.ctx.signals;
        if (!signals.hasNative()) throw fault('Head unit diagnostics unavailable', 'link');
        const p = await signals.proxy(TASU, 'SystemFunctionsInternalTasuInst1');
        this.proxy = p;
        if (this.closed) { this.release(); return; }
        await signals.on(p, 'sendTasuResponse', (event) => {
            if (this.closed || !event || ![0, 'NO_ERROR'].includes(event.errorCode)) return;
            const raw = event.udsResponse, payload = raw && raw.data || raw;
            const b = Array.isArray(payload) || payload instanceof Uint8Array ? payload : toBytes(payload);
            // The M850i capture carries tester F2, ECU at 6 and a BE16 UDS length at 7.
            if (b.length >= 10 && b[1] === 0xf2 && b[2] !== 0x7f &&
                b[7] * 256 + b[8] === b.length - 9 && this.pending.has(b[6])) {
                // Snapshot native bytes once. Individual DIDs are Buffer slices
                // of this response, including when the method verdict arrives later.
                this.receive(b[6], Buffer.from(b).slice(9));
            }
        }, this.ctx.log);
        if (this.closed) return;
        await signals.onAvailable(p, (available) => {
            if (this.closed) return;
            if (available) this.ready = true;
            else if (this.ready) this.close();
        });
    }

    async send(op, timeout) {
        // Native SOME/IP calls may queue before callMethod. Drop an expired
        // operation there, including a temporary definition delayed by shutdown.
        const p = this.proxy;
        const guard = { callMethod: (name, args, ms) => {
            if (this.closed || this.pending.get(op.target) !== op) throw fault('Request expired', 'link');
            const other = this.pending.get(op.target === TARGETS[0] ? TARGETS[1] : TARGETS[0]);
            op.overlap = !!other && other.sentAt !== undefined && !other.reply;
            op.sentAt = milliseconds();
            return p.callMethod(name, args, ms);
        } };
        const ack = await this.ctx.signals.call(guard, 'sendTasuRequest', {
            sourceAddress: 0xf2, targetAddress: op.target, serviceID: op.sid,
            subroutineID: 0, udsData: Buffer.from(op.data), udsDataLength: op.data.length, deadlockTime: 0,
        }, timeout);
        if (this.closed || this.pending.get(op.target) !== op) return;
        const verdict = ack && typeof ack === 'object' ? ack.TasuErrorEnum : ack;
        if ([0, 1, 'NO_ERROR', 'REQUEST_PENDING'].includes(verdict)) return;
        if (verdict === 7 || verdict === 'APP_REQUEST_TEMPORARILY_NOT_ACCEPTED') {
            // A transient busy can occur during setup. Serve one DME at a time
            // until enough successful reads justify another two-bank attempt.
            this.limit = 1;
            this.serialReads = 0;
            this.parallelReads = 0;
            this.parallelAt = milliseconds() + this.parallelDelay;
            if (op.overlap) this.parallelDelay = Math.min(60000, this.parallelDelay * 2);
            throw fault('Head unit busy', 'busy');
        }
        throw fault('TASU ' + String(verdict), 'verdict');
    }

    noteRead(op, time) {
        if (this.limit === 1) {
            if (++this.serialReads >= 8 && time >= this.parallelAt) this.limit = 2;
        } else if (op.overlap && ++this.parallelReads >= 4) this.parallelDelay = 2000;
    }

    release() {
        const p = this.proxy;
        this.proxy = null;
        if (p && p.shutdown) Promise.resolve().then(() => p.shutdown()).catch(() => {});
    }

    close() {
        super.close();
        this.release();
    }
}

// Standard HSFZ on the explicitly selected local ENET adapter. TCP is a byte
// stream: acknowledgements, alive checks and multiple or partial payloads can share a read.
class EnetLink extends Link {
    constructor(ctx) {
        super();
        this.name = 'ENET';
        this.settings = ctx.settings;
        this.leasePath = path.join(ctx.dataDir, 'uplink.json');
        this.buffer = Buffer.alloc(0);
    }

    open() {
        let lease;
        try { lease = JSON.parse(fs.readFileSync(this.leasePath, 'utf8')); } catch (e) {}
        if (!lease || !net.isIPv4(lease.ip)) throw fault('ENET adapter needs an active uplink', 'link');
        let host = lease.router;
        if (this.settings.get('transport') === 'enet-local') {
            const prefix = lease.ip.split('.').slice(0, 2);
            host = prefix.concat(this.settings.get('enetIp3'), this.settings.get('enetIp4')).join('.');
        }
        const bits = (ip) => ip.split('.').reduce((n, byte) => n * 256 + Number(byte), 0);
        const prefix = lease.prefix;
        if (!net.isIPv4(host) || host === lease.ip || !Number.isInteger(prefix) || prefix < 1 || prefix > 32 ||
            Math.floor(bits(host) / Math.pow(2, 32 - prefix)) !== Math.floor(bits(lease.ip) / Math.pow(2, 32 - prefix))) {
            throw fault('Select an ENET address on the adapter subnet', 'config');
        }
        const socket = net.createConnection({ host, port: 6801, localAddress: lease.ip });
        this.socket = socket;
        socket.setNoDelay(true);
        socket.on('connect', () => { if (!this.closed) this.ready = true; });
        socket.on('error', () => this.close());
        socket.on('end', () => this.close());
        socket.on('close', () => this.close());
        socket.on('data', (chunk) => {
            if (this.closed) return;
            this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
            while (this.buffer.length >= 6) {
                const size = this.buffer.readUInt32BE(0);
                if (size > 8192) { this.close(); return; }
                if (this.buffer.length < size + 6) return;
                const type = this.buffer.readUInt16BE(4);
                const body = this.buffer.slice(6, size + 6);
                this.buffer = this.buffer.slice(size + 6);
                if (type === 1 && size >= 3 && body[1] === ENET_TESTER) this.receive(body[0], body.slice(2));
                if (type === 0x12) socket.write(Buffer.from([0, 0, 0, 2, 0, 0x13, 0, ENET_TESTER]));
                if (type === 0xff) { this.close(); return; }
            }
        });
    }

    async send(op) {
        const frame = Buffer.alloc(9 + op.data.length);
        frame.writeUInt32BE(frame.length - 6, 0);
        frame.writeUInt16BE(1, 4);
        frame[6] = ENET_TESTER; frame[7] = op.target; frame[8] = op.sid;
        Buffer.from(op.data).copy(frame, 9);
        op.sentAt = milliseconds();
        this.socket.write(frame);
    }

    close() {
        super.close();
        if (this.socket) this.socket.destroy();
    }
}

module.exports = { TasuLink, EnetLink, TARGETS, fault };
