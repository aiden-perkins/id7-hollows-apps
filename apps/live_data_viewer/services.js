'use strict';
const D = require('./definitions');
const { DiagnosticServices, FAST_POLL_MS } = require('./diagnostic');
const GET_TIMEOUT_MS = 1200;
const drivingFast = new Set([
    'frontAxle', 'rearAxle', 'brakePressure', 'kickdown', 'parkingBrake',
    'swayFrontMotorActual', 'swayRearMotorActual', 'rearTorqueShare', 'rearDiffLockTorque',
    'boostFes', 'boostAbsolute', 'lmvFrontTorque', 'gearboxOutputRpm',
    'rpm', 'torque', 'gLat', 'gLong', 'horsepower', 'frontPower', 'rearPower', 'gForce',
]);
function tyreField(d) {
    return d.source === 'tpms' || d.source === 'sensors' || d.field === 'statusNewCurrentUnitsStatusExt';
}
function drivingPeriod(d) {
    if (d.id === 'coolantCds' || d.id === 'oilCds' || d.id === 'transmission2') return 1000;
    if (d.id === 'voltage' || ['tankTotal', 'tankLeft', 'tankRight'].includes(d.id) || tyreField(d)) return 5000;
    return 0;
}
const statusFast = new Set([
    'statusBoostActualAbsolute', 'statusBoostTargetAbsolute', 'statusFuelHighActualAbsolute',
    'fuelHighTargetAbsolute', 'oilPressureAbsolute',
]);
const notificationFeeds = new WeakMap();
function expand(ids) {
    const expanded = new Set(ids);
    for (const id of expanded) {
        const d = D.definitions.find((entry) => entry.id === id);
        if (d && d.dependsOn) d.dependsOn.forEach((input) => expanded.add(input));
    }
    return expanded;
}
function deadline(promise, ms, label) {
    let timer;
    return Promise.race([Promise.resolve(promise), new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(label + ' timed out')), ms);
    })]).then((v) => { clearTimeout(timer); return v; }, (e) => { clearTimeout(timer); throw e; });
}
class Services {
    constructor(ctx, model) {
        this.ctx = ctx; this.model = model; this.signals = ctx.signals;
        this.connections = {}; this.closed = false; this.ids = [];
        this.pedalWatch = null; this.pedalTimer = null; this.latestPedal = null;
        this.diagnostic = new DiagnosticServices(ctx, model);
    }
    alive(c) { return !this.closed && !c.closed && this.connections[c.key] === c; }
    dispose(c) {
        clearTimeout(c.retryTimer);
        if (c.closed) return;
        c.closed = true; clearTimeout(c.waitTimer); clearTimeout(c.pollTimer);
        if (c.detach) c.detach();
        if (c.proxy && c.proxy.shutdown) Promise.resolve().then(() => c.proxy.shutdown()).catch((e) => this.ctx.log.warn(e));
    }
    async watchNotifications(c) {
        const { key, iface, instance } = c.def;
        let feeds = notificationFeeds.get(this.signals);
        if (!feeds) {
            feeds = new Map();
            notificationFeeds.set(this.signals, feeds);
        }
        let feed = feeds.get(key);
        if (!feed) {
            const listeners = new Set(), handlers = {};
            D.definitions.filter((d) => !d.diag && D.sourceKey(d) === key).forEach(({ field }) => {
                handlers[field] = (raw) => listeners.forEach((receive) => receive(field, raw));
            });
            // The emulator keeps watch handlers for the session. Reuse the watch across tab and demo changes.
            feed = { listeners, ready: Promise.resolve().then(() => this.signals.watch(iface, instance, handlers, this.ctx.log)) };
            feeds.set(key, feed);
        }
        const receive = (field, raw) => {
            if (this.alive(c) && c.def.fields[field]) this.notification(c, field, raw);
        };
        feed.listeners.add(receive);
        c.detach = () => feed.listeners.delete(receive);
        try {
            const watch = await deadline(feed.ready, 5000, 'Vehicle notification subscription');
            if (watch.error) throw new Error(watch.error);
        } catch (error) {
            if (this.alive(c)) {
                this.dispose(c);
                this.model.transport(key, null, 'unavailable', error.message);
            }
        }
    }
    watchPedal(d) {
        if (this.pedalWatch || (this.ctx.preview && !this.signals.hasNative())) return;
        const key = D.sourceKey(d);
        this.pedalWatch = this.signals.watch(D.IF[d.source], d.instance || '1', {
            [d.field]: (raw) => {
                if (!this.closed && raw && typeof raw === 'object') this.latestPedal = { raw, at: Date.now() };
            },
        }, this.ctx.log).catch((error) => { this.ctx.log.warn(error); });
        // Upstream Live Data keeps the newest struct and samples it on its 100 ms Signals tick.
        this.pedalTimer = setInterval(() => {
            const sample = this.latestPedal;
            if (!sample) return;
            this.latestPedal = null;
            this.model.receive(key, d.field, sample.raw, 'notification', sample.at);
        }, FAST_POLL_MS);
        if (this.pedalTimer.unref) this.pedalTimer.unref();
    }
    activate(ids, force, page, statusIds = []) {
        if (this.closed) return;
        const status = expand(statusIds);
        const foreground = expand(ids);
        const statusInBackground = page === 'driving' || page === 'fuel';
        const requested = D.definitions.filter((d) => foreground.has(d.id) || status.has(d.id));
        this.ids = requested.map((d) => d.id);
        // Live Data keeps the pedal subscription and its latest struct after leaving the page.
        const collecting = new Set(this.ids);
        if (this.pedalWatch) collecting.add('acceleratorNative');
        this.model.activate(collecting, page === 'background' ? [] : statusInBackground ? foreground : this.ids);
        const wanted = {};
        const active = requested.map((d) => {
            if (page === 'driving' && foreground.has(d.id)) {
                if (drivingFast.has(d.id)) return Object.assign({}, d, { pollMs: FAST_POLL_MS, focusedFast: true });
                const period = drivingPeriod(d);
                if (period) return Object.assign({}, d, { pollMs: period, sampleMs: period, statusPoll: status.has(d.id) });
            }
            if (status.has(d.id)) {
                const background = statusInBackground && !foreground.has(d.id);
                const batchPressure = statusFast.has(d.id);
                if (page === 'status') {
                    if (batchPressure) return Object.assign({}, d, { focusedFast: true, batchPressure, statusPoll: true, pollMs: FAST_POLL_MS });
                    if (d.unit === 'F' || d.id === 'statusAmbientPressure') {
                        const period = d.id === 'statusAmbientPressure' ? d.pollMs : 1000;
                        return Object.assign({}, d, { pollMs: period, sampleMs: period, statusPoll: true });
                    }
                }
                const pollMs = batchPressure ? 500 : background || d.id === 'statusAmbientPressure' ? Math.max(1000, d.pollMs || 0) : 1000;
                return Object.assign({}, d, { pollMs, statusPoll: true, background, batchPressure });
            }
            return d;
        });
        this.diagnostic.activate(active.filter((d) => d.diag), page);
        active.filter((d) => d.source && !d.diag).forEach((d) => {
            if (d.id === 'acceleratorNative') { this.watchPedal(d); return; }
            const key = D.sourceKey(d);
            if (!wanted[key]) wanted[key] = { key, iface: D.IF[d.source], instance: d.instance || '1', fields: {} };
            const fields = wanted[key].fields, field = fields[d.field];
            const pollMs = tyreField(d) ? Math.max(5000, d.pollMs || 0) : d.pollMs || FAST_POLL_MS;
            if (!field) {
                fields[d.field] = { read: !!d.read, pollMs, sampleMs: d.sampleMs || 0 };
            } else {
                field.read = field.read || !!d.read;
                field.pollMs = Math.min(field.pollMs, pollMs);
                field.sampleMs = Math.min(field.sampleMs, d.sampleMs || 0);
            }
        });
        Object.keys(this.connections).forEach((key) => {
            const c = this.connections[key], next = wanted[key];
            if (force || !next) {
                this.dispose(c); delete this.connections[key];
            } else {
                // CDS and FES also serve Driving. Keep shared fields and in-flight
                // getters alive when adding or removing Driving's other fields.
                Object.keys(c.def.fields).forEach((field) => {
                    const previous = c.def.fields[field], current = next.fields[field];
                    if (current && previous.read === current.read && previous.pollMs === current.pollMs &&
                        previous.sampleMs === current.sampleMs) next.fields[field] = previous;
                });
                c.def.fields = next.fields;
                if (c.ready) this.subscribe(c);
                this.fetch(c);
            }
        });
        Object.keys(wanted).forEach((key) => { if (!this.connections[key]) this.open(wanted[key]); });
    }
    async open(def) {
        const c = { key: def.key, def, proxy: null, closed: false, available: false, ready: false,
            reads: {}, subscribed: new Set(), epoch: 0, pollTimer: null, wakeAt: Infinity };
        this.connections[c.key] = c;
        this.model.transport(c.key, null, 'waiting', 'Connecting to vehicle provider');
        if (!this.signals.hasNative()) {
            if (!this.ctx.preview && typeof this.signals.watch === 'function') return this.watchNotifications(c);
            this.model.transport(c.key, null, 'unavailable', this.ctx.preview ? 'Preview has no live vehicle feed' : 'SOME/IP native module unavailable');
            return;
        }
        try {
            const opening = this.signals.proxy(def.iface, def.instance);
            opening.then((p) => { if (!this.alive(c)) this.dispose({ proxy: p }); }).catch(() => {});
            c.proxy = await deadline(opening, 5000, 'Connect');
            if (!this.alive(c)) return;
            await deadline(this.signals.onAvailable(c.proxy, (available) => {
                if (!this.alive(c) || available === c.available) return;
                c.epoch++; clearTimeout(c.pollTimer); c.wakeAt = Infinity;
                Object.values(c.def.fields).forEach((field) => {
                    field.notifiedAt = 0; field.nextAt = 0; field.publishAt = 0; field.pending = null; field.failures = 0;
                });
                c.available = available;
                this.model.transport(c.key, null, available ? 'waiting' : 'unavailable',
                    available ? 'Provider connected; waiting for field data' : 'Vehicle provider unavailable');
                if (available) { clearTimeout(c.waitTimer); this.fetch(c); }
            }), 2000, 'Availability subscription');
            if (!this.alive(c)) return;
            if (!c.available) c.waitTimer = setTimeout(() => {
                if (this.alive(c) && !c.available) this.model.transport(c.key, null, 'unavailable', 'No provider announcement received');
            }, 5000);
            c.ready = true;
            await this.subscribe(c);
        } catch (e) {
            if (!this.alive(c)) return;
            this.model.transport(c.key, null, 'error', e.message);
            this.dispose(c);
            c.retryTimer = setTimeout(() => {
                if (!this.closed && this.connections[c.key] === c) this.open(c.def);
            }, 5000);
        }
    }
    async subscribe(c) {
        if (c.subscribing) return;
        c.subscribing = true;
        while (this.alive(c)) {
            const field = Object.keys(c.def.fields).find((name) => !c.subscribed.has(name));
            if (!field) break;
            try {
                await deadline(this.signals.on(c.proxy, field, (raw) => {
                    if (this.alive(c) && c.available && c.def.fields[field]) {
                        this.notification(c, field, raw);
                    }
                }, this.ctx.log), 2000, field + ' subscription');
            } catch (e) {
                if (this.alive(c)) this.model.transport(c.key, field, 'error', 'Subscription: ' + e.message);
            }
            c.subscribed.add(field);
            this.fetch(c);
        }
        c.subscribing = false;
    }
    wakeAt(c, at) {
        if (at >= c.wakeAt) return;
        clearTimeout(c.pollTimer);
        c.wakeAt = at;
        c.pollTimer = setTimeout(() => {
            c.wakeAt = Infinity;
            this.fetch(c);
        }, Math.max(0, at - Date.now()));
        if (c.pollTimer.unref) c.pollTimer.unref();
    }
    publish(c, field, raw, kind, at) {
        const options = c.def.fields[field], now = Date.now();
        if (options.failures && kind === 'notification') options.nextAt = now + options.pollMs;
        options.failures = 0;
        if (options.sampleMs) {
            options.publishAt = now + options.sampleMs;
            options.pending = null;
            if (kind === 'notification') options.nextAt = options.publishAt;
        }
        this.model.receive(c.key, field, raw, kind, at);
    }
    notification(c, field, raw) {
        const options = c.def.fields[field], now = Date.now();
        options.notifiedAt = now;
        const op = c.reads[field];
        if (op) { op.notified = true; op.notification = raw; }
        if (now < options.publishAt) {
            // One newest real delivery per slow-gauge interval, including the last
            // change before the provider falls quiet. Keep its vehicle arrival time.
            options.pending = { raw, at: now };
            this.wakeAt(c, options.publishAt);
        } else this.publish(c, field, raw, 'notification', now);
    }
    async read(c, field) {
        if (!this.alive(c) || !c.available || !c.proxy) throw new Error('Provider unavailable');
        const options = c.def.fields[field];
        if (!options || !options.read) throw new Error('Field has no supported getter');
        if (c.reads[field]) return c.reads[field].promise;
        const epoch = c.epoch, op = { notified: false };
        c.reads[field] = op;
        const current = () => this.alive(c) && c.available && c.epoch === epoch && c.def.fields[field] === options;
        const release = () => {
            if (c.reads[field] !== op) return;
            delete c.reads[field];
            this.fetch(c);
        };
        // The kit's watch() dispatches field getters from setImmediate. A pending
        // asynchronous getValue must not hold the native setup / TASU method queue.
        const fetchValue = async () => {
            let native;
            try {
                if (!current()) throw new Error('Connection changed before read');
                if (op.notified) return op.notification;
                const now = Date.now(), period = options.pollMs;
                const due = Math.max(options.nextAt || now, options.notifiedAt ? options.notifiedAt + period : 0);
                options.nextAt = due > now ? due : now + period - (now - due) % period;
                native = Promise.resolve(c.proxy.getValue(field, GET_TIMEOUT_MS));
                const raw = await deadline(native, GET_TIMEOUT_MS, 'Read ' + field);
                if (!current()) throw new Error('Connection changed during read');
                if (!op.notified) this.publish(c, field, raw, 'getter', Date.now());
                return raw;
            } catch (error) {
                if (current() && !op.notified) {
                    options.failures = Math.min(7, (options.failures || 0) + 1);
                    const retryMs = Math.min(5000, FAST_POLL_MS * Math.pow(2, options.failures - 1));
                    options.nextAt = Date.now() + Math.max(options.pollMs, retryMs);
                    this.model.transport(c.key, field, 'error', error.message);
                }
                throw error;
            } finally {
                // Even if our deadline expired, never overlap two native reads of
                // this field. Other fields and unsolicited notifications keep running.
                if (native) native.then(release, release);
                else release();
            }
        };
        op.promise = new Promise((resolve, reject) => {
            setImmediate(() => fetchValue().then(resolve, reject));
        });
        return op.promise;
    }
    fetch(c) {
        if (!this.alive(c)) return;
        const now = Date.now();
        Object.keys(c.def.fields).forEach((field) => {
            const options = c.def.fields[field], pending = options.pending;
            if (pending) {
                if (now < options.publishAt) { this.wakeAt(c, options.publishAt); return; }
                this.publish(c, field, pending.raw, 'notification', pending.at);
            }
            if (!c.available || !c.ready || !c.subscribed.has(field) || !options.read || c.reads[field]) return;
            const at = Math.max(options.nextAt || 0, options.notifiedAt ? options.notifiedAt + options.pollMs : 0);
            if (at <= now) this.read(c, field).catch(() => {});
            else this.wakeAt(c, at);
        });
    }
    async snapshot(d) {
        const c = this.connections[D.sourceKey(d)];
        if (d.source && d.read && c && this.alive(c) && c.available) {
            // Save error/stale quality too if a requested refresh fails.
            try { await this.read(c, d.field); } catch (e) { this.ctx.log.warn('Snapshot refresh: ' + e.message); }
        }
        return this.model.snapshot(d);
    }
    async setExhaust(mode) {
        if (this.closed) throw new Error('Vehicle services closed');
        return this.diagnostic.setExhaust(mode);
    }
    close() {
        this.closed = true; this.latestPedal = null;
        clearInterval(this.pedalTimer);
        if (this.pedalWatch) this.pedalWatch.then((watch) => watch && watch.shutdown && watch.shutdown())
            .catch((error) => this.ctx.log.warn(error));
        this.diagnostic.close();
        Object.keys(this.connections).forEach((key) => this.dispose(this.connections[key]));
        this.connections = {};
    }
}
module.exports = { Services, FAST_POLL_MS };
