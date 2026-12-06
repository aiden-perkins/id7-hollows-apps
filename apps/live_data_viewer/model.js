'use strict';
const D = require('./definitions');
const tripComputer = require('./trip_computer');
const definitionsById = {};
D.definitions.forEach((d) => { definitionsById[d.id] = d; });
const factoryPowerInputs = ['rearTorqueShare', 'horsepower'];
const frontShaftInputs = ['lmvFrontTorque', 'gearboxOutputRpm'];
const rearShaftInputs = ['lmvFrontTorque', 'gearboxOutputRpm', 'horsepower'];
const MAX_CONVERTER_SLIP_FRACTION = 0.05;

function mechanicalHp(torqueNm, rpm) { return torqueNm * rpm * (2 * Math.PI / 60) / 745.6998715822702; }
function withinSkew(readings, ids, maxMs) {
    const times = ids.map((id) => readings[id].at);
    return Math.max(...times) - Math.min(...times) <= maxMs;
}
function axleEstimate(value, sampleInputs, quality) {
    return { state: 'live', value, unit: 'hp', sourceId: sampleInputs[0], sampleInputs, quality };
}

class Model {
    constructor(storage, changed, saveFailed, displayed, onValidSample) {
        this.storage = storage; this.changed = changed; this.saveFailed = saveFailed; this.settings = storage.loadSettings();
        this.engineFamily = null;
        this.displayed = displayed; this.onValidSample = onValidSample; this.onReading = null; this.delivery = 0;
        this.definitions = definitionsById;
        this.startedAt = Date.now(); this.readings = {}; this.active = new Set();
        this.routes = new Map(); this.derived = [];
        D.definitions.forEach((d) => { this.readings[d.id] = {
            decoded: { state: d.source || d.dependsOn ? 'waiting' : 'unavailable', note: d.source || d.dependsOn ? 'Select the category to collect data' : d.notes },
            raw: null, at: 0, lastValid: null, samples: 0, validSamples: 0, history: [], min: null, max: null,
            collecting: false, transport: null, breakNext: true,
        }; });
    }
    configure(key, value) {
        const s = Object.assign({}, this.settings, { [key]: value });
        this.storage.settings(s); this.settings = s;
        this.changed();
    }
    activate(ids, visibleIds = ids) {
        this.active = new Set(ids);
        const visible = new Set(visibleIds);
        this.routes.clear();
        this.derived = D.definitions.filter((d) => d.dependsOn && this.active.has(d.id));
        D.definitions.forEach((d) => {
            const r = this.readings[d.id], collecting = !!(d.source || d.dependsOn) && this.active.has(d.id);
            if (r.collecting !== collecting) {
                this.gap(r);
                if (collecting && d.source && r.samples && !r.transport) {
                    r.transport = { state: 'waiting', note: 'Collection resumed; waiting for a fresh delivery' };
                }
            }
            r.collecting = collecting;
            if (!collecting || !d.source) return;
            const source = D.sourceKey(d);
            for (const key of [source, source + '/' + d.field]) {
                if (!this.routes.has(key)) this.routes.set(key, { direct: [] });
                this.routes.get(key).direct.push(d);
            }
        });
        // Index each field delivery and provider status change once. Definitions list inputs
        // before their dependents, including chains such as RPM -> horsepower -> axle power.
        this.routes.forEach((route) => {
            const affected = new Set(route.direct.map((d) => d.id));
            route.derived = [];
            for (const d of this.derived) {
                if (d.dependsOn.some((id) => affected.has(id))) {
                    route.derived.push(d);
                    affected.add(d.id);
                }
            }
            route.visible = Array.from(affected).some((id) => visible.has(id));
        });
        this.changed();
    }
    gap(r) {
        r.breakNext = true;
        if (!r.history.length || r.history[r.history.length - 1].value !== null) r.history.push({ at: Date.now(), value: null });
        this.prune(r);
    }
    prune(r) {
        const cutoff = Date.now() - 600000;
        while (r.history.length && (r.history[0].at < cutoff || r.history.length > 1201)) r.history.shift();
    }
    compareDisplay(route) {
        return route.visible && (!this.displayed || this.displayed.size > 0);
    }
    differsFromDisplay(d, next) {
        if (!this.displayed) return true;
        const prior = this.displayed.get(d.id);
        if (!prior) return false;
        const r = this.readings[d.id];
        next = next || r.transport || r.decoded;
        return prior.state !== next.state || next.state === 'live' &&
            (prior.value !== next.value || prior.unit !== next.unit || prior.sourceId !== next.sourceId ||
                prior.lateral !== next.lateral || prior.longitudinal !== next.longitudinal);
    }
    transportDirect(route, status) {
        route.direct.forEach((d) => {
            const r = this.readings[d.id];
            r.transport = status;
            this.gap(r);
        });
    }
    transport(key, field, state, note) {
        const route = this.routes.get(field ? key + '/' + field : key);
        if (!route) return;
        const now = Date.now();
        this.transportDirect(route, { state, note });
        const compare = this.compareDisplay(route);
        let redraw = compare && route.direct.some((d) => this.differsFromDisplay(d));
        route.derived.forEach((d) => {
            const next = this.derivedValue(d, now);
            if (next.state !== 'live') this.gap(this.readings[d.id]);
            if (compare && !redraw && this.differsFromDisplay(d, next)) redraw = true;
        });
        if (redraw) this.changed();
    }
    receiveDirect(route, raw, arrivalKind, at, now, validated) {
        route.direct.forEach((d) => {
            const r = this.readings[d.id];
            if (r.at && at - r.at > d.staleMs) this.gap(r);
            const decoded = validated && validated.definition.id === d.id ? validated.decoded : D.decode(d, raw);
            if (d.tripCountId) {
                const key = d.tripContextKey || 'value';
                if (r.transport || now - r.at > d.staleMs || r.decoded[key] !== decoded[key]) {
                    // Wait for a new counter after the period, selected trip or unit changes.
                    r.countAtChange = this.readings[d.tripCountId].samples;
                }
            }
            r.raw = raw; r.at = at; r.samples++;
            r.arrivalKind = arrivalKind; r.transport = null; r.decoded = decoded;
            this.record(d, r, at);
        });
    }
    receive(key, field, raw, arrivalKind, at = Date.now(), validated) {
        const route = this.routes.get(key + '/' + field);
        if (!route) return;
        const now = Date.now(), delivery = ++this.delivery;
        this.receiveDirect(route, raw, arrivalKind, at, now, validated);
        this.updateDerived(now, route.derived, delivery);
        if (this.compareDisplay(route)) {
            const differs = (d) => this.differsFromDisplay(d);
            if (route.direct.some(differs) || route.derived.some(differs)) this.changed(field);
        }
    }
    receiveBatch(deliveries, at) {
        // Publish one reply or provider transition atomically. Pressure fields
        // in the same frame must see the same reference and its final validity.
        const affected = new Set(), now = Date.now(), delivery = ++this.delivery;
        let redraw = false, visible = false;
        const differs = (d) => this.differsFromDisplay(d);
        for (const { key, field, raw, validated, transport } of deliveries) {
            const route = this.routes.get(key + '/' + field);
            if (!route) continue;
            if (transport) this.transportDirect(route, transport);
            else this.receiveDirect(route, raw, 'diagnostic', at, now, validated);
            route.derived.forEach((d) => affected.add(d));
            if (!redraw && this.compareDisplay(route)) {
                visible = true;
                redraw = route.direct.some(differs);
            }
        }
        if (affected.size) {
            const derived = this.derived.filter((d) => affected.has(d));
            this.updateDerived(now, derived, delivery);
            if (!redraw && visible) redraw = derived.some(differs);
        }
        if (redraw) this.changed();
    }
    boostFromDme() {
        if (!this.readings.boostAbsolute.collecting) return false;
        return this.state(definitionsById.boostFes).state !== 'live' || !this.settings.boostSeen.includes('boostFes');
    }
    retain(d, r, now) {
        r.lastValid = { value: r.decoded.value, unit: r.decoded.unit || '', at: now };
        if (d.id === 'gForce') {
            r.lastValid.lateral = r.decoded.lateral; r.lastValid.longitudinal = r.decoded.longitudinal;
        }
    }
    record(d, r, now) {
        if (this.onReading) this.onReading(d, r, now);
        if (r.decoded.state !== 'live') { this.gap(r); return; }
        r.validSamples++; r.delivery = this.delivery;
        this.retain(d, r, now);
        if (this.onValidSample) this.onValidSample(d.id, now);
        if (!d.numeric || !Number.isFinite(r.decoded.value)) return;
        const value = r.decoded.value;
        if ((d.id === 'boostFes' || d.id === 'boostDme') && !this.settings.boostSeen.includes(d.id)) {
            if (r.firstBoost === undefined) r.firstBoost = value;
            else if (Math.abs(value - r.firstBoost) >= 0.03 * 14.503773773020923) {
                this.settings.boostSeen = this.settings.boostSeen.concat(d.id);
                this.storage.rememberBoost(d.id).catch((error) => this.saveFailed(error));
            }
        }
        r.min = r.min === null ? value : Math.min(r.min, value);
        r.max = r.max === null ? value : Math.max(r.max, value);
        let point = r.history[r.history.length - 1];
        const sampleMs = d.id === 'gForce' ? 100 : 500;
        if (r.breakNext || !point || now - point.at >= sampleMs) {
            point = { at: now, value }; r.history.push(point);
            this.prune(r);
        } else point.value = value;
        if (d.id === 'gForce') { point.lateral = r.decoded.lateral; point.longitudinal = r.decoded.longitudinal; }
        r.breakNext = false;
    }
    axlePower(d, delivery) {
        const rear = d.id === 'rearPower';
        const split = this.state(definitionsById.rearTorqueShare, d.maxSkewMs);
        if (split.state === 'live') {
            const engine = this.state(definitionsById.horsepower, Infinity, delivery);
            if (engine.state !== 'live') return { state: engine.state, note: 'Factory split requires fresh engine HP' };
            if (!withinSkew(this.readings, factoryPowerInputs, d.maxSkewMs)) {
                return { state: 'stale', note: 'Engine HP and factory split arrived too far apart' };
            }
            return axleEstimate(engine.value * (rear ? split.value : 100 - split.value) / 100, factoryPowerInputs,
                'Crankshaft HP allocated by the reported rear torque share, assuming equal axle speeds');
        }

        const shaft = this.state(definitionsById.gearboxOutputRpm);
        if (shaft.state !== 'live') return { state: shaft.state, note: shaft.note || 'Waiting for gearbox output RPM' };
        if (shaft.value === 0) return axleEstimate(0, ['gearboxOutputRpm'], 'Stationary gearbox output shaft');
        const frontTorque = this.state(definitionsById.lmvFrontTorque);
        if (frontTorque.state !== 'live') return { state: frontTorque.state, note: frontTorque.note || 'Waiting for actual front torque' };
        if (!withinSkew(this.readings, frontShaftInputs, d.maxSkewMs)) {
            return { state: 'stale', note: 'Front torque and gearbox shaft speed arrived too far apart' };
        }
        // An open LMV clutch has reported up to 2.5 Nm below zero. Keep the signed raw reading.
        const torqueNm = frontTorque.value < 0 && frontTorque.value >= -2.5 ? 0 : frontTorque.value;
        const frontHp = mechanicalHp(torqueNm, shaft.value);
        if (!rear) return axleEstimate(frontHp, frontShaftInputs,
            'LMV actual front torque × gearbox output angular speed, assuming negligible transfer-clutch slip');

        const actual = this.state(definitionsById.gear);
        const gear = actual.state === 'live' ? actual : this.state(definitionsById.gearSelection);
        if (gear.state !== 'live' || gear.value < 1) return { state: 'unavailable', note: 'Rear estimate needs a reported forward gear' };
        const engine = this.state(definitionsById.horsepower, Infinity, delivery);
        if (engine.state !== 'live') return { state: engine.state, note: 'Rear estimate needs fresh crankshaft power' };
        if (!withinSkew(this.readings, ['rpm', 'torque', 'lmvFrontTorque', 'gearboxOutputRpm'], d.maxSkewMs)) {
            return { state: 'stale', note: 'Engine and transfer-case inputs arrived too far apart' };
        }
        const rpm = this.readings.rpm.decoded.value;
        if (!(rpm > 0 && shaft.inputRpm > 0) || Math.abs(rpm - shaft.inputRpm) > rpm * MAX_CONVERTER_SLIP_FRACTION) {
            return { state: 'unavailable', note: 'Rear estimate needs engine and turbine speeds within 5%' };
        }
        if (frontHp * engine.value < 0 || Math.abs(frontHp) > Math.abs(engine.value)) {
            return { state: 'unavailable', note: 'Front power is inconsistent with crankshaft power' };
        }
        return axleEstimate(engine.value - frontHp, rearShaftInputs,
            'Crankshaft HP less estimated front HP, assuming low converter slip and negligible drivetrain losses');
    }
    derivedValue(d, now, delivery) {
        const r = this.readings[d.id];
        if (!r.collecting) return { state: r.at ? 'stale' : 'waiting', note: 'Collection paused outside this page' };
        if (d.historyDistance) return tripComputer.historyDistance(this, d.dependsOn);
        if (d.tpmsMeasure) {
            const raw = this.state(definitionsById[d.dependsOn[0]]), unit = this.state(definitionsById[d.dependsOn[1]]);
            if (raw.state !== 'live' || unit.state !== 'live') {
                const unavailable = raw.state !== 'live' ? raw : unit;
                return { state: unavailable.state, note: 'TPMS requires a fresh reading and its reported vehicle unit: ' +
                    (unavailable.note || unavailable.state) };
            }
            if (!Number.isFinite(raw.value)) return { state: 'invalid', note: 'Invalid native TPMS value' };
            if (d.tpmsMeasure === 'temperature') {
                const celsius = unit.value === 'C' ? raw.value : unit.value === 'F' ? (raw.value - 32) / 1.8 : NaN;
                if (!Number.isFinite(celsius) || celsius < -40 || celsius > 150) {
                    return { state: 'invalid', note: 'TPMS temperature outside -40 to 150 degrees C' };
                }
                return { state: 'live', value: celsius * 1.8 + 32, unit: 'F',
                    quality: 'TPMS normalized from reported vehicle temperature unit ' + unit.value };
            }
            const bar = unit.value === 'BAR' ? raw.value : unit.value === 'KPA' ? raw.value / 100 :
                unit.value === 'PSI' ? raw.value / 14.503773773020923 : NaN;
            if (!Number.isFinite(bar) || bar < (d.tpmsMeasure === 'target' ? 1 : 0.5) || bar > 6) {
                return { state: 'invalid', note: 'TPMS pressure outside documented ' +
                    (d.tpmsMeasure === 'target' ? '1-6 bar target' : '0.5-6 bar actual') + ' range' };
            }
            return { state: 'live', value: bar * 14.503773773020923, unit: 'psi',
                quality: 'TPMS normalized from reported vehicle pressure unit ' + unit.value };
        }
        if (d.ambientAdjusted) {
            const [pressure, ambient] = d.dependsOn.map((id) => this.state(definitionsById[id]));
            const unavailable = [pressure, ambient].find((sample) => sample.state !== 'live');
            if (unavailable) return { state: unavailable.state, note: 'Requires fresh absolute and ambient pressure' };
            return { state: 'live', value: (pressure.value - ambient.value) * 0.14503773773020923,
                unit: 'psi', quality: 'Gauge pressure relative to measured ambient' };
        }
        if (d.id === 'boostDme') {
            const absolute = this.state(definitionsById.boostAbsolute);
            if (absolute.state !== 'live') return { state: absolute.state,
                note: 'Diagnostic boost requires fresh absolute pressure: ' + (absolute.note || absolute.state) };
            const ambient = this.readings.barometricPressure.lastValid;
            const value = (absolute.value - (ambient ? ambient.value : 101.3)) * 0.14503773773020923;
            if (!Number.isFinite(value) || value < -14.503773773020923 || value > 4 * 14.503773773020923) {
                return { state: 'invalid', note: 'Diagnostic boost outside M Vitals -1 to 4 bar range' };
            }
            return { state: 'live', value, unit: 'psi', quality: 'M Vitals absolute-minus-ambient conversion; ' +
                (ambient ? 'last measured ambient ' + ambient.value + ' kPa, age ' + (now - ambient.at) + ' ms' :
                    'estimated ambient 101.3 kPa (no measured ambient available)') };
        }
        if (d.preferred) {
            const boost = d.id === 'boost';
            for (const id of d.dependsOn) {
                if (boost && !this.settings.boostSeen.includes(id)) continue;
                const source = definitionsById[id], value = this.state(source, Infinity, delivery);
                if (value.state === 'live' && Number.isFinite(value.value) && value.unit === d.unit) {
                    return Object.assign({}, value, { sourceId: id,
                        quality: source.name + ': ' + (value.quality || source.notes) });
                }
            }
            return { state: 'unavailable', note: boost ?
                'Boost needs a fresh reading from a source that has varied by at least 0.03 bar' :
                'No fresh supported ' + (d.page === 'fuel' ? 'trip computer' : 'temperature') + ' source: ' +
                    d.dependsOn.map((id) => definitionsById[id].name + ' (' + this.state(definitionsById[id]).state + ')').join(', ') };
        }
        if (d.id === 'frontPower' || d.id === 'rearPower') return this.axlePower(d, delivery);
        if (d.id === 'exhaust' || d.id === 'gForce') {
            const ids = d.dependsOn, a = this.readings[ids[0]], b = this.readings[ids[1]];
            const first = this.state(definitionsById[ids[0]]), second = this.state(definitionsById[ids[1]]);
            if (first.state !== 'live' || second.state !== 'live') return {
                state: [first.state, second.state].includes('invalid') ? 'invalid' :
                    [first.state, second.state].includes('error') ? 'error' :
                        [first.state, second.state].includes('unavailable') ? 'unavailable' :
                            [first.state, second.state].includes('stale') ? 'stale' : 'waiting',
                note: 'Requires both fresh ' + (d.id === 'exhaust' ? 'DME electrical output readings; tester commands are not substituted' :
                    'lateral and longitudinal acceleration') };
            if (Math.abs(a.at - b.at) > d.maxSkewMs) return { state: 'stale', note: 'Input deliveries are too far apart' };
            if (d.id === 'gForce') {
                if (first.unit !== 'g' || second.unit !== 'g' || !Number.isFinite(first.value) || !Number.isFinite(second.value)) {
                    return { state: 'invalid', note: 'Combined acceleration requires both axes in g' };
                }
                if (now - a.at > d.staleMs || now - b.at > d.staleMs) {
                    return { state: 'stale', note: 'Acceleration delivery is too old' };
                }
                return { state: 'live', value: Math.hypot(first.value, second.value), unit: 'g',
                    lateral: first.value, longitudinal: second.value,
                    quality: 'Combined lateral and longitudinal acceleration; local delivery skew ' + Math.abs(a.at - b.at) + ' ms' };
            }
            return { state: 'live', value: first.value === second.value ? first.value : 'MIXED',
                quality: 'Both current DME electrical output bands; mechanical flap position unmeasured' };
        }
        const rpm = this.readings.rpm, torque = this.readings.torque;
        const speed = this.state(definitionsById.rpm);
        if (speed.state !== 'live') return { state: speed.state, note: 'Power requires live crankshaft RPM: ' + (speed.note || speed.state) };
        if (now - rpm.at > d.staleMs) return { state: 'stale', note: 'Crankshaft RPM is too old to derive power' };
        if (speed.unit !== 'rpm' || !Number.isFinite(speed.value)) return { state: 'invalid', note: 'Unsupported engine-speed units' };
        if (speed.value === 0) return { state: 'live', value: 0, unit: 'hp',
            quality: 'Derived: live stopped crankshaft establishes zero mechanical power; torque not required' };
        const force = this.state(definitionsById.torque);
        if (force.state !== 'live') return { state: force.state, note: 'Power requires live crankshaft torque: ' + (force.note || force.state) };
        if (now - torque.at > d.staleMs) return { state: 'stale', note: 'Crankshaft torque is too old to derive power' };
        if (Math.abs(rpm.at - torque.at) > d.maxSkewMs) return { state: 'waiting', note: 'RPM and torque deliveries are too far apart to derive power' };
        const torqueNm = force.unit === 'Nm' ? force.value : force.unit === 'lb-ft' ? force.value / 0.7375621492772656 : NaN;
        if (!Number.isFinite(torqueNm)) return { state: 'invalid', note: 'Unsupported crankshaft-torque units' };
        return { state: 'live', value: mechanicalHp(torqueNm, speed.value), unit: 'hp',
            quality: 'Derived: crankshaft Nm × rpm × 2π / 60 / 745.6998715822702; delivery skew ' +
                Math.abs(rpm.at - torque.at) + ' ms (local arrivals, not synchronized vehicle timestamps)' };
    }
    updateDerived(now, definitions = this.derived, delivery) {
        definitions.forEach((d) => {
            const r = this.readings[d.id];
            r.raw = {};
            for (const id of d.dependsOn) {
                const input = this.readings[id];
                r.raw[id] = { value: input.raw, receivedAt: input.at || null };
            }
            r.decoded = this.derivedValue(d, now, delivery);
            if (r.sourceId !== r.decoded.sourceId) { this.gap(r); r.sourceId = r.decoded.sourceId; }
            if (r.decoded.state !== 'live') { this.gap(r); return; }
            let measures = r.decoded.sampleInputs || d.dependsOn;
            if (d.preferred) measures = [r.decoded.sourceId];
            else if (d.tpmsMeasure || d.ambientAdjusted || d.id === 'boostDme') measures = [d.dependsOn[0]];
            else if (d.historyDistance) measures = [d.dependsOn[2]];
            else if (d.id === 'horsepower' && this.readings.rpm.decoded.value === 0) measures = ['rpm'];
            let at = 0, freshAt = null;
            for (const id of measures) {
                const input = this.readings[id];
                // A selected derived input may itself have been recomputed from
                // a retained measurement, without advancing its sample clock.
                at = Math.max(at, input.lastValid ? input.lastValid.at : input.at);
                if (delivery && input.delivery === delivery) freshAt = input.at;
            }
            // References, unit reports and source selection can change the
            // displayed value of an existing measurement without delivering one.
            if (freshAt === null) {
                if (!r.lastValid || r.lastValid.at !== at || r.lastValid.value !== r.decoded.value) this.retain(d, r, at);
                return;
            }
            if (r.at && freshAt - r.at > d.staleMs) this.gap(r);
            r.at = freshAt; r.samples++;
            r.arrivalKind = 'derived';
            this.record(d, r, freshAt);
        });
    }
    state(d, maxAgeMs = Infinity, delivery) {
        const r = this.readings[d.id], now = Date.now();
        if (r.transport) return Object.assign({}, r.transport, { value: r.lastValid && r.lastValid.value, retained: !!r.lastValid });
        if (d.dependsOn) {
            // A dependent in this same physical delivery can use the value just recorded
            // upstream. Independent reads (including draws) still check age and fallback.
            if (delivery && r.delivery === delivery) return r.decoded;
            const derived = this.derivedValue(d, now);
            return derived.state === 'live' ? derived : Object.assign({}, derived,
                { value: r.lastValid && r.lastValid.value, retained: !!r.lastValid });
        }
        if (!d.source) return { state: 'unavailable', note: d.notes };
        if (!r.collecting && !r.at) return { state: 'waiting', note: 'Category is not being collected' };
        if (r.at && (now - r.at > Math.min(d.staleMs, maxAgeMs) || !r.collecting)) {
            return { state: 'stale', value: r.lastValid && r.lastValid.value, retained: !!r.lastValid,
                note: r.collecting ? 'No fresh delivery' : 'Collection paused outside this page' };
        }
        return r.decoded;
    }
    reset() {
        this.startedAt = Date.now();
        Object.keys(this.readings).forEach((id) => {
            const r = this.readings[id]; r.min = null; r.max = null; r.history = []; r.breakNext = true;
        });
        this.changed();
    }
    snapshot(d) {
        const r = this.readings[d.id], now = Date.now(), current = this.state(d);
        return this.storage.snapshot({ schemaVersion: 1, savedAt: now, definitionVersion: 9,
            signal: { id: d.id, name: d.name, category: d.page, group: d.group, kind: d.kind,
                interface: d.source ? D.IF[d.source] : null, instance: d.instance || '1',
                field: d.field || null, member: d.member || null, sourceLead: d.lead || null,
                notes: d.notes, position: d.position || null, positionBasis: d.positionBasis || null,
                dependsOn: d.dependsOn || null, maxInputAgeMs: d.dependsOn ? d.staleMs : null, maxInputSkewMs: d.maxSkewMs || null },
            current, receivedAt: r.at || null, deliveryAgeMs: r.at ? now - r.at : null,
            lastValid: r.lastValid, raw: r.raw, quality: current.quality || r.decoded.quality || null,
            extrema: { min: r.min, max: r.max, startedAt: this.startedAt, scope: 'observation session; ignition unavailable' },
            sampling: { deliveries: r.samples, includesGetterReplies: true, simultaneous: false, derived: !!d.dependsOn },
            units: this.settings.units, precision: this.settings.precision });
    }
}
module.exports = { Model };
