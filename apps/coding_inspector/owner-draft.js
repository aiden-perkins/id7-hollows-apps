'use strict';

const { Draft, parts: encodedParts, choiceIssue, limits } = require('./planner');
const { digest } = require('./library');
const { numberFor, permits, describeChoice } = require('./options');
const { valueSource } = require('./option-evidence');
const { rules: modeRules } = require('./driving-map');
const { readProfile } = require('./setting-profile');

function stateOf(item, edit) {
    if (!item || item.missing.length || !item.choices.includes(edit.choice)) return 'unavailable';
    if (item.signature === edit.signature) return 'pending';
    // A zone stores an index into its own color library. The library may
    // have changed or moved slots. An unchanged, uniquely named original
    // and target still identify the same colors in this read.
    if (item.preset && item.known && item.original === edit.original) return 'pending';
    if (item.known && item.original === edit.choice) return item.fresh ? 'matched' : 'unconfirmed';
    return 'conflict';
}

// A complete, unambiguous mode decision can supply a selector in this
// same body read. Never treat an iDrive flag by itself as a mode slot.
function withModes(items, edits) {
    let result = items;
    for (const rule of modeRules) {
        const offers = edits.filter(e => rule.offers.includes(e.id));
        if (offers.length !== 1 || offers[0].choice !== 'On') continue;
        const plus = items.get(offers[0].id);
        if (!plus || !plus.ready || stateOf(plus, offers[0]) !== 'pending' ||
            edits.some(e => (plus.combined || []).includes(e.id))) continue;
        for (const id of rule.defaults) {
            const start = items.get(id);
            if (!start || !start.choiceIssues[rule.value] || start.missing.length) continue;
            const field = start.bindings[0], slot = plus.bindings.find(b => b.read === field.read &&
                b.field.owner.id === rule.offers[0]);
            if (!slot) continue;
            const planned = [{ feature: slot.field.owner.id, field: slot.field, number: numberFor(slot, 'On') }];
            const value = numberFor(field, rule.value);
            if (value === null || choiceIssue(field.read.image, field.field, value, planned)) continue;
            const choiceIssues = Object.assign({}, start.choiceIssues);
            delete choiceIssues[rule.value];
            const choiceConditions = Object.assign({}, start.choiceConditions,
                { [rule.value]: 'Requires the ' + rule.label + ' setting in this draft.' });
            const choices = start.expected.filter(v => v === rule.value || start.choices.includes(v));
            const ready = choices.some(v => v !== start.original);
            if (result === items) result = new Map(items);
            result.set(id, Object.assign({}, start, { choices, choiceIssues, choiceConditions, ready,
                reason: ready ? '' : 'Already set' }));
        }
    }
    return result;
}

// A change is identified by the owner's decision. The same decision can
// expand to several disjoint bit fields, including ones in another ECU.
class OwnerDraft {
    constructor(items, edits, persist) {
        this.readings = items;
        this.items = withModes(items, edits);
        this.edits = edits;
        this.persist = persist;
    }

    get(id) { return this.edits.find(e => e.id === id); }

    proposed(item) {
        const edit = this.get(item.id);
        return edit && this.status(edit) === 'pending' ? edit.choice : item.original;
    }

    pairIssue(item, choice, edits) {
        const rule = limits.find(r => r.ids.includes(item.id));
        if (!rule) return '';
        const values = rule.ids.map(id => {
            const f = this.items.get(id);
            if (!f || !f.bindings[0] || f.missing.length) return null;
            const edit = edits.find(e => e.id === id);
            const proposed = f === item ? choice : edit && stateOf(f, edit) === 'pending' ? edit.choice : null;
            if (proposed != null && proposed !== f.original) return numberFor(f.bindings[0], proposed);
            // An off-list threshold still participates in the comparison.
            // Both members use the same numeric scale on this revision.
            return f.bindings[0].raw;
        });
        return values.includes(null) || rule.valid(...values) ? '' : rule.issue;
    }

    issue(item, choice, edits) {
        const proposed = edits || this.edits;
        for (const rule of modeRules) {
            if (rule.defaults.includes(item.id) && choice === rule.value) {
                const conflict = proposed.some(e => rule.offers.includes(e.id) &&
                    (e.choice !== 'On' || !['pending', 'matched'].includes(stateOf(this.items.get(e.id), e))));
                if (conflict) return 'Keep ' + rule.label + ' on to use it as a default.';
            }
            if (!rule.offers.includes(item.id) || choice !== 'Off') continue;
            for (const id of rule.defaults) {
                const start = this.items.get(id), edit = proposed.find(e => e.id === id);
                if (start && start.original === rule.value && (!edit || stateOf(start, edit) !== 'pending' ||
                    edit.choice === rule.value))
                    return 'Change ' + start.title.toLowerCase() + ' before turning off ' + rule.label + '.';
            }
        }
        return this.pairIssue(item, choice, edits || this.edits);
    }

    // A preset and its individual controls share fields. Let the owner
    // revise or undo the existing decision before starting another one.
    alternative(item, edits) {
        return (edits || this.edits).find(e => {
            const other = this.items.get(e.id);
            return other && stateOf(other, e) === 'pending' &&
                ((item.combined || item.shares || []).includes(other.id) ||
                    (other.combined || other.shares || []).includes(item.id));
        });
    }

    blocked(item, edits) {
        if (this.alternative(item, edits)) return true;
        if (item.id === 'DZM_VARIANTE' && (edits || this.edits).some(e => e.id === 'GLOBAL_LAYOUT_VARIANTE'))
            return true;
        if (!item.requires) return false;
        const parent = this.items.get(item.requires);
        if (!parent) return true;
        const edit = (edits || this.edits).find(e => e.id === parent.id);
        if (edit) return stateOf(parent, edit) !== 'pending' || !permits(item, edit.choice);
        return !parent.known || !permits(item, parent.original);
    }

    dependents(id, nextValue) {
        const original = this.items.get(id);
        const rule = original && nextValue === original.original && limits.find(r => r.ids.includes(id));
        return this.edits.filter(e => {
            const item = this.items.get(e.id);
            if (!item) return false;
            if (rule && e.id !== id && rule.ids.includes(e.id) && this.pairIssue(original, nextValue, this.edits)) return true;
            if (nextValue !== 'On' && modeRules.some(rule => rule.offers.includes(id) &&
                rule.defaults.includes(item.id) && rule.value === e.choice)) return true;
            if (id === 'GLOBAL_LAYOUT_VARIANTE' && item.id === 'DZM_VARIANTE')
                return nextValue !== this.proposed(this.items.get(id));
            return item.requires === id && !permits(item, nextValue);
        });
    }

    update(next) {
        // Construct the projections and save before publishing the new state.
        // The previous choices survive both overlap errors and failed saves.
        const proposed = new OwnerDraft(this.readings, next, this.persist);
        proposed.projections(next);
        try { this.persist(next); }
        catch (error) { throw new Error("Couldn't save this change. Try again."); }
        this.edits = next;
        this.items = proposed.items;
    }

    set(item, choice, removeDependents) {
        if (!item || this.items.get(item.id) !== item) throw new Error('Settings changed. Open this choice again.');
        const undo = choice === null || choice === item.original;
        if (!undo && (!item.ready || !item.choices.includes(choice))) throw new Error('This choice is unavailable.');
        if (!undo && this.blocked(item)) throw new Error('Choose the required setting first.');
        const remove = this.dependents(item.id, undo ? item.original : choice);
        if (remove.length && !removeDependents) throw new Error('Another change needs this setting.');
        const next = this.edits.filter(e => !remove.includes(e));
        const index = next.findIndex(e => e.id === item.id);
        if (undo) {
            if (index >= 0) next.splice(index, 1);
        } else {
            const edit = { id: item.id, title: item.title, original: item.original, signature: item.signature, choice };
            if (index < 0) next.push(edit);
            else next[index] = edit;
        }
        const problem = this.issue(item, undo ? item.original : choice, next);
        if (problem && !(undo && limits.some(r => r.ids.includes(item.id)))) throw new Error(problem);
        this.update(next);
    }

    remove(id) { this.update(this.edits.filter(e => e.id !== id)); }
    discard() { this.update([]); }

    reconcile() {
        const next = this.edits.filter(e => stateOf(this.items.get(e.id), e) !== 'matched');
        if (next.length !== this.edits.length) this.update(next);
    }

    status(edit, edits) {
        const item = this.items.get(edit.id);
        const state = stateOf(item, edit);
        return state === 'pending' && (this.blocked(item, edits) || this.issue(item, edit.choice, edits)) ? 'blocked' : state;
    }

    projections(edits, checkAssignments = false) {
        const files = new Map(), confirmations = new Map(), retained = new Map();
        for (const edit of edits) {
            if (this.status(edit, edits) !== 'pending') continue;
            const item = this.items.get(edit.id);
            if (item.requires && !edits.some(e => e.id === item.requires)) {
                // An imported name can point to the same physical bits as
                // an unchanged prerequisite, even in a different ECU.
                for (const b of this.items.get(item.requires).bindings) {
                    const image = b.read.image;
                    if (!retained.has(image)) retained.set(image, []);
                    retained.get(image).push({ field: b.field, before: b.raw, number: b.raw });
                }
            }
            if (item.confirmation) {
                const source = item.confirmation.image;
                if (!confirmations.has(source)) confirmations.set(source, []);
                confirmations.get(source).push(item.equipment);
            }
            for (const b of item.bindings) {
                const image = b.read.image;
                if (!files.has(image)) files.set(image, []);
                files.get(image).push({ field: b.field, number: numberFor(b, edit.choice), feature: edit.id,
                    selector: b.field.owner.id,
                    module: b.module, ecu: b.read.addr, before: b.raw });
            }
        }
        return Array.from(files, ([image, parts]) => {
            const fields = parts.map(part => part.field);
            const map = { cafd: image.cafd, sha256: digest(JSON.stringify(fields)), fields };
            const draft = new Draft(image, map, new Map(), parts);
            for (const c of draft.choices) draft.select(c, parts[c.index].number);
            const report = draft.report(checkAssignments, confirmations.get(image));
            // Each decision owns every required bit, including any part
            // that already equals its target and needs no separate write.
            // Another imported field must not change such a retained bit.
            const bytes = new Map(report.changedBytes.map(b => [Number(b.address), b.proposed]));
            for (const p of parts.concat(retained.get(image) || [])) {
                const original = encodedParts(p.field, p.before);
                for (const [i, b] of encodedParts(p.field, p.number).entries()) {
                    const projected = bytes.has(b.at) ? bytes.get(b.at) & b.mask : original[i].bits;
                    if (projected !== b.bits) throw new Error('Another change conflicts with ' + p.field.name + '.');
                }
            }
            return { baseline: report.baseline, projectionMap: report.fieldMap, changedBytes: report.changedBytes,
                assignmentChecks: report.assignmentChecks,
                fields: parts.map(part => ({ feature: part.feature, function: part.field.name,
                    at: part.field.at, mask: part.field.mask, width: part.field.width, order: part.field.order,
                    module: part.module, ecu: part.ecu, before: part.before, proposed: part.number,
                    source: valueSource(part.field, part.number), basis: part.field.owner.basis, limit: part.field.owner.limit,
                    references: part.field.owner.evidence })) };
        });
    }

    report(source) {
        const changes = this.edits.map(e => {
            const status = this.status(e), item = this.items.get(e.id);
            const change = { id: e.id, title: e.title, original: e.original, proposed: e.choice, status };
            if (status === 'pending') Object.assign(change, {
                effect: item.effect, condition: item.condition, sources: item.sources, references: item.references,
                evidence: describeChoice(item, e.choice), equipment: item.equipment,
                comparison: item.profile ? readProfile(item, e.choice) : undefined
            });
            return change;
        });
        return { schema: 1, kind: 'customize-draft', created: new Date().toISOString(), source: source.title,
            sourceTime: source.at, localOnly: true, changes, projections: this.projections(this.edits, true) };
    }
}

module.exports = { OwnerDraft };
