'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { root } = require('./test-ui.cjs');
const { mockRead } = require('./synthetic.cjs');
const { resolveOptions, compareItems, numberFor } = require(path.join(root, 'options'));
const { OwnerDraft } = require(path.join(root, 'owner-draft'));
const { builtInMap } = require(path.join(root, 'definitions'));
const { Draft } = require(path.join(root, 'planner'));

const comfort = 'FES_COMFORT_PLUS', full = 'COMFORT_PLUS_PACKAGE', sport = 'FES_SPORT_EXPERT';
const startup = 'FES_DEFAULT_MODE', sportChoice = 'FES_SPORT_PREFERENCE', comfortChoice = 'FES_COMFORT_PREFERENCE';
const extras = ['ECO_CONF_ATTENUATION_COMFPLUS', 'ECO_CONF_STEERING_COMFPLUS'];
const modes = (on, sportOn = true) => {
    const b = mockRead('7083', { 0x322103: 1, 0x322104: 4, 0x322105: 7, 0x322107: 4, 0x322108: 1,
        0x322109: sportOn ? 2 : 0, 0x32210a: 3, 0x32210b: 4, 0x32210c: on ? 5 : 0,
        0x32210e: 7, 0x322110: 9, 0x322111: 10 });
    const h = mockRead('3E52', { 0x300800: 0x5b | (on ? 32 : 0) | (sportOn ? 4 : 0),
        0x300801: 1, 0x300803: 0x90 | (on ? 0x60 : 0) });
    return [b, h];
};
const set = (d, id, v, remove) => d.set(d.items.get(id), v, remove);
const settings = files => resolveOptions(files.map(h => h.read()));
const draft = files => new OwnerDraft(settings(files), [], () => {});
const bytes = d => Object.fromEntries(d.projections(d.edits).flatMap(p => p.changedBytes.map(b => [b.address, b.proposed])));

test('driving mode recall requests never replace the startup or group defaults', () => {
    const id = 'FesLastFunctionInterval';
    for (const [n, label] of [[15, '15 minutes'], [255, 'Always']]) {
        const files = modes(false), d = draft(files);
        assert.equal(d.items.get(id).original, 'Off');
        assert.match(d.items.get(id).condition, /24-03-525/);
        set(d, id, label);
        assert.deepEqual(bytes(d), { '0x322101': n });
        set(d, startup, 'SPORT');
        assert.deepEqual(bytes(d), { '0x322101': n, '0x322107': 1 });
        files[0].set(0x322101, n);
        assert.equal(settings(files).get(id).original, label);
        files[0].set(0x322101, 1);
        assert(!settings(files).get(id).ready);
    }
});

test('M850i COMFORT PLUS shortcut touches four fields once without changing the separate defaults', () => {
    const files = modes(false), d = draft(files);
    assert.equal(d.items.get(full).original, 'Off');
    set(d, full, 'On');
    assert.equal(d.edits.length, 1);
    assert.deepEqual(bytes(d), { '0x32210C': 5, '0x300800': 0x7f, '0x300803': 0xf0 });
    assert.deepEqual(d.projections(d.edits).map(p => p.fields.length), [1, 3]);
    assert(!settings([files[1]]).get(full).ready);
    const diff = compareItems(d.items, settings(modes(true)));
    assert.deepEqual(diff.changes.map(c => c.id).sort(), [comfort, ...extras].sort());
    const mixed = modes(false);
    mixed[1].set(0x300803, 0x20);
    assert(settings(mixed).get(full).mixed);
    for (const id of [comfort, ...extras]) {
        const each = draft(files);
        set(each, id, 'On');
        assert(each.blocked(each.items.get(full)) && d.blocked(d.items.get(id)));
        assert.throws(() => set(each, full, 'On'));
        assert.throws(() => set(d, id, 'On'));
    }
});

test('a fully matched mode bundle can supply startup and group choices and must remove both dependents on undo', () => {
    for (const [id, label, preferences] of [[full, 'COMFORT+', [startup, comfortChoice]],
        [comfort, 'COMFORT+', [startup, comfortChoice]], [sport, 'SPORT+', [sportChoice]]]) {
        const files = modes(false, false), d = draft(files);
        for (const candidate of preferences) assert(!d.items.get(candidate).choices.includes(label));
        set(d, id, 'On');
        for (const candidate of preferences) {
            assert(d.items.get(candidate).choices.includes(label));
            set(d, candidate, label);
        }
        const restored = new OwnerDraft(settings(files), d.edits, () => {});
        assert.equal(restored.projections(restored.edits).length, 2);
        for (const candidate of preferences) {
            const f = d.items.get(candidate).bindings[0];
            const key = '0x' + f.field.at.toString(16).toUpperCase();
            assert.equal(bytes(d)[key], numberFor(f, label));
        }
        assert.throws(() => set(d, id, null), /needs this setting/);
        set(d, id, null, true);
        assert.equal(d.edits.length, 0);
        for (const candidate of preferences) assert(!d.items.get(candidate).choices.includes(label));
        const partial = new OwnerDraft(settings([files[0]]), restored.edits, () => {});
        assert.deepEqual(partial.projections(partial.edits), []);
    }
});

test('changing a mode that is already a default requires a replacement in both planners', () => {
    for (const [slot, id, groupId, code, replacement] of [[0x322103, sport, sportChoice, 2, 'SPORT'],
        [0x322104, full, comfortChoice, 5, 'COMFORT'], [0x322107, full, startup, 5, 'COMFORT']]) {
        const files = modes(true);
        files[0].set(slot, code);
        const d = draft(files);
        assert.throws(() => set(d, id, 'Off'), /before turning off/);
        set(d, groupId, replacement);
        set(d, id, 'Off');
        assert.equal(d.projections(d.edits).length, 2);
        assert.throws(() => set(d, groupId, null));
        d.remove(groupId);
        assert.equal(d.status(d.get(id)), 'blocked');
        assert.deepEqual(d.projections(d.edits), []);
        const image = files[0].image(), file = new Draft(image, builtInMap(image, true), new Map());
        const field = file.choices.find(c => c.field.owner.id === (id === full ? comfort : id));
        assert.throws(() => file.select(field, 0), /PLUS/);
    }
});

test('SPORT PLUS requires conventional slots, both menu flags and a matching read on each side', () => {
    const files = modes(false, false), [b, h] = files;
    assert.equal(settings(files).get(sport).original, 'Off');
    for (const f of files) assert(!settings([f]).get(sport).ready);
    const d = draft(files);
    set(d, sport, 'On');
    assert.deepEqual(bytes(d), { '0x322109': 2, '0x300800': 0x5f });
    b.set(0x322109, 2);
    assert(settings(files).get(sport).mixed);
    for (const n of [0x82, 0x17, 0x10, 0xff]) {
        b.set(0x322109, n);
        assert(!settings(files).get(sport).ready);
    }
    b.set(0x322109, 0);
    h.set(0x300800, 1);
    assert(!settings(files).get(sport).ready);
    b.set(0x32210c, 0x12);
    assert(!settings(files).get(full).ready);
});

test('a driver preference cannot create an absent driving mode, including an ECO or COMFORT submode', () => {
    const files = modes(false), d = draft(files);
    assert.deepEqual(d.items.get(comfortChoice).choices, ['COMFORT']);
    assert.deepEqual(d.items.get(sportChoice).choices, ['SPORT', 'SPORT+', 'SPORT INDIVIDUAL']);
    assert.deepEqual(d.items.get('FES_ECO_PREFERENCE').choices, ['ECO PRO', 'ECO PRO INDIVIDUAL']);
    set(d, 'FES_ECO_PREFERENCE', 'ECO PRO INDIVIDUAL');
    assert.deepEqual(bytes(d), { '0x322105': 9 });
    files[0].set(0x322105, 20);
    assert(!settings(files).get('FES_ECO_PREFERENCE').ready);
});
