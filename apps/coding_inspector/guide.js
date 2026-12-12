'use strict';

const { row, menu } = require('./menu');
const { categories, coverage, availability, describeChoice } = require('./options');
const Evidence = require('./option-evidence');
const { browse } = require('./function-index');
const { when } = require('./session');
const { count } = require('./inspection');
const Fields = require('./fields');
const N = require('./ncd');

const captions = {
    mapped: 'Mapped', partial: 'Some choices', 'already set': 'Already set', excluded: 'Body excluded',
    'equipment unconfirmed': 'Check equipment', 'read needed': 'Read needed',
    'prerequisite unconfirmed': 'Needs prerequisite', unresolved: 'Unverified'
};
const names = {
    conditional: 'In definition', custom: 'Custom code', imported: 'Imported',
    'read-specific': 'From this file', 'read-only': 'Read-only', unresolved: 'Unverified'
};

function fieldDetails(nav, f) {
    const rows = [row('Control unit', f.module + (f.ecu == null ? '' : ' · 0x' + N.hex(f.ecu))),
        row('Exact location', f.address), row('Mask', f.mask),
        row('Width', count(f.width, 'byte') + (f.width > 1 ? ' · ' + f.order + ' endian' : ''))];
    if (f.selected != null) rows.unshift(row(f.readAt ? 'Reading · ' + when(f.readAt) : 'Reading',
        '0x' + N.hex(f.selected, f.width * 2)));
    if (f.issue) rows.unshift(row('Availability', f.issue));
    const gate = (rule, label) => {
        for (const test of [].concat(rule || [])) {
            const code = test.values.map(n => '0x' + N.hex(n)).join(', ');
            rows.push(Object.assign(row(label || 'Equipment check', N.address(test.address) + ' / ' +
                N.hex(test.mask) + ' · ' + code), { help: test.reason }));
        }
    };
    gate(f.availableWhen);
    for (const value of Object.keys(f.choiceAvailableWhen || {})) gate(f.choiceAvailableWhen[value], value);
    if (f.inspectOnly) for (const n of f.factoryValues) {
        rows.push(Object.assign(row('Listed code', '0x' + N.hex(n, f.width * 2) + ' · Read-only'),
            { help: 'This number is listed in the definition. Its meaning is unconfirmed.' }));
    }
    for (const key of Object.keys(f.values)) {
        const label = f.factoryValues && !f.factoryValues.includes(Number(key)) ? ' · Custom' : '';
        rows.push(row(f.values[key], '0x' + N.hex(Number(key), f.width * 2) + label));
    }
    for (const key of Object.keys(f.observed || {}))
        if (f.values[key] === undefined) rows.push(row(f.observed[key], '0x' + N.hex(Number(key)) + ' · Read-only'));
    nav.push(() => menu(f.function, [f.cafd, f.basis, f.limits].filter(Boolean).join('\n'), rows));
}

function detail(nav, feature, jump) {
    const rows = [];
    if (feature.ready && jump) rows.push(row('Open in Customize', '', () => jump(feature)));
    if (feature.original) rows.push(row('Reading', feature.original));
    if (feature.equipment) {
        const { id, cafd, module, test, issue, at } = feature.equipment;
        rows.push(Object.assign(row('Equipment · ' + id, issue || 'Confirmed in ' + module), {
            help: [cafd, N.address(test.address) + '/' + N.hex(test.mask), test.reason, at && when(at)].filter(Boolean).join(' · ')
        }));
    }
    for (const [i, part] of feature.targets.entries()) {
        const b = feature.bindings[i];
        const candidates = b ? [Evidence.matched(b)] : Evidence.forPart(part).map(c => Evidence.describe(c, part));
        if (!candidates.length) rows.push(row(part.id, part.module + ' · Unverified'));
        for (const f of candidates) {
            const ecu = f.ecu == null ? '' : ' · 0x' + N.hex(f.ecu);
            const value = !b ? 'Definition' : b.raw == null ? 'Incomplete' :
                Fields.describe(b.field, b.raw) + (f.inspectOnly ? ' · Read-only' : '');
            rows.push(Object.assign(row(f.function + ecu, value, () => fieldDetails(nav, f)),
                { help: f.issue || (!b ? 'No matching read. Open to inspect the reference revision.' : f.basis) }));
        }
    }
    for (const value of feature.expected) {
        const choice = describeChoice(feature, value);
        const description = choice.aliasOf ? 'Same as ' + choice.aliasOf :
            choice.available ? (choice.basis === 'conditional' ? 'Mapped' : names[choice.basis]) :
                choice.basis === 'unresolved' || choice.basis === 'read-only' ? names[choice.basis] :
                    feature.choiceIssues[value] ? 'Check equipment' : captions[availability(feature)];
        const help = choice.condition || choice.reason || (choice.numbers && choice.numbers.map(n => '0x' + N.hex(n)).join(' · '));
        rows.push(Object.assign(row(value, description), { help }));
    }
    for (const id of feature.sources) rows.push(row('Published entry', id));
    for (const alias of feature.aliases || []) rows.push(row('Also called', alias));
    const note = Evidence.gaps[feature.id];
    const reason = feature.unverified && note ? '' : feature.reason;
    const info = [feature.effect, feature.condition, reason, note].filter(Boolean).join('\n');
    nav.push(() => menu(feature.title, info, rows));
}

// The guide includes all research entries. A missing read and a missing
// mapping have different remedies. Neither enables an edit in Customize.
function openGuide(nav, session, output, customize) {
    const source = session.source;
    const items = session.draft.items;
    const all = Array.from(items.values());
    const variant = all.length && all[0].variant;
    const sourceName = source ? [source.title, variant, when(source.at)].filter(Boolean).join(' · ') : 'No selected read';
    const sourceCount = new Set([].concat(...all.map(f => f.sources))).size;
    const jump = customize && source && (item => {
        const latest = session.draft.items.get(item.id);
        if (!session.source || session.source.key !== source.key || !latest || !latest.ready ||
            item.signature !== latest.signature || item.variant !== latest.variant) {
            nav.message('This read changed. Reopen the option guide.');
            return;
        }
        nav.home(0);
        customize.open(latest.category, latest.id);
    });
    const setting = item => Object.assign(row(item.title, captions[availability(item)],
        () => detail(nav, item, jump)), { id: item.id, help: item.effect });
    const list = (title, entries) => nav.push(() => menu(title, sourceName, entries.map(setting)));
    const find = () => {
        const words = item => [item.title, item.id].concat(item.sources, item.aliases || [],
            item.targets.map(p => p.id), item.bindings.filter(Boolean).map(b => b.field.name),
            ...item.targets.map(p => Evidence.forPart(p).map(c => c.field.name))).join(' ');
        browse(nav, 'Find a setting', sourceName, 'Start with a word in its name, an alias or a BMW function.',
            all.slice().sort((a, b) => a.title.localeCompare(b.title)), words, setting);
    };
    const published = all.filter(f => f.sources.length);
    const additions = all.filter(f => !f.sources.length);
    const summary = () => {
        const rows = [];
        for (const [status, caption] of Object.entries(captions)) {
            const entries = published.filter(f => availability(f) === status);
            if (entries.length) rows.push(row(caption, String(entries.length), () => list(caption, entries)));
        }
        const extras = additions.filter(f => f.ready);
        if (extras.length) rows.push(row('Additional settings available', String(extras.length),
            () => list('Additional settings available', extras)));
        const unavailable = additions.filter(f => !f.ready);
        if (unavailable.length) rows.push(row('Other additional settings', String(unavailable.length),
            () => list('Other additional settings', unavailable)));
        return menu('Coverage for this read', sourceName + '\n' + published.length +
            ' owner settings from ' + sourceCount + ' published entries. Counts describe local draft choices.', rows);
    };
    const rows = [row('Coverage for this read', count(all.filter(f => f.ready).length, 'editable setting'),
        () => nav.push(summary)), row('Find a setting', 'Name or function', find)];
    for (const [key, title] of categories) {
        const entries = all.filter(f => f.category === key);
        if (!entries.length) continue;
        const found = entries.filter(f => f.ready).length;
        rows.push(row(title, found + ' of ' + entries.length, () => list(title, entries)));
    }
    rows.push(row('Export coverage and references', 'JSON', () =>
        output('coding-coverage', () => [JSON.stringify(coverage(items), null, 2) + '\n'])));
    nav.push(() => menu('Option guide', sourceName + ' · ' + sourceCount + ' published entries' +
        '\nCounts show editable settings, including additions. Open any setting for its effect, requirements and evidence.', rows),
    { onResume: () => session.draft.items !== items && 'Settings were refreshed. Reopen the guide for the latest read.' });
}

module.exports = { openGuide };
