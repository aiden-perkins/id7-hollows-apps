'use strict';
const D = require('./definitions');
const { DiagnosticServices, FAST_POLL_MS } = require('./diagnostic');
const GET_TIMEOUT_MS = 1200;
const drivingFast = new Set([
    'rearAxle', 'brakePressure', 'kickdown', 'parkingBrake',
    'swayFrontMotorActual', 'swayRearMotorActual', 'rearTorqueShare', 'rearDiffLockTorque',
    'damperCompressionFLH', 'damperCompressionFRH', 'damperCompressionRLH', 'damperCompressionRRH',
    'damperReboundFLH', 'damperReboundFRH', 'damperReboundRLH', 'damperReboundRRH',
    'boostFes', 'lmvFrontTorque', 'gearboxOutputRpm',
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
const dependencies = new Map(D.definitions.filter((d) => d.dependsOn).map((d) => [d.id, d.dependsOn]));
function expand(ids) {
    const expanded = new Set(ids);
    for (const id of expanded) {
        const inputs = dependencies.get(id);
        if (inputs) inputs.forEach((input) => expanded.add(input));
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
        this.keepPedal = false;
        this.activeDefinitions = [];
        this.setupQueue = [];
        this.setupTail = Promise.resolve();
        this.diagnostic = new DiagnosticServices(ctx, model);
    }
    alive(c) { return !this.closed && !c.closed && this.connections[c.key] === c; }
    setup(c, operation, field) {
        // Submit one setup at a time to the kit's shared native lane. Choose at
        // dispatch so a tab change also reprioritizes work that is already queued.
        const queue = this.setupQueue;
        // Availability unlocks getters. A notification-only field needs its
        // first subscription before it can deliver any readings.
        const firstAttempt = field ? c.subscriptions.get(field).attempts === 1 : !c.retry;
        const startsReadings = c.proxy && (!field || !c.def.fields[field].read);
        const result = new Promise((resolve, reject) => queue.push({ c, field, firstAttempt, startsReadings, operation, resolve, reject }));
        this.setupTail = this.setupTail.then(async () => {
            const visible = (job) => {
                const options = job.field ? job.c.def.fields[job.field] : job.c.def;
                return job.firstAttempt && options && options.visible;
            };
            let index = queue.findIndex((job) => job.startsReadings && visible(job));
            if (index < 0) index = queue.findIndex(visible);
            const [job] = queue.splice(Math.max(0, index), 1);
            try {
                if (!this.alive(job.c)) throw new Error('Connection closed before native setup');
                job.resolve(await job.operation());
            } catch (error) { job.reject(error); }
        });
        return result;
    }
    dispose(c) {
        clearTimeout(c.retryTimer);
        if (c.closed) return;
        c.closed = true; clearTimeout(c.waitTimer); clearTimeout(c.pollTimer); clearTimeout(c.subscriptionTimer);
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
            if (watch && watch.error) throw new Error(watch.error);
            c.ready = true;
        } catch (error) {
            if (this.alive(c)) {
                if (feeds.get(key) === feed) feeds.delete(key);
                this.model.transport(key, null, 'unavailable', error.message);
                this.reconnect(c);
            }
        }
    }
    reconnect(c) {
        this.dispose(c);
        c.retryTimer = setTimeout(() => {
            if (!this.closed && this.connections[c.key] === c && Object.keys(c.def.fields).length) this.open(c.def, true);
        }, 5000);
    }
    refreshDiagnostics(page) {
        this.diagnostic.activate(this.activeDefinitions, page);
    }
    activate(ids, force, page, statusIds = [], recordSpeed = false) {
        if (this.closed) return;
        const status = expand(statusIds);
        const foreground = expand(ids);
        const statusInBackground = page === 'driving' || page === 'fuel';
        if (page === 'demo' || force) this.keepPedal = false;
        if (foreground.has('acceleratorNative')) this.keepPedal = true;
        const requested = D.definitions.filter((d) => foreground.has(d.id) || status.has(d.id) ||
            recordSpeed && d.id === 'speed' || this.keepPedal && d.id === 'acceleratorNative');
        this.ids = requested.map((d) => d.id);
        const visible = page === 'background' ? new Set() : statusInBackground ? foreground : new Set([...foreground, ...status]);
        this.model.activate(this.ids, visible);
        const wanted = {};
        this.activeDefinitions = requested.map((d) => {
            // Recording needs movement on every page. Let visible gauges set up
            // first and use a 1 s getter only when native notifications are quiet.
            if (recordSpeed && d.id === 'speed' && !foreground.has(d.id) && !status.has(d.id)) {
                return Object.assign({}, d, { pollMs: 1000, background: true });
            }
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
        this.refreshDiagnostics(page);
        this.activeDefinitions.filter((d) => d.source && !d.diag).forEach((d) => {
            const key = D.sourceKey(d);
            if (!wanted[key]) wanted[key] = { key, iface: D.IF[d.source], instance: d.instance || '1', fields: {} };
            const fields = wanted[key].fields, field = fields[d.field];
            const fieldVisible = visible.has(d.id);
            if (fieldVisible) wanted[key].visible = true;
            const pollMs = tyreField(d) ? Math.max(5000, d.pollMs || 0) : d.pollMs || FAST_POLL_MS;
            if (!field) {
                fields[d.field] = { read: !!d.read, pollMs, sampleMs: d.sampleMs || 0,
                    visible: fieldVisible, pedal: d.id === 'acceleratorNative' };
            } else {
                field.visible = field.visible || fieldVisible;
                field.read = field.read || !!d.read;
                field.pollMs = Math.min(field.pollMs, pollMs);
                field.sampleMs = Math.min(field.sampleMs, d.sampleMs || 0);
            }
        });
        Object.keys(this.connections).forEach((key) => {
            const c = this.connections[key], next = wanted[key];
            if (force || page === 'demo' || !next && (!c.ready || c.closed)) {
                this.dispose(c); delete this.connections[key];
            } else {
                const fields = next ? next.fields : {};
                // Keep a connected proxy and its installed handlers warm. Only
                // requested fields publish notifications or schedule getters.
                Object.keys(c.def.fields).forEach((field) => {
                    const previous = c.def.fields[field], current = fields[field];
                    if (!current || previous.read !== current.read) return;
                    if (current.pollMs < previous.pollMs) previous.nextAt = 0;
                    if (current.sampleMs < previous.sampleMs) previous.publishAt = 0;
                    fields[field] = Object.assign(previous, current);
                });
                c.def.visible = !!(next && next.visible);
                c.def.fields = fields;
                clearTimeout(c.pollTimer); c.wakeAt = Infinity;
                if (c.ready && c.proxy) this.subscribe(c);
                this.fetch(c);
            }
        });
        Object.keys(wanted).forEach((key) => { if (!this.connections[key]) this.open(wanted[key]); });
    }
    async open(def, retry = false) {
        const c = { key: def.key, def, retry, proxy: null, closed: false, available: false, ready: false,
            reads: {}, subscriptions: new Map(), epoch: 0, pollTimer: null, wakeAt: Infinity };
        this.connections[c.key] = c;
        this.model.transport(c.key, null, 'waiting', 'Connecting to vehicle provider');
        if (!this.signals.hasNative()) {
            if (!this.ctx.preview && typeof this.signals.watch === 'function') return this.watchNotifications(c);
            this.model.transport(c.key, null, 'unavailable', this.ctx.preview ? 'Preview has no live vehicle feed' : 'SOME/IP native module unavailable');
            return;
        }
        try {
            await this.setup(c, () => {
                const opening = this.signals.proxy(def.iface, def.instance).then((proxy) => {
                    if (this.alive(c)) c.proxy = proxy;
                    else this.dispose({ proxy });
                });
                return deadline(opening, 5000, 'Connect');
            });
            if (!this.alive(c)) return;
            await this.setup(c, () => deadline(this.signals.onAvailable(c.proxy, (available) => {
                if (!this.alive(c) || available === c.available) return;
                c.epoch++; clearTimeout(c.pollTimer); c.wakeAt = Infinity;
                Object.values(c.def.fields).forEach((field) => {
                    field.notifiedAt = 0; field.nextAt = 0; field.publishAt = 0; field.pending = null; field.failures = 0;
                });
                c.available = available;
                this.model.transport(c.key, null, available ? 'waiting' : 'unavailable',
                    available ? 'Provider connected; waiting for field data' : 'Vehicle provider unavailable');
                if (available) { clearTimeout(c.waitTimer); this.fetch(c); }
            }), 2000, 'Availability subscription'));
            if (!this.alive(c)) return;
            if (!c.available) c.waitTimer = setTimeout(() => {
                if (this.alive(c) && !c.available) this.model.transport(c.key, null, 'unavailable', 'No provider announcement received');
            }, 5000);
            c.ready = true;
            await this.subscribe(c);
        } catch (e) {
            if (!this.alive(c)) return;
            this.model.transport(c.key, null, 'error', e.message);
            this.reconnect(c);
        }
    }
    async subscribe(c) {
        if (c.subscribing) return;
        c.subscribing = true;
        clearTimeout(c.subscriptionTimer);
        while (this.alive(c)) {
            const now = Date.now();
            const fields = Object.keys(c.def.fields);
            const untried = fields.filter((name) => !c.subscriptions.has(name));
            let field = untried.find((name) => c.def.fields[name].visible && !c.def.fields[name].read) ||
                untried.find((name) => c.def.fields[name].visible) || untried[0];
            if (!field) {
                // Oldest retry first. Several silent fields must not repeatedly
                // take the place of a later field on the same proxy.
                let next = Infinity;
                for (const name of fields) {
                    const at = c.subscriptions.get(name).retryAt;
                    if (at < next) { next = at; field = name; }
                }
                if (next > now) {
                    if (Number.isFinite(next)) c.subscriptionTimer = setTimeout(() => this.subscribe(c), next - now);
                    break;
                }
            }
            const subscription = c.subscriptions.get(field) || { attempts: 0, active: 0 };
            c.subscriptions.set(field, subscription);
            const attempt = ++subscription.attempts;
            subscription.retryAt = Infinity;
            const installed = () => {
                subscription.active = Math.max(subscription.active, attempt);
                subscription.retryAt = Infinity;
            };
            try {
                await this.setup(c, () => {
                    if (subscription.active) return;
                    if (!c.def.fields[field]) { c.subscriptions.delete(field); return; }
                    const subscribing = this.signals.on(c.proxy, field, (raw) => {
                        if (!this.alive(c) || c.subscriptions.get(field) !== subscription) return;
                        // A binding can start delivering before its acknowledgement, even
                        // after a timeout. Only one installed handler publishes this field.
                        if (!subscription.active) installed();
                        const options = c.def.fields[field];
                        if (subscription.active === attempt && options && (c.available || options.pedal)) this.notification(c, field, raw);
                    }, this.ctx.log);
                    return deadline(Promise.resolve(subscribing).then(installed), 2000, field + ' subscription');
                }, field);
            } catch (e) {
                if (subscription.active) continue;
                subscription.retryAt = Date.now() + 5000;
                const options = c.def.fields[field];
                if (this.alive(c) && options) {
                    if (options.read) this.ctx.log.warn(c.key + '/' + field + ' subscription: ' + e.message);
                    else this.model.transport(c.key, field, 'error', 'Subscription: ' + e.message);
                }
            }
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
    publish(c, field, raw, kind, at, now = at) {
        const options = c.def.fields[field];
        if (options.sampleMs) {
            const slot = options.publishAt || now;
            if (slot <= now) options.publishAt = now + options.sampleMs - (now - slot) % options.sampleMs;
        }
        options.pending = null;
        options.failures = 0;
        this.model.receive(c.key, field, raw, kind, at);
    }
    notification(c, field, raw) {
        const options = c.def.fields[field], now = Date.now();
        if (options.pedal) {
            // This broadcast can arrive without a provider announcement. The
            // pedal source supplies structs and has no getter to seed it.
            if (!raw || typeof raw !== 'object') return;
            if (c.waitTimer) { clearTimeout(c.waitTimer); c.waitTimer = null; }
        }
        if (options.read) {
            const op = c.reads[field];
            options.notifiedAt = now;
            options.nextAt = now + options.pollMs;
            if (op) { op.notified = true; op.notification = raw; }
            else if (c.proxy) this.wakeAt(c, options.nextAt);
        }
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
            if (this.alive(c) && c.def.fields[field]) this.fetchField(c, field, Date.now());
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
        Object.keys(c.def.fields).forEach((field) => this.fetchField(c, field, now));
    }
    fetchField(c, field, now) {
        const options = c.def.fields[field], pending = options.pending;
        if (pending) {
            if (now < options.publishAt) this.wakeAt(c, options.publishAt);
            else this.publish(c, field, pending.raw, 'notification', pending.at, now);
        }
        if (!c.available || !options.read || c.reads[field]) return;
        const at = Math.max(options.nextAt || 0, options.notifiedAt ? options.notifiedAt + options.pollMs : 0);
        if (at <= now) this.read(c, field).catch(() => {});
        else this.wakeAt(c, at);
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
        this.closed = true;
        this.diagnostic.close();
        Object.keys(this.connections).forEach((key) => this.dispose(this.connections[key]));
        this.connections = {};
    }
}
module.exports = { Services, FAST_POLL_MS, expand };
