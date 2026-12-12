'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = process.env.CODING_INSPECTOR_JS || __dirname;
const N = require(path.join(root, 'ncd'));
const Fields = require(path.join(root, 'fields'));
const { Library, digest } = require(path.join(root, 'library'));
const { comparisonReport } = require(path.join(root, 'report'));
const { Draft } = require(path.join(root, 'planner'));
const Fixture = require('./fixtures.cjs');

const active = () => true;
const cafd = 'CAFD_FFFFFFFE_000_000_001';
const name = cafd + '.ncd';
function record(type, addr, data = []) {
    const width = [2, 2, 3, 4, 0, 2, 3, 4, 3, 2][type];
    const address = Buffer.alloc(width);
    address.writeUIntBE(addr, 0, width);
    const bytes = [data.length + width + 1, ...address, ...data];
    bytes.push(255 - (bytes.reduce((sum, b) => sum + b, 0) % 256));
    return 'S' + type + Buffer.from(bytes).toString('hex').toUpperCase();
}
const decode = (...lines) => N.decode(Buffer.from(lines.join('\n')));
function mapping(fields) { return Fields.parseMap(Buffer.from(JSON.stringify({ schema: 1, cafd, fields }))); }
function tempLibrary(t) {
    const dir = path.resolve(__dirname, '../../out');
    fs.mkdirSync(dir, { recursive: true });
    const data = fs.mkdtempSync(path.join(dir, 'coding-inspector-files-'));
    t.after(() => fs.rmSync(data, { recursive: true, force: true }));
    return new Library(data);
}

test('filename identity retains exact CAFD revisions and rejects partial or ambiguous names', () => {
    for (const file of [name, 'before-' + name.toLowerCase(), 'cafd_fffffffe.caf.000_000.001.ncd'])
        assert.equal(N.identity(file), cafd);
    for (const file of ['Before.ncd', 'prefix' + name, cafd + '2.ncd', cafd + '-' + name, cafd.slice(0, -1)])
        assert.equal(N.identity(file), null);
    assert.ok(N.comparisonIssue({ format: 'srecord', cafd }, { format: 'srecord', cafd: cafd.slice(0, -1) + '2' }));
    assert.ok(N.comparisonIssue({ format: 'srecord', cafd }, { format: 'opaque', cafd }));
});

test('S1, S2 and S3 preserve unsigned addresses, compact adjacent records and leave holes', () => {
    const raw = ['\uFEFF  ' + record(0, 0), record(3, 0xffffffff, [255]), record(2, 0x10000, [17]),
        record(1, 4, [4, 5]), record(1, 0, [0, 1]), record(1, 2, [2]), record(6, 5), record(7, 0)].join('\r');
    const image = N.decode(Buffer.from(raw + '\r\n'));
    assert.equal(image.records, 5);
    assert.equal(image.size, 7);
    assert.deepEqual(image.spans.map(s => s.start), [0, 4, 0x10000, 0xffffffff]);
    assert.deepEqual(N.read(image, 0, 7), [0, 1, 2, null, 4, 5, null]);
    assert.deepEqual([...N.rowAddresses(image)], [0, 0x10000, 0xfffffff0]);
    assert.deepEqual(N.read(image, 0xfffffffe, 2), [null, 255]);
});

test('malformed addressed data is refused before archival', () => {
    const data = record(1, 1, [92]);
    const cases = [
        [[data.slice(0,-2) + '00'], /checksum/], [[data.replace('S104','S105')], /byte count/],
        [[data.replace('5C', 'QZ')], /hex digit/], [[data, data], /Overlapping/],
        [[record(1, 65535, [1, 2])], /address limit/], [[data, record(5, 2)], /count mismatch/],
        [[data, record(5, 1), data], /after record count/], [[data, record(9, 0), data], /after termination/],
        [[record(0, 0), record(9, 0)], /no addressed data/], [['S4FA'], /invalid record/]
    ];
    for (const [lines, error] of cases) assert.throws(() => decode(...lines), error);
    assert.throws(() => N.decode(Buffer.alloc(0)), /1 byte/);
    assert.throws(() => N.decode(Buffer.alloc(N.MAX_FILE + 1)), /2 MiB/);
});

test('record boundaries, order and control records do not create data changes', async () => {
    const a = decode(record(0, 0, [65]), record(1, 2, [2]), record(1, 0, [0, 1]), record(5, 2), record(9, 0));
    const b = decode(record(2, 0, [0, 1, 2]));
    assert.deepEqual(await N.compare(a, b, active), { rows: [], added: 0, removed: 0, changed: 0 });
});

test('sparse comparison agrees with an independent byte dictionary for 48 fragmented layouts', async () => {
    let seed = 7131;
    function random() { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed >>> 16; }
    for (let trial = 0; trial < 48; trial++) {
        const a = new Map(), b = new Map();
        for (let i = 0; i < 80; i++) {
            const at = (trial % 2 && i >= 40 ? 0xff000000 : 0) + i;
            if (random() % 3) a.set(at, random() % 256);
            if (random() % 3) b.set(at, a.has(at) && random() % 2 ? a.get(at) : random() % 256);
        }
        const image = m => decode(...Array.from(m, ([at, v]) => record(3, at, [v])).reverse());
        const expected = { rows: [], changed: 0, added: 0, removed: 0 }, rows = new Set();
        for (const at of new Set([...a.keys(), ...b.keys()])) {
            if (a.get(at) === b.get(at)) continue;
            expected[!a.has(at) ? 'added' : !b.has(at) ? 'removed' : 'changed']++;
            rows.add(at - at % 16);
        }
        expected.rows = [...rows].sort((x, y) => x - y);
        assert.deepEqual(await N.compare(image(a), image(b), active), expected, 'layout ' + trial);
    }
});

test('opaque files use file offsets and comparisons yield to cancellation', async () => {
    const a = N.decode(Buffer.from([0xff, 1, 0])), b = N.decode(Buffer.from([0xff, 2, 0, 5]));
    assert.equal(a.format, 'opaque');
    assert.deepEqual(await N.compare(a, b, active), { rows: [0], changed: 1, added: 1, removed: 0 });
    const full = N.decode(Buffer.alloc(N.MAX_FILE));
    let stillCurrent = true;
    setImmediate(() => { stillCurrent = false; });
    assert.equal(await N.compare(full, full, () => stillCurrent), null);
});

test('field masks handle adjacent bits, both byte orders, unsigned 32-bit values and sparse gaps', () => {
    const map = mapping([
        { name: 'upper', address: 0, width: 4, mask: '0xF0000000' },
        { name: 'little', address: 0, width: 4, order: 'little' },
        { name: 'word', address: 0, width: 4 },
        { name: 'missing', address: 7 }, { name: 'partial', address: 3, width: 2 },
        { name: 'enum', address: 0, mask: '0x0C', values: { 2: 'Two' } }
    ]);
    const a = decode(record(1, 0, [0xfa, 0x34, 0x56, 0x99]));
    const b = decode(record(1, 0, [0xf6, 0x34, 0x56, 0x99]));
    a.cafd = b.cafd = cafd;
    assert.deepEqual(map.fields.map(f => Fields.value(a, f).number), [15, 0x995634fa, 0xfa345699, null, null, 2]);
    assert.deepEqual(map.fields.slice(3).map(f => Fields.value(a, f).text), ['Absent', 'Incomplete', 'Two (0x02)']);
    assert.equal(Fields.value(b, map.fields[5]).text, '0x01');
    assert.deepEqual(Fields.changes(map, a, b).map(c => c.field.name), ['little', 'word', 'enum']);
    assert.deepEqual(Fields.changes(map, a, { ...b, cafd: null }), []);
    for (const bad of [{ width: 0 }, { mask: 0 }, { mask: 5 }, { width: 2, address: '0xFFFFFFFF' },
        { order: 'mixed' }, { values: { 256: 'Too big' } }])
        assert.throws(() => mapping([{ name: 'bad', address: 0, ...bad }]));
    assert.throws(() => mapping([{ name: 'same', address: 0 }, { name: 'same', address: 4 }]), /Duplicate/);
});

test('comparison exports include named changes, unmapped bytes, sparse additions and removals', async () => {
    const { before, after, map } = Fixture.snapshots();
    const diff = await N.compare(before, after, active), named = Fields.changes(map, before, after);
    const report = JSON.parse([...comparisonReport({ before, after, map, diff, named })].join(''));
    assert.equal(report.example, false);
    assert.deepEqual(report.dataBytes, { changed: 3, added: 1, removed: 1 });
    assert.deepEqual(report.fields.map(f => f.name), ['Palette', 'Welcome volume']);
    assert.equal(report.fieldMap.sha256, digest(Fixture.mapText));
    assert.deepEqual(report.rows.map(r => r.address), ['0x012000', '0x013000']);
    assert.deepEqual(report.rows[1].before.slice(0, 3), [0x77, 0x10, null]);
    assert.deepEqual(report.rows[1].after.slice(0, 3), [null, 0x10, 0x55]);
    assert.equal(report.rows[0].after[2], 0x26);
    Object.assign(before, { format: 'opaque', spans: [{ start: 0, bytes: Buffer.alloc(32768) }] });
    Object.assign(after, { format: 'opaque', spans: [{ start: 0, bytes: Buffer.alloc(32768, 1) }] });
    const large = [...comparisonReport({ before, after, map: null, diff: await N.compare(before, after, active), named: [] })];
    assert.ok(large.length > 3);
    const materialized = JSON.parse(large.join(''));
    assert.equal(materialized.coordinateSystem, 'file offset');
    assert.equal(materialized.rows.length, 2048);
    assert.equal(materialized.rows.at(-1).address, '0x007FF0');
});

test('archives deduplicate reimports, preserve distinct sources and detect damaged originals', async t => {
    const lib = tempLibrary(t), raw = Buffer.from(record(1, 16, [1, 2]) + '\r\n');
    for (const sub of ['Before', 'After']) {
        fs.mkdirSync(path.join(lib.inbox, sub));
        fs.writeFileSync(path.join(lib.inbox, sub, name), raw);
    }
    fs.symlinkSync(path.join(lib.inbox, 'Before', name), path.join(lib.inbox, 'linked.ncd'));
    const entries = lib.inputs().files;
    assert.deepEqual(entries.map(f => f.folder), ['After', 'Before']);
    const a = lib.import(entries[0]).info, b = lib.import(entries[1]).info;
    assert.equal(a.sha256, digest(raw));
    assert.equal(a.id, digest(JSON.stringify(['App inbox / After', name, a.sha256])));
    assert.notEqual(a.id, b.id);
    assert.equal(lib.import(entries[0]).duplicate, true);
    assert.equal(lib.list().files.length, 2);
    assert.deepEqual(lib.original(a.id), raw);
    assert.equal(lib.open(b.id).cafd, cafd);
    const saved = await lib.export(cafd, [lib.original(a.id)], '.ncd', active);
    assert.deepEqual(fs.readFileSync(saved), raw);
    fs.writeFileSync(path.join(lib.library, a.id, 'original.ncd'), 'damaged');
    assert.throws(() => lib.open(a.id), /SHA-256/);
    lib.remove(a.id);
    assert.deepEqual(fs.readFileSync(path.join(lib.inbox, 'After', name)), raw);
    assert.deepEqual(lib.list().files.map(f => f.id), [b.id]);
    const before = fs.readdirSync(lib.reports);
    let checks = 0;
    await assert.rejects(lib.export('partial', ['piece', 'piece'], '.json', () => ++checks < 2), /cancelled/);
    assert.deepEqual(fs.readdirSync(lib.reports), before);
});

test('exports append each chunk at the file offset and complete short writes on the head unit', async t => {
    const lib = tempLibrary(t);
    const write = fs.writeSync;
    const chunks = ['{"setting":"', Buffer.from('80% → 60%'), '', '","rows":[', '1,', '2]}\n'];
    const hook = t.mock.method(fs, 'writeSync', (fd, bytes, offset, length, position) => {
        if (fd <= 2) return write(fd, bytes, offset, length, position);
        assert.equal(position, null);
        return write(fd, bytes, offset, Math.min(2, length), position);
    });
    let output;
    try { output = await lib.export('mixed', chunks, '.json', active); }
    finally { hook.mock.restore(); }
    assert.equal(fs.readFileSync(output, 'utf8'), chunks.join(''));
    assert.deepEqual(JSON.parse(fs.readFileSync(output, 'utf8')), { setting: '80% → 60%', rows: [1, 2] });
});

test('a stalled write leaves no partial export and can be retried', async t => {
    const lib = tempLibrary(t);
    const write = fs.writeSync;
    let count = 0;
    const hook = t.mock.method(fs, 'writeSync', (...args) =>
        args[0] > 2 && ++count === 2 ? 0 : write(...args));
    try { await assert.rejects(lib.export('stalled', ['[1', ',2]'], '.json', active), /finish writing/); }
    finally { hook.mock.restore(); }
    assert.deepEqual(fs.readdirSync(lib.reports), []);
    const output = await lib.export('retry', ['[1', ',2]'], '.json', active);
    assert.equal(fs.readFileSync(output, 'utf8'), '[1,2]');
});

test('invalid imports leave no snapshot and map replacement checks both hashes', t => {
    const lib = tempLibrary(t);
    const mapName = 'sample.coding-map.json';
    const entry = name => ({ folder: '', name });
    const write = (name, data) => fs.writeFileSync(path.join(lib.inbox, name), data);
    write(name, 'S103000001\n');
    assert.throws(() => lib.import(entry(name)), /checksum/);
    assert.deepEqual(fs.readdirSync(lib.library), []);
    write(mapName, Fixture.mapText);
    const image = { format: 'srecord', cafd };
    assert.equal(lib.import(entry(mapName)).map.cafd, cafd);
    const originalHash = lib.mapFor(image).sha256;
    assert.equal(lib.import(entry(mapName)).duplicate, true);
    write(mapName, Fixture.mapText.replace('Palette', 'Theme'));
    const offer = lib.import(entry(mapName)).replacement;
    assert.equal(offer.oldHash, originalHash);
    assert.equal(lib.mapFor(image).sha256, originalHash);
    write(mapName, Fixture.mapText.replace('Palette', 'Color'));
    const revised = lib.import(entry(mapName), offer).replacement;
    assert.notEqual(offer.newHash, revised.newHash);
    assert.equal(lib.import(entry(mapName), revised).map.fields[0].name, 'Color');
    assert.equal(lib.mapFor(image).sha256, revised.newHash);
    assert.equal(lib.mapFor({ ...image, format: 'opaque' }), null);
    assert.equal(lib.mapFor({ ...image, cafd: cafd.slice(0, -1) + '2' }), null);
});

test('drafts preserve neighboring bits, support unsigned 32-bit little-endian choices and retain original bytes', () => {
    const image = decode(record(1, 0, [0xaa, 0x21, 0x43, 0x65, 0xc7]));
    Object.assign(image, { cafd, info: { name, sha256: 'synthetic' } });
    const map = mapping([
        { name: 'Low pair', address: 0, mask: 3, values: { 0: 'Zero' } },
        { name: 'High pair', address: 0, mask: '0xC0', values: { 3: 'Three' } },
        { name: 'Alias', address: 0, mask: 1, values: { 1: 'On' } },
        { name: 'Word', address: 1, width: 4, order: 'little', values: { '0xFEDCBA98': 'Option' } },
        { name: 'Bare number', address: 0 }, { name: 'Missing data', address: 4, width: 2, values: { 0: 'Zero' } }
    ]);
    const original = N.read(image, 0, 5);
    const draft = new Draft(image, map, new Map());
    const [low, high, alias, word] = draft.choices;
    assert.equal(draft.choices.length, 4);
    draft.select(low, 0);
    draft.select(high, 3);
    assert.throws(() => draft.select(alias, 1), /Overlaps.*Low pair/);
    assert.throws(() => draft.select(word, 7), /declared/);
    draft.select(word, 0xfedcba98);
    const report = draft.report();
    assert.equal(report.example, false);
    assert.equal(report.kind, 'ncd-settings-draft');
    assert.equal(report.changes[2].proposed.number, 0xfedcba98);
    assert.deepEqual(report.changedBytes.map(b => b.proposed), [0xe8, 0x98, 0xba, 0xdc, 0xfe]);
    assert.equal(report.changedBytes[0].mask, 0xc3);
    assert.deepEqual(N.read(image, 0, 5), original);
    draft.select(low, low.before.number);
    draft.select(alias, 1);
    assert.equal(draft.report().changedBytes[0].proposed, 0xeb);
    assert.throws(() => new Draft({ ...image, cafd: null }, map, new Map()), /exact CAFD/);
    assert.throws(() => new Draft({ ...image, format: 'opaque' }, map, new Map()), /addressed data/);
});

test('imports stay inside the local inbox and exports go to the app reports directory', async t => {
    const lib = tempLibrary(t);
    fs.writeFileSync(path.join(lib.reports, name), Fixture.before);
    fs.symlinkSync(lib.reports, path.join(lib.inbox, 'linked'));
    fs.symlinkSync(path.join(lib.reports, name), path.join(lib.inbox, name));
    fs.mkdirSync(path.join(lib.inbox, 'Before'));
    fs.writeFileSync(path.join(lib.inbox, 'Before', name), Fixture.before);
    assert.deepEqual(lib.inputs().files, [{ folder: 'Before', name }]);
    for (const folder of ['../reports', '..', 'linked'])
        assert.throws(() => lib.import({ folder, name }));
    assert.throws(() => lib.import({ name }));
    assert.throws(() => lib.import({ name: '../reports/' + name }));
    await assert.rejects(lib.export('../bad', ['x'], '.json', active), /name/);
    await assert.rejects(lib.export('bad', ['x'], '/../bad', active), /name/);
    const saved = await lib.export('original', [Fixture.before], '.ncd', active);
    assert.equal(path.dirname(saved), lib.reports);
    assert.equal(fs.readFileSync(saved, 'utf8'), Fixture.before);
    assert.deepEqual(lib.inputs().files, [{ folder: 'Before', name }]);
});

test('saved draft selections survive restart and are isolated by both archive and exact map content', t => {
    const lib = tempLibrary(t), map = digest(Fixture.mapText), updatedMap = digest(Fixture.mapText + ' ');
    fs.writeFileSync(path.join(lib.inbox, name), Fixture.before);
    const first = lib.import({ name }).info.id;
    fs.writeFileSync(path.join(lib.inbox, name), Fixture.after);
    const second = lib.import({ name }).info.id;
    lib.saveDraft(first, map, new Map([[0, 1], [1, 0]]));
    const reopened = new Library(path.dirname(lib.inbox));
    assert.deepEqual(reopened.loadDraft(first, map), [[0, 1], [1, 0]]);
    assert.deepEqual(reopened.loadDraft(first, updatedMap), []);
    assert.deepEqual(reopened.loadDraft(second, map), []);
    reopened.saveDraft(first, updatedMap, new Map([[0, 0]]));
    reopened.saveDraft(first, map, new Map());
    assert.deepEqual(lib.loadDraft(first, map), []);
    assert.deepEqual(lib.loadDraft(first, updatedMap), [[0, 0]]);
    assert.equal(lib.original(first).toString(), Fixture.before);
    lib.remove(first);
    assert.deepEqual(lib.list().files.map(f => f.id), [second]);
});

test('CAFD lookup verifies multiple candidates independently and a changed identity aborts capture', async () => {
    const { profilesFor } = require(path.join(root, 'coding-profiles'));
    const { readableProfiles, readNcd } = require(path.join(root, 'coding-read'));
    const unit = { addr: 0x40, sgbd: '0F2680' }, candidates = profilesFor(unit);
    assert(candidates.length > 2);
    const identities = candidates.map(p => {
        const [, number, ...version] = p.cafd.split('_');
        return [5, ...Buffer.from(number, 'hex'), ...version.map(Number)];
    });
    const dids = [], link = { silent: () => false, read: async (addr, did) => {
        assert.equal(addr, unit.addr);
        dids.push(did);
        const idx = candidates.findIndex(p => p.identityDid === did);
        if (idx === 1) return [0x7F, 0x22, 0x31];
        if (idx === 2) return [0x62, did >> 8, did & 255, 5, 0, 0, 0, 1, 1, 2, 3];
        return [0x62, did >> 8, did & 255, ...identities[idx]];
    } };
    assert.deepEqual(await readableProfiles(link, { addr: unit.addr, sgbd: 'FFFFFF' }, () => true),
        { matches: [], errors: [] });
    assert.equal(dids.length, 0);
    const result = await readableProfiles(link, unit, () => true);
    assert.deepEqual(result.matches, candidates.filter((_, i) => i !== 1 && i !== 2));
    assert.deepEqual(result.errors, []);
    assert.deepEqual(dids, candidates.map(p => p.identityDid));
    const p = candidates[0], sizes = new Map(p.blocks), identity = identities[0];
    let seen = 0;
    link.read = async (_, did) => {
        const bytes = did === p.identityDid ? identity.slice() : Buffer.alloc(sizes.get(did));
        if (did === p.identityDid && ++seen === 3) bytes[7] ^= 1;
        return [0x62, did >> 8, did & 255, ...bytes];
    };
    await assert.rejects(readNcd(link, unit, p, () => true), /revision changed/);
});

test('optional NCD blocks may be absent only on an explicit out-of-range reply', async () => {
    const { profilesFor } = require(path.join(root, 'coding-profiles'));
    const { readNcd } = require(path.join(root, 'coding-read'));
    const unit = { addr: 0x63, sgbd: '0F25B0' }, p = profilesFor(unit)[0], sizes = new Map(p.blocks);
    const optional = p.blocks.find(group => group[2])[0];
    let omitted = [0x7F, 0x22, 0x31];
    const link = { read: async (_, did) => {
        if (did === optional) return omitted;
        const data = did === p.identityDid ? Buffer.from('0500003e52080a40', 'hex') : Buffer.alloc(sizes.get(did));
        return [0x62, did >> 8, did & 255, ...data];
    } };
    const image = N.decode(await readNcd(link, unit, p, () => true));
    assert.equal(image.headerCafd, p.cafd);
    assert.deepEqual(N.read(image, optional * 256, 1), [null]);
    omitted = null;
    await assert.rejects(readNcd(link, unit, p, () => true), /timed out/);
    omitted = [0x7F, 0x22, 0x33];
    await assert.rejects(readNcd(link, unit, p, () => true), /refused/);
    omitted = [0x62, 0x30, 0xFF, 0];
    await assert.rejects(readNcd(link, unit, p, () => true), /unexpected response/);
});

test('a shared revision alone cannot identify the engine, lamp or radar being compared', () => {
    const { unitScope } = require(path.join(root, 'report'));
    const flm = 'CAFD_000043AF_015_192_000', dme = 'CAFD_00002742_000_185_095';
    const image = (cafd, addr) => ({ cafd, info: addr === undefined ? {} : { capture: { addr } } });
    assert.match(unitScope(image(flm), image(flm)).note, /do not confirm/);
    assert.deepEqual(unitScope(image(flm), image(flm)).addresses, [0x43, 0x44]);
    const srr = image('CAFD_00004146_003_033_001');
    assert.deepEqual(unitScope(srr, srr).addresses, [8, 32, 40, 42]);
    assert.match(unitScope(image(dme, 18), image(dme, 19)).note, /Different units.*0x12.*0x13/);
    assert.match(unitScope(image(dme, 18), image(dme, 18)).note, /Both.*0x12/);
    assert.match(unitScope(image(dme, 18), image(dme, 66)).note, /do not confirm/);
    assert.equal(unitScope(image(dme), image(flm)), undefined);
    assert.equal(unitScope(image(cafd), image(cafd)), undefined);
});
