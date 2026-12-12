'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = process.env.CODING_INSPECTOR_JS || __dirname;
const { buildReport, isReport, parseReply, lookup } = require(path.join(root, 'fault-report'));
const packRoot = process.env.CODING_INSPECTOR_JS || path.resolve(__dirname, '../../dist/coding_inspector/source/javascript');
const saved = report => JSON.parse(JSON.stringify({ schema: 1, kind: 'fault-scan', source: 'Vehicle',
    at: '2026-12-12T10:10:00.000Z', ...report }));
const engine = { addr: 0x12, name: 'Engine', sgbd: '0F26B8' };
const dtcs = Buffer.from('5902FF00AB0118CDBA3BAF', 'hex');
const clear = [0x59, 2, 0x7F];

test('primary memory keeps three-byte codes, leading zeros, status details and the availability mask', () => {
    const read = parseReply(dtcs);
    assert.ok(read.ok);
    assert.equal(read.availableMask, 255);
    assert.deepEqual(read.dtcs.map(d => [d.code, d.status, d.label]), [['00AB01', 0x18, 'Stored'], ['CDBA3B', 0xAF, 'Active']]);
    assert.equal(read.dtcs[1].details.length, 6);
    assert.match(read.dtcs[1].details[5], /Warning/);
    assert.ok(parseReply(new Uint8Array(clear), 0x0C).ok);
    assert.equal(parseReply([0x59, 2, 0x7F, 1, 2, 3, 4], 0x0C).dtcs[0].label, 'Pending');
    assert.equal(parseReply([127, 25, 0x78]).nrc, 0x78);
    assert.match(parseReply([127, 25, 0x21]).error, /busy/);
    assert.match(parseReply([127, 25, 0xEE]).error, /0xEE/);
});

test('unsupported bits are preserved in the raw record without reporting an active fault', () => {
    const report = buildReport([engine], new Map([[engine.addr, [0x59, 2, 0x0C, 0xC1, 2, 3, 9]]]), { db: null });
    const code = report.units[0].dtcs[0];
    assert.equal(code.status, 9);
    assert.equal(code.label, 'Stored');
    assert.deepEqual(code.details, ['Confirmed']);
    assert.equal(report.activeCount, 0);
    assert.ok(isReport(saved(report)));
});

test('silence, unrelated frames, invalid bytes and partial records cannot report a clean unit', () => {
    for (const sample of [null, undefined, [], 4, '5902ff', [0x59, 2], [0x59, 2, 0], [0x59, 0x17, 1, 255],
        [0x7F, 0x22, 0x31], [0x7F, 25], [0x7F, 25, 0x12, 0], [0x59, 2, -1], [0x59, 2, 1.2],
        [0x59, 2, 256], [0x59, 2, 255, 0, 0, 1, 0], [0x59, 2, 255, 0, 1, 2, 4, 0, 1, 2, 8],
        ...[1, 2, 3].map(n => dtcs.subarray(0, dtcs.length - n))]) {
        const parsed = parseReply(sample);
        assert.equal(parsed.ok, false);
        assert.ok(parsed.error);
        assert.deepEqual(parsed.dtcs, []);
    }
    assert.equal(parseReply([0x59, 2, 1], 0x0C).ok, false);
    assert.throws(() => parseReply(clear, 0));
});

test('functional results retain silent inventory entries, refusals and additional responders', () => {
    const units = [engine, { addr: 0x40, name: 'Body' }, { addr: 0x44 }, { addr: 0x63 }];
    const replies = new Map([[0x12, dtcs], [0x40, [0x7F, 0x19, 0x22]], [0x63, [0x59, 2]], [0x13, clear]]);
    const result = buildReport(units, replies, { db: null });
    assert.deepEqual([result.expected, result.checked, result.answered, result.unavailable], [5, 2, 4, 3]);
    assert.deepEqual([result.complete, result.activeCount, result.faultCount], [false, 1, 2]);
    assert.equal(result.units.find(u => u.addr === 0x44).error, 'No response');
    assert.equal(result.units.find(u => u.addr === 0x40).nrc, 0x22);
    assert.equal(result.units.find(u => u.addr === 0x13).discovered, false);
    assert.ok(isReport(saved(result)));
    assert.equal(units.length, 4);
    assert.equal(dtcs.toString('hex'), '5902ff00ab0118cdba3baf');
    assert.throws(() => buildReport([engine, engine], replies));
    assert.throws(() => buildReport([], new Map([[256, clear]])));
});

test('a zero count is complete only with an inventory and valid readings', () => {
    const replies = new Map([[engine.addr, clear]]);
    for (const [list, data, complete] of [[[], new Map(), false], [[], replies, false],
        [[engine], new Map(), false], [[engine], replies, true]]) {
        const result = buildReport(list, data, { db: null });
        assert.equal(result.complete, complete);
        assert.equal(result.faultCount, 0);
        assert.ok(isReport(saved(result)));
    }
});

test('lookup checks the exact index, rejects unsafe table names and labels code-only guesses', () => {
    const tables = { 'sgbd_index.json': { '12 0F26B8': 'DME', '12 ABABAB': '../wrong' },
        'tables/variant/dme.json': { '000123': 'Engine\nvariant' },
        'tables/addr/12.json': { '000123': 'Address text' },
        'code_texts.json': { '000123': 'Generic description' },
        'tables/ambiguous.json': { '000124': 3 } };
    const queried = [];
    const db = { get: (table, code) => {
        queried.push(table);
        return (tables[table] || {})[code];
    } };
    assert.equal(lookup(18, '000123', engine.sgbd, db).text, 'Engine variant');
    assert.equal(lookup(18, '000123', 'ABABAB', db).text, 'Address text');
    assert.equal(lookup(0x13, '000123', engine.sgbd, db).source, 'Code only');
    assert.match(lookup(0x13, '000124', '', db).text, /3 possible/);
    assert.equal(lookup(0x13, 'FFFFFF', '', { get() { throw new Error('missing'); } }).source, 'No local match');
    assert.throws(() => lookup(18, '0/0001', '', db));
    assert.ok(queried.every(table => !table.includes('..')));
});

test('the bundled pack distinguishes variants, shared address texts and the upstream 440021 regression',
    { skip: !process.env.CODING_INSPECTOR_JS && !fs.existsSync(path.join(packRoot, 'dtc_db.pack')) }, () => {
        const db = require(path.join(packRoot, 'kit/pack')).open(path.join(packRoot, 'dtc_db'));
        assert.equal(db.packed, true);
        const dme = lookup(0x12, 'CDBA3B', engine.sgbd, db);
        assert.equal(dme.source, 'Control unit type');
        assert.match(dme.text, /fuel tank/i);
        assert.equal(lookup(0x12, 'CDBA3B', '', db).source, 'Multiple meanings');
        assert.equal(lookup(0x40, '804027', '', db).source, 'Control unit address');
        for (const id of ['', '0F26D0']) assert.match(lookup(0x44, '440021', id, db).text, /^Possible meaning only/);
        if (process.env.CODING_INSPECTOR_JS) assert.deepEqual(lookup(0x12, 'CDBA3B', engine.sgbd), dme);
    });

test('saved history must have the original source, valid outcome, status flags and consistent counters', () => {
    const base = buildReport([engine], new Map([[engine.addr, dtcs]]), { db: null });
    assert.ok(isReport(saved(base)));
    for (const change of [
        r => { r.source = 'Demo'; }, r => { r.at = 'yesterday'; }, r => { r.checked = 0; },
        r => { r.units.push(r.units[0]); }, r => { r.units[0].dtcs[0].details = []; },
        r => { r.units[0].nrc = 0x31; }, r => { r.units[0].dtcs[0].code = '1'; },
        r => { r.units[0].dtcs[1].label = 'History'; }, r => { r.units[0].dtcs[0].text = 'bad\ntext'; },
        r => { r.units[0].dtcs[1].source = 'Control unit type'; }, r => { r.units[0].availableMask = 0; }
    ]) {
        const report = saved(base);
        change(report);
        assert.equal(isReport(report), false);
    }
});
