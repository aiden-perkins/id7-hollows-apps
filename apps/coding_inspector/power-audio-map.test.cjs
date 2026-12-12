'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = process.env.CODING_INSPECTOR_JS || __dirname;
const Power = require(path.join(root, 'power-audio-map'));
const { profileForCafd } = require(path.join(root, 'coding-profiles'));
const { identityBytes } = require(path.join(root, 'coding-read'));
const { resolveOptions, numberFor, coverage } = require(path.join(root, 'options'));
const { OwnerDraft } = require(path.join(root, 'owner-draft'));
const dme = 'CAFD_00002742_000_185_095';
const ram = 'CAFD_00004224_018_002_161';

// Each synthetic controller has independent data and an exact identity.
function reading(cafd, addr) {
    const profile = profileForCafd(cafd);
    const spans = profile.blocks.filter(([did]) => [0x3000, 0x3001, 0x3020].includes(did))
        .map(([did, size]) => ({ start: did * 256, bytes: Buffer.alloc(size) }));
    spans.push({ start: profile.identityDid * 256, bytes: Buffer.concat([Buffer.from([5]), identityBytes(profile)]) });
    return { addr, fresh: false, image: { format: 'srecord', cafd, headerCafd: cafd, spans, info: { addr } } };
}

test('one engine read cannot stand in for both control units', () => {
    const a = reading(dme, 0x12), b = reading(dme, 0x13);
    for (const r of [a, b]) {
        const data = r.image.spans.find(s => s.start === 0x302000).bytes;
        data[15] = 90;
        data[16] = 2;
    }
    for (const incomplete of [[a], [b], [a, a], [a, { ...b, addr: 0x37 }]]) {
        const items = resolveOptions(incomplete);
        for (const id of ['MSA', 'TCM_MSA_MEMORY', 'BATTERY_CAPACITY']) assert.equal(items.get(id).ready, false);
    }
    const items = resolveOptions([a, b]);
    assert.equal(items.get('MSA').original, 'Off');
    assert.equal(items.get('TCM_MSA_MEMORY').original, 'Off');
    assert.deepEqual(items.get('BATTERY_CAPACITY').choices, ['90 Ah', '105 Ah']);
    assert.equal(items.get('BATTERY_TYPE_DME').ready, false);
    const draft = new OwnerDraft(items, [], () => {});
    assert.throws(() => draft.set(items.get('BATTERY_CAPACITY'), '60 Ah'));
    draft.set(items.get('TCM_MSA_MEMORY'), 'On');
    draft.set(items.get('MSA'), 'On');
    draft.set(items.get('BATTERY_CAPACITY'), '105 Ah');
    const files = draft.projections(draft.edits);
    assert.equal(files.length, 2);
    for (const file of files) {
        assert.deepEqual(file.changedBytes.map(b => [b.address, b.proposed]),
            [['0x302003', 1], ['0x30200F', 105], ['0x302013', 2]]);
    }
    b.image.spans[0].bytes = Buffer.alloc(99);
    assert.equal(resolveOptions([a, b]).get('MSA').ready, false);
});

test('the auxiliary battery class and unconfirmed type codes never qualify for a main battery draft', () => {
    const a = reading(dme, 0x12), b = reading(dme, 0x13);
    const data = [a, b].map(r => r.image.spans.find(s => s.start === 0x302000).bytes);
    for (const bytes of data) { bytes[15] = 105; bytes[16] = 2; }
    const status = () => resolveOptions([a, b]).get('BATTERY_CAPACITY');
    assert.equal(status().original, '105 Ah');
    assert.equal(status().ready, true);
    data[1][15] = 90;
    assert.equal(status().original, 'Controllers disagree');
    assert.equal(status().ready, false);
    assert.match(status().reason, /different battery settings/);
    data[1][15] = 105;
    for (const type of [0, 1, 3, 4, 5, 6]) {
        data[1][16] = type;
        assert(!status().ready);
    }
    data[1][16] = 2;
    data[0][15] = 60;
    assert(!status().ready);
    data[1][15] = 60;
    assert.equal(status().original, '60 Ah');
    assert(!status().ready);
});

test('the shifted ASD flag is independent of the four speaker controls sharing the old byte', () => {
    const read = reading(ram, 0x37);
    const bytes = read.image.spans.find(s => s.start === 0x300100).bytes;
    bytes[26] = 0x80;
    bytes[27] = 0x85;
    const items = resolveOptions([read]);
    assert.equal(items.get('ASD_INSIDE').original, 'On');
    assert.equal(items.get('INDICATOR_ACTIVATION').original, 'On');
    assert.equal(items.get('REVERSE_GONG').original, 'Off');
    const draft = new OwnerDraft(items, [], () => {});
    draft.set(items.get('REVERSE_GONG'), 'On');
    draft.set(items.get('ASD_INSIDE'), 'Off');
    draft.set(items.get('PDC_ROUTING'), 'Rear');
    draft.set(items.get('GONG_ROUTING'), 'Front');
    draft.set(items.get('INDICATOR_ACTIVATION'), 'Off');
    assert.deepEqual(draft.projections(draft.edits)[0].changedBytes.map(b => [b.address, b.mask, b.proposed]),
        [['0x300113', 0x8f, 0x86], ['0x30011A', 0x01, 0x81], ['0x30011B', 0x01, 0x84]]);
    assert.equal(bytes[19], 0);
    assert.equal(bytes[27], 0x85);
    assert.equal(items.get('FBS_ROUTING').ready, false);
});

test('the reported BMW 2021 sound set preserves its neighbors and excludes disputed code 4', () => {
    const read = reading(ram, 0x37);
    read.image.spans[0].bytes[0] = 0xb1;
    const items = resolveOptions([read]), brand = items.get('SOUND_SET');
    assert.equal(brand.original, 'BMW 2021');
    assert.equal(brand.known, true);
    assert.equal(numberFor(brand.bindings[0], 'BMW 2021'), 3);
    assert.deepEqual(coverage(items).rows.find(r => r.id === brand.id).missingChoices, []);
    const draft = new OwnerDraft(items, [], () => {});
    draft.set(brand, 'Rolls-Royce');
    assert.equal(draft.projections(draft.edits)[0].changedBytes[0].proposed, 0xa1);
    draft.set(brand, null);
    assert.equal(draft.projections(draft.edits).length, 0);
    read.image.spans[0].bytes[0] = 0xc1;
    const other = resolveOptions([read]).get(brand.id);
    assert.equal(other.original, 'Unknown preset 04');
    assert(!other.known && !other.choices.includes(other.original));
    read.image.spans[read.image.spans.length - 1].bytes[7]++;
    assert.equal(resolveOptions([read]).get('SOUND_SET').ready, false);
});

test('only documented conditional assignments are offered in the two maps', () => {
    for (const map of Power) {
        const bits = new Map();
        for (const f of map.fields) {
            assert(f.basis && f.limit && f.evidence.length > 1);
            assert.equal((bits.get(f.address) || 0) & f.mask, 0, f.id);
            bits.set(f.address, (bits.get(f.address) || 0) | f.mask);
            for (const code of Object.keys(f.values)) assert(f.factoryValues.includes(Number(code)));
        }
    }
});

test('raw battery-type codes from separate controllers cannot imply a chemistry', () => {
    const reads = [reading(dme, 0x12), reading(dme, 0x13)];
    reads.forEach((r, i) => { r.image.spans.find(s => s.start === 0x302000).bytes[16] = i + 2; });
    const inspect = inputs => coverage(resolveOptions(inputs)).rows.find(r => r.id === 'BATTERY_TYPE_DME');
    const item = inspect(reads);
    assert.equal(item.status, 'unresolved');
    assert.equal(item.original, undefined);
    assert.deepEqual(item.evidence.map(e => [e.ecu, e.selected, e.inspectOnly]), [[18, 2, true], [19, 3, true]]);
    assert.deepEqual(item.evidence[0].factoryValues, [0, 1, 2, 3, 4, 5]);
    assert(item.choiceEvidence.every(c => c.basis === 'unresolved' && !c.available));
    const loose = inspect([{ image: reads[0].image }]);
    assert.equal(loose.evidence.length, 0);
    assert.deepEqual(loose.candidates.map(c => c.ecu), [18, 19]);
});

test('the Park sound location is a read-only lead even with a possible external generator', () => {
    const source = reading(ram, 0x37), id = 'VSG_DEACTIVATION_P';
    const data = source.image.spans.find(s => s.start === 0x300100).bytes;
    const entry = () => coverage(resolveOptions([source])).rows.find(r => r.id === id);
    assert.match(entry().evidence[0].issue, /generator/);
    data[28] = 8;
    assert.match(entry().evidence[0].issue, /channel/);
    data[31] = 1; data[28] |= 4;
    const f = entry();
    assert.equal(f.status, 'unresolved');
    assert.equal(f.evidence[0].selected, 1);
    assert.equal(f.evidence[0].inspectOnly, true);
    assert.match(f.evidence[0].basis, /andidate/);
    assert.match(f.evidence[0].function, /Candidate/);
    assert(f.choiceEvidence.every(c => !c.available));
});

test('the drive-ready style candidate stays unlabelled and separate from the sound set and speaker routing', () => {
    const read = reading(ram, 0x37);
    read.image.spans[0].bytes[0] = 0xA0;
    const items = resolveOptions([read]);
    const entry = coverage(items).rows.find(r => r.id === 'FBS_TYPE');
    assert.equal(entry.status, 'unresolved');
    assert.equal(entry.evidence[0].selected, 1);
    assert.equal(entry.evidence[0].inspectOnly, true);
    assert.match(entry.evidence[0].function, /Candidate/);
    assert.deepEqual(Object.keys(entry.evidence[0].values), []);
    assert(entry.choiceEvidence.every(c => !c.available));
    const draft = new OwnerDraft(items, [], () => {});
    assert.throws(() => draft.set(items.get('FBS_TYPE'), 'Alternative'));
    draft.set(items.get('SOUND_SET'), 'BMW');
    const [byte] = draft.projections(draft.edits)[0].changedBytes;
    assert.equal(byte.proposed, 0x80);
    assert.equal(byte.mask, 0x70);
});
