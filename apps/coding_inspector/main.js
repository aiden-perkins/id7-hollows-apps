'use strict';
const mgu = require('./kit/mgu');
const path = require('path');
const N = require('./ncd');
const { Library } = require('./library');
const { Menus, row, menu } = require('./menu');
const { Inspection, caption, encoding, count } = require('./inspection');
const { Planner } = require('./planner');
const { Inbox } = require('./inbox');
const { VehicleReads } = require('./vehicle-reads');
const { ControlUnits } = require('./control-units');
const { openTree } = require('./coding-tree');

mgu.run({ start(ctx) {
    const nav = new Menus(ctx);
    const inspect = new Inspection(nav, output);
    let library, catalog;
    const store = () => { if (!library) library = new Library(ctx.dataDir); return library; };
    const files = () => { if (!catalog) catalog = store().list(); return catalog; };
    const planner = new Planner(nav, output, store);
    const inbox = new Inbox(nav, store, () => { catalog = null; }, snapshot);
    const vehicle = new VehicleReads(ctx, nav, store);
    const controlUnits = new ControlUnits(ctx, nav, store, (info, source) => {
        catalog = null;
        codingTree(store().open(info.id), source);
    });

    function output(name, pieces, extension) {
        nav.work('Saving…', active => store().export(name, pieces(), extension, active), file =>
            nav.message('Saved in data/reports\n' + path.basename(file)));
    }

    function libraryPage(selectBaseline) {
        if (!selectBaseline) catalog = null;
        nav.push(() => {
            const listing = files(), entries = listing.files;
            const controls = [row('Choose local files', 'Inbox', () => inbox.open(false))];
            const info = entries.length ? (selectBaseline ? 'Choose the original read.' : count(entries.length, 'archived read')) :
                'Place E-Sys reads in data/inbox, then import them.';
            return { title: selectBaseline ? 'Choose baseline' : 'NCD library', info: [info, listing.warnings[0]].filter(Boolean).join('\n'),
                count: entries.length + controls.length, at: (i) => {
                    if (i < controls.length) return controls[i];
                    const e = entries[i - controls.length];
                    return row(e.name, caption(e), () => selectBaseline ? candidates(store().open(e.id)) : snapshot(e));
                } };
        });
    }

    function fieldMap(image) {
        try { return { map: store().mapFor(image), warning: '' }; }
        catch (error) { return { map: null, warning: 'Field map unavailable: ' + error.message }; }
    }

    function codingTree(image, source) {
        const mapping = fieldMap(image);
        openTree(nav, inspect, image, mapping.map, source, mapping.warning);
    }

    function planSettings() {
        catalog = null;
        const listing = files(), mapped = store().mappedReads(listing.files);
        const open = info => {
            const image = store().open(info.id), mapping = fieldMap(image);
            if (mapping.map) planner.open(image, mapping.map);
            else nav.message(mapping.warning || 'The field map is unavailable.');
        };
        if (mapped.length === 1) { open(mapped[0]); return; }
        if (!mapped.length) {
            inbox.open(false, listing.warnings[0] || 'Settings need an addressed NCD and a field map for the same CAFD revision.');
            return;
        }
        nav.push(() => ({ title: 'Choose a read', info: 'Choose the read to plan from.', count: mapped.length,
            at: i => row(mapped[i].name, caption(mapped[i]), () => open(mapped[i])) }));
    }

    function comparePair(before, after) {
        const bothKnown = before.cafd && before.cafd === after.cafd && (!after.headerCafd || after.headerCafd === after.cafd);
        const mapping = bothKnown ? fieldMap(before) : { map: null, warning: '' };
        inspect.compare(before, after, mapping.map, mapping.warning);
    }

    function compareReads() {
        catalog = null;
        const listing = files(), entries = listing.files;
        if (entries.length < 2) {
            inbox.open(false, listing.warnings[0] || 'Import two NCD reads to compare.');
            return;
        }
        // The two local folder names explicitly assign direction. Import time is
        // unreliable when a pair of reads arrives together from the laptop.
        if (entries.length === 2) {
            const before = entries.find(e => /^App inbox \/ Before$/i.test(e.origin));
            const after = entries.find(e => /^App inbox \/ After$/i.test(e.origin));
            if (before && after && before.cafd && before.cafd === after.cafd && !N.comparisonIssue(before, after)) {
                comparePair(store().open(before.id), store().open(after.id));
                return;
            }
        }
        libraryPage(true);
    }

    function snapshot(info, notice) {
        const image = store().open(info.id);
        const withMap = (open) => {
            const mapping = fieldMap(image);
            if (mapping.map) open(mapping.map);
            else nav.message(mapping.warning || (image.format === 'opaque' ? 'Unknown encoding. Browse by file offset.' :
                'Import a field map for the exact CAFD revision in the filename.'));
        };
        nav.push(() => {
            const rows = [
                row('Browse coding tree', '', () => codingTree(image, 'Saved NCD · ' + info.imported)),
                row('Compare with another read', '', () => candidates(image)),
                row('Plan setting changes', 'Draft', () => withMap(map => planner.open(image, map))),
                row('Browse data ranges', String(image.spans.length), () => inspect.contents(image)),
                row('Decoded fields', image.format === 'srecord' && image.cafd ? 'View' : 'Unavailable',
                    () => withMap(map => inspect.fields(image, map))),
                row('File identity', 'SHA-256', () => nav.push(() => menu('File identity',
                    info.sha256.slice(0, 32) + '\n' + info.sha256.slice(32), [
                        row('Filename', info.name), row('Import source', info.origin), row('Imported', info.imported),
                        row('File size', count(info.bytes, 'byte')), row('Data size', count(image.size, 'byte')),
                        row('Data records', image.records === null ? 'Opaque' : String(image.records))
                    ]))),
                row('Export original NCD', '', () => output(image.cafd || 'original', () => [store().original(info.id)], '.ncd')),
                row('Remove archived copy', '', () => nav.push(() => menu('Remove archived copy?', info.name + '\n' + caption(info), [
                    row('Keep snapshot', '', () => nav.back()), row('Remove from this library', '', () => {
                        store().remove(info.id); catalog = null; nav.back(); nav.back(); nav.message('Archived copy removed.');
                    })
                ])))
            ];
            return menu('Snapshot', [notice, image.cafd ? 'Filename · ' + image.cafd : 'Unknown CAFD revision', encoding(image)].filter(Boolean).join('\n'), rows);
        });
    }

    function candidates(before) {
        const candidates = files().files.filter((e) => e.id !== before.info.id);
        if (!candidates.length) { inbox.open(false, 'Import a second NCD to compare with this read.'); return; }
        nav.push(() => ({ title: 'Choose comparison', info: 'Baseline · ' + caption(before.info), count: candidates.length,
        at: (i) => {
            const candidate = candidates[i];
            const issue = N.comparisonIssue(before, candidate);
            return row(candidate.name, issue ? 'Incompatible' : caption(candidate), () => {
                if (issue) { nav.message(issue); return; }
                comparePair(before, store().open(candidate.id));
            });
        } }));
    }

    nav.push(() => menu('Coding Inspector', '', [
        row('Control units', 'ECUs and coding data', () => controlUnits.open()),
        row('Read vehicle', 'MGU settings and control units', () => vehicle.read()),
        row('Saved vehicle reads', '', () => vehicle.history()),
        row('Import inbox', 'Local files', () => inbox.open(true)),
        row('Compare reads', '', compareReads),
        row('Plan settings', 'Draft from an NCD', planSettings),
        row('NCD library', '', () => libraryPage(false))
    ]));
    nav.start();
} });
