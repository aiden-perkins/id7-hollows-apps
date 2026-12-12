'use strict';
const N = require('./ncd');
const Vehicle = require('./vehicle');
const { row, menu } = require('./menu');
const { count } = require('./inspection');

const stamp = at => at.slice(0, 10) + ' ' + at.slice(11, 19) + ' UTC';
const validDate = at => typeof at === 'string' && Number.isFinite(Date.parse(at));

function validIdentification(id) {
    return !!id && validDate(id.at) && Array.isArray(id.units) && id.units.length <= 256 && id.units.every(u => u &&
        Number.isInteger(u.addr) && u.addr >= 0 && u.addr <= 255 && typeof u.name === 'string' && typeof u.sgbd === 'string');
}

function checkReport(r) {
    const h = r && r.headUnit, id = r && r.identification;
    if (!r || r.kind !== 'vehicle-inventory' || r.schema !== 1 || !h || !validDate(h.at) ||
        !Array.isArray(h.values) || !h.values.every(f => f && typeof f.label === 'string' &&
            typeof f.getter === 'string' && typeof f.text === 'string' && (f.value === null || Number.isInteger(f.value))) ||
        (id !== null && !validIdentification(id)) ||
        (r.identificationError != null && typeof r.identificationError !== 'string')) throw new Error('Damaged vehicle report.');
    return r;
}

class VehicleReads {
    constructor(ctx, nav, store) { this.ctx = ctx; this.nav = nav; this.store = store; }

    captureHeadUnit() {
        return { schema: 1, kind: 'vehicle-inventory',
            headUnit: { at: new Date().toISOString(), values: Vehicle.localCoding(this.ctx) },
            identification: null, identificationError: null };
    }

    async save(report, active) {
        try {
            await this.store().export('vehicle-inventory', [JSON.stringify(report, null, 2) + '\n'], '.json', active);
            return { text: 'Saved in data/reports' };
        } catch (error) {
            if (!active()) throw error;
            this.ctx.log.warn('Vehicle report: ' + error.message);
            return { text: 'Save failed · ' + error.message, retry: true };
        }
    }

    read() {
        const nav = this.nav;
        let report = this.captureHeadUnit(), storage;
        const identify = () => {
            const current = report;
            nav.work('Identifying control units…', async (active, onCancel) => {
                try {
                    const units = await Vehicle.discover(this.ctx, active, onCancel);
                    if (!active()) return;
                    current.identification = { at: new Date().toISOString(), units };
                } catch (error) {
                    if (!active()) return;
                    current.identificationError = error.message;
                }
                if (!current.identification && !current.headUnit.values.some(f => f.value !== null)) {
                    const flags = current.headUnit.values.map(f => f.getter + '=' + f.text);
                    this.ctx.log.warn('Empty vehicle read · ' + flags.concat(current.identificationError).join(' · '));
                    return { text: 'No readings to save' };
                }
                return this.save(current, active);
            }, saved => { storage = saved; });
        };
        const again = () => { report = this.captureHeadUnit(); storage = null; identify(); };
        nav.push(() => {
            const actions = [];
            if (storage && storage.retry) actions.push(row('Retry save', '', () =>
                nav.work('Saving vehicle read…', active => this.save(report, active), saved => { storage = saved; })));
            actions.push(row('Read again', '', again));
            return this.view('Vehicle read', report, storage && storage.text, actions);
        });
        identify();
    }

    view(title, report, notice, actions) {
        const h = report.headUnit, id = report.identification;
        const summary = [stamp(h.at), id && count(id.units.length, 'control unit'), notice].filter(Boolean).join(' · ');
        const info = [summary, report.identificationError].filter(Boolean).join('\n');
        const rows = h.values.map(f => row(f.label, f.text, () => this.nav.push(() => menu(f.label, f.text, [
            row('MGU getter', f.getter), row('Raw value', f.value === null ? 'Unavailable' : String(f.value)),
            row('Read time', h.at)
        ]))));
        rows.push(...actions);
        if (id) for (const unit of id.units) {
            const address = '0x' + N.hex(unit.addr);
            const identity = address + ' · ' + (unit.sgbd ? 'SGBD ' + unit.sgbd : 'Index unavailable');
            rows.push(row(unit.name, identity, () => this.nav.push(() => menu(unit.name, 'Name estimated from diagnostic address', [
                row('Diagnostic address', address), row('SGBD index', unit.sgbd || 'Unavailable'),
                row('CAFD revision', 'Unknown'), row('Read time', id.at)
            ]))));
        }
        return menu(title, info, rows);
    }

    history() {
        const open = name => {
            const report = checkReport(this.store().vehicleReport(name));
            const notice = !report.identification && !report.identificationError ? 'ECU identification was not recorded' : '';
            this.nav.push(() => this.view('Saved vehicle read', report, notice, []));
        };
        this.nav.push(() => {
            const names = this.store().vehicleReports();
            const rows = [row('Read vehicle', 'New report', () => this.read())];
            for (const name of names) {
                try {
                    const r = checkReport(this.store().vehicleReport(name));
                    const units = r.identification && r.identification.units.length;
                    const partial = !units || r.identificationError || r.headUnit.values.some(f => f.value === null);
                    rows.push(Object.assign(row(stamp(r.headUnit.at), [partial && 'Partial', units && count(units, 'control unit')]
                        .filter(Boolean).join(' · '), () => open(name)), { id: name }));
                } catch (error) { rows.push(row(name, 'Damaged report')); }
            }
            return menu('Vehicle reports', names.length ? 'Newest first' : 'Read the vehicle to save an inventory here.', rows);
        });
    }
}

module.exports = { VehicleReads, validIdentification, stamp };
