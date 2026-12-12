'use strict';

const { row, menu } = require('./menu');
const { count } = require('./inspection');
const { builtInMap } = require('./definitions');
const { moduleFor } = require('./coding-profiles');
const { unitScope } = require('./report');
const Fdl = require('./fdl');
const N = require('./ncd');

const unit = (cafd, addr) => (moduleFor(cafd) || 'Coding file') + ' · ' + cafd.slice(9, 13) +
    (addr == null ? '' : ' · 0x' + N.hex(addr));

// A filename alone cannot distinguish two lamps, engine controllers or
// corner radars. Pair captures by confirmed address, independently of
// list order. An unaddressed file can only join an unambiguous 1:1 pair.
function pairReads(a, b) {
    const pairs = [], skipped = [];
    const same = (reads, cafd) => reads.filter(r => r.image.cafd === cafd);
    const omit = (r, side, reason) => skipped.push({ side, cafd: r.image.cafd, ecu: r.addr, reason });
    for (const cafd of new Set(a.concat(b).map(r => r.image.cafd))) {
        const left = same(a, cafd), right = same(b, cafd);
        const single = left.length === 1 && right.length === 1;
        const matched = new Set();
        const matches = (r, s) => r.addr == null || s.addr == null ? single : r.addr === s.addr;
        const reason = (r, others) => !others.length ? 'No matching revision' :
            (r.addr == null || others.some(s => s.addr == null)) ? 'Unit position unclear' : 'No matching address';
        for (const r of left) {
            const hits = right.filter(s => matches(r, s));
            if (hits.length === 1 && left.filter(l => matches(l, hits[0])).length === 1) {
                matched.add(hits[0]);
                pairs.push([r, hits[0]]);
            } else omit(r, 'Baseline', reason(r, right));
        }
        for (const r of right) if (!matched.has(r)) omit(r, 'Comparison', reason(r, left));
    }
    return { pairs, skipped };
}

async function collect(a, b, active) {
    const { pairs, skipped } = pairReads(a, b);
    const runs = [];
    let shared = 0, changed = 0;
    for (const [left, right] of pairs) {
        if (!active()) return;
        const before = left.image, after = right.image, cafd = before.cafd;
        const map = builtInMap(before), other = builtInMap(after);
        const overlap = Fdl.overlap(map, other);
        if (!overlap || !overlap.shared) {
            const reason = map && map.namesWarning || other && other.namesWarning || 'No shared FDL layout';
            skipped.push({ side: 'Baseline', cafd, ecu: left.addr, reason },
                { side: 'Comparison', cafd, ecu: right.addr, reason });
        } else {
            const locations = Fdl.changes(before, after, map, other);
            const meta = { cafd, module: moduleFor(cafd), baseline: before.info.sha256, comparison: after.info.sha256,
                baselineAddress: left.addr, comparisonAddress: right.addr, unitScope: unitScope(before, after),
                overlap, changed: locations.length };
            const name = unit(cafd, left.addr === right.addr ? left.addr : null);
            // Retain only the changed positions. Re-open the full maps if
            // the user asks to inspect this pair down to individual bytes.
            runs.push({ name, meta, before, after, locations });
            shared += overlap.shared;
            changed += locations.length;
        }
        await new Promise(resolve => setImmediate(resolve));
    }
    runs.sort((x, y) => y.locations.length - x.locations.length || x.name.localeCompare(y.name));
    return { runs, shared, changed, skipped };
}

// Never serialize a read object, the garage keys, a pending draft, or the
// contents of an unchanged field. Yield in chunks for cancellation.
function *report(result, sources) {
    const { runs, shared, changed, skipped } = result;
    const head = { schema: 1, kind: 'saved-fdl-comparison', created: new Date().toISOString(),
        baseline: sources.baseline, comparison: sources.comparison, shared, changed, skipped,
        encoding: 'Single-byte codes shifted to bit zero. Multi-byte values in file order.' };
    yield JSON.stringify(head, null, 2).slice(0, -2) + ',\n  "pairs": [';
    for (const [i, run] of runs.entries()) {
        yield (i ? ',\n' : '\n') + JSON.stringify(run.meta).slice(0, -1) + ',"locations":[';
        let text = '';
        for (const [j, location] of run.locations.entries()) {
            text += (j ? ',\n' : '') + JSON.stringify(Fdl.comparisonEntry(location));
            if (text.length >= 65536) { yield text; text = ''; }
        }
        yield text + ']}';
    }
    yield '\n]}\n';
}

function openPair(nav, inspect, run) {
    const { before, after, meta, locations } = run;
    const { overlap, unitScope: scope } = meta;
    const info = [meta.cafd, count(overlap.shared, 'shared FDL location'), scope && scope.note].filter(Boolean);
    const rows = [row('Changed FDL locations', String(locations.length),
        locations.length ? () => Fdl.comparison(inspect, run) : undefined),
    row('Compare complete files', 'Include raw bytes',
        () => inspect.compare(before, after, builtInMap(before), '', builtInMap(after)))];
    if (overlap.beforeOnly.length) rows.push(row('Groups only in baseline', overlap.beforeOnly.join(', ')));
    if (overlap.afterOnly.length) rows.push(row('Groups only in comparison', overlap.afterOnly.join(', ')));
    nav.push(() => menu(run.name, info.join('\n'), rows));
}

function open(nav, output, inspect, sources, a, b) {
    nav.work('Comparing FDL fields…', active => collect(a, b, active), result => {
        const { runs, shared, changed, skipped } = result;
        const omitted = skipped.slice();
        for (const [side, source] of [['Baseline', sources.baseline], ['Comparison', sources.comparison]])
            for (const f of source.missing) omitted.push({ side, cafd: f.cafd, ecu: f.addr, reason: 'Read unavailable' });
        const rows = runs.map(run => {
            const { overlap, unitScope: scope } = run.meta;
            const partial = overlap.beforeOnly.length || overlap.afterOnly.length;
            const unconfirmed = scope && (scope.baseline == null || scope.comparison == null);
            const badge = [partial && 'Partial', unconfirmed && 'File pair'].filter(Boolean).join(' · ');
            return Object.assign(row(run.name, (badge ? badge + ' · ' : '') + count(run.locations.length, 'change'),
                () => openPair(nav, inspect, run)), { help: scope && scope.note || run.meta.cafd });
        });
        if (omitted.length) rows.push(row('Files left out', String(omitted.length),
            () => nav.push(() => menu('Files left out', 'These files do not count as matches or differences.',
                omitted.map(f => Object.assign(row(f.side + ' · ' + unit(f.cafd, f.ecu), f.reason), { help: f.cafd }))))));
        rows.push(Object.assign(row('Export FDL comparison', 'JSON', () => output('saved-fdl-comparison',
            () => report(result, sources))), { help: 'Includes changed field values and reference links.' }));
        const info = [sources.baseline.title + ' → ' + sources.comparison.title,
            count(changed, 'change') + ' across ' + count(shared, 'shared field') + ' · ' + count(runs.length, 'file pair'),
            'Built-in layouts only. A file pair can leave the physical controller unconfirmed.'].join('\n');
        nav.push(() => menu('FDL comparison', info, rows));
    });
}

module.exports = { collect, report, open };
