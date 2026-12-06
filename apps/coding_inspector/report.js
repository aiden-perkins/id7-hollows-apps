'use strict';
const N = require('./ncd');

// Write bounded batches so the largest report doesn't need a second full copy
// in RAM. Every changed row is included, even when the iDrive list is paged.
function *comparisonReport(run) {
    const { before, after, diff, map, named } = run;
    const header = {
        schema: 1, kind: 'ncd-comparison', created: new Date().toISOString(), example: false,
        baseline: before.info, comparison: after.info,
        coordinateSystem: before.format === 'srecord' ? 's-record address' : 'file offset',
        identitySource: before.cafd && after.cafd ? 'filename' : 'unverified',
        sameFileBytes: before.info.sha256 === after.info.sha256,
        dataBytes: { changed: diff.changed, added: diff.added, removed: diff.removed },
        fieldMap: map ? { cafd: map.cafd, sha256: map.sha256 } : null,
        fields: named.map(({ field, before: oldValue, after: newValue }) => ({
            group: field.group, name: field.name, address: N.address(field.at), width: field.width,
            mask: '0x' + N.hex(field.mask), byteOrder: field.order, before: oldValue, after: newValue
        }))
    };
    yield JSON.stringify(header, null, 2).slice(0, -2) + ',\n  "rows": [\n';
    let batch = '';
    for (let i = 0; i < diff.rows.length; i++) {
        const at = diff.rows[i];
        const row = { address: N.address(at), before: N.read(before, at, N.ROW), after: N.read(after, at, N.ROW) };
        batch += (i === 0 ? '' : ',\n') + JSON.stringify(row);
        if (batch.length >= 65536) { yield batch; batch = ''; }
    }
    if (batch) yield batch;
    yield '\n]}\n';
}

module.exports = { comparisonReport };
