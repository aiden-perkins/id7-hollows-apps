'use strict';
const { isMap } = require('./library');
const { row, menu } = require('./menu');
const { count } = require('./inspection');

class Inbox {
    constructor(nav, store, invalidate, snapshot) {
        this.nav = nav;
        this.store = store;
        this.invalidate = invalidate;
        this.snapshot = snapshot;
    }

    import(entry, approval) {
        const result = this.store().import(entry, approval);
        if (result.replacement) entry.status = 'Review map';
        else if (result.duplicate) entry.status = 'Already imported';
        else entry.status = result.map ? 'Map saved' : 'Archived';
        if (result.info || result.map) this.invalidate(!!result.map);
        return result;
    }

    one(entry, approval) {
        const nav = this.nav;
        nav.work('Importing ' + entry.name + '…', () => this.import(entry, approval), result => {
            if (approval) nav.back();
            if (result.replacement) {
                const p = result.replacement;
                nav.push(() => menu('Replace field map?', p.cafd + ' · ' + count(p.fields, 'field') +
                    '\nCurrent ' + p.oldHash.slice(0, 12) + ' → proposed ' + p.newHash.slice(0, 12), [
                    row('Keep current map', '', () => nav.back()),
                    row('Use new map', '', () => this.one(entry, p))
                ]));
            } else if (result.map) nav.message(entry.status + ' · ' + result.map.cafd);
            else this.snapshot(result.info, entry.status);
        });
    }

    open(autoImport, hint) {
        const nav = this.nav;
        let listing = this.store().inputs(), notice = hint || '';
        const refresh = () => { listing = this.store().inputs(); notice = ''; };
        const all = () => nav.work('Importing local files…', async active => {
            const totals = { reads: 0, maps: 0, unchanged: 0, review: 0, failed: 0 };
            for (const entry of listing.files) {
                if (!active()) return;
                try {
                    const result = this.import(entry);
                    if (result.replacement) totals.review++;
                    else if (result.duplicate) totals.unchanged++;
                    else if (result.map) totals.maps++;
                    else totals.reads++;
                } catch (error) {
                    entry.status = 'Failed · ' + error.message;
                    totals.failed++;
                }
                await new Promise(resolve => setImmediate(resolve));
            }
            return [totals.reads && count(totals.reads, 'read'), totals.maps && count(totals.maps, 'map'),
                totals.unchanged && totals.unchanged + ' already imported', totals.review && totals.review + ' to review',
                totals.failed && totals.failed + ' failed'].filter(Boolean).join(' · ');
        }, summary => { notice = summary; });
        nav.push(() => {
            const actions = [];
            if (listing.files.length) actions.push(row('Import all', count(listing.files.length, 'file'), all));
            actions.push(row('Refresh inbox', '', refresh));
            const info = [notice, listing.files.length ? 'Select a file to inspect or review it.' :
                'Place .ncd reads and .coding-map.json definitions in data/inbox.\nUse Before and After folders for matching filenames.',
                listing.warnings[0]].filter(Boolean).join('\n');
            return { title: 'Local inbox', info, count: actions.length + listing.files.length, at: i => {
                if (i < actions.length) return actions[i];
                const e = listing.files[i - actions.length];
                const detail = [e.folder || (isMap(e.name) ? 'Field map' : ''), e.status].filter(Boolean).join(' · ');
                return row(e.name, detail, () => this.one(e));
            } };
        });
        if (autoImport && listing.files.length) all();
    }
}

module.exports = { Inbox };
