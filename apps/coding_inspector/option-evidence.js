'use strict';

// A static field is useful to someone researching an option offline. It
// never establishes availability in a specific file. Only resolveOptions,
// after matching the read, can make the option editable.
const Maps = require('./definitions');
const Cluster = require('./cluster-map');
const N = require('./ncd');
const { profileForCafd } = require('./coding-profiles');

const pair = (id, module, addr) => id + '/' + module + (module === 'FLM2' && addr != null ? '/' + addr : '');
const aliases = { ACSM5: 'ACSM_5', FZD2: 'FZD__35', DME_BAC2: 'DME' };
function alias(module, cafd) {
    if (module === 'SM2' && cafd.startsWith('CAFD_00002259_')) return 'CFAS_S15';
    if (module === 'SM2' && cafd.startsWith('CAFD_0000225A_')) return 'CBFS_S15';
    return aliases[module] || module;
}

function expand(definition) {
    if (!definition.instances) return [definition];
    return definition.instances.map(i => Object.assign({}, definition, {
        id: definition.id + '_' + i.id.toUpperCase(), title: i.title, modules: [i.module],
        parts: [Object.assign({}, definition.parts && definition.parts[0], { id: definition.id, module: i.module })]
    }));
}

function partsFor(d) {
    if (d.bindTo) return d.bindTo;
    if (d.combined) return d.combined.map(id => ({ id, module: d.modules[0] }));
    if (d.id === 'ASSISTED_DRIVING_VIEW') return Cluster.assistedParts;
    if (d.modules.length === 1 && d.modules[0] === 'DME')
        return [0x12, 0x13].map(addr => ({ id: d.id, module: 'DME_' + addr, addr }));
    if (d.parts && d.parts.length) return d.parts;
    return d.modules.map(module => ({ module, id: d.id }));
}

// The controller on this revision spells out the eight-series derivative
// in 3210 VCM_TYPE_VEHICLE. It identifies a body, never an engine or trim.
// Keep this list narrow. Unknown, conflicting or malformed files can't
// establish a confirmed body-style exclusion.
const bodies = { 0x54: 'G14', 0x57: 'G15', 0x55: 'G16', 0x69: 'F91', 0x6a: 'F92', 0x6b: 'F93' };
const bodyCafd = 'CAFD_00007083_029_060_008';
function variant(reads) {
    const profile = profileForCafd(bodyCafd);
    const matches = reads.filter(r => r.image && r.image.cafd === bodyCafd && Maps.identified(r.image) &&
        (r.addr == null || profile.addresses.includes(r.addr)));
    if (matches.length !== 1) return null;
    const span = matches[0].image.spans.find(s => s.start === 0x321000 && s.bytes.length === 21);
    return span && bodies[span.bytes[0]] || null;
}

const candidates = new Map();
for (const { cafd, module, fields, evidence } of Maps.builtins) {
    const profile = profileForCafd(cafd);
    const roles = module === 'DME_BAC2' ? profile.addresses.map(addr => 'DME_' + addr) : [alias(module, cafd)];
    for (const field of fields) for (const role of roles) {
        const key = pair(field.id, role);
        if (!candidates.has(key)) candidates.set(key, []);
        candidates.get(key).push({ cafd, module, field, links: field.evidence || evidence });
    }
}

function forPart(p) { return candidates.get(pair(p.id, p.module)) || []; }

// Match unique labels only. Lookup uses the unshifted number, before
// writing into a mask. All proposed numbers still require read-time checks.
function codeFor(values, label, table) {
    const codes = Object.keys(values).filter(n => values[n] === label);
    return codes.length === 1 ? (table ? codes[0] : Number(codes[0])) : null;
}

// A part and its owner choice can have different labels. Heating and
// ventilation are independent bits. Report the retained bit separately.
function partLabel(id, choice, values, raw) {
    if (id === 'FZD_LOCK_CHIRP' && choice === 'On') return 'Only when fully closed';
    // BDC's restriction and iDrive's rear-light preference have opposite polarity.
    if (id === 'LIC_FEATURE_4') return choice === 'On' ? 'Disabled' : 'Enabled';
    if (choice === 'Rest of world · −3 °C') {
        if (id === 'LAENDERVARIANTE') return 'Rest of world';
        if (id === 'TEMPERATUR_OFFSET') return '−3 °C';
    }
    const front = id === 'AUTO_SEAT_HEATING_FRONT_1_2';
    if (front || id === 'AUTO_SEAT_HEATING_REAR_1_2') {
        const heat = front ? choice !== 'Off' : choice === 'All seats';
        if (values[2] === 'Ventilation') {
            if (raw > 3) return null;
            return values[(raw & 2) + Number(heat)];
        }
        return heat ? 'On' : 'Off';
    }
    if (id === 'SUNROOF_RAIN_CLOSING_2_OF_2') return 'On';
    return choice;
}

function numberFor(binding, choice) {
    const { owner, values } = binding.field;
    const target = owner.profileLabels && owner.profileLabels[choice] || partLabel(owner.id, choice, values, binding.raw);
    return codeFor(values, target, binding.field.table);
}

function kind(field, number) {
    if (number === null) return 'unresolved';
    if (!field.factoryValues) return field.basis === 'Imported field map' ? 'imported' : 'read-specific';
    return field.factoryValues.includes(number) ? 'conditional' : 'custom';
}

function valueSource(field, number) {
    if (field.community) return 'community';
    if (field.owner) return kind(field.owner, number);
    return 'field-map';
}

function valueHint(source) {
    if (source === 'custom') return ' · Custom';
    if (source === 'community') return ' · Community';
    return '';
}

// A code in the definition means it occurs in at least one BMW condition.
// It does not prove that condition applies to this vehicle. Never combine
// two revisions as if their labels were interchangeable.
function classify(conditions) {
    for (const status of ['unresolved', 'read-only', 'imported', 'custom', 'read-specific'])
        if (conditions.includes(status)) return status;
    return conditions.length ? 'conditional' : 'unresolved';
}

function staticChoice(parts, label, sourcePart) {
    return classify(parts.map(p => {
        const candidates = forPart(p);
        if (candidates.length !== 1) return 'unresolved';
        const f = candidates[0].field;
        const target = sourcePart && parts.length === 1 ? label : partLabel(p.id, label, f.values, 0);
        const n = codeFor(f.values, f.profileLabels && f.profileLabels[label] || target, f.table);
        return n == null && f.observed && codeFor(f.observed, target) != null ? 'read-only' : kind(f, n);
    }));
}

function describe(candidate, part) {
    const { field: f } = candidate;
    return {
        id: part.id, cafd: candidate.cafd, module: candidate.module, ecu: part.addr, function: f.name,
        address: N.address(f.address), mask: '0x' + N.hex(f.mask), width: f.width || 1, order: f.order || 'big',
        values: f.values, observed: f.observed, basis: f.basis, factoryValues: f.factoryValues, inspectOnly: f.inspectOnly,
        availableWhen: f.availableWhen, choiceAvailableWhen: f.choiceAvailableWhen, projectedWhen: f.projectedWhen, limits: f.limit,
        links: candidate.links
    };
}

function matched(b) {
    const f = b.field;
    return {
        id: f.owner.id, cafd: b.read.image.cafd, module: b.module, ecu: b.read.addr, function: f.name,
        readAt: b.read.at, selected: b.raw,
        address: N.address(f.at), mask: '0x' + N.hex(f.mask), width: f.width, order: f.order,
        values: f.values, observed: f.owner.observed, basis: f.owner.basis, factoryValues: f.owner.factoryValues,
        inspectOnly: f.owner.inspectOnly,
        availableWhen: f.owner.availableWhen, choiceAvailableWhen: f.owner.choiceAvailableWhen, projectedWhen: f.owner.projectedWhen,
        issue: b.issue, limits: f.owner.limit, links: f.owner.evidence
    };
}

const belt = 'The warning light, initial chime and driving reminder need independent evidence. Keep belt reminders active.';
const gaps = {
    DAYDRIVING_LIGHT_CHECKBOX: 'Hiding this menu can force the lights on or off. A neutral hide option is unconfirmed.',
    STARTUP_EMBLEM: 'No separate Default animation is identified. Restore the original reading to undo a change.',
    SPEEDLOCK_FREISCHALTMENU: 'A menu flag alone cannot confirm playback support. Watch video only while parked.',
    FBS_TYPE: 'The high bit beside the sound set is a possible match only. No isolated change ties either code to a style. Speaker routing is separate.',
    VSG_DEACTIVATION_P: 'The Park flag is a candidate from earlier software. The G015 reference has no matching generator configuration.',
    LAYOUT: 'Only BMW dial styles are mapped here. M and ALPINA use the separate design family control.',
    CC_RW_WARNUNG: 'A range of zero has no confirmed Off behavior for the permanent warning.',
    BUZZER_LEVEL_LOW: 'This alarm has two volume settings. Choose the quieter and louder levels separately. The four named presets are unconfirmed.',
    ALARM_TYPE: 'The regional sounds vary by alarm software. Neither of the two codes on this version has a confirmed country label.',
    FES_DEFAULT_MODE: 'Hybrid and electric variants need their own startup mode definitions and equipment checks.',
    BATTERY_TYPE_DME: 'The type codes on this revision are numbered without chemistry labels. A capacity reading cannot identify battery chemistry.',
    BATTERY_CAPACITY: 'This engine software confirms 90 and 105 Ah. Other sizes are recognized for inspection only.',
    SPURWECHSELASSISTENT_1_OF_3: 'The third part requires SAS2. A car with SAS3 needs separate evidence.',
    D_SCHWELLE_2: 'The camera distance field is known. Its conversion to meters still needs a separate check on this software.',
    V_SCHWELLE_2: 'The camera speed field is known. The precise cutoff in km/h still needs confirmation on this software.',
    INITIAL_WARNING: belt, BELT_INDICATOR_DRIVER: belt, SEAT_BELT_REMINDER_DRIVER: belt,
    BELT_INDICATOR_PASSENGER: belt, SEAT_BELT_REMINDER_PASSENGER: belt
};

module.exports = { pair, alias, expand, partsFor, variant, forPart, codeFor, numberFor, kind, classify,
    staticChoice, describe, matched, gaps, valueSource, valueHint };

