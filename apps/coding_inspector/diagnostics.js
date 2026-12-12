'use strict';

const Vehicle = require('./vehicle');
const Faults = require('./fault-report');
const { menu, row } = require('./menu');
const { hex } = require('./ncd');
const { count } = require('./inspection');
const { stamp } = require('./vehicle-reads');

// SAE J1979 Mode 01. Require the exact PID echo and payload width before
// decoding. https://obd-data.com/pids/ and the kit's OBD sensor definitions.
const readings = [
    { name: 'Engine speed', pid: 0x0c, size: 2, format: n => n / 4 + ' rpm' },
    { name: 'Vehicle speed', pid: 0x0d, size: 1, format: n => n + ' km/h' },
    { name: 'Engine coolant', pid: 0x05, size: 1, format: n => (n - 40) + ' °C' },
    { name: 'Engine controller voltage', pid: 0x42, size: 2, format: n => (n / 1000).toFixed(3) + ' V' }
];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const target = 0x12;
const names = u => u.name + ' · 0x' + hex(u.addr);
const state = report => (report.complete ? 'Complete' : 'Incomplete') + ' · ' +
    report.checked + '/' + report.expected + ' checked · ' + count(report.faultCount, 'code');
const listing = (r, retry) => {
    const rows = readings.map(d => {
        const v = r.get(d.pid);
        const old = v && v.text && (v.stale || Date.now() - v.at > 3500);
        return Object.assign(row(d.name, v && v.text ? (old ? 'Stale · ' : '') + v.text :
            (v && v.issue || 'Checking…')), { id: d.pid });
    });
    if (retry) rows.push(row('Retry readings', '', retry));
    return rows;
};

function decode(d, reply) {
    if (!reply) return { issue: 'No response' };
    if (reply[0] === 0x7f && reply[1] === 1) return { issue: 'Unavailable' };
    if (reply.length !== d.size + 2 || reply[0] !== 0x41 || reply[1] !== d.pid ||
        !Array.from(reply).every(v => Number.isInteger(v) && v >= 0 && v <= 255)) return { issue: 'Invalid reply' };
    const n = d.size === 1 ? reply[2] : 256 * reply[2] + reply[3];
    return { at: Date.now(), text: d.format(n) };
}

class Diagnostics {
    constructor(ctx, nav, store) {
        this.ctx = ctx;
        this.nav = nav;
        this.store = store;
        nav.listen((frame, visible) => {
            if (visible && frame.type === 'live') {
                if (!frame.failed && !this.liveJob) this.stream(frame);
            } else this.stop();
        });
    }

    home() {
        return menu('Diagnostics', 'Read-only checks · Results stay separate from coding drafts', [
            row('Fault codes', 'Scan control units', () => this.scan()),
            row('Live data', 'Engine and vehicle', () => this.live()),
            row('History', 'Saved fault scans', () => this.history())
        ]);
    }

    scan() {
        const nav = this.nav;
        let report, saved;
        const run = () => {
            nav.work('Finding control units…', async (valid, cancel) => {
                const units = await Vehicle.discover(this.ctx, valid, cancel);
                if (!valid()) return;
                nav.message('Checking fault codes…');
                const replies = await Vehicle.readFaults(this.ctx, valid, cancel);
                if (!valid()) return;
                const result = Object.assign({ schema: 1, kind: 'fault-scan', at: new Date().toISOString(),
                    source: 'Vehicle' }, Faults.buildReport(units, replies));
                return { report: result, saved: await this.save(result, valid) };
            }, result => { report = result.report; saved = result.saved; });
        };
        nav.push(() => {
            if (!report) return menu('Fault codes', '', [row('Retry scan', '', run)]);
            const actions = [];
            if (!saved) actions.push(row('Retry save', '', () => nav.work('Saving scan…',
                valid => this.save(report, valid), ok => { saved = ok; })));
            // Keep an unsaved report reachable via Back, even if the next
            // scan or its save also fails. Saved results stay in History.
            actions.push(row('Scan again', '', saved ? run : () => this.scan()));
            return this.result(report, actions, saved ? 'Saved to History' : 'Couldn’t save this scan');
        });
        run();
    }

    async save(report, valid) {
        if (!Faults.isReport(report)) throw new Error('Fault report validation failed.');
        try {
            await this.store().export('fault-scan', [JSON.stringify(report) + '\n'], '.json', valid);
            return true;
        } catch (error) {
            if (valid()) this.ctx.log.warn('Fault report · ' + error.message);
            return false;
        }
    }

    result(report, actions, saved) {
        const good = report.units.filter(u => u.ok && !u.dtcs.length);
        const bad = report.units.filter(u => !u.ok);
        const rows = report.units.filter(u => u.dtcs.length).map(u =>
            row(names(u), count(u.dtcs.length, 'code'), () => this.unit(u, report)));
        if (bad.length) rows.push(row('Could not check', count(bad.length, 'system'),
            () => this.nav.push(() => menu('Could not check', 'No conclusion is available for these systems.',
                bad.map(u => row(names(u), u.error))))));
        if (good.length) rows.push(row('No codes reported', count(good.length, 'system'),
            () => this.nav.push(() => menu('No codes reported', stamp(report.at),
                good.map(u => row(names(u), u.variant || 'Checked'))))));
        rows.push(...actions);
        const title = report.complete && report.faultCount === 0 ? 'No fault codes reported' : 'Fault codes';
        return menu(title, [report.source + ' · ' + stamp(report.at) + (saved ? ' · ' + saved : ''), state(report) +
            (report.activeCount ? ' · ' + report.activeCount + ' active' : '')].join('\n'), rows);
    }

    unit(unit, report) {
        this.nav.push(() => menu(names(unit), stamp(report.at) + (unit.variant ? ' · ' + unit.variant : ''),
            unit.dtcs.map(d => row(d.code + ' · ' + d.text, d.label, () => this.nav.push(() =>
                menu(d.code + ' · ' + d.label, [d.text, d.source].join('\n'), [
                    row('Control unit', names(unit)), row('Variant', unit.variant || 'Unknown'),
                    row('Recorded', stamp(report.at)), row('Status byte', '0x' + hex(d.status)),
                    ...d.details.map(s => row(s, ''))
                ]))))));
    }

    history() {
        this.nav.push(() => {
            const library = this.store();
            const rows = library.faultReports().map(name => {
                try {
                    const report = library.faultReport(name);
                    return row(stamp(report.at), state(report),
                        () => this.nav.push(() => this.result(report, [], 'History')));
                } catch (error) { return row(name, 'Damaged report'); }
            });
            return menu('History', rows.length ? 'Vehicle fault scans · Newest first' : 'A fault scan saves its results here.', rows);
        });
    }

    live() {
        const samples = new Map();
        let page;
        const retry = () => { page.failed = ''; this.stream(page); };
        page = this.nav.push(() => menu('Live data', page && page.failed ||
            'Engine controller · A stale value is the last valid reading.', listing(samples, page && page.failed && retry)),
        { type: 'live', samples, failed: '' });
    }

    stop() {
        const job = this.liveJob;
        this.liveJob = null;
        if (!job) return;
        clearInterval(job.timer);
        if (job.cancel) job.cancel();
        for (const v of job.samples.values()) if (v.text) v.stale = true;
    }

    stream(page) {
        const nav = this.nav;
        const job = this.liveJob = { samples: page.samples };
        const active = () => this.liveJob === job && nav.foreground() && nav.current() === page;
        // No redraw records a sample. Keep the timestamps on the last valid
        // delivery so a blocked or silent transport cannot display fresh data.
        job.timer = setInterval(() => {
            if (!active()) return;
            for (const v of page.samples.values()) if (v.text && !v.stale && Date.now() - v.at > 3500) {
                v.stale = true;
                nav.refresh();
            }
        }, 500);
        Vehicle.withReader(this.ctx, active, cancel => { job.cancel = cancel; }, 0, async (link, valid) => {
            let silent = 0;
            while (valid()) {
                const start = Date.now();
                let any = false;
                for (const d of readings) {
                    if (!valid()) return;
                    const reply = await link.physical(target, 1, [d.pid], 650,
                        u => u[0] === 0x41 && u[1] === d.pid || u[0] === 0x7f && u[1] === 1);
                    if (!valid()) return;
                    const value = decode(d, reply), old = page.samples.get(d.pid);
                    if (value.text) any = true;
                    if (!value.text && old && old.text) old.stale = true;
                    else page.samples.set(d.pid, value);
                }
                nav.refresh();
                silent = any ? 0 : silent + 1;
                if (silent >= 2 || link.silent(target)) throw new Error('No current readings available.');
                await wait(Math.max(50, 1000 - (Date.now() - start)));
            }
        }).catch(error => {
            if (!active()) return;
            page.failed = error.message;
            for (const d of readings) if (!page.samples.has(d.pid)) page.samples.set(d.pid, { issue: 'Unavailable' });
            this.stop();
            nav.refresh();
        });
    }
}

module.exports = { Diagnostics, readings, decode };
