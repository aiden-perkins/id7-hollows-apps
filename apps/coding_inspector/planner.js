'use strict';
const N = require('./ncd');
const Fields = require('./fields');
const Fdl = require('./fdl');
const { row, menu } = require('./menu');
const { guardIssue } = require('./definitions');
const { valueSource, valueHint } = require('./option-evidence');
const { rules: modeRules } = require('./driving-map');

// The Expert file planner can project one side of a paired setting, but
// the equipment and operating-mode checks that this file proves still apply.
function choiceIssue(image, field, number, planned) {
    const owner = field.owner;
    if (!owner) return '';
    if (owner.preserveMask) {
        const original = Fields.value(image, field).number;
        if (field.values[original] === undefined) return 'Unknown climate configuration.';
        if ((original ^ number) & owner.preserveMask) return 'Keep the current ventilation setting.';
    }
    const tests = owner.choiceAvailableWhen;
    return guardIssue(image, owner.availableWhen) || (tests && guardIssue(image, tests[field.values[number]], planned)) || '';
}

function alternatives(image, field, original, planned) {
    return Fields.codes(field).filter(n => n !== original && !choiceIssue(image, field, n, planned));
}

// Project only the mapped bits onto the original bytes. The source image is
// shared with the inspector and remains byte-for-byte the owner's read.
function parts(field, number) {
    if (field.table) {
        if (typeof number !== 'string' || !/^[0-9A-F]{62}$/.test(number) || field.width !== 31)
            throw new Error('Incomplete calibration table.');
        return Array.from(Buffer.from(number, 'hex'), (bits, i) => ({ at: field.at + i, mask: 255, bits }));
    }
    const result = [], encoded = number * field.divisor;
    for (let i = 0; i < field.width; i++) {
        const shift = field.order === 'little' ? i : field.width - 1 - i;
        const scale = Math.pow(256, shift), mask = Math.floor(field.mask / scale) % 256;
        if (mask) result.push({ at: field.at + i, mask, bits: Math.floor(encoded / scale) & mask });
    }
    return result;
}

// Store thresholds in the same units the field uses. A mile preset and
// a kilometer preset can represent the same number. The brief fuel alert
// comes first while remaining range is falling. Zero disables only that one.
const limits = [
    { ids: ['FZD_CHIRP_LEVEL_LOW', 'FZD_CHIRP_LEVEL_HIGH'], valid: (low, high) => low <= high,
        issue: 'Keep the quieter lock sound at or below the louder level.' },
    { ids: ['CC_RW_WARNUNG', 'CC_RW_WARNUNG_2'], valid: (lasting, brief) => brief === 0 || lasting < brief,
        issue: 'Choose a brief alert above the persistent alert, or turn the brief alert off.' }
];

// A file draft can change both the selector and the value it qualifies.
// Check the resulting bytes as a unit in addition to checking every
// proposal against the original. A draft cannot supply missing equipment.
function validateSet(image, map, selections, planned, confirmations) {
    if (!selections.size) return;
    const changed = Array.from(selections, ([i, number]) => ({ field: map.fields[i], number }));
    if (!changed.some(c => c.field.owner) && !planned && !confirmations) return;
    const ids = new Set(changed.filter(c => c.field.owner).map(c => c.field.owner.id));
    const rules = limits.filter(r => r.ids.some(id => ids.has(id)));
    for (const { offers, defaults, code, label } of modeRules) for (const id of defaults) {
        if (ids.has(offers[0]) || ids.has(id)) rules.push({
            ids: [id, offers[0]], valid: (mode, slot) => mode !== code || slot === code,
            issue: 'Keep ' + label + ' on to use it as a default.'
        });
    }
    for (const rule of rules) {
        const values = rule.ids.map(id => {
            const match = f => f.owner && f.owner.id === id;
            const change = changed.find(c => match(c.field));
            if (change) return change.number;
            const field = map.fields.find(match);
            return field ? Fields.value(image, field).number : null;
        });
        if (!values.includes(null) && !rule.valid(...values)) throw new Error(rule.issue);
    }
    // A combined owner setting can retain several original values. Check
    // their prerequisites too, even if another edit changes a single bit.
    const participating = planned || changed;
    if (participating.length < 2 && !confirmations &&
        !participating.some(c => c.field.owner && c.field.owner.projectedWhen)) return;
    const dependent = participating.filter(({ field: f }) => f.owner &&
        (f.owner.availableWhen || f.owner.choiceAvailableWhen || f.owner.projectedWhen));
    if (!dependent.length && !confirmations) return;
    const writes = [].concat(...changed.map(c => parts(c.field, c.number)));
    const spans = image.spans.map(span => {
        const edits = writes.filter(b => b.at >= span.start && b.at < span.start + span.bytes.length);
        if (!edits.length) return span;
        const bytes = Buffer.from(span.bytes);
        for (const b of edits) {
            const offset = b.at - span.start;
            bytes[offset] = (bytes[offset] & ~b.mask) | b.bits;
        }
        return { start: span.start, bytes };
    });
    const result = Object.assign({}, image, { spans });
    for (const requirement of confirmations || []) {
        const issue = guardIssue(result, requirement.test);
        if (issue) throw new Error(requirement.id + ' · ' + issue);
    }
    for (const { field, number } of dependent) {
        const issue = choiceIssue(result, field, number) || guardIssue(result, field.owner.projectedWhen);
        if (issue) throw new Error(field.name + ' · ' + issue);
    }
}

class Draft {
    constructor(image, map, selections, planned) {
        if (!map || image.format !== 'srecord' || !image.cafd || map.cafd !== image.cafd)
            throw new Error('The planner needs addressed data and a field map for this exact CAFD.');
        this.image = image;
        this.map = map;
        this.selections = selections;
        this.planned = planned;
        this.choices = map.fields.map((f, index) => ({ index, field: f, before: Fields.value(image, f) }))
            .filter(c => c.before.number !== null && alternatives(image, c.field, c.before.number, planned).length);
    }

    stage(choice, number, next) {
        if (!this.choices.includes(choice)) throw new Error('Unknown setting.');
        const { field, before, index } = choice;
        if (number === before.number) { next.delete(index); return; }
        if ((field.table ? typeof number !== 'string' : !Number.isInteger(number)) || field.values[number] === undefined)
            throw new Error('Choose a value declared in the field map.');
        const issue = choiceIssue(this.image, field, number, this.planned);
        if (issue) throw new Error(issue);
        const target = parts(field, number);
        for (const [otherIndex, otherValue] of next) {
            if (otherIndex === index) continue;
            const other = this.map.fields[otherIndex];
            if (parts(other, otherValue).some(b => target.some(a => a.at === b.at && (a.mask & b.mask))))
                throw new Error('Overlaps the selection for ' + other.name + '. Restore that setting first.');
        }
        next.set(index, number);
    }

    select(choice, number) {
        const next = new Map(this.selections);
        this.stage(choice, number, next);
        // OwnerDraft supplies all participating fields together. Validate
        // that batch after the last part has been staged, before display.
        if (!this.planned) validateSet(this.image, this.map, next);
        if (next.has(choice.index)) this.selections.set(choice.index, number);
        else this.selections.delete(choice.index);
    }

    restore(pairs) {
        const choices = new Map(this.choices.map(c => [c.index, c])), next = new Map();
        for (const pair of pairs) {
            if (!Array.isArray(pair) || pair.length !== 2 || next.has(pair[0])) throw new Error('Invalid entry.');
            this.stage(choices.get(pair[0]), pair[1], next);
        }
        validateSet(this.image, this.map, next);
        this.selections.clear();
        for (const [index, number] of next) this.selections.set(index, number);
    }

    report(checkAssignments = true, confirmations) {
        validateSet(this.image, this.map, this.selections, this.planned, confirmations);
        const changes = [], bytes = new Map();
        for (const choice of this.choices) {
            const { index, field, before } = choice;
            if (!this.selections.has(index)) continue;
            const number = this.selections.get(index);
            changes.push({ group: field.group, name: field.name, address: N.address(field.at), width: field.width,
                mask: '0x' + N.hex(field.mask), byteOrder: field.order, before,
                proposed: { number, text: Fields.describe(field, number), source: valueSource(field, number) },
                basis: field.owner && field.owner.basis, limit: field.owner && field.owner.limit,
                references: field.owner && field.owner.evidence, communityLayout: field.community });
            for (const part of parts(field, number)) {
                if (!bytes.has(part.at)) {
                    const original = N.read(this.image, part.at, 1)[0];
                    bytes.set(part.at, { address: N.address(part.at), before: original, proposed: original, mask: 0 });
                }
                const b = bytes.get(part.at);
                b.proposed = (b.proposed & ~part.mask) | part.bits;
                b.mask |= part.mask;
            }
        }
        const changedBytes = Array.from(bytes.keys()).sort((a, b) => a - b).map(at => bytes.get(at))
            .filter(b => b.before !== b.proposed);
        return { schema: 1, kind: 'ncd-settings-draft', localOnly: true, example: false, created: new Date().toISOString(),
            baseline: this.image.info, coordinateSystem: 's-record address',
            fieldMap: { cafd: this.map.cafd, sha256: this.map.sha256 }, changes, changedBytes,
            assignmentChecks: checkAssignments ? Fdl.projection(this.image, changedBytes) : undefined };
    }
}

class Planner {
    constructor(nav, output, store) {
        this.nav = nav;
        this.output = output;
        this.store = store;
    }

    open(image, map, target) {
        const id = image.info.id, selected = new Map();
        const draft = new Draft(image, map, selected);
        try {
            draft.restore(this.store().loadDraft(id, map.sha256));
        } catch (error) {
            // A temporary I/O error can conceal a completely valid draft.
            // Editing an empty replacement would silently lose the old one.
            const retry = () => { this.nav.pop(); this.open(image, map, target); };
            this.nav.push(() => menu('Saved draft unavailable', image.cafd + ' · File ' + id.slice(0, 8) +
                '\nCould not restore the draft. Its saved choices are unchanged.', [
                row('Retry', '', retry),
                row('Discard this file draft', '', () => this.nav.confirm({
                    heading: 'Discard this file draft?', subtitle: image.cafd + ' · File ' + id.slice(0, 8),
                    note: 'Only the choices made with this field map will be removed. The original file stays saved.',
                    actions: [{ label: 'Keep draft', primary: true, run: () => 'close' },
                        { label: 'Discard file draft', run: () => {
                            this.store().saveDraft(id, map.sha256, new Map());
                            this.nav.pop();
                            retry();
                        } }]
                }))
            ]));
            return;
        }
        const choose = (choice) => {
            const { field, before, index } = choice;
            const numbers = alternatives(image, field, before.number).sort((a, b) => a - b);
            const options = [[before.number, 'Use original value · ' + before.text]]
                .concat(numbers.map(n => [n, Fields.describe(field, n) + valueHint(valueSource(field, n))]));
            const title = field.group ? field.group + ' · ' + field.name : field.name;
            this.nav.pick(title, options, selected.has(index) ? selected.get(index) : before.number, number => {
                const previous = selected.get(index);
                draft.select(choice, number);
                try { this.store().saveDraft(id, map.sha256, selected); }
                catch (error) {
                    if (previous === undefined) selected.delete(index);
                    else selected.set(index, previous);
                    throw new Error('Could not save the draft · ' + error.message);
                }
            });
        };
        // Preserve the map index used on disk. The shortcut only selects
        // the correct page and focuses the requested item in the planner.
        const direct = target && draft.choices.find(c => c.field === target);
        const offset = direct ? draft.choices.indexOf(direct) + 2 : 0;
        const size = this.nav.pageSize();
        const controls = draft.choices.length + 2 > size ? (offset >= size ? 2 : 1) : 0;
        this.nav.push(() => {
            const status = selected.size + (selected.size === 1 ? ' setting selected' : ' settings selected');
            const summary = draft.choices.length ? image.cafd + ' · ' + status + (selected.size ? ' · Saved locally' : '') :
                'The map has no named choices with complete data in this read.';
            return { title: 'Settings planner', info: summary,
                count: draft.choices.length + 2, at: (i) => {
                    if (i === 0) return row('Review selected changes', String(selected.size),
                        selected.size ? () => this.review(draft.report()) : undefined);
                    if (i === 1) return row('Export settings draft', 'JSON', selected.size ? () => {
                        const report = draft.report();
                        this.output('settings-draft', () => [JSON.stringify(report, null, 2) + '\n']);
                    } : undefined);
                    const choice = draft.choices[i - 2];
                    const n = selected.get(choice.index);
                    const detail = n === undefined ? choice.before.text : choice.before.text + ' → ' + Fields.describe(choice.field, n);
                    const source = valueSource(choice.field, n === undefined ? choice.before.number : n);
                    return Object.assign(row(choice.field.name, detail + valueHint(source), () => choose(choice)),
                        { help: choice.field.community ? require('./function-index').notice :
                            choice.field.owner && choice.field.owner.limit });
                } };
        }, { offset, focus: direct ? controls + offset % size : 0 });
        if (direct) choose(direct);
    }

    review(report) {
        const bytes = report.changedBytes;
        const info = bytes.length + (bytes.length === 1 ? ' byte would change.' : ' bytes would change.');
        const check = Fdl.checkRow(this.nav, report.assignmentChecks);
        const offset = check ? 2 : 1;
        this.nav.push(() => ({ title: 'Draft review', info, count: report.changes.length + offset, at: (i) => {
            if (i === 0) return row('Projected bytes', String(bytes.length), () => this.nav.push(() => ({
                title: 'Projected bytes', info: 'Record address · original → proposed', count: bytes.length, at: (j) => {
                    const b = bytes[j];
                    return row(b.address, N.hex(b.before) + ' → ' + N.hex(b.proposed));
                } })));
            if (check && i === 1) return check;
            const c = report.changes[i - offset];
            return row(c.name, c.before.text + ' → ' + c.proposed.text + valueHint(c.proposed.source));
        } }));
    }
}

module.exports = { Draft, Planner, alternatives, choiceIssue, parts, limits };
