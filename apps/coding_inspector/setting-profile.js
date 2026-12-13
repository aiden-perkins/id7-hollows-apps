'use strict';

const Evidence = require('./option-evidence');
const { moduleFor } = require('./coding-profiles');
const { guardValue } = require('./definitions');

function targets(definition, reads) {
    const parts = Evidence.partsFor(definition);
    if (!definition.pairedLamps) return parts;
    // E-Sys exports one file per CAFD, without an ECU address. Such a file
    // is a single example and can never stand in for a second physical side.
    const addressed = reads.some(r => r.addr != null && moduleFor(r.image.cafd) === 'FLM2');
    if (!addressed) return parts;
    return [].concat(...[0x43, 0x44].map(addr => parts.map(p => Object.assign({}, p, { addr }))));
}

function component(part) {
    if (part.module === 'FLM2') return part.addr === 0x43 ? 'Left headlamp' :
        part.addr === 0x44 ? 'Right headlamp' : 'Headlamp file';
    return part.module === 'KAFAS4' ? 'Front camera' : 'Body controller';
}

// A file can contain zero duty cycles *and* a disabled electrical
// configuration. Show the evidence separately from the brightness score.
// The voltage thresholds are raw codes. No conversion to volts is known.
function lampSupply(item) {
    const checks = item.profile.supply, readings = [], seen = new Set();
    for (const [i, part] of item.targets.entries()) {
        const binding = item.bindings[i];
        if (!binding || binding.issue || seen.has(binding.read)) continue;
        seen.add(binding.read);
        const values = checks.map(c => guardValue(binding.read.image, c));
        if (values.some(v => v == null)) continue;
        const [count, lower, upper] = values;
        readings.push({ group: component(part), ecu: part.addr, count, lower, upper,
            matches: values.every((v, j) => checks[j].values.includes(v)) });
    }
    return readings;
}

function readProfile(item, choice) {
    const target = choice || item.profile.target;
    const rows = item.targets.map((part, i) => {
        const b = item.bindings[i], candidate = Evidence.forPart(part)[0];
        const field = b ? b.field.owner : candidate.field;
        const label = field.profileLabels && field.profileLabels[target] || target;
        const n = b && b.raw;
        const actual = b && b.ambiguous ? 'Ambiguous' : n == null ? 'Read needed' : field.values[n] ||
            (field.table ? 'Other table' : 'Other value');
        const expected = Evidence.numberFor(b || { field: { owner: field, values: field.values, table: field.table } }, target);
        return { id: part.id, module: part.module, ecu: part.addr, group: component(part),
            title: field.title || 'Brightness class ' + (i % 5),
            actual, expected: label, selected: n, target: expected, readAt: b && b.read.at,
            issue: b && b.issue, matches: n != null && n === expected, limit: field.limit, basis: field.basis };
    });
    const present = rows.filter(v => v.selected != null).length;
    const matches = rows.filter(v => v.matches).length;
    const missing = Array.from(new Set(rows.filter(v => v.selected == null).map(v => v.group)));
    const single = item.pairedLamps && item.targets[0].addr == null;
    const scope = item.pairedLamps ? (!present ? 'Headlamp data required' :
        single ? 'One file · side unknown' : 'Left and right headlamps') :
        'Body controller and front camera';
    const summary = { target, scope, present, matches, total: rows.length, missing, rows };
    if (item.pairedLamps) summary.supply = lampSupply(item);
    return summary;
}

// Report a partial match without blessing it as a working installation.
// A controller can still be inspected when its partner is unavailable.
function qualify(item, reads) {
    const summary = readProfile(item);
    item.comparison = summary;
    if (item.pairedLamps && item.targets[0].addr != null &&
        reads.some(r => r.addr == null && moduleFor(r.image.cafd) === 'FLM2')) {
        item.reason = 'Separate the unassigned headlamp file from the left and right reads.';
        item.missing.push({ id: item.id, module: 'FLM2' });
    } else if (item.bindings.some(b => b && b.ambiguous)) {
        item.reason = 'More than one matching field. Select a single reading for each controller.';
    } else if (summary.missing.length) {
        item.reason = summary.missing.join(' and ') + ' read needed';
    } else if (!item.missing.length && !item.excluded && item.bindings.some(b => b.field.values[b.raw] === undefined)) {
        item.reason = item.pairedLamps ? 'Different side marker calibration' :
            'A calibration or camera value differs from both references.';
        item.missing.push({ id: item.id, module: item.modules[0] });
    }
    if (item.missing.length) for (const choice of item.expected) item.choiceIssues[choice] = item.reason;
}

module.exports = { targets, readProfile, qualify };
