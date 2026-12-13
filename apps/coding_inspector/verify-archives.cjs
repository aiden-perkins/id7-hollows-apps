'use strict';

// Optional private integration check. Run on the packaged application. All
// inputs are read-only. Output contains counts, never identifiers or values.
// This check also runs directly on the Node 8 version used by the head unit.
const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const flatMap = (values, fn) => [].concat(...Array.from(values, fn));
const [stock, archive] = process.argv.slice(2);
assert(stock && archive, 'Supply the reader evidence folder and the saved ncd folder.');
const withPairs = process.argv.includes('--pairs');
const restoredOnly = process.argv.includes('--restored-pairs');
if (restoredOnly) assert(fs.existsSync(path.join(stock, 'archive-provenance.json')), 'Archive pair hashes required.');
const root = path.resolve(process.env.CODING_INSPECTOR_JS || path.join(__dirname, '../../dist/coding_inspector/source/javascript'));
const N = require(path.join(root, 'ncd'));
const Maps = require(path.join(root, 'definitions'));
const Fdl = require(path.join(root, 'fdl'));
const { digest, Library } = require(path.join(root, 'library'));
const { coverage, resolveOptions, compareItems, numberFor } = require(path.join(root, 'options'));
const { OwnerDraft } = require(path.join(root, 'owner-draft'));
const Ambient = require(path.join(root, 'ambient'));
const SpeakerEditor = require(path.join(root, 'speaker-editor'));
const Fields = require(path.join(root, 'fields'));
const { Draft, alternatives } = require(path.join(root, 'planner'));
const read = name => fs.readFileSync(path.join(stock, name), 'utf8').replace(/^\uFEFF/, '');
const lines = name => read(name).trim().split(/\r?\n/).map(s => JSON.parse(s));
const files = JSON.parse(read('fdl-observations.json')).files;
const deltas = JSON.parse(read('archive-deltas.json'));
const key = g => g.cafd + '/' + g.group;
const layouts = new Map(lines('layouts.jsonl').map(g => [key(g), g]));
const observed = new Map(lines('fdl-choice-index.jsonl').map(g => [key(g), g]));
const conditions = new Map(['g015-conditions.jsonl', 'g015-additional-conditions.jsonl']
    .reduce((a, file) => a.concat(lines(file)), []).map(g => [key(g), g.fields]));
function excluded(condition, choice) {
    if (!choice || condition.calculated) return false;
    // Check each original assignment ID, including every alias. A look-up
    // by just the representative ID can incorrectly exclude a listed value.
    return [choice.i].concat(choice.also || []).every(id =>
        (condition.false || []).includes(id) &&
        !Object.keys(condition).some(k => k !== 'false' && Array.isArray(condition[k]) &&
            condition[k].some(v => (k === 'references' ? v.choice : v) === id)));
}
const counts = { revisions: 0, files: 0, comparisons: 0, locations: 0, matched: 0, unlisted: 0,
    calculated: 0, changedLocations: 0, fields: 0, conditional: 0, custom: 0, guards: 0, rawOnly: 0,
    indexedFields: 0, assignmentChecks: 0, changedInterpretations: 0, scalarCodes: 0,
    excludedFieldsG015: 0, excludedCodesG015: 0, excludedReadingsG015: 0 };

// Compare entire sets independently of which assignment was selected in
// an archive. This also covers software revisions for which no NCD exists.
const pack = require(path.join(root, 'kit/pack')).open(path.join(root, 'expert-names'));
for (const { cafd } of require(path.join(root, 'revisions')).profiles) {
    for (const [group, , , , positions] of pack.json(cafd + '.json')) {
        const actual = layouts.get(key({ cafd, group })).functions;
        assert.equal(positions.length, actual.length);
        for (const [i, [start, end, mask, count, checks, exclusions]] of positions.entries()) {
            const f = actual[i];
            assert.deepEqual([start, end, mask, count], [f.start, f.end, parseInt(f.mask, 16), f.choices.length]);
            const expected = f.choices.map(c => c.hexSha256 || digest(c.hex)).sort();
            assert.deepEqual(checks.map(b => Buffer.from(b, 'base64').toString('hex')).sort(), expected);
            const condition = conditions.get(key({ cafd, group }))[i];
            assert.equal(condition.i, f.i);
            if (exclusions) {
                assert.equal(exclusions.length, count);
                assert(/^[01]*1[01]*$/.test(exclusions));
                counts.excludedFieldsG015++;
            }
            const pos = { assignments: count, checks, exclusions, width: end - start + 1 };
            for (const choice of f.choices) {
                const hash = Buffer.from(choice.hexSha256 || digest(choice.hex), 'hex').toString('base64');
                const skip = excluded(condition, choice);
                assert.equal(!!exclusions && exclusions[checks.indexOf(hash)] === '1', skip);
                if (choice.hex) assert.equal(Fdl.excludedG015(pos, choice.hex), skip);
                if (skip) counts.excludedCodesG015++;
            }
            if (start === end) {
                const codes = Fdl.scalarCodes({ mask, width: 1, assignments: count, checks });
                assert.deepEqual(codes, f.choices.map(c => parseInt(c.hex, 16)).sort((a, b) => a - b));
                counts.scalarCodes += codes.length;
            }
            counts.indexedFields++;
            counts.assignmentChecks += count;
        }
    }
}
assert.equal(counts.indexedFields, 18395);
assert.equal(counts.assignmentChecks, 57641);
assert.equal(counts.scalarCodes, 34209);
assert.equal(counts.excludedFieldsG015, 7941);
assert.equal(counts.excludedCodesG015, 33293);
const previous = new Map(), byRole = new Map();
for (const file of files) {
    const { cafd, role, sha256 } = file;
    const raw = fs.readFileSync(path.join(archive, role, cafd + '.ncd'));
    assert.equal(digest(raw), sha256, 'An archive differs from the stock reader input.');
    const image = Object.assign(N.decode(raw), { cafd, info: { sha256 } });
    assert(Maps.identified(image));
    const map = Maps.builtInMap(image);
    assert(!map.namesWarning);
    const list = JSON.parse(Array.from(Fdl.report(image, map)).join('')).fields;
    assert.equal(list.length, file.maskComparisons);
    let matched = 0, unlisted = 0, calculated = 0;
    for (const f of list) {
        const lookup = key({ cafd, group: f.group });
        const group = layouts.get(lookup);
        const position = group.functions.find(v => v.start === (Number(f.address) & 255) &&
            v.end - v.start + 1 === f.width && parseInt(v.mask, 16) === Number(f.mask));
        assert(position);
        const expected = observed.get(lookup)[role][position.i];
        assert.equal(f.status, expected === 'calculated' ? 'no-list' : expected === 'unlisted' ? 'unlisted' : 'listed',
            'Assignment mismatch at ' + lookup + '/' + f.address + '/' + f.mask);
        const alternative = position.choices.find(c => c.hex === f.hex || c.hexSha256 === digest(f.hex));
        assert.equal(!!f.excludedG015, excluded(conditions.get(lookup)[position.i], alternative));
        if (f.excludedG015) counts.excludedReadingsG015++;
        if (expected === 'calculated') calculated++;
        else if (expected === 'unlisted') { assert(!alternative); unlisted++; }
        else {
            assert(alternative && (alternative.i === expected || (alternative.also || []).includes(expected)));
            matched++;
        }
    }
    assert.deepEqual({ matched, calculated, unlisted },
        { matched: file.matchedChoices, calculated: file.calculated, unlisted: file.unlisted });
    counts.locations += list.length;
    counts.matched += matched;
    counts.unlisted += unlisted;
    counts.calculated += calculated;
    if (previous.has(cafd)) {
        const old = previous.get(cafd);
        const [a, b] = role === 'working' ? [old, { image, map }] : [{ image, map }, old];
        const delta = Fdl.changes(a.image, b.image, a.map, b.map);
        const coordinate = f => f.address + '/' + f.width + '/' + f.mask;
        const index = new Map(old.list.map(f => [coordinate(f), f.hex]));
        const differences = list.filter(f => index.has(coordinate(f)) && index.get(coordinate(f)) !== f.hex);
        assert.equal(delta.length, differences.length);
        const reference = deltas.find(d => d.cafd === cafd);
        const changes = flatMap(reference.groups, g => g.changes);
        assert.equal(delta.length, changes.length);
        for (const difference of delta) {
            const { field, before, after } = difference;
            const target = changes.find(c => Number(c.srec) === field.at && c.end - c.start + 1 === field.width &&
                parseInt(c.mask, 16) === field.mask);
            assert(target, 'Changed location missing in the independent reader comparison.');
            const { interpretation, beforeLabel, afterLabel } = Fdl.comparisonEntry(difference);
            assert(interpretation && interpretation.meaning && interpretation.function,
                'A changed location has no interpretation.');
            assert(interpretation.references && interpretation.references.length &&
                interpretation.references.every(ref => ref.startsWith('https://')), 'Missing source for a changed field.');
            if (field.width === 31) {
                assert(beforeLabel && afterLabel && beforeLabel !== afterLabel,
                    'Aim profile does not match a complete reference table.');
            }
            counts.changedInterpretations++;
            for (const [saved, value] of [[target.backup, before], [target.working, after]]) {
                if (saved.hexSha256) assert.equal(digest(value), saved.hexSha256);
                else assert.equal(value, saved.hex);
            }
        }
        counts.comparisons++;
        counts.changedLocations += delta.length;
    } else previous.set(cafd, { image, list, map });
    if (!byRole.has(role)) byRole.set(role, []);
    byRole.get(role).push({ image });
    counts.files++;
}
counts.revisions = previous.size;

// Each factory code must appear on this very revision. A custom code is
// counted separately and must be explicitly distinguished in its definition.
for (const map of Maps.builtins) {
    const at = field => {
        const id = map.cafd + '/' + N.hex(field.address >>> 8, 4);
        const g = layouts.get(id);
        assert(g, id);
        const offset = field.address & 255;
        const width = field.width || 1;
        if (width > 1) assert.equal(field.mask, field.table ? 255 : 256 ** width - 1, 'Only complete byte arrays are supported');
        return g.functions.find(f => f.start === offset && f.end === offset + width - 1 &&
            parseInt(f.mask, 16) === (width > 1 ? 255 : field.mask || 255));
    };
    for (const d of Maps.extras.filter(d => d.equipment && d.equipment.cafd === map.cafd)) {
        const check = at(d.equipment.test);
        assert(check && d.equipment.test.values.every(n => check.choices.some(c => parseInt(c.hex, 16) === n)),
            'No exact equipment reading for ' + d.id);
        counts.guards++;
    }
    for (const f of map.fields) {
        const where = map.cafd + ' ' + f.name;
        const position = at(f);
        assert(position, 'No exact field for ' + where);
        if (f.table) {
            const hashes = new Set(position.choices.map(c => c.hexSha256));
            assert(f.profileOnly && f.width === 31 && !hashes.has(undefined));
            assert.deepEqual(Object.keys(f.values).sort(), f.factoryValues.slice().sort());
            for (const h of f.factoryValues) {
                assert(/^[0-9A-F]{62}$/.test(h) && hashes.has(digest(h)), 'Unverified complete table ' + where);
                counts.conditional++;
            }
            counts.fields++;
            continue;
        }
        const values = new Set(position.choices.map(c => parseInt(c.hex, 16)));
        for (const code of f.factoryValues || []) assert(values.has(code), 'No factory code ' + code + ' for ' + where);
        if (f.inspectOnly) {
            assert.deepEqual(new Set(f.factoryValues), values, 'Missing raw codes for ' + where);
            assert.equal(Object.keys(f.values).length, 0);
            counts.rawOnly++;
        }
        for (const code of Object.keys(f.values).map(Number)) {
            if (values.has(code)) counts.conditional++;
            else {
                assert(f.factoryValues && !f.factoryValues.includes(code), 'Unmarked custom value for ' + where);
                counts.custom++;
            }
        }
        for (const gate of [].concat(f.availableWhen || [], f.projectedWhen || [], ...Object.values(f.choiceAvailableWhen || {}))) {
            const context = at(gate);
            if (!context) {
                // Two adjacent equipment flags can be tested together.
                const mask = gate.mask;
                let bits = 0;
                for (let bit = 1; bit <= mask; bit *= 2)
                    if (mask & bit && at({ address: gate.address, mask: bit })) bits |= bit;
                assert.equal(bits, mask, 'No exact gate for ' + where + ' ' + N.address(gate.address));
            }
            counts.guards++;
        }
        counts.fields++;
    }
}
// Try each single decision with its prerequisites. Apply the projected bits
// only to throwaway copies, then resolve again just as the app would on a
// fresh read. No vehicle, network, generated NCD or persistent draft.
function roundTrips(reads, items) {
    let verified = 0, blocked = 0, targets = 0, unlisted = 0, tables = 0;
    for (const item of items.values()) {
        if (!item.ready) continue;
        for (const value of item.choices) {
            if (value === item.original) continue;
            const draft = new OwnerDraft(items, [], () => {});
            if (item.requires && draft.blocked(item)) {
                const parent = items.get(item.requires);
                const needed = item.requiresChoice || parent.choices.find(v => v !== 'Off');
                if (needed && parent.ready && !draft.issue(parent, needed)) draft.set(parent, needed);
            }
            if (draft.blocked(item) || draft.issue(item, value)) { blocked++; continue; }
            draft.set(item, value);
            const projections = draft.projections(draft.edits, true);
            assert(projections.some(p => p.changedBytes.length), item.id + ' produced no byte changes');
            for (const p of projections.filter(p => p.changedBytes.length)) {
                assert(p.assignmentChecks.complete);
                for (const loc of p.assignmentChecks.locations) {
                    targets++;
                    if (loc.proposed === 'unlisted') unlisted++;
                    if (loc.width > 8 && item.preset) {
                        assert.equal(loc.proposed, 'unlisted');
                        tables++;
                    } else {
                        if (loc.width > 8) assert(item.profile && loc.width === 31 && loc.proposed === 'listed');
                        const f = p.fields.find(f => f.at === Number(loc.address) &&
                            (f.width > 1 || f.mask === Number(loc.mask)));
                        assert(f);
                        assert.equal(loc.proposed, f.source === 'custom' ? 'unlisted' : 'listed');
                    }
                }
            }
            const copies = reads.map(r => {
                const plan = projections.find(p => p.baseline === r.image.info);
                if (!plan) return r;
                const spans = r.image.spans.map(s => ({ start: s.start, bytes: Buffer.from(s.bytes) }));
                for (const { address, mask, before, proposed } of plan.changedBytes) {
                    const at = Number(address);
                    const s = spans.find(s => at >= s.start && at < s.start + s.bytes.length);
                    assert(s && s.bytes[at - s.start] === before);
                    assert.equal((before ^ proposed) & ~mask, 0);
                    s.bytes[at - s.start] = proposed;
                }
                return { ...r, image: { ...r.image, spans } };
            });
            const check = resolveOptions(copies, null, cache);
            for (const edit of draft.edits) {
                const next = check.get(edit.id);
                assert.equal(next.original, edit.choice, edit.id + ' does not round-trip');
            }
            verified++;
        }
    }
    return { verified, blocked, targets, unlisted, tables };
}

// Exercise each pair of different owner decisions in both orders. Some
// choices share an underlying byte. Verify each result by reading that
// byte through the original mask, without calling the planner's encoder.
function pairs(reads, items) {
    const result = { tested: 0, compatible: 0, blocked: 0 };
    const signature = () => digest(Buffer.concat(flatMap(reads, r => r.image.spans.map(s => s.bytes))));
    const before = signature();
    const options = flatMap(Array.from(items.values()).filter(f => f.ready),
        f => f.choices.filter(v => v !== f.original).map(v => [f.id, v]));
    function plan(first, second) {
        const draft = new OwnerDraft(items, [], () => {});
        for (const [id, choice] of [first, second]) {
            const item = draft.items.get(id);
            if (item.requires && draft.blocked(item) && !draft.get(item.requires)) {
                const parent = draft.items.get(item.requires);
                const needed = item.requiresChoice || parent.choices.find(v => v !== 'Off');
                if (!needed || !parent.ready || draft.issue(parent, needed)) return null;
                draft.set(parent, needed);
            }
            const current = draft.items.get(id);
            if (!current.choices.includes(choice) || draft.blocked(current) || draft.issue(current, choice) ||
                draft.dependents(id, choice).length) return null;
            draft.set(current, choice);
        }
        if (draft.edits.some(e => draft.status(e) !== 'pending')) return null;
        const files = draft.projections(draft.edits), changed = [];
        const byImage = new Map();
        for (const p of files) {
            const bytes = new Map();
            byImage.set(p.baseline, bytes);
            for (const b of p.changedBytes) {
                assert.equal((b.before ^ b.proposed) & ~b.mask, 0);
                bytes.set(Number(b.address), b.proposed);
                changed.push([p.baseline.sha256, b.address, b.mask, b.proposed].join('/'));
            }
        }
        for (const edit of draft.edits) {
            for (const b of draft.items.get(edit.id).bindings) {
                const f = b.field, bytes = byImage.get(b.read.image.info);
                assert(bytes);
                const raw = Array.from(N.read(b.read.image, f.at, f.width),
                    (v, i) => bytes.has(f.at + i) ? bytes.get(f.at + i) : v);
                if (f.table) {
                    assert.equal(Buffer.from(raw).toString('hex').toUpperCase(), numberFor(b, edit.choice));
                    continue;
                }
                if (f.order === 'little') raw.reverse();
                const word = raw.reduce((n, v) => n * 256 + v, 0);
                assert.equal(((word & f.mask) >>> 0) / f.divisor, numberFor(b, edit.choice));
            }
        }
        assert(changed.length);
        return changed.sort().join(',');
    }
    for (let i = 0; i < options.length; i++) for (let j = i + 1; j < options.length; j++) {
        const a = options[i], b = options[j];
        if (a[0] === b[0]) continue;
        const forward = plan(a, b);
        assert.equal(plan(b, a), forward, 'Changing selection order changed the result.');
        result.tested++;
        if (forward == null) result.blocked++;
        else result.compatible++;
    }
    assert.equal(signature(), before);
    return result;
}

// Project an entire color record. Compare every output byte with an
// independent copy of the original, including control and routing data.
function colorProjection(image, report, address, record) {
    const spans = image.spans.map(s => ({ start: s.start, bytes: Buffer.from(s.bytes) }));
    assert(report.localOnly && report.changedBytes.length);
    for (const byte of report.changedBytes) {
        const at = Number(byte.address);
        assert(at >= address && at < address + record.length && byte.mask === 255);
        const span = spans.find(s => s.start <= at && at < s.start + s.bytes.length);
        assert.equal(span.bytes[at - span.start], byte.before);
        span.bytes[at - span.start] = byte.proposed;
    }
    const projected = { ...image, spans };
    assert.deepEqual(Buffer.from(N.read(projected, address, record.length)), record);
    return projected;
}

function lightingChecks(reads) {
    const stats = { cabinLamps: 0, cabinCopies: 0, speakerLayers: 0, speakerCopies: 0,
        sharedSpeakerColors: 0, modeChannels: 0 };
    for (const { image } of reads) {
        if (image.cafd === Ambient.MASTER) {
            const master = Ambient.master(image);
            assert.deepEqual([master.mode, master.layer, master.nonzero], [5, 0, 0]);
            stats.modeChannels += master.events.length * 6;
        }
        if (image.cafd === Ambient.BDC) {
            const source = Ambient.paletteMapFor(image);
            assert(source);
            const map = Fields.parseMap(JSON.stringify(source));
            const draft = new Draft(image, map, new Map());
            for (const c of draft.choices) {
                stats.cabinLamps++;
                for (const n of Object.keys(c.field.values).map(Number).concat([0, 0x123456, 0xFE01FD])) {
                    if (n === c.before.number) continue;
                    draft.select(c, Ambient.allowColor(c.field, n));
                    const bytes = Buffer.from([n >> 16, n >> 8 & 255, n & 255]);
                    const report = draft.report();
                    assert(report.assignmentChecks.complete);
                    assert.equal(Ambient.tableHint(report.assignmentChecks, true), 'Custom palette');
                    assert.equal(report.assignmentChecks.locations.length, 1);
                    const projected = colorProjection(image, report, c.field.at, bytes);
                    const after = flatMap(Ambient.paletteMapFor(projected).palette, s => s.lamps);
                    assert.equal(after.find(l => l.field === c.field.name).rgb, '#' + N.hex(n, 6));
                    draft.select(c, c.before.number);
                    assert.equal(draft.selections.size, 0);
                    stats.cabinCopies++;
                }
            }
        }
        if (image.cafd !== Ambient.RAM) continue;
        const plan = SpeakerEditor.planFor(image, 'G15');
        assert(plan);
        const original = Ambient.speakers(image, 'G15');
        for (const entry of plan.targets) {
            stats.speakerLayers++;
            const group = layouts.get(image.cafd + '/' + N.hex(entry.at >>> 8, 4));
            for (const c of entry.options) {
                // Verify a shared assignment number across the three words.
                // This is stricter than three independent value lookups.
                let indexes;
                for (let i = 0; i < 3; i++) {
                    const start = (entry.at & 255) + i * 2;
                    const f = group.functions.find(f => f.start === start && f.end === start + 1);
                    const match = f.choices.find(v => v.hex === c.words[i]);
                    assert(match);
                    const ids = [match.i].concat(match.also || []);
                    indexes = indexes ? indexes.filter(n => ids.includes(n)) : ids;
                }
                assert(indexes.length);
                if (entry.original === c.value) continue;
                const report = plan.report([[entry.at, c.value]]);
                assert(report.assignmentChecks.complete);
                assert(report.assignmentChecks.locations.every(v => v.proposed === 'listed'));
                assert.equal(report.layers.length, 1);
                const from = report.layers[0].copiedFrom;
                const origin = original.presets[from.number - 1].layers[from.layer - 1];
                assert.equal(origin.address, Number(from.address));
                assert.notEqual(origin.route, '00000000');
                const bytes = Buffer.from(N.read(image, origin.address, 6));
                assert.equal(bytes.toString('hex').toUpperCase(), c.value);
                const projected = colorProjection(image, report, entry.at, bytes);
                const after = Ambient.speakers(projected, 'G15');
                assert(after.known);
                assert.deepEqual(after.presets[entry.number - 1].layers[entry.layer.number - 1].words, c.words);
                stats.speakerCopies++;
            }
        }
        for (const p of plan.presets) for (const c of p.common) {
            assert(p.layers.every(e => e.options.includes(c) && !e.reason));
            const values = plan.matchLayers([], p, c.value);
            if (!values.size) continue;
            const group = plan.report(values);
            assert.equal(group.layers.length, values.size);
            assert(group.assignmentChecks.complete && group.assignmentChecks.locations.every(l => l.proposed === 'listed'));
            const expected = Buffer.from(c.value.repeat(3), 'hex');
            const projected = colorProjection(image, group, p.layers[0].at, expected);
            const after = Ambient.speakers(projected, 'G15');
            assert(after.known);
            assert.deepEqual(plan.matchLayers(values, p, null), new Map());
            const single = flatMap(values, pair => plan.report([pair]).changedBytes);
            assert.deepEqual(group.changedBytes, single);
            stats.sharedSpeakerColors++;
        }
        assert.deepEqual(Ambient.speakers(image, 'G15'), original);
    }
    return stats;
}

// Exercise every selectable, named value in each individual file. This
// includes Expert-only community candidates. Numerical agreement cannot
// establish the meaning of a transferred label or hardware availability.
function expertChecks(reads) {
    const stats = { fields: 0, proposals: 0, community: 0, blocked: 0, unlisted: 0 };
    for (const { image } of reads) {
        const original = digest(Buffer.concat(image.spans.map(s => s.bytes)));
        const map = Maps.builtInMap(image), file = new Draft(image, map, new Map());
        for (const choice of file.choices) {
            const { field: f, before } = choice;
            const from = Buffer.from(N.read(image, f.at, f.width));
            assert(!(f.owner && f.owner.inspectOnly));
            stats.fields++;
            for (const n of alternatives(image, f, before.number)) {
                try { file.select(choice, n); }
                catch (error) {
                    assert(/quieter lock sound|brief alert|COMFORT PLUS/.test(error.message), error.message);
                    assert.equal(file.selections.size, 0);
                    stats.blocked++;
                    continue;
                }
                const report = file.report();
                assert.equal(report.changes.length, 1);
                assert(report.changedBytes.length);
                assert(report.assignmentChecks.complete);
                assert.equal(report.assignmentChecks.locations.length, 1);
                const [location] = report.assignmentChecks.locations;
                if (location.proposed === 'unlisted') stats.unlisted++;
                if (f.community) assert.equal(location.proposed, 'listed');
                const target = Buffer.from(from);
                for (const b of report.changedBytes) {
                    const offset = Number(b.address) - f.at;
                    assert(offset >= 0 && offset < f.width);
                    assert.equal(target[offset], b.before);
                    target[offset] = b.proposed;
                }
                const decode = bytes => f.order === 'big' ? bytes.readUIntBE(0, f.width) : bytes.readUIntLE(0, f.width);
                assert.equal((decode(from) ^ decode(target)) & ~f.mask, 0);
                assert.equal(((decode(target) & f.mask) >>> 0) / f.divisor, n);
                assert.deepEqual(Array.from(file.selections), [[choice.index, n]]);
                file.select(choice, before.number);
                assert.equal(file.selections.size, 0);
                if (f.community) stats.community++;
                stats.proposals++;
            }
        }
        assert.equal(digest(Buffer.concat(image.spans.map(s => s.bytes))), original);
    }
    return stats;
}

const observations = new Map(), cache = new WeakMap();
for (const [role, reads] of byRole) {
    const items = resolveOptions(reads);
    observations.set(role, items);
    const { rows, created, ...summary } = coverage(items);
    console.log(role, JSON.stringify({ ...summary, localDraftChoices: roundTrips(reads, items) }));
    console.log(role, 'lighting', JSON.stringify(lightingChecks(reads)));
    console.log(role, 'expert', JSON.stringify(expertChecks(reads)));
    if (withPairs || process.argv.includes('--pairs=' + role))
        console.log(role, 'pairs', JSON.stringify(pairs(reads, items)));
}
const combined = compareItems(observations.get('backup'), observations.get('working'));
for (const change of combined.changes) {
    assert(change.locations.some(loc => loc.before !== loc.after) || change.beforeColor !== change.afterColor,
        'A setting changed without a change in any of its raw fields or library colors.');
}
console.log('settings compared', combined.shared, 'changed', combined.changes.length,
    'lighting zones', combined.changes.filter(c => c.id.startsWith('AMBIENT_PROFILE_')).length);
console.log(JSON.stringify(counts));
assert.equal(counts.locations, counts.matched + counts.unlisted + counts.calculated);
assert.equal(counts.files, files.length);

// Exercise the same across-file pairing, raw comparison and streamed JSON
// as the Expert screen. The private source names are intentionally omitted.
async function compareAll() {
    const saved = require(path.join(root, 'saved-fdl'));
    const all = await saved.collect(byRole.get('backup'), byRole.get('working'), () => true);
    assert.equal(all.runs.length, counts.comparisons);
    assert.equal(all.skipped.length, files.length - 2 * counts.comparisons);
    assert.equal(all.shared, 6146);
    assert.equal(all.changed, counts.changedLocations);
    const report = JSON.parse([...saved.report(all, {})].join(''));
    assert.equal(report.pairs.filter(p => p.unitScope).length, 2);
    for (const p of report.pairs) {
        assert.equal(p.changed, flatMap(deltas.find(d => d.cafd === p.cafd).groups, g => g.changes).length);
        assert.equal(p.changed, p.locations.length);
        assert(p.locations.every(l => l.interpretation && l.interpretation.meaning));
    }
    console.log('saved FDL pairs', report.pairs.length, 'shared', report.shared, 'changed', report.changed,
        'skipped', report.skipped.length);
    if (process.argv.includes('--exports')) await verifyExports(all, saved);
    if (fs.existsSync(path.join(stock, 'archive-provenance.json'))) await completeSets(all, saved);
}

// The private staging directory keeps just one copy of identical files.
// Only an explicit pair of matching hashes allows reuse in the other set.
// Keep this separate from the distinct-input audit and from app imports.
async function completeSets(distinct, saved) {
    const index = JSON.parse(read('archive-provenance.json'));
    const set = role => index.entries.map(pair => {
        const source = pair[role];
        assert.equal(pair.identicalBytes, pair.working.sha256 === pair.backup.sha256);
        if (source.representedBy !== role) assert(pair.identicalBytes);
        const read = byRole.get(source.representedBy).find(r => r.image.cafd === pair.cafd);
        assert(read && read.image.info.sha256 === source.sha256, 'Unconfirmed archive reference');
        return read;
    });
    const before = set('backup'), after = set('working');
    const baseline = resolveOptions(before), comparison = resolveOptions(after);
    const changes = compareItems(baseline, comparison);
    const result = await saved.collect(before, after, () => true);
    assert.equal(index.uniqueNcdCount, counts.files);
    assert.equal(before.length + after.length, index.ncdCount);
    assert.equal(result.runs.length, index.pairs);
    assert.equal(result.skipped.length, 0);
    assert.equal(result.shared + distinct.shared, counts.locations);
    assert.equal(result.runs.filter(run => !run.locations.length).length, index.identicalPairs);
    assert.equal(result.changed, distinct.changed);
    assert.deepEqual(changes.changes.map(c => c.id).sort(), combined.changes.map(c => c.id).sort());
    const ready = items => Array.from(items.values()).filter(item => item.ready).length;
    const summary = { filePairs: result.runs.length, identical: index.identicalPairs,
        sharedFields: result.shared, changedFields: result.changed, sharedSettings: changes.shared,
        changedSettings: changes.changes.length, backupControls: ready(baseline), workingControls: ready(comparison),
        backupChoices: roundTrips(before, baseline) };
    if (withPairs || restoredOnly) summary.backupPairs = pairs(before, baseline);
    console.log('complete sets', JSON.stringify(summary));
}

// Exercise the real file descriptor and rename path. Hash the chunks as the
// app generates them, then read back and parse the file before removing it.
// A string join in a test cannot detect a runtime resetting the file offset.
async function verifyExports(all, saved) {
    const { comparisonReport } = require(path.join(root, 'report'));
    const dir = fs.mkdtempSync(path.resolve(__dirname, '../../out/coding-inspector-export-'));
    const lib = new Library(dir);
    const active = () => true;
    let reports = 0, chunks = 0, locations = 0, changedRows = 0;
    async function roundTrip(pieces) {
        const expected = crypto.createHash('sha256');
        function *stream() {
            for (const piece of pieces) {
                chunks++;
                expected.update(piece);
                yield piece;
            }
        }
        const file = await lib.export('check', stream(), '.json', active);
        try {
            const bytes = fs.readFileSync(file);
            assert.equal(digest(bytes), expected.digest('hex'), 'Report bytes changed during export.');
            reports++;
            return JSON.parse(bytes.toString('utf8'));
        } finally { fs.unlinkSync(file); }
    }
    try {
        for (const group of byRole.values()) {
            for (const { image } of group) {
                const result = await roundTrip(Fdl.report(image, Maps.builtInMap(image)));
                assert.equal(result.source, image.info.sha256);
                assert.equal(result.fields.length, files.find(f => f.sha256 === result.source).maskComparisons);
                locations += result.fields.length;
            }
        }
        for (const { before, after, locations } of all.runs) {
            const map = Maps.builtInMap(before), secondMap = Maps.builtInMap(after);
            const diff = await N.compare(before, after, active);
            const result = await roundTrip(comparisonReport({ before, after, diff, map, secondMap, locations, named: [] }));
            assert.equal(result.locations.length, locations.length);
            assert.deepEqual(result.rows.map(r => r.address), diff.rows.map(at => N.address(at)));
            changedRows += result.rows.length;
        }
        const comparison = await roundTrip(saved.report(all, {}));
        assert.equal(comparison.changed, counts.changedLocations);
        assert.equal(comparison.pairs.length, all.runs.length);
        assert.equal(locations, counts.locations);
        assert.equal(reports, counts.files + counts.comparisons + 1);
        console.log('exports', reports, 'chunks', chunks, 'fields', locations, 'changed rows', changedRows);
    } finally {
        for (const d of [lib.inbox, lib.library, lib.maps, lib.reports, dir]) fs.rmdirSync(d);
    }
}
compareAll().catch(error => { console.error(error); process.exitCode = 1; });
