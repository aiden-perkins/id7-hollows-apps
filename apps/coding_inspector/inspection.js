'use strict';
const N = require('./ncd');
const Fields = require('./fields');
const { row, menu } = require('./menu');
const { comparisonReport } = require('./report');

const coordinate = (image) => image.format === 'srecord' ? 'Record address' : 'File offset';
const encoding = (image) => image.format === 'srecord' ? 'Motorola S-record' : 'Opaque file';
const caption = (info) => info.origin + ' · ' + info.sha256.slice(0, 8);
const count = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's');

class Inspection {
    constructor(nav, output) { this.nav = nav; this.output = output; }

    fields(image, map) {
        this.nav.push(() => ({ title: 'Mapped fields', info: map.cafd + ' · Imported definitions', count: map.fields.length,
            at: (i) => {
                const f = map.fields[i], val = Fields.value(image, f);
                return row(f.name, val.text, () => this.fieldDetails(f, image));
            } }));
    }

    fieldDetails(field, before, after) {
        const details = [row('Record address', N.address(field.at)), row('Width', count(field.width, 'byte')),
            row('Bit mask', '0x' + N.hex(field.mask, field.width * 2)), row('Byte order', field.order)];
        const show = (image, title) => details.push(row(title, Fields.value(image, field).text),
            row(title + ' bytes', N.byteText(N.read(image, field.at, field.width))));
        show(before, after ? 'Baseline' : 'Value');
        if (after) show(after, 'Comparison');
        else for (const number of Object.keys(field.values)) details.push(row(field.values[number], '0x' + N.hex(Number(number))));
        this.nav.push(() => menu(field.name, field.group, details));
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

    compare(before, after, map, mapWarning) {
        this.nav.work('Comparing reads…', async (active) => {
            const diff = await N.compare(before, after, active);
            return { before, after, diff, map, mapWarning, named: Fields.changes(map, before, after) };
        }, (run) => this.result(run));
    }

    result(run) {
        const { before, after, map, diff, named } = run;
        let status;
        if (diff.rows.length) status = diff.changed + ' changed · ' + diff.added + ' added · ' + diff.removed + ' removed bytes';
        else status = before.info.sha256 === after.info.sha256 ? 'Identical files' : 'Identical addressed data · file bytes differ';
        const qualifier = before.format === 'opaque' ? 'File offsets only · encoding unknown' :
            before.cafd && after.cafd ? before.cafd : 'Address comparison · CAFD identity unverified';
        this.nav.push(() => {
            const rows = [
                row('Compared reads', '', () => this.nav.push(() => menu('Compared reads', qualifier, [
                    row('Baseline', before.info.name), row('Baseline source', caption(before.info)),
                    row('Comparison', after.info.name), row('Comparison source', caption(after.info)),
                    row('Encoding', encoding(before))
                ]))),
                row('Changed fields', map ? String(named.length) : 'No field map', map ? () => this.named(run) : undefined),
                row('Changed byte rows', String(diff.rows.length), diff.rows.length ? () => this.byteChanges(run) : undefined),
                row('Export comparison', 'JSON', () => this.output('comparison', () => comparisonReport(run)))
            ];
            return menu('Comparison', [status, qualifier, run.mapWarning].filter(Boolean).join('\n'), rows);
        });
    }

    named(run) {
        this.nav.push(() => ({ title: 'Changed fields', info: run.named.length ?
            'Baseline → comparison · ' + count(run.map.fields.length, 'definition') : 'All mapped fields have the same value.',
        count: run.named.length, at: (i) => {
            const change = run.named[i];
            return row(change.field.name, change.before.text + ' → ' + change.after.text,
                () => this.fieldDetails(change.field, run.before, run.after));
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
