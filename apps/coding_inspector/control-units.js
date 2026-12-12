'use strict';
const Vehicle = require('./vehicle');
const Coding = require('./coding-read');
const { profilesFor, variantFor } = require('./coding-profiles');
const { row, menu } = require('./menu');
const { count } = require('./inspection');
const { validIdentification, stamp } = require('./vehicle-reads');
const N = require('./ncd');

function unitName(unit) {
    const variant = variantFor(unit);
    return variant && variant !== unit.name ? unit.name + ' · ' + variant : unit.name;
}

function byUnit(a, b) {
    return Number(b.addr === 0x63) - Number(a.addr === 0x63) ||
        unitName(a).localeCompare(unitName(b)) || a.addr - b.addr;
}

function revision(cafd) { return cafd.slice(14).replace(/_/g, '.'); }

class ControlUnits {
    constructor(ctx, nav, store, showTree) {
        this.ctx = ctx;
        this.nav = nav;
        this.store = store;
        this.showTree = showTree;
    }

    savedInventory() {
        if (this.inventory) return this.inventory;
        const library = this.store();
        let cached;
        try { cached = library.lastUnits(); }
        catch (error) { this.ctx.log.warn(error.message); }
        if (validIdentification(cached) && cached.units.length) return cached;
        for (const name of library.vehicleReports()) {
            try {
                const id = library.vehicleReport(name).identification;
                if (validIdentification(id) && id.units.length) return id;
            } catch (error) { this.ctx.log.warn(error.message); }
        }
        return null;
    }

    open() {
        let inventory = null, live = false, failed = false, notice = '';
        try { inventory = this.savedInventory(); } catch (error) { this.ctx.log.warn(error.message); }
        const refresh = () => {
            live = false;
            notice = '';
            this.nav.work('Finding control units…', async (active, cancel) => {
                try {
                    const units = await Vehicle.discover(this.ctx, active, cancel);
                    return { at: new Date().toISOString(), units };
                } catch (error) { if (active()) failed = true; throw error; }
            }, id => {
                this.inventory = inventory = id;
                live = true;
                failed = false;
                try { this.store().rememberUnits(id); } catch (error) { notice = 'Inventory could not be saved · ' + error.message; }
            });
        };
        this.nav.push(() => {
            const units = inventory ? inventory.units.slice().sort(byUnit) : [];
            const rows = units.map(unit => Object.assign(row(unitName(unit), '0x' + N.hex(unit.addr),
                () => this.openUnit(unit, live)), { id: unit.addr + '/' + unit.sgbd, live }));
            rows.push(Object.assign(row(failed ? 'Retry discovery' : 'Refresh control units', '', refresh), { id: 'refresh' }));
            const status = inventory ? (live ? 'Vehicle' : 'Saved inventory') + ' · ' + stamp(inventory.at) +
                ' · ' + count(units.length, 'control unit') : '';
            return menu('Control units', [status, notice].filter(Boolean).join('\n'), rows);
        });
        refresh();
    }

    openUnit(unit, live) {
        const profiles = profilesFor(unit), title = unitName(unit);
        let matches = [], lookupErrors = [], lookedUp = false, failedRead = null, saved = [], storageWarning = '';
        const loadSaved = () => {
            try {
                saved = this.store().list().files.filter(info => info.capture ?
                    info.capture.addr === unit.addr && info.capture.sgbd === unit.sgbd :
                    profiles.some(p => p.cafd === info.cafd));
            } catch (error) { storageWarning = error.message; }
        };
        const lookup = () => {
            matches = []; lookupErrors = []; lookedUp = false; failedRead = null;
            this.nav.work('Checking installed CAFDs…', async (active, cancel) => {
                try {
                    return await Vehicle.withReader(this.ctx, active, cancel, 30000,
                        (link, valid) => Coding.readableProfiles(link, unit, valid));
                } catch (error) {
                    if (!active()) throw error;
                    return { matches: [], errors: [error.message] };
                }
            }, result => { matches = result.matches; lookupErrors = result.errors; lookedUp = true; });
        };
        const read = profile => {
            failedRead = null;
            this.nav.work('Reading coding data…', async (active, cancel) => {
                try {
                    const raw = await Vehicle.withReader(this.ctx, active, cancel, 120000,
                        (link, valid) => Coding.readNcd(link, unit, profile, valid));
                    if (active()) return this.store().capture(unit, profile.cafd, raw);
                } catch (error) { if (active()) failedRead = profile; throw error; }
            }, info => { loadSaved(); this.showTree(info, 'Vehicle read · ' + stamp(info.capture.at)); });
        };
        loadSaved();
        this.nav.push(() => {
            const rows = matches.map(profile => Object.assign(failedRead === profile ?
                row('Retry read', profile.cafd, () => read(profile)) :
                row('CAFD ' + profile.cafd.slice(5, 13), revision(profile.cafd), () => read(profile)), { id: profile.cafd }));
            let status = '';
            if (!live) status = 'Saved inventory · live coding unavailable';
            else if (!profiles.length) status = 'No supported coding layout for this ECU.';
            else if (lookupErrors.length) status = 'CAFD lookup incomplete · ' + lookupErrors[0];
            else if (lookedUp && !matches.length) status = 'No matching supported CAFD returned by this ECU.';
            if (!live || failedRead || lookupErrors.length) {
                for (const info of saved) {
                    if (failedRead && info.cafd !== failedRead.cafd) continue;
                    const captured = info.capture, date = stamp(captured ? captured.at : info.imported);
                    const source = (captured ? 'Saved vehicle read' : 'Imported file · ECU unverified') + ' · ' + date;
                    rows.push(Object.assign(row(captured ? 'Open saved read' : 'Open imported NCD',
                        info.cafd.slice(5, 13) + ' · ' + date, () => this.showTree(info, source)), { id: info.id }));
                }
            }
            if (live && profiles.length) rows.push(Object.assign(row(lookupErrors.length ? 'Retry CAFD lookup' : 'Refresh CAFDs',
                '', lookup), { id: 'refresh' }));
            return menu(title, [status, storageWarning].filter(Boolean).join('\n'), rows);
        });
        if (live && profiles.length) lookup();
    }
}

module.exports = { ControlUnits };
