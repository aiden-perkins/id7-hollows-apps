'use strict';
const N = require('./ncd');
const Fields = require('./fields');
const { row } = require('./menu');

// Project only the mapped bits onto the original bytes. The source image is
// shared with the inspector and remains byte-for-byte the owner's read.
function parts(field, number) {
    const result = [], encoded = number * field.divisor;
    for (let i = 0; i < field.width; i++) {
        const shift = field.order === 'little' ? i : field.width - 1 - i;
        const scale = Math.pow(256, shift), mask = Math.floor(field.mask / scale) % 256;
        if (mask) result.push({ at: field.at + i, mask, bits: Math.floor(encoded / scale) & mask });
    }
    return result;
}

class Draft {
    constructor(image, map, selections) {
        if (!map || image.format !== 'srecord' || !image.cafd || map.cafd !== image.cafd)
            throw new Error('The planner needs addressed data and a field map for this exact CAFD.');
        this.image = image;
        this.map = map;
        this.selections = selections;
        this.choices = map.fields.map((f, index) => ({ index, field: f, before: Fields.value(image, f) }))
            .filter(c => c.before.number !== null && Object.keys(c.field.values).some(n => Number(n) !== c.before.number));
    }

    select(choice, number) {
        if (!this.choices.includes(choice)) throw new Error('Unknown setting.');
        const { field, before, index } = choice;
        if (number === before.number) { this.selections.delete(index); return; }
        if (!Number.isInteger(number) || field.values[number] === undefined)
            throw new Error('Choose a value declared in the field map.');
        const target = parts(field, number);
        for (const [otherIndex, otherValue] of this.selections) {
            if (otherIndex === index) continue;
            const other = this.map.fields[otherIndex];
            if (parts(other, otherValue).some(b => target.some(a => a.at === b.at && (a.mask & b.mask))))
                throw new Error('Overlaps the selection for ' + other.name + '. Restore that setting first.');
        }
        this.selections.set(index, number);
    }

    report() {
        const changes = [], bytes = new Map();
        for (const choice of this.choices) {
            const { index, field, before } = choice;
            if (!this.selections.has(index)) continue;
            const number = this.selections.get(index);
            changes.push({ group: field.group, name: field.name, address: N.address(field.at), width: field.width,
                mask: '0x' + N.hex(field.mask), byteOrder: field.order, before,
                proposed: { number, text: Fields.describe(field, number) } });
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
        return { schema: 1, kind: 'ncd-settings-draft', example: false, created: new Date().toISOString(),
            baseline: this.image.info, coordinateSystem: 's-record address',
            fieldMap: { cafd: this.map.cafd, sha256: this.map.sha256 }, changes, changedBytes };
    }
}

class Planner {
    constructor(nav, output, store) {
        this.nav = nav;
        this.output = output;
        this.store = store;
    }

    open(image, map) {
        const id = image.info.id, selected = new Map();
        const draft = new Draft(image, map, selected);
        let warning = '';
        try {
            const choices = new Map(draft.choices.map(c => [c.index, c]));
            for (const pair of this.store().loadDraft(id, map.sha256)) {
                if (!Array.isArray(pair) || pair.length !== 2 || selected.has(pair[0])) throw new Error('Invalid entry.');
                draft.select(choices.get(pair[0]), pair[1]);
            }
        } catch (error) {
            selected.clear();
            warning = 'Could not restore the draft · ' + error.message;
        }
        const choose = (choice) => {
            const { field, before, index } = choice;
            const numbers = Object.keys(field.values).map(Number).filter(n => n !== before.number).sort((a, b) => a - b);
            const options = [[before.number, 'Use original value · ' + before.text]]
                .concat(numbers.map(n => [n, Fields.describe(field, n)]));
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
                warning = '';
            });
        };
        this.nav.push(() => {
            const status = selected.size + (selected.size === 1 ? ' setting selected' : ' settings selected');
            const summary = draft.choices.length ? image.cafd + ' · ' + status + (selected.size ? ' · Saved locally' : '') :
                'The map has no named choices with complete data in this read.';
            return { title: 'Settings planner', info: [summary, warning].filter(Boolean).join('\n'),
                count: draft.choices.length + 2, at: (i) => {
                    if (i === 0) return row('Review selected changes', String(selected.size),
                        selected.size ? () => this.review(draft.report()) : undefined);
                    if (i === 1) return row('Export settings draft', 'JSON', selected.size ? () => {
                        const report = draft.report();
                        this.output('settings-draft', () => [JSON.stringify(report, null, 2) + '\n']);
                    } : undefined);
                    const choice = draft.choices[i - 2];
                    const n = selected.get(choice.index);
                    return row(choice.field.name, n === undefined ? choice.before.text :
                        choice.before.text + ' → ' + Fields.describe(choice.field, n), () => choose(choice));
                } };
        });
    }

    review(report) {
        const bytes = report.changedBytes;
        const info = bytes.length + (bytes.length === 1 ? ' byte would change.' : ' bytes would change.');
        this.nav.push(() => ({ title: 'Draft review', info, count: report.changes.length + 1, at: (i) => {
            if (i === 0) return row('Projected bytes', String(bytes.length), () => this.nav.push(() => ({
                title: 'Projected bytes', info: 'Record address · original → proposed', count: bytes.length, at: (j) => {
                    const b = bytes[j];
                    return row(b.address, N.hex(b.before) + ' → ' + N.hex(b.proposed));
                } })));
            const c = report.changes[i - 1];
            return row(c.name, c.before.text + ' → ' + c.proposed.text);
        } }));
    }
}

module.exports = { Draft, Planner };
