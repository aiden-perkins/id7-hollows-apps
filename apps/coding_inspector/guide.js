'use strict';

const { row, menu } = require('./menu');
const { categories, coverage, availability, describeChoice } = require('./options');
const Evidence = require('./option-evidence');
const { browse, definitionField } = require('./function-index');
const { excludedG015 } = require('./fdl');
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

function words(item) {
    return [item.title, item.id].concat(item.sources, item.aliases || [], item.modules,
        item.targets.map(p => p.id), item.bindings.filter(Boolean).map(b => b.field.name),
        ...item.targets.map(p => Evidence.forPart(p).map(c => c.field.name))).join(' ');
}

function fieldDetails(nav, f, reference, onResume) {
    const position = definitionField(f);
    const value = (title, n, suffix = '') => {
        let hex = N.hex(n, f.width * 2);
        if (f.order === 'little' && f.width > 1) hex = hex.match(/../g).reverse().join('');
        const excluded = position && excludedG015(position, hex);
        const help = excluded ? 'BMW lists this value but excludes it from automatic selection on G015.' : undefined;
        if (excluded) suffix += ' · Excluded G015';
        if (f.width <= 4) return Object.assign(row(title, '0x' + N.hex(n, f.width * 2) + suffix), { help });
        return Object.assign(row(title, count(f.width, 'byte') + suffix, () => {
            const data = [];
            for (let i = 0; i < f.width; i += 8) data.push(row(N.address(Number(f.address) + i),
                n.slice(i * 2, i * 2 + 16).match(/../g).join(' ')));
            nav.push(() => menu(title, f.function + ' · In file order', data));
        }), { help });
    };
    const rows = [row('Control unit', f.module + (f.ecu == null ? '' : ' · 0x' + N.hex(f.ecu))),
        row('Exact location', f.address), row('Mask', f.mask),
        row('Width', count(f.width, 'byte') + (f.width > 4 ? ' · File order' : f.width > 1 ? ' · ' + f.order + ' endian' : ''))];
    if (reference) rows.unshift(value(reference.name, reference.code));
    if (f.selected != null) rows.unshift(value(f.readAt ? 'Reading · ' + when(f.readAt) : 'Reading', f.selected));
    if (f.issue) rows.unshift(row('Availability', f.issue));
    const gate = (rule, label) => {
        for (const test of [].concat(rule || [])) {
            const code = test.values.map(n => '0x' + N.hex(n)).join(', ');
            rows.push(Object.assign(row(label || 'Equipment check', N.address(test.address) + ' / ' +
                N.hex(test.mask) + ' · ' + code), { help: test.reason }));
        }
    };
    gate(f.availableWhen);
    gate(f.projectedWhen, 'Required in draft');
    for (const value of Object.keys(f.choiceAvailableWhen || {})) gate(f.choiceAvailableWhen[value], value);
    if (f.inspectOnly) for (const n of f.factoryValues) {
        rows.push(Object.assign(row('Listed code', '0x' + N.hex(n, f.width * 2) + ' · Read-only'),
            { help: 'This number is listed in the definition. Its meaning is unconfirmed.' }));
    }
    for (const key of Object.keys(f.values)) {
        const code = f.width > 4 ? key : Number(key);
        const label = f.factoryValues && !f.factoryValues.includes(code) ? ' · Custom' : '';
        rows.push(value(f.values[key], code, label));
    }
    for (const key of Object.keys(f.observed || {}))
        if (f.values[key] === undefined) rows.push(row(f.observed[key], '0x' + N.hex(Number(key)) + ' · Read-only'));
    nav.push(() => menu(f.function, [f.cafd, f.basis, f.limits].filter(Boolean).join('\n'), rows), { onResume });
}

function detail(nav, feature, jump, onResume) {
    const rows = [];
    if (feature.ready && jump) rows.push(row('Open in Customize', '', () => jump(feature)));
    if (feature.original) rows.push(row('Reading', feature.original));
    if (feature.comparison) {
        const s = feature.comparison;
        rows.push(Object.assign(row(feature.profile.caption, s.matches + ' of ' + s.total + ' match'),
            { help: s.scope + ' · ' + s.present + ' readings available.' }));
    }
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
                b.field.table ? b.field.values[b.raw] || 'Other table' :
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
    nav.push(() => menu(feature.title, info, rows), { onResume });
}

// Open the same evidence from a blocked setting or a lighting profile.
// Keep both tab stacks so the driver can return to the originating row.
function evidenceRow(owner, item, index, reference) {
    return Object.assign(row('Inspect in Expert', item.modules.join(' · '), () => {
        const current = owner.draft.items;
        if (current.get(item.id) !== item) return owner.nav.message('The read changed. Reopen this setting.');
        const onResume = () => owner.draft.items !== current && 'Settings changed. Reopen this setting.';
        owner.nav.switchTab(1);
        if (index === undefined) return detail(owner.nav, item, null, onResume);
        const b = item.bindings[index], part = item.targets[index];
        const evidence = b ? Evidence.matched(b) : Evidence.describe(Evidence.forPart(part)[0], part);
        fieldDetails(owner.nav, evidence, reference, onResume);
    }), { help: 'See the required software, individual functions, values and equipment checks.' });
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

module.exports = { openGuide, words, captions, evidenceRow };
