'use strict';
const N = require('./ncd');
const Fields = require('./fields');
const Fdl = require('./fdl');
const { alternatives, choiceIssue } = require('./planner');
const { valueSource, valueHint } = require('./option-evidence');
const { compareSettings } = require('./options');
const { compareColors } = require('./ambient');
const { compareRow } = require('./lighting');
const { row, menu } = require('./menu');
const { comparisonReport, unitScope } = require('./report');

const coordinate = (image) => image.format === 'srecord' ? 'Record address' : 'File offset';
const encoding = (image) => image.format === 'srecord' ? 'Motorola S-record' : 'Opaque file';
const caption = (info) => info.origin + ' · ' + info.sha256.slice(0, 8);
const count = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's');

class Inspection {
    constructor(nav, output, planner) { this.nav = nav; this.output = output; this.planner = planner; }

    fields(image, map) {
        this.nav.push(() => ({ title: 'Mapped fields', info: map.cafd + (map.builtin ? ' · Built-in definitions' : ' · Imported definitions'), count: map.fields.length,
            at: (i) => {
                const f = map.fields[i], val = Fields.value(image, f);
                return row(f.name, val.text, () => this.fieldDetails(f, image, map));
            } }));
    }

    fieldDetails(field, before, map, after, comparison) {
        const details = [row('Record address', N.address(field.at)), row('Width', count(field.width, 'byte')),
            row('Bit mask', '0x' + N.hex(field.mask, field.width * 2)), row('Byte order', field.order)];
        const show = (image, title, selected) => details.push(row(title, Fields.value(image, selected || field).text),
            row(title + ' bytes', N.byteText(N.read(image, field.at, field.width))));
        show(before, after ? 'Baseline' : 'Value');
        const location = Fdl.locationRow(this, before, map, field, after);
        if (after) show(after, 'Comparison', comparison);
        if (location) details.push(location);
        if (!after) for (const number of Object.keys(field.values)) {
            const issue = choiceIssue(before, field, Number(number));
            details.push(Object.assign(row(field.values[number], '0x' + N.hex(Number(number)) +
                valueHint(valueSource(field, Number(number))) + (issue ? ' · Unavailable' : '')), { help: issue }));
        }
        const owner = field.owner || {};
        const original = Fields.value(before, field).number;
        if (this.planner && !after && original !== null && map && map.fields.includes(field) &&
            alternatives(before, field, original).length)
            details.unshift(row('Plan this setting', 'File draft', () => this.planner.open(before, map, field)));
        if (field.community) details.push(row('Group layout', field.community));
        this.nav.push(() => menu(field.name, [map && map.cafd, field.group, field.community && require('./function-index').notice,
            owner.basis, owner.limit].filter(Boolean).join('\n'), details));
    }

    contents(image) {
        this.nav.push(() => ({ title: 'Data ranges', info: count(image.size, 'byte') + ' · ' + coordinate(image),
            count: image.spans.length, at: (i) => {
                const span = image.spans[i];
                const first = span.start, end = first + span.bytes.length;
                return row(N.address(first) + ' – ' + N.address(end - 1), count(span.bytes.length, 'byte'),
                    () => this.range(image, span));
            } }));
    }

    range(image, span) {
        this.nav.push(() => ({ title: 'Hexadecimal data', info: image.info.name, count: Math.ceil(span.bytes.length / N.ROW),
            at: (i) => {
                const pos = i * N.ROW, at = span.start + pos;
                const bytes = Array.from(span.bytes.slice(pos, pos + N.ROW));
                return row(N.address(at), N.byteText(bytes.slice(0, 3)), () => {
                    const lines = [];
                    for (let offset = 0; offset < bytes.length; offset += 4)
                        lines.push(row(N.address(at + offset), N.byteText(bytes.slice(offset, offset + 4))));
                    this.nav.push(() => menu(N.address(at), coordinate(image) + ' · hexadecimal bytes', lines));
                });
            } }));
    }

    compare(before, after, map, mapWarning, secondMap) {
        this.nav.work('Comparing reads…', async (active) => {
            const diff = await N.compare(before, after, active);
            const { changes, shared } = Fields.comparison(map, before, after, secondMap);
            const settings = map && map.builtin && secondMap && secondMap.builtin ? compareSettings(before, after) : null;
            return { before, after, diff, map, mapWarning, secondMap, named: changes, shared, settings,
                lighting: compareColors(before, after),
                overlap: Fdl.overlap(map, secondMap),
                locations: Fdl.changes(before, after, map, secondMap) };
        }, (run) => this.result(run));
    }

    result(run) {
        const { before, after, map, diff, named } = run;
        let status;
        if (diff.rows.length) status = diff.changed + ' changed · ' + diff.added + ' added · ' + diff.removed + ' removed bytes';
        else status = before.info.sha256 === after.info.sha256 ? 'Identical files' : 'Identical addressed data · file bytes differ';
        const qualifier = before.format === 'opaque' ? 'File offsets only · encoding unknown' :
            before.cafd && after.cafd ? before.cafd : 'Address comparison · CAFD identity unverified';
        const units = unitScope(before, after);
        this.nav.push(() => {
            const rows = [
                row('Compared reads', '', () => this.nav.push(() => menu('Compared reads',
                    [qualifier, units && units.note].filter(Boolean).join('\n'), [
                    row('Baseline', before.info.name), row('Baseline source', caption(before.info)),
                    row('Comparison', after.info.name), row('Comparison source', caption(after.info)),
                    ...(units ? [row('Known addresses', units.addresses.map(a => '0x' + N.hex(a)).join(', '))] : []),
                    row('Encoding', encoding(before))
                ]))),
                row('Changed fields', map ? String(named.length) : 'No field map', map ? () => this.named(run) : undefined),
                row('Changed byte rows', String(diff.rows.length), diff.rows.length ? () => this.byteChanges(run) : undefined),
                row('Export comparison', 'JSON', () => this.output('comparison', () => comparisonReport(run)))
            ];
            if (Fdl.count(map) && Fdl.count(run.secondMap)) rows.splice(2, 0,
                row('Changed FDL locations', String(run.locations.length),
                    run.locations.length ? () => Fdl.comparison(this, run) : undefined));
            if (run.lighting) rows.splice(1, 0, compareRow(this.nav, run.lighting));
            if (run.settings && run.settings.shared) rows.splice(1, 0,
                row('Changed settings', String(run.settings.changes.length), () => this.settings(run.settings)));
            const overlap = run.overlap;
            let scope;
            if (overlap && (overlap.beforeOnly.length || overlap.afterOnly.length)) {
                scope = 'Partial comparison · ' + count(overlap.shared, 'shared FDL location');
                rows.push(row('Unmatched coding groups', String(overlap.beforeOnly.length + overlap.afterOnly.length), () =>
                    this.nav.push(() => menu('Unmatched coding groups', 'Inspect added or missing data under Changed byte rows.',
                        overlap.beforeOnly.map(did => row(did, 'Complete only in baseline'))
                            .concat(overlap.afterOnly.map(did => row(did, 'Complete only in comparison')))))));
            }
            return menu('Comparison', [status, units && units.note, qualifier, scope, run.mapWarning].filter(Boolean).join('\n'), rows);
        });
    }

    // Numeric values are the field values before shifting them into the
    // containing byte. A color name also depends on the file's own library.
    locationRow(f) {
        const hex = n => '0x' + N.hex(n, f.width * 2);
        const module = f.module + (f.ecu == null ? '' : ' · 0x' + N.hex(f.ecu));
        if (f.width > 4 && typeof f.before === 'string' && typeof f.after === 'string') {
            const bytes = [];
            for (let i = 0; i < f.width; i++) {
                const a = f.before.substr(i * 2, 2), b = f.after.substr(i * 2, 2);
                bytes.push(row(N.address(f.address + i), a === b ? '0x' + a : '0x' + a + ' → 0x' + b));
            }
            const changed = bytes.filter(r => r.value.includes('→')).length;
            return Object.assign(row(f.function, changed + ' of ' + f.width + ' bytes differ', () =>
                this.nav.push(() => menu(f.function, [f.cafd, module + ' · Baseline → ' +
                    (f.draft ? 'proposed' : 'comparison'), f.basis, f.limit].filter(Boolean).join('\n'), bytes))),
            { help: module + ' · ' + N.address(f.address) + ' · Complete ' + f.width + '-byte table' });
        }
        return Object.assign(row(f.function, hex(f.before) + ' → ' + hex(f.after), () => this.nav.push(() =>
            menu(f.function, [f.cafd + valueHint(f.source), f.basis, f.limit].filter(Boolean).join('\n'), [
                row('Control unit', module), row('Address', N.address(f.address)), row('Mask', hex(f.mask)),
                row('Width', count(f.width, 'byte') + (f.width === 1 ? '' : ' · ' + f.order + ' endian')),
                row('Baseline', hex(f.before)), row(f.draft ? 'Proposed' : 'Comparison', hex(f.after))
            ]))), { help: module + ' · ' + N.address(f.address) + ' / ' + hex(f.mask) });
    }

    settings(settings, title, context) {
        const scope = settings.shared ? (settings.changes.length ? 'Baseline → comparison' : 'No change in shared settings') +
            ' · ' + count(settings.shared, 'interpreted setting') : 'No interpretable settings in common.';
        const info = scope + '\n' + (context || 'Only settings with complete data in both files are compared.');
        const rows = settings.changes.map(change => {
            const open = () => this.nav.push(() =>
                menu(change.title, [change.effect, change.condition].filter(Boolean).join('\n'), [
                    Object.assign(row('Baseline', change.before), { swatch: change.beforeColor }),
                    Object.assign(row('Comparison', change.after), { swatch: change.afterColor }),
                    ...change.locations.map(f => this.locationRow(f))
                ]));
            const bands = change.beforeColor && change.afterColor ? [change.beforeColor, change.afterColor] : undefined;
            return Object.assign(row(change.title, change.before + ' → ' + change.after, open),
                { id: change.id, help: change.effect, bands });
        });
        if (settings.omitted && settings.omitted.length) rows.push(row('Settings left out', String(settings.omitted.length),
            () => this.nav.push(() => menu('Settings left out', 'These settings do not count as matches or changes.',
                settings.omitted.map(f => row(f.title, f.reason))))));
        this.nav.push(() => menu(title || 'Changed settings', info, rows));
    }

    named(run) {
        this.nav.push(() => ({ title: 'Changed fields', info: run.shared ?
            (run.named.length ? 'Baseline → comparison' : 'No differences in shared mapped fields') +
            ' · ' + count(run.shared, 'shared definition') : 'No complete mapped fields in common.',
        count: run.named.length, at: (i) => {
            const change = run.named[i];
            return row(change.field.name, change.before.text + ' → ' + change.after.text,
                () => this.fieldDetails(change.field, run.before, run.map, run.after, change.comparison));
        } }));
    }

    byteChanges(run) {
        this.nav.push(() => ({ title: 'Changed byte rows', info: coordinate(run.before) + ' · 16 bytes per row',
            count: run.diff.rows.length, at: (index) => {
                const at = run.diff.rows[index], before = N.read(run.before, at, N.ROW), after = N.read(run.after, at, N.ROW);
                const changed = [];
                for (let i = 0; i < N.ROW; i++) {
                    const a = before[i], b = after[i];
                    if (a === b) continue;
                    const values = N.byteText([a]) + ' → ' + N.byteText([b]);
                    const detail = a === null ? 'Added' : b === null ? 'Removed' : 'XOR ' + N.hex(a ^ b);
                    changed.push(row(N.address(at + i) + '   ' + values, detail));
                }
                return row(N.address(at), count(changed.length, 'byte'), () =>
                    this.nav.push(() => menu('Byte changes', coordinate(run.before) + ' · baseline → comparison', changed)));
            } }));
    }
}

module.exports = { Inspection, caption, encoding, count };
