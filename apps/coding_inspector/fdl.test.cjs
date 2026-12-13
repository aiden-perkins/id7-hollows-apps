'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { root, boot, waitFor } = require('./test-ui.cjs');
const { mockRead, body, hu, submit } = require('./synthetic.cjs');
const { profiles } = require(path.join(root, 'revisions'));
const N = require(path.join(root, 'ncd'));
const Fdl = require(path.join(root, 'fdl'));
const { builtInMap } = require(path.join(root, 'definitions'));

test('all archived software revisions support exact masked reads and array boundaries', async t => {
    await boot(t, { expert: true });
    let groups = 0, total = 0, assignments = 0, scalars = 0, arrayBytes = 0;
    assert.equal(profiles.length, 44);
    for (const profile of profiles) {
        const reading = mockRead(profile.cafd.slice(9, 13));
        assert.equal(reading.profile, profile);
        for (const [did, data] of reading.blocks)
            if (did !== profile.identityDid) data.forEach((_, i) => { data[i] = (i * 167 + did) & 255; });
        const image = Object.assign(N.decode(await reading.raw()), { cafd: profile.cafd, info: {} });
        const map = builtInMap(image);
        assert.ok(map && map.layout.length && !map.namesWarning, profile.cafd);
        const result = JSON.parse(Array.from(Fdl.report(image, map)).join(''));
        assert.equal(result.fields.length, Fdl.count(map));
        assert.equal(result.cafd, profile.cafd);
        const keys = new Set();
        for (const f of result.fields) {
            const key = [f.address, f.width, f.mask].join('/');
            assert(!keys.has(key), key);
            keys.add(key);
            const at = Number(f.address) & 255;
            const bytes = reading.blocks.get(parseInt(f.group, 16));
            assert(at + f.width <= bytes.length);
            if (f.width > 1) {
                assert.equal(f.mask, '0xFF');
                assert.equal(f.hex, bytes.toString('hex', at, at + f.width).toUpperCase());
                arrayBytes += f.width;
            } else {
                const bits = parseInt(f.mask, 16).toString(2).padStart(8, '0');
                const binary = bytes[at].toString(2).padStart(8, '0');
                const expected = parseInt(binary.slice(bits.indexOf('1'), bits.lastIndexOf('1') + 1), 2);
                assert.equal(parseInt(f.hex, 16), expected);
                scalars++;
            }
            assert(f.assignments ? ['listed', 'unlisted'].includes(f.status) : f.status === 'no-list', f.address);
            assignments += f.assignments;
        }
        groups += map.layout.length;
        total += Fdl.count(map);
        assert.deepEqual(Fdl.changes(image, image, map, map), []);
        image.headerCafd = 'CAFD_00000000_000_000_000';
        assert.equal(builtInMap(image), null);
    }
    assert.deepEqual([groups, total, assignments, scalars], [540, 18395, 57641, 13826]);
    assert.ok(arrayBytes > 9000);
});

test('field comparisons isolate neighboring bits, arrays and changed masks on incomplete reads', async t => {
    await boot(t, { expert: true });
    const a = hu(), b = hu();
    b.set(0x300200, 0x02);
    let changes = Fdl.changes(a.image(), b.image(), builtInMap(a.image()), builtInMap(b.image()));
    assert.equal(changes.length, 1);
    assert.equal(changes[0].field.title, 'VOLUME_POPUP_DISPLAY');
    assert.deepEqual([changes[0].before, changes[0].after], ['01', '00']);
    const map = builtInMap(b.image());
    const array = map.layout.flatMap(g => g.positions.filter(([a, b]) => b > a + 6).map(([a, b]) => [g.base + a, g.base + b]))[0];
    assert(array);
    b.set(array[1], 255);
    changes = Fdl.changes(a.image(), b.image(), builtInMap(a.image()), builtInMap(b.image()));
    assert.equal(changes.length, 2);
    const vector = changes.find(c => c.field.width > 1);
    assert.ok(vector.after.endsWith('FF'));
    assert.equal(vector.after.length, 2 * (array[1] + 1 - array[0]));
    assert.ok(!Fdl.changes(a.image(), body().image(), map, builtInMap(body().image())).length);
    const partial = b.image();
    partial.spans.find(s => s.start === 0x300200).bytes = Buffer.alloc(1);
    assert(!builtInMap(partial).layout.some(g => g.did === '3002'));
});

test('Expert exposes the full positional FDL list even for software with no public names', async t => {
    const dataDir = fs.mkdtempSync(path.resolve(__dirname, '../../out/coding-inspector-layout-'));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const sample = mockRead('2066');
    await submit(dataDir, [sample]);
    const { ui } = await boot(t, { dataDir, expert: true });
    await ui.choose('Coding files');
    await ui.choose('LMV2');
    await ui.choose(sample.cafd + '.ncd');
    await ui.choose('Browse coding tree');
    await ui.choose('All FDL fields');
    await ui.choose('Check assignments');
    assert.equal(ui.state(), 'Check assignments');
    assert(ui.rows().some(r => r.title === 'Unlisted'));
    assert(!ui.rows().some(r => r.title === 'Unchecked'));
    await ui.hardwareBack();
    const group = ui.rows()[2];
    await ui.choose(group.title);
    await ui.choose(ui.rows()[0].title);
    assert.match(ui.info(), /omitted this name/);
    assert(ui.rows().some(r => r.title === 'Selected value in definition'));
    await ui.choose('Selected value');
    assert.equal(ui.state(), 'Hexadecimal data');
    for (let n = 0; n < 3; n++) await ui.hardwareBack();
    await ui.choose('Export FDL list');
    await waitFor(() => /Saved in/.test(ui.info()), () => ui.info());
    const dir = path.join(dataDir, 'reports');
    const result = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0])));
    assert.equal(result.fields.length, Fdl.count(builtInMap(sample.image())));
    assert(result.fields.every(f => f.name === undefined));
});

test('the full FDL directory and comparison prefer the 198 exact speaker words over transferred names', async t => {
    await boot(t, { expert: true });
    const before = mockRead('4224'), after = mockRead('4224', { 0x300400: 1, 0x300401: 120 });
    const a = before.image(), b = after.image();
    const map = builtInMap(a), other = builtInMap(b);
    map.vectors.push({ at: 0x300400, width: 2, mask: 0xff, name: 'Other name', hash: 'community' });
    const entries = JSON.parse(Array.from(Fdl.report(b, map)).join('')).fields;
    const tagged = entries.filter(f => f.name && f.name.startsWith('AMBIENTE_FARBE_ENSEMBLE_'));
    assert.equal(tagged.length, 198);
    assert(tagged.every(f => f.width === 2 && f.mask === '0xFF' && f.basis === 'curated'));
    const [first] = Fdl.changes(a, b, map, other);
    assert.equal(first.field.title, 'AMBIENTE_FARBE_ENSEMBLE_1_LAYER_1_R');
    assert.equal(first.before, '0000');
    assert.equal(first.after, '0178');
    map.fields.find(f => f.at === 0x300400).mask = 0xff;
    assert.equal(Fdl.changes(a, b, map, other)[0].field.title, 'Other name');
});

test('a partial comparison shows shared layout counts and the changed tail of a long array', async t => {
    await boot(t, { expert: true });
    const a = hu(), b = hu();
    const map = builtInMap(a.image());
    const list = map.layout.find(g => g.positions.some(([start, end]) => end - start > 10));
    const [, end] = list.positions.find(([start, end]) => end - start > 10);
    const address = list.base + end;
    b.set(address, 0xD5);
    const before = a.image(), after = b.image();
    const omitted = map.layout.find(g => g !== list);
    after.spans = after.spans.filter(s => s.start !== omitted.base);
    const other = builtInMap(after);
    assert.deepEqual(Fdl.overlap(map, other), { beforeOnly: [omitted.did], afterOnly: [], shared: Fdl.count(other) });
    assert.deepEqual(Fdl.overlap(other, map), { beforeOnly: [], afterOnly: [omitted.did], shared: Fdl.count(other) });
    const locations = Fdl.changes(before, after, map, other);
    let page;
    Fdl.comparison({ nav: { push(make) { page = make(); } } }, { before, after, locations });
    assert.equal(page.count, 1);
    assert.equal(page.at(0).value, N.address(address) + ' · 0x00 → 0xD5');
    page.at(0).select();
    assert.equal(page.at(0).label, 'Changed bytes');
    page.at(0).select();
    assert.equal(page.at(0).label, N.address(address));
    assert.equal(page.at(0).value, '0x00 → 0xD5');
});

test('the old broadcast TV-region label is rejected after the four-byte shift', async t => {
    await boot(t, { expert: true });
    const image = mockRead('4224', { 0x300206: 0x32 }).image();
    const map = builtInMap(image);
    assert(!map.fields.some(f => f.at === 0x300206 && f.mask === 15));
    const entries = JSON.parse(Array.from(Fdl.report(image, map)).join('')).fields;
    const field = entries.find(f => f.address === '0x300206' && f.mask === '0x0F');
    assert.equal(field.hex, '02');
    assert.equal(field.name, undefined);
});

test('interpretations match the precise revision and whole position, independently of editable fields', async t => {
    await boot(t, { expert: true });
    const Notes = require(path.join(root, 'fdl-notes'));
    for (const [id, count] of [['40F9', 6], ['43AF', 8], ['1DF8', 14]]) {
        const image = mockRead(id).image(), map = builtInMap(image);
        const prior = map.fields.map(f => [f.at, f.name, f.values]);
        const report = JSON.parse([...Fdl.report(image, map)].join(''));
        const refs = report.fields.filter(f => f.interpretation && f.interpretation.origin === 'Related layouts and reports');
        assert.equal(refs.length, count);
        for (const f of refs) {
            const position = { at: Number(f.address), width: f.width, mask: Number(f.mask) };
            const note = Notes.forField(image.cafd, position);
            assert.equal(f.interpretation.function, note.name);
            assert(note.references.every(url => url.startsWith('https://')));
            assert.equal(Notes.forField(image.cafd.slice(0, -3) + '999', position), null);
            for (const key of ['at', 'width', 'mask']) {
                // An adjacent valid mask can name another function in the same byte.
                const wrong = Object.assign({}, position, { [key]: position[key] + (key === 'at' ? 0x100000 : key === 'mask' ? 256 : 1) });
                assert.equal(Notes.forField(image.cafd, wrong), null);
            }
            if (f.width === 31) {
                // The complete all-zero array is a named passenger-side profile.
                assert.equal(f.selectedLabel, note.name === 'LUT_AFS_CODRV_HOR' ? 'Standard' : undefined);
                assert.equal(Notes.describe(note, f.hex.slice(0, -2) + '01'), undefined);
            }
        }
        assert.deepEqual(map.fields.map(f => [f.at, f.name, f.values]), prior);
    }
});

test('listed G015 exclusions appear in code lists, selected values, exports, comparisons and drafts', async t => {
    await boot(t, { expert: true });
    const a = mockRead('40F9').image(), b = mockRead('40F9', { 0x310206: 1 }).image();
    const map = builtInMap(a), changes = Fdl.changes(a, b, map, builtInMap(b));
    assert.equal(changes.length, 1);
    const field = changes[0].field, entry = Fdl.comparisonEntry(changes[0]);
    assert.equal(entry.beforeStatus, 'listed');
    assert.equal(entry.afterStatus, 'listed');
    assert.equal(entry.beforeExcludedG015, undefined);
    assert.equal(entry.afterExcludedG015, true);
    const selected = JSON.parse([...Fdl.report(b, map)].join('')).fields.find(f => f.address === entry.address);
    assert.equal(selected.excludedG015, true);
    const proposed = Fdl.projection(a, [{ address: '0x310206', before: 0, proposed: 1 }]);
    assert.equal(proposed.locations[0].proposedExcludedG015, true);
    let page;
    const nav = { push(make) { page = make(); } };
    const find = label => Array.from({ length: page.count }, (_, i) => page.at(i)).find(r => r.label === label);
    Fdl.details({ nav }, b, field, null, map);
    assert.equal(find('Selected value in definition').value, 'Listed');
    assert.equal(find('G015 automatic selection').value, 'Excluded');
    find('Listed codes').select();
    assert.equal(page.at(1).value, 'Decimal 1 · Excluded G015');
    assert.match(page.info, /automatic selection/);
    Fdl.checkRow(nav, proposed).select();
    assert.equal(page.at(0).value, 'Listed → Excluded G015');
    for (const hex of ['00', 'FF', '0001']) assert.equal(Fdl.excludedG015(field, hex), false);
    assert.equal(Fdl.excludedG015({ ...field, exclusions: '1' }, '01'), false);
    const body = builtInMap(mockRead('1DF8').image());
    const hba = Array.from(Fdl.positions(body)).find(f => f.at === 0x3532d6 && f.mask === 2);
    assert.deepEqual(Fdl.scalarCodes(hba), [0, 1]);
    assert.equal(Fdl.excludedG015(hba, '01'), false, 'equipment conditions do not imply a literal exclusion');
});

test('identical read-only interpretations appear in the comparison, screen and JSON', async t => {
    await boot(t, { expert: true });
    const a = mockRead('40F9', { 0x310005: 1 }).image(), b = mockRead('40F9', { 0x310005: 3 }).image();
    const map = builtInMap(a), locations = Fdl.changes(a, b, map, builtInMap(b));
    assert.equal(locations.length, 1);
    const entry = Fdl.comparisonEntry(locations[0]);
    assert.deepEqual([entry.beforeLabel, entry.afterLabel], ['Europe', 'USA']);
    const field = JSON.parse([...Fdl.report(a, map)].join('')).fields.find(f => f.address === entry.address);
    assert.equal(field.selectedLabel, entry.beforeLabel);
    assert.deepEqual(field.interpretation, entry.interpretation);
    let page;
    const nav = { push(make) { page = make(); } };
    Fdl.comparison({ nav }, { before: a, after: b, locations, map });
    assert.match(page.at(0).help, /Camera region/);
    page.at(0).select();
    const rows = Array.from({ length: page.count }, (_, i) => page.at(i));
    assert.match(rows.find(r => r.label === 'Baseline').value, /Europe/);
    assert.match(rows.find(r => r.label === 'Comparison').value, /USA/);
    rows.find(r => r.label === 'Interpretation').select();
    assert.equal(page.title, entry.interpretation.title);
    assert(page.info.replace(/\s+/g, ' ').includes(entry.interpretation.limit));
    const noMatch = Fdl.checkRow(nav, { complete: false, locations: [] });
    assert.equal(noMatch.value, 'No matching positions');
    assert.equal(noMatch.select, undefined);
});


test('Expert search returns every complete FDL position exactly once, including anonymous software', async t => {
    await boot(t, { expert: true });
    const Functions = require(path.join(root, 'function-index'));
    let page, total = 0;
    const nav = { push(make) { page = make(); } };
    for (const profile of profiles) {
        const image = mockRead(profile.cafd.slice(9, 13)).image(), map = builtInMap(image);
        Functions.directory(nav, { nav }, image, map);
        if (page.at(0).label === 'All matches') page.at(0).select();
        const addresses = new Map();
        for (let i = 0; i < page.count; i++) {
            const item = page.at(i);
            assert(item.select && item.help);
            const point = item.help.split(' · ').find(s => /^0x[0-9A-F]+ (?:\/|–) /.test(s));
            if (point) addresses.set(point, 1 + (addresses.get(point) || 0));
        }
        const expected = JSON.parse([...Fdl.report(image, map)].join('')).fields;
        for (const f of expected) {
            const point = f.address + (f.width === 1 ? ' / ' + f.mask.slice(2) : ' – ' + N.address(Number(f.address) + f.width - 1));
            assert.equal(addresses.get(point), 1, profile.cafd + ' · ' + point);
        }
        total += expected.length;
    }
    assert.equal(total, 18395);
});

test('search reads provisional names without promoting them and opens the listed state of a named field', async t => {
    await boot(t, { expert: true });
    const Functions = require(path.join(root, 'function-index'));
    const { Inspection } = require(path.join(root, 'inspection'));
    let page;
    const nav = { push(make) { page = make(); } }, inspect = new Inspection(nav);
    const find = name => Array.from({ length: page.count }, (_, i) => page.at(i)).find(r => r.label === name);
    function search(image, word) {
        Functions.directory(nav, inspect, image, builtInMap(image));
        let prefix = '';
        for (const letter of word) {
            if (!find('All matches')) return;
            prefix += letter;
            find(prefix).select();
        }
        if (find('All matches')) find('All matches').select();
    }
    search(mockRead('40F9').image(), 'SENSITIVITY');
    const hit = find('C_FLA_US_SENSITIVITY_MODE');
    assert(hit && hit.help.includes('Camera light sensitivity profile'));
    hit.select();
    if (find('Inspect FDL field')) find('Inspect FDL field').select();
    assert.equal(find('Interpretation').value, 'Camera light sensitivity profile');
    assert(!find('Plan this setting'));
    search(hu().image(), 'VOLUME');
    find('VOLUME_POPUP_DISPLAY').select();
    assert.equal(find('Inspect FDL field').value, 'Listed');
    find('Inspect FDL field').select();
    assert.equal(find('Selected value in definition').value, 'Listed');
    assert(!find('Named function'));
    find('Listed codes').select();
    assert.match(page.info, /Stored byte 0x82 · Mask 0x80/);
    assert.equal(page.count, 2);
    assert.equal(find('0x00 · Off').value, 'Byte 0x02 · Excluded G015');
    assert.equal(find('0x01 · Selected · On').value, 'Byte 0x82');
    assert.equal(page.at(1).select, undefined);
    assert.match(page.at(0).help, /00000010/);
    assert.match(page.at(1).help, /10000010/);
});

test('one-byte assignment codes are complete, fit the mask and never expand arrays or invalid entries', async t => {
    await boot(t, { expert: true });
    let codes = 0;
    for (const p of profiles) {
        const sample = mockRead(p.cafd.slice(9, 13)).image();
        for (const f of Fdl.positions(builtInMap(sample))) {
            const list = Fdl.scalarCodes(f);
            if (f.width > 1) { assert.deepEqual(list, []); continue; }
            assert.equal(list.length, f.assignments);
            for (const n of list) assert.equal((n * (f.mask & -f.mask)) & ~f.mask, 0);
            codes += list.length;
        }
    }
    assert.equal(codes, 34209);
    const f = Array.from(Fdl.positions(builtInMap(hu().image()))).find(f => f.width === 1 && f.assignments > 1);
    assert.deepEqual(Fdl.scalarCodes({ ...f, checks: [f.checks[0], f.checks[0]], assignments: 2 }), []);
    assert.deepEqual(Fdl.scalarCodes({ ...f, checks: null }), []);
    assert.deepEqual(Fdl.scalarCodes({ ...f, mask: 0x05 }), []);
});

