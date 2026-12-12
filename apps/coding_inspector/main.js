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
const { moduleFor } = require('./coding-profiles');
const { openTree } = require('./coding-tree');
const { builtInMap } = require('./definitions');
const { openPalette } = require('./palette-editor');
const SpeakerEditor = require('./speaker-editor');
const { paletteMapFor, speakers } = require('./ambient');
const { openSpeakers, setupRow } = require('./lighting');
const { Session, when } = require('./session');
const { Customize } = require('./customize');
const { Diagnostics } = require('./diagnostics');
const { openGuide } = require('./guide');
const { savedSources } = require('./saved-settings');

mgu.run({ start(ctx) {
    const nav = new Menus(ctx);
    let library, catalog;
    const store = () => { if (!library) library = new Library(ctx.dataDir); return library; };
    const files = () => { if (!catalog) catalog = store().list(); return catalog; };
    const invalidate = () => { catalog = null; };
    const planner = new Planner(nav, output, store);
    const inspect = new Inspection(nav, output, planner);
    const session = new Session(ctx, nav, store, invalidate);
    const inbox = new Inbox(nav, store, changedMap => {
        invalidate();
        if (changedMap && session.source) session.restore(session.source);
    }, snapshot);
    const vehicle = new VehicleReads(ctx, nav, store);
    const units = new ControlUnits(ctx, nav, store, (info, source) => {
        invalidate();
        codingTree(store().open(info.id), source);
    });
    const customize = new Customize(nav, session, () => { nav.home(1); units.open(); });
    const diagnostics = new Diagnostics(ctx, nav, store);

    function output(name, pieces, extension) {
        nav.work('Saving…', active => store().export(name, pieces(), extension, active), file =>
            nav.message('Saved in data/reports\n' + path.basename(file)));
    }

    function mapping(image) {
        const result = { warning: '' };
        try { result.supplied = store().suppliedMap(image); }
        catch (error) { result.warning = 'Field map unavailable · ' + error.message; }
        try { result.builtin = builtInMap(image); }
        catch (error) { result.warning = 'Built-in definitions unavailable · ' + error.message; }
        return result;
    }

    // Keep both definitions and their existing draft identities. A small
    // imported map should never hide the built-in FDL tree or give its
    // names to a comparison performed with a different definition.
    function chooseMap(image, open, other) {
        const left = mapping(image), right = other ? mapping(other) : left;
        const warning = left.warning || right.warning;
        const apply = key => open(left[key], warning, right[key]);
        const supplied = left.supplied && right.supplied;
        const builtin = left.builtin && right.builtin;
        if (!supplied || !builtin) return apply(supplied ? 'supplied' : builtin ? 'builtin' : 'none');
        const choose = key => { nav.pop(); apply(key); };
        nav.push(() => menu('Choose field definitions', image.cafd + '\nEach map has its own saved file draft.', [
            row('Imported field map', count(left.supplied.fields.length, 'field'), () => choose('supplied')),
            row('Built-in definitions', 'Full FDL layout', () => choose('builtin'))
        ]));
    }

    function codingTree(image, source) {
        chooseMap(image, (map, warning) => openTree(nav, inspect, image, map, source, warning));
    }

    function comparePair(before, after) {
        const aligned = before.cafd && before.cafd === after.cafd &&
            (!after.headerCafd || after.headerCafd === after.cafd) && (!before.headerCafd || before.headerCafd === before.cafd);
        if (!aligned) return inspect.compare(before, after, null, '');
        chooseMap(before, (map, warning, other) => inspect.compare(before, after, map, warning, other), after);
    }

    function candidates(before) {
        const list = files().files.filter(e => e.id !== before.info.id && !N.comparisonIssue(before, e));
        if (!list.length) { inbox.open(false, 'Import a compatible second read for this comparison.'); return; }
        nav.push(() => ({ title: 'Choose comparison', info: 'Original · ' + caption(before.info), count: list.length,
            at: i => row(list[i].name, caption(list[i]), () => comparePair(before, store().open(list[i].id))) }));
    }

    function side(entry) {
        return entry.capture ? 'Vehicle 0x' + N.hex(entry.capture.addr) + ' · ' + when(entry.capture.at) :
            'Imported' + (entry.origin.includes(' / ') ? ' · ' + entry.origin.split(' / ')[1] : '') + ' · ' + when(entry.imported);
    }

    function pair(entries) {
        const before = entries.filter(e => /^App inbox \/ Before$/i.test(e.origin));
        const after = entries.filter(e => /^App inbox \/ After$/i.test(e.origin));
        const pairs = [];
        for (const a of before) for (const b of after)
            if (a.cafd && a.cafd === b.cafd && !N.comparisonIssue(a, b)) pairs.push([a, b]);
        if (pairs.length !== 1) return null;
        const [a, b] = pairs[0];
        return row('Compare Before and After', a.cafd.slice(5, 13),
            () => comparePair(store().open(a.id), store().open(b.id)));
    }

    function moduleTitle(info) { return moduleFor(info.cafd) || (info.cafd ? info.cafd.slice(0, 13) : 'Other files'); }

    function byModule(title) {
        nav.push(() => {
            const entries = files().files.filter(e => moduleTitle(e) === title);
            const shortcut = pair(entries);
            const rows = entries.map(e => Object.assign(row(e.name, side(e), () => snapshot(e)), { id: e.id }));
            if (shortcut) rows.unshift(shortcut);
            if (!entries.length) rows.push(row('Back to coding files', '', () => nav.pop()));
            return menu(title, count(entries.length, 'archived read'), rows);
        });
    }

    function libraryPage() {
        invalidate();
        nav.push(() => {
            const listing = files(), entries = listing.files;
            const rows = [
                row('Import inbox', 'Local files', () => inbox.open(false)),
                row('Saved settings', 'Drafts and comparisons', () => savedSources(nav, session, output, inspect)),
                row('Option guide', 'Coverage and evidence', () => openGuide(nav, session, output, customize))
            ];
            const shortcut = pair(entries);
            if (shortcut) rows.unshift(shortcut);
            const modules = new Map();
            for (const e of entries) {
                const key = moduleTitle(e);
                modules.set(key, 1 + (modules.get(key) || 0));
            }
            for (const key of Array.from(modules.keys()).sort())
                rows.push(Object.assign(row(key, count(modules.get(key), 'read'), () => byModule(key)), { id: key }));
            const info = entries.length ? count(entries.length, 'archived read') : 'Place E-Sys reads in data/inbox, then import them.';
            return menu('Coding files', [info, listing.warnings[0]].filter(Boolean).join('\n'), rows);
        });
    }

    function remove(info) {
        nav.confirm({ heading: 'Remove archived copy?', subtitle: info.name,
            rows: [['Source', info.origin], ['Imported', when(info.imported)], ['SHA-256', info.sha256.slice(0, 12)]],
            note: 'Removes this copy and its file drafts. The inbox original and exported reports stay in place.',
            actions: [
                { label: 'Keep snapshot', primary: true, run: () => 'close' },
                { label: 'Remove from this library', run: () => {
                    const message = store().remove(info.id);
                    invalidate();
                    session.removed(info.id);
                    nav.pop();
                    nav.pop();
                    nav.message(message);
                } }
            ] });
    }

    function snapshot(info, notice) {
        const image = store().open(info.id);
        const palette = paletteMapFor(image), table = speakers(image);
        const lightingSetup = setupRow(inspect, image);
        const speakerDraft = table && table.known && SpeakerEditor.planFor(image);
        const withMap = open => chooseMap(image, (map, warning) => {
            if (map) open(map);
            else nav.message(warning || (image.format === 'opaque' ? 'Unknown encoding. Browse by file offset.' :
                'Import a field map for the exact CAFD revision in the filename.'));
        });
        const details = () => nav.push(() => menu('File identity',
            info.sha256.slice(0, 32) + '\n' + info.sha256.slice(32), [
                row('Filename', info.name), row('Import source', info.origin), row('Imported', info.imported),
                row('File size', count(info.bytes, 'byte')), row('Data size', count(image.size, 'byte')),
                row('Data records', image.records === null ? 'Opaque' : String(image.records)),
                row('Header CAFD', image.headerCafd || 'Unknown'), row('Encoding', encoding(image))
            ]));
        nav.push(() => {
            const rows = [
                row('Browse coding tree', '', () => codingTree(image, side(info))),
                row('Compare with another read', '', () => candidates(image)),
                row('Plan settings', 'File draft', () => withMap(map => planner.open(image, map)))
            ];
            if (image.headerCafd && image.headerCafd === image.cafd) {
                rows.push(row('Open in Customize', 'This read', () => session.openFiles([info])));
                // Folder membership is an explicit user choice. A loose set
                // of entries from the inbox is never implicitly one car.
                if (!info.capture && info.origin.startsWith('App inbox / ')) {
                    const related = files().files.filter(e => e.origin === info.origin && e.cafd && e.format === 'srecord');
                    if (related.length > 1) rows.push(row('Customize this folder', count(related.length, 'read'), () =>
                        nav.confirm({ heading: 'Use these reads together?', subtitle: info.origin,
                            rows: [['Coding files', String(related.length)]],
                            note: 'Choose this only if every read is from one car. The folder gets its own local draft.',
                            actions: [
                                { label: 'Cancel', primary: true, run: () => 'close' },
                                { label: 'Open folder in Customize', run: () => session.openFiles(related) }
                            ] })));
                }
                if (lightingSetup) rows.push(lightingSetup);
                if (palette) rows.push(row('Ambient color library', 'RGB draft',
                    () => openPalette(nav, image, store, output)));
                if (table) rows.push(row('Speaker lighting', 'Read-only', () => openSpeakers(nav, table)));
                if (speakerDraft)
                    rows.push(row('Plan speaker colors', 'File draft', () => SpeakerEditor.openSpeakerEditor(nav, image, store, output)));
            }
            rows.push(row('Browse data ranges', String(image.spans.length), () => inspect.contents(image)),
                row('Decoded fields', image.format === 'srecord' && image.cafd ? 'View' : 'Unavailable',
                    () => withMap(map => inspect.fields(image, map))),
                row('File identity', 'SHA-256', details),
                row('Export original NCD', '', () => output(image.cafd || 'original', () => [store().original(info.id)], '.ncd')),
                row('Remove archived copy', '', () => remove(info)));
            return menu('Snapshot', [notice, image.cafd || 'Unknown CAFD revision', side(info)].filter(Boolean).join('\n'), rows);
        });
    }

    nav.start([() => customize.home(), () => menu('Expert', 'Explore vehicle coding and saved reads', [
        row('Control units', 'Current and saved', () => units.open()),
        row('Vehicle reports', 'Inventory history', () => vehicle.history()),
        row('Coding files', 'Import, compare and plan', libraryPage)
    ]), () => diagnostics.home()]);
} });
