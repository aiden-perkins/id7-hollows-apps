'use strict';

const { row, menu } = require('./menu');
const { count } = require('./inspection');
const { categories, resolveOptions, compareItems } = require('./options');
const { when } = require('./session');
const { moduleFor, profileForCafd } = require('./coding-profiles');
const { across } = require('./function-index');
const N = require('./ncd');
const Fdl = require('./fdl');
const SavedFdl = require('./saved-fdl');
const Ambient = require('./ambient');
const { compareRow } = require('./lighting');
const { variant } = require('./option-evidence');

const sourceKey = selected => typeof selected === 'string' ? selected : selected.key;

function sourceView(garage, selected) {
    // Keep the file ids and observation times shown in the chooser. A
    // vehicle can refresh under the same key while Expert is in the back.
    const source = typeof selected === 'string' ? garage.load(selected) : selected;
    if (!source) throw new Error('This saved source is no longer available.');
    const { reads, missing } = garage.observations(source);
    const observations = reads.map(v => v.read);
    const items = resolveOptions(observations);
    const files = reads.map(({ read }) => ({
        cafd: read.image.cafd, ecu: read.addr, at: read.at, sha256: read.image.info.sha256, warning: read.warning
    }));
    const lighting = cafd => {
        const matches = observations.filter(r => r.image.cafd === cafd);
        if (matches.length !== 1) return null;
        const read = matches[0];
        return read.addr == null || profileForCafd(cafd).addresses.includes(read.addr) ? read.image : null;
    };
    return { items, lighting, observations, variant: variant(observations),
        info: { title: garage.describe(source), at: source.at, files, missing } };
}

// Compare observations, never a draft with a different car. Neither the
// private garage keys nor unneeded raw NCDs belong in this report.
function compareSnapshot(garage, before, after) {
    if (sourceKey(before) === sourceKey(after)) throw new Error('Choose two different saved sources.');
    const a = sourceView(garage, before), b = sourceView(garage, after);
    const lighting = [Ambient.BDC, Ambient.RAM].map(cafd =>
        Ambient.compareColors(a.lighting(cafd), b.lighting(cafd), a.variant, b.variant)).filter(Boolean);
    const report = { schema: 1, kind: 'saved-settings-comparison', created: new Date().toISOString(),
        baseline: a.info, comparison: b.info, settings: compareItems(a.items, b.items),
        lighting: lighting.length ? lighting : undefined };
    return { report, before: a.observations, after: b.observations };
}

function compareSources(garage, before, after) {
    return compareSnapshot(garage, before, after).report;
}

function sourceDetails(nav, title, source) {
    const rows = source.files.map(f => {
        const unit = (moduleFor(f.cafd) || 'Coding file') + (f.ecu == null ? '' : ' · 0x' + N.hex(f.ecu));
        return Object.assign(row(unit, f.cafd.slice(5), () => nav.push(() =>
            menu(unit, [source.title, f.cafd, f.warning].filter(Boolean).join('\n'), [
                row('Reading', when(f.at)), row('SHA-256 · 1', f.sha256.slice(0, 32)),
                row('SHA-256 · 2', f.sha256.slice(32))
            ]))), { help: when(f.at) });
    });
    for (const f of source.missing) rows.push(row(f.cafd, 'Unavailable'));
    nav.push(() => menu(title, source.title + ' · ' + when(source.at), rows));
}

function summary(nav, output, inspect, { report: result, before, after }) {
    const { baseline, comparison, settings } = result;
    const absent = baseline.missing.length + comparison.missing.length;
    const status = !settings.shared ? 'No interpretable settings in common.' :
        count(settings.changes.length, 'change') + ' across ' + count(settings.shared, 'shared setting');
    const caption = source => baseline.title === comparison.title ?
        source.title + ' · ' + when(source.at) : source.title;
    const context = caption(baseline) + ' → ' + caption(comparison);
    const omitted = absent ? count(absent, 'unavailable file') + ' · Partial comparison' : '';
    const info = [context, status + ' · Saved readings only. Drafts are excluded.', omitted].filter(Boolean).join('\n');
    const rows = [];
    for (const [id, title] of categories) {
        const changes = settings.changes.filter(c => c.category === id);
        if (!changes.length) continue;
        rows.push(row(title, count(changes.length, 'change'), () =>
            inspect.settings({ changes, shared: settings.sharedByCategory[id] }, title, context)));
    }
    for (const table of result.lighting || []) rows.push(compareRow(nav, table));
    rows.push(row('Compare FDL fields', 'Across files',
        () => SavedFdl.open(nav, output, inspect, result, before, after)));
    if (settings.omitted.length) rows.push(row('Settings left out', String(settings.omitted.length),
        () => nav.push(() => menu('Settings left out', 'These settings do not count as matches or changes.',
            settings.omitted.map(f => row(f.title, f.reason))))));
    rows.push(row('Baseline files', String(baseline.files.length), () => sourceDetails(nav, 'Baseline files', baseline)),
        row('Comparison files', String(comparison.files.length), () => sourceDetails(nav, 'Comparison files', comparison)),
        row('Export setting comparison', 'JSON', () => output('settings-comparison',
            () => [JSON.stringify(result, null, 2) + '\n'])));
    nav.push(() => menu('Setting changes', info, rows));
}

function chooseSources(nav, session, output, inspect, sources, names, first) {
    const rows = [];
    sources.forEach((s, i) => {
        if (s === first) return;
        const select = () => {
            if (!first) { chooseSources(nav, session, output, inspect, sources, names, s); return; }
            nav.work('Comparing saved settings…', () => compareSnapshot(session.garage(), first, s),
                result => summary(nav, output, inspect, result));
        };
        rows.push(Object.assign(row(names[i], count(s.files.length, 'read'), select), { id: s.key }));
    });
    const caption = first ? 'Baseline · ' + names[sources.indexOf(first)] : 'Choose the earlier set of readings first.';
    nav.push(() => menu(first ? 'Choose comparison' : 'Choose baseline', caption, rows));
}

function draftDetails(nav, inspect, session) {
    const draft = session.draft, source = session.source, edits = draft.edits;
    const report = draft.report(source);
    const rows = report.projections.map(p => {
        const f = p.fields[0];
        const title = f.module + (f.ecu == null ? '' : ' · 0x' + N.hex(f.ecu));
        const cafd = p.projectionMap.cafd, checks = Fdl.checkRow(nav, p.assignmentChecks);
        const bytes = () => nav.push(() => menu('Projected bytes', cafd + ' · Baseline → proposed',
            p.changedBytes.map(b => Object.assign(row(b.address, '0x' + N.hex(b.before) + ' → 0x' + N.hex(b.proposed)),
                { help: 'Combined mask · 0x' + N.hex(b.mask) }))));
        return Object.assign(row(title, count(p.changedBytes.length, 'changed byte'), () => nav.push(() =>
            menu(title, cafd + ' · Baseline → proposed\nIncludes every required field, even those already set.', [
                row('Projected bytes', String(p.changedBytes.length), bytes),
                ...(checks ? [checks] : []),
                ...p.fields.map(field => inspect.locationRow(Object.assign({}, field, {
                    cafd, address: field.at, after: field.proposed, draft: true
                })))
            ]))), { help: cafd });
    });
    const pending = report.changes.filter(c => c.status === 'pending');
    for (const c of report.changes) if (c.status !== 'pending')
        rows.push(Object.assign(row(c.title, 'Left out · ' + c.status), { help: 'Open Review changes in Customize.' }));
    const info = report.source + ' · ' + count(pending.length, 'pending setting') +
        '\nLocal projection only. The original files and the vehicle are unchanged.';
    nav.push(() => menu('Draft details', info, rows), {
        onResume: () => (session.source !== source || session.draft !== draft || draft.edits !== edits) &&
            'The draft changed. Its earlier byte projection was closed.'
    });
}

function savedSources(nav, session, output, inspect) {
    nav.push(() => {
        const { sources, warnings } = session.sources(), current = session.source;
        const labels = sources.map(s => session.garage().describe(s) + ' · ' + when(s.at));
        const names = sources.map((s, i) => labels.indexOf(labels[i]) === labels.lastIndexOf(labels[i]) ? labels[i] :
            s.key.split('-')[1].slice(0, 8).toUpperCase() + ' · ' + labels[i]);
        const rows = [];
        if (current && session.draft.edits.length) {
            rows.push(row('Inspect current draft', count(session.draft.edits.length, 'change'),
                () => draftDetails(nav, inspect, session)),
            row('Export current draft', 'JSON', () => output('customize-draft',
                () => [JSON.stringify(session.draft.report(current), null, 2) + '\n'])));
        }
        if (sources.length > 1) rows.push(row('Compare saved settings', 'Readings only',
            () => chooseSources(nav, session, output, inspect, sources, names)));
        if (current && session.reads.size > 1) {
            rows.push(Object.assign(row('Find across control units', count(session.reads.size, 'read'),
                () => across(nav, inspect, session)), { id: 'find-reads', help: session.garage().describe(current) +
                    ' · Search these readings by function or record address.' }));
        }
        sources.forEach((s, i) => rows.push(Object.assign(row(names[i], count(s.edits.length, 'change'),
            () => session.selectSource(s)), { id: s.key, help: (current && s.key === current.key ? 'Current · ' : '') +
                'Saved on this device · ' + when(s.saved) })));
        return menu('Saved settings', warnings[0] || (rows.length ?
            'Open a saved source in Customize. Changes stay with that source.' : 'No saved settings yet.'), rows);
    });
}

module.exports = { savedSources, compareSources };
