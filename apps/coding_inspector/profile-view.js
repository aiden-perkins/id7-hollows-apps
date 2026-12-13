'use strict';

const { menu, row } = require('./menu');
const { readProfile } = require('./setting-profile');
const { evidenceRow } = require('./guide');
const { hex } = require('./ncd');

function tally(values) {
    const present = values.filter(r => r.selected != null).length;
    if (!present) return 'Read needed';
    const matches = values.filter(r => r.matches).length;
    return matches + ' of ' + present + ' match' + (present === values.length ? '' : ' · ' + (values.length - present) + ' missing');
}
const label = (f, target) => f.pairedLamps ? (target === 'Off' ? 'all levels off' : 'US brightness') :
    f.profile.labels[target];
function status(f) {
    const summary = f.comparison;
    if (!summary.present) return 'Read needed';
    if (summary.missing.length) return summary.present + ' of ' + summary.total + ' read';
    return f.original || 'Check readings';
}

function comparison(owner, id, target, group) {
    owner.nav.push(() => {
        const item = owner.draft.items.get(id);
        const reading = readProfile(item, target);
        const rows = [];
        for (const [index, r] of reading.rows.entries()) {
            if (r.group !== group) continue;
            const value = r.matches ? r.actual + ' · Match' :
                r.selected == null ? r.actual : r.actual + ' → ' + r.expected;
            const note = r.issue || (r.matches ? 'Matches ' + label(item, target) + '.' :
                'Reference choice · ' + r.expected + '.');
            const inspect = evidenceRow(owner, item, index, { name: target, code: r.target });
            rows.push(Object.assign(row(r.title, value, inspect.select), {
                id: r.id, help: note + '\n' + r.limit + '\nOpen the exact field and values in Expert.'
            }));
        }
        if (!rows.length) rows.push(row('Reading changed', 'Back', () => owner.nav.back()));
        return owner.header(menu(group, 'Reading → ' + label(item, target), rows));
    }, { category: 'exterior' });
}

function breakdown(owner, id, target) {
    owner.nav.push(() => {
        const item = owner.draft.items.get(id), reading = readProfile(item, target);
        const groups = Array.from(new Set(reading.rows.map(r => r.group)));
        const rows = groups.map(group => {
            const values = reading.rows.filter(r => r.group === group);
            return Object.assign(row(group, tally(values), () => comparison(owner, id, target, group)), {
                help: 'Compare the original reading with ' + label(item, target) + '. ' +
                    (reading.present < reading.total ? 'Some readings are missing.' : 'Open a group to see each setting.')
            });
        });
        return owner.header(menu(label(item, target), reading.scope, rows));
    }, { category: 'exterior' });
}

function profile(owner, id) {
    owner.nav.push(() => {
        const draft = owner.draft, f = draft.items.get(id);
        const summary = f.comparison, edit = draft.get(id), other = draft.alternative(f);
        const scope = summary.scope, rows = [];
        if ((edit && draft.status(edit) !== 'pending') || other) {
            const entry = other || edit;
            rows.push(Object.assign(row('Review related change', entry.title, () => owner.resolve(entry)), {
                help: 'Review your other choice first to avoid overlapping changes.'
            }));
        } else if (f.ready) {
            const current = draft.proposed(f);
            rows.push(Object.assign(row(f.pairedLamps ? 'Choose brightness' : 'Choose a profile',
                edit ? f.original + ' → ' + current : f.profile.labels && f.profile.labels[current] || current,
                () => owner.picker(f)), {
                id: 'choice', help: owner.savedHint(f, scope) + '\n' + f.effect + '\n' + f.condition
            }));
        } else {
            rows.push(Object.assign(row('Reading', status(f)), {
                help: [scope, f.effect, f.reason || f.condition].join('\n')
            }));
            rows.push(...owner.retries(f.category));
        }
        for (const target of [summary.target].concat(f.expected.filter(v => v !== summary.target))) {
            const values = target === summary.target ? summary : readProfile(f, target);
            const description = !values.present ? 'No readings' : tally(values.rows);
            rows.push(Object.assign(row('Compare with ' + label(f, target), description, () => breakdown(owner, id, target)),
                { id: 'check/' + target, help: scope + ' · Original readings only.\n' + f.choiceConditions[target] }));
        }
        for (const s of summary.supply || []) {
            const title = summary.supply.length === 1 ? 'LED count and limits' : s.group + ' · LED setup';
            const detail = s.count + (s.count === 1 ? ' LED' : ' LEDs') + ' · ' + hex(s.lower) + ' / ' + hex(s.upper);
            rows.push(Object.assign(row(title, detail), {
                help: s.group + ' · Configured LED count and lower / upper voltage codes in hex.\n' +
                    (s.matches ? 'Matches the US reference. These settings stay unchanged.' :
                        'Different electrical setup. Restoring brightness alone may leave the marker dark.')
            }));
        }
        rows.push(evidenceRow(owner, f));
        for (const [title, value, help] of f.profile.notes) rows.push(Object.assign(row(title, value), { help }));
        return owner.header(menu(f.title, f.effect + '\n' + f.condition, rows));
    }, { category: 'exterior' });
}

module.exports = { profile, status };
