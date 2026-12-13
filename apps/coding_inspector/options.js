'use strict';

const crypto = require('crypto');
const Fields = require('./fields');
const Ambient = require('./ambient');
const Maps = require('./definitions');
const Catalog = require('./catalog');
const Evidence = require('./option-evidence');
const Profiles = require('./setting-profile');
const { pair, alias, expand, numberFor } = Evidence;
const { moduleFor, profileForCafd } = require('./coding-profiles');

const categories = [
    ['doors', 'Doors, Windows & Mirrors'], ['exterior', 'Exterior Lighting'],
    ['interior', 'Interior & Ambient Lighting'], ['idrive', 'iDrive & Infotainment'],
    ['audio', 'Audio & Sound'], ['cluster', 'Instrument Cluster & Head-Up Display'],
    ['seats', 'Seats & Seat Heating'], ['climate', 'Heating & Air Conditioning'],
    ['alarm', 'Alarm & Lock Sounds'], ['trunk', 'Trunk & Tailgate'],
    ['engine', 'Engine & Battery'], ['assist', 'Driving Assistance']
];

const definitions = Catalog.concat(Maps.extras);
const unique = xs => Array.from(new Set(xs));

function bindingsFor(reads, cache) {
    const fields = new Map(), extra = [];
    for (const read of reads) {
        const { image, supplied, addr } = read;
        if (!Maps.identified(image)) continue;
        const profile = profileForCafd(image.cafd);
        if (profile && addr != null && !profile.addresses.includes(addr)) continue;
        // Each Garage read owns immutable bytes and a map. Reuse decoded
        // fields across incremental replies, but recheck eligibility and
        // freshness each time. Reopening a file creates a new read.
        let decoded = cache && cache.get(read);
        if (!decoded) {
            decoded = { extra: Ambient.featuresFor(image), fields: Maps.forOwner(image, supplied) };
            if (cache) cache.set(read, decoded);
        }
        extra.push(...decoded.extra);
        for (const field of decoded.fields) {
            const { id, module, availableWhen } = field.owner;
            const actual = moduleFor(image.cafd) || module;
            if (module !== actual && module !== alias(actual, image.cafd)) continue;
            const moduleKey = actual === 'DME_BAC2' ? 'DME_' + addr : alias(actual, image.cafd);
            const key = pair(id, moduleKey, addr);
            const raw = Fields.value(image, field).number;
            let issue = raw === null ? 'Incomplete reading' : Maps.guardIssue(image, availableWhen);
            const ambiguous = fields.has(key);
            if (ambiguous) issue = 'More than one matching field';
            // Neither candidate is authoritative. In particular the order
            // of duplicate reads must never change a profile's match count.
            const entry = { read, field, raw: ambiguous ? null : raw, issue, ambiguous, module: actual };
            fields.set(key, entry);
        }
    }
    return { fields, extra };
}

const requirements = {
    G_METER_MAX_VALUE: ['SPORT_DISPLAYS_LAYOUT', 'All five gauges'],
    LAYOUT: ['GLOBAL_LAYOUT_VARIANTE', 'BMW']
};
function permits(item, parentValue) {
    return item.requiresChoice ? parentValue === item.requiresChoice : !!parentValue && parentValue !== 'Off';
}

function resolve(d, fields, variant, reads) {
    const parts = Profiles.targets(d, reads);
    const bindings = parts.map(p => {
        const binding = fields.get(pair(p.id, p.module, p.addr));
        if (d.exactOnly && binding && binding.field.owner.basis === 'Imported field map') return undefined;
        return binding;
    });
    const missing = parts.filter((p, i) => !bindings[i] || bindings[i].issue);
    const excluded = !!(variant && d.excludedVariants && d.excludedVariants.includes(variant));
    const inspectOnly = parts.some((part, i) => bindings[i] ? bindings[i].field.owner.inspectOnly :
        Evidence.forPart(part).some(c => c.field.inspectOnly));
    const unverified = inspectOnly || missing.some(p => !fields.has(pair(p.id, p.module, p.addr)) && !Evidence.forPart(p).length);
    const reason = excluded ? 'Unavailable on ' + variant :
        inspectOnly ? 'Raw codes only' :
        unverified ? 'Field not yet verified' : missing.length ? (bindings.find(b => b && b.issue) || {}).issue ||
        (parts[0].addr ? 'Both engine controllers must be identified' : 'Matching read needed') : '';
    const modules = unique(parts.map((p, i) => bindings[i] ? bindings[i].module : p.module));
    const item = Object.assign({}, d, { bindings, choices: [], expected: d.choices, missing, reason,
        targets: parts, ready: false, modules, choiceIssues: {}, excluded, variant, unverified });
    if (d.profile) Profiles.qualify(item, reads);
    // Confirmation on a different controller can be necessary without
    // making that controller a target for changes.
    if (d.equipment) {
        const { cafd, test, id } = d.equipment;
        const module = moduleFor(cafd), profile = profileForCafd(cafd);
        if (!modules.includes(module)) modules.push(module);
        const candidates = reads.filter(r => r.image.cafd === cafd && Maps.identified(r.image) &&
            (r.addr == null || profile.addresses.includes(r.addr)));
        const check = candidates.length === 1 && candidates[0];
        const issue = !check ? 'Matching equipment read needed' : Maps.guardIssue(check.image, test);
        item.equipment = Object.assign({}, d.equipment, {
            module, present: !!check, issue, at: check ? check.at : undefined
        });
        if (issue) {
            if (!missing.length && !excluded) item.reason = issue;
            missing.push({ id, module });
        } else item.confirmation = check;
    }
    if (excluded || missing.length || inspectOnly) return item;
    if (d.id === 'ACOUSTICAL_LOCK_CONFIRMATION') {
        const [lock, unlock] = bindings;
        // The preset checks the lids. Keep the other lock policy under
        // the independent controls, with its actual meaning intact.
        if (lock.read !== unlock.read || !['Off', 'Only when fully closed'].includes(lock.field.values[lock.raw]) ||
            !['Off', 'On'].includes(unlock.field.values[unlock.raw])) {
            item.reason = 'Check the individual lock and unlock sound settings first.';
            for (const choice of item.expected) item.choiceIssues[choice] = item.reason;
            return item;
        }
    }
    const codes = d.choices.filter(value => bindings.every(b => numberFor(b, value) !== null));
    item.choices = codes.filter(value => {
        for (const b of bindings) {
            const rule = b.field.owner.choiceAvailableWhen;
            // The owner's choice can have a different name on each
            // controller, including a retained ventilation flag in iDrive.
            const issue = rule && Maps.guardIssue(b.read.image, rule[b.field.values[numberFor(b, value)]]);
            if (issue) { item.choiceIssues[value] = issue; return false; }
        }
        return true;
    });
    const original = codes.find(v => bindings.every(b => numberFor(b, v) === b.raw));
    const single = bindings.length === 1 && bindings[0];
    const observed = single && single.field.owner.observed;
    const labels = unique(bindings.map(b => b.field.values[b.raw] || (b.field.owner.observed || {})[b.raw]));
    item.recognized = labels.every(label => label !== undefined);
    item.mixed = !original && labels.length > 1 && bindings.every(b => b.field.values[b.raw] !== undefined);
    item.original = original || (observed && observed[single.raw]) ||
        (labels.length === 1 && labels[0]) ||
        (item.mixed ? 'Partly enabled' : 'Custom value');
    if (d.profile && !original) item.original = 'Mixed settings';
    if (d.id === 'IHKA_COOLING_PRESET') {
        item.mixed = false;
        if (bindings[0].read !== bindings[1].read || labels.some(v => !v)) {
            item.reason = 'Read a recognized climate region and offset from the same controller.';
            item.choiceIssues[item.expected[0]] = item.reason;
            item.choices = [];
            item.original = undefined;
            return item;
        }
        item.original = labels.join(' · ');
    }
    if (item.mixed && (d.id === 'BATTERY_CAPACITY' || d.id === 'BATTERY_TYPE_DME')) {
        item.original = 'Controllers disagree';
        item.reason = 'The two engine controllers report different battery settings.';
        for (const choice of item.choices) item.choiceIssues[choice] = item.reason;
        item.choices = [];
    }
    // The climate shortcut is one-way. A different, recognized pair
    // remains a known original even when it has no matching preset.
    item.known = original !== undefined || d.id === 'IHKA_COOLING_PRESET';
    // A targeted retry can complete an image set without establishing a
    // simultaneous match. Never retire a joint edit on mixed observations.
    item.fresh = bindings.every(b => b.read.fresh && b.read.observation === bindings[0].read.observation);
    if (item.confirmation) item.fresh = item.fresh && !!item.confirmation.fresh &&
        item.confirmation.observation === bindings[0].read.observation;
    item.signature = crypto.createHash('sha256').update(JSON.stringify(bindings.map(b => [
        b.read.image.cafd, b.read.addr, b.field.at, b.field.width, b.field.order, b.field.mask, b.raw, b.field.values
    ]))).digest('hex');
    item.ready = item.choices.some(v => v !== original);
    if (!item.ready) item.reason = item.choices.length ? 'Already set' :
        Object.values(item.choiceIssues)[0] || 'Choice encoding needed';
    if (d.profile && !item.ready && Object.keys(item.choiceIssues).length)
        item.reason = Object.values(item.choiceIssues)[0];
    if (d.id === 'AUTO_HEATED_STEERING_WHEEL_1_2' && bindings.some(b => b.field.owner.needsClimateRules))
        item.requires = 'AUTO_SEAT_HEATING_2_2';
    if (requirements[d.id]) [item.requires, item.requiresChoice] = requirements[d.id];
    return item;
}

function resolveOptions(reads, catalog, cache) {
    const { fields, extra } = bindingsFor(reads, cache);
    const variant = Evidence.variant(reads);
    const result = new Map();
    for (const def of (catalog || definitions).concat(extra)) {
        for (const d of expand(def)) result.set(d.id, resolve(d, fields, variant, reads));
    }
    for (const f of result.values()) {
        if (!f.ready || !f.requires) continue;
        const parent = result.get(f.requires);
        if (!parent || (!parent.ready && (!parent.known || !permits(f, parent.original)))) {
            f.ready = false;
            f.reason = 'Prerequisite not confirmed';
        }
    }
    return result;
}

// Keep the owner's controls together when the corresponding expert fields
// come from different files. Unlisted controls retain their catalog order.
const order = {
    idrive: ['STARTUP_EMBLEM', 'STARTUP_TYPE', 'VOLUME_POPUP_DISPLAY'],
    doors: ['ASP_BEIKLAPPEN_BEI_KOMFORTSCHLIESSEN', 'ASP_AUSKLAPPEN_NACH_KOMFORTSCHLIESSEN',
        'ASP_BORDSTEINAUTOMATIK', 'ASP_BORDSTEINAUTOMATIK_DELTA', 'ASP_EINKLAPPEN_BEI_SICHERN',
        'SETTINGS_AUTOMATIC_EXT_MIRROR_FOLDING', 'ASP_PIA_DEFAULT_EINKLAPPEN_BEI_SICHERN',
        'FH_KOMFORTSCHLIESSUNG_FB', 'FH_KOMFORTSCHLIESSUNG_TAGE', 'FH_EINSTIEGSHILFE_AKTIV',
        'FH_EINSTIEGSHILFE_PIA_DEFAULT', 'FH_TUERAUF_STOP_MAUT', 'SUNROOF_RAIN_CLOSING_1_OF_2'],
    exterior: ['AMBER_SIDE_MARKERS', 'ANTI_DAZZLE', 'FLA_LAST_FUNCTION_ENA', 'C_HBA_GFHBA_ENA_V_HI',
        'C_BLC_PRE_ENA', 'C_CLC_EXT_ENA', 'C_CLC_BLINK_ENA', 'C_CLC_REV_ENA',
        'DAYDRIVING_LIGHT_CHECKBOX', 'DAYDRIVING_LIGHT_REAR', 'STL_BEI_TFL',
        'WELCOME_LIGHT', 'WL_BASIS_KONFIG', 'WL_ABHAENGIG_VON_DUNKELHEIT',
        '5_FACH_TIPPBLINKEN', 'PIA_DEFAULT_TIPPBLINKEN_AB_2018',
        'FLC_AKTIV', 'RAIN_LIGHT_SENSOR_SENSITIVITY', 'GEFAHRENBREMSLICHT_TYP', 'ESS_ON_VERZ', 'EMERGENCY_STOP_SIGNAL_SPEED'],
    cluster: ['GLOBAL_LAYOUT_VARIANTE', 'LAYOUT', 'MPA_MSP_VIEW_ENABLE', 'DZM_VARIANTE', 'DZM_VORWARNBEREICH_ANFANG',
        'LOGO_SCHRIFTZUG', 'DIESEL_SCHRIFTZUG_ENABLE', 'HMI_WELCOME_GOODBYE_LAYOUT',
        'DIGIT_GESCHW_ENABLE', 'DIGITAL_SPEED_REFRESH_RATE', 'DIG_KVA_BEREICH', 'TIRE_WIDGET',
        'HMI_DISPLAY_RANGE_ENABLE', 'CC_RW_WARNUNG_2', 'CC_RW_WARNUNG'],
    climate: ['IHKA_COOLING_PRESET', 'LAENDERVARIANTE', 'TEMPERATUR_OFFSET'],
    alarm: ['ACOUSTICAL_LOCK_CONFIRM_CHECKBOX', 'ACOUSTICAL_LOCK_CONFIRMATION', 'FZD_LOCK_CHIRP', 'FZD_UNLOCK_CHIRP',
        'BUZZER_DURATION', 'BUZZER_FREQUENCY', 'FZD_CHIRP_LEVEL_LOW', 'FZD_CHIRP_LEVEL_HIGH', 'FZD_LOCK_FLASH', 'FZD_UNLOCK_FLASH'],
    trunk: ['HKL_REMOTECONTROLLIFTGATEBUTTON_BUTTON_TYPE', 'RC_TIME_DELAY_BOOTLID', 'DISABLE_OPEN_LID_AT_NOT_UNLOCKED',
        'HKL_REMOTECONTROLLIFTGATEBUTTON_LONGPRESS_CLOSE', 'HKL_REMOTECONTROLLIFTGATEBUTTON_DELAY_CLOSE',
        'HKL_REMOTECONTROLLIFTGATEBUTTON_BEEPER_ACTIVE'],
    engine: ['FES_DEFAULT_MODE', 'COMFORT_PLUS_PACKAGE', 'FES_SPORT_EXPERT', 'FES_COMFORT_PLUS',
        'ECO_CONF_ATTENUATION_COMFPLUS', 'ECO_CONF_STEERING_COMFPLUS',
        'FES_SPORT_PREFERENCE', 'FES_COMFORT_PREFERENCE', 'FES_ECO_PREFERENCE']
};
const primary = {
    doors: ['BDC_BODY3', 'HU_MGU'], exterior: ['BDC_BODY3'], interior: ['BDC_BODY3'],
    audio: ['RAM', 'HU_MGU'], cluster: ['DKOMBI4'], seats: ['SM2', 'BDC_BODY3'],
    climate: ['IHKA4', 'BDC_BODY3'], alarm: ['FZD2'], trunk: ['HKFM2'], engine: ['DME_BAC2']
};
function priority(order, name) {
    const index = order.indexOf(name);
    return index < 0 ? order.length : index;
}
function groups(items) {
    const all = Array.from(items.values());
    return categories.map(([id, title]) => {
        const features = all.filter(f => f.category === id && (f.ready || f.comparison && f.comparison.present));
        if (order[id]) features.sort((a, b) => priority(order[id], a.id) - priority(order[id], b.id));
        const modules = unique([].concat(...features.map(f => f.ready ? f.modules :
            f.bindings.filter(Boolean).map(b => b.module))));
        if (primary[id]) modules.sort((a, b) => priority(primary[id], a) - priority(primary[id], b));
        return { id, title, features, modules };
    }).filter(g => g.features.length);
}

function availability(f) {
    if (f.excluded) return 'excluded';
    if (f.ready) return f.expected.every(value => offered(f, value)) ? 'mapped' : 'partial';
    if (f.reason === 'Already set') return 'already set';
    if (f.unverified) return 'unresolved';
    if (f.comparison && f.comparison.missing.length) return 'read needed';
    if (f.equipment && f.equipment.present && f.equipment.issue ||
        f.bindings.some(b => b && b.issue && b.field.owner.availableWhen) ||
        Object.keys(f.choiceIssues).length) return 'equipment unconfirmed';
    if (f.missing.length) return 'read needed';
    if (f.reason === 'Prerequisite not confirmed') return 'prerequisite unconfirmed';
    return 'unresolved';
}

function offered(f, value) {
    return f.choices.includes(f.choiceAliases && f.choiceAliases[value] || value);
}

// Report each value separately, including read-only labels and unpublished
// custom numbers. Unavailable parts retain their static evidence so that
// a missing read cannot look like a missing definition.
function describeChoice(f, value) {
    const aliasOf = f.choiceAliases && f.choiceAliases[value];
    const mapped = offered(f, value), available = mapped && f.ready;
    const numbers = mapped ? f.bindings.map(b => numberFor(b, aliasOf || value)) : [];
    const basis = mapped ? Evidence.classify(f.bindings.map((b, i) =>
        Evidence.kind(b.field.owner, numbers[i]))) : Evidence.staticChoice(f.targets, aliasOf || value);
    return { value, aliasOf, basis, mapped, available, numbers: mapped ? numbers : undefined,
        condition: f.choiceConditions && f.choiceConditions[value], reason: f.choiceIssues[value] ||
            (!available ? (basis === 'unresolved' || basis === 'read-only' ? Evidence.gaps[f.id] : f.reason) : undefined) };
}

function coverage(items) {
    const rows = Array.from(items.values()).map(f => ({
        id: f.id, title: f.title, category: f.category, modules: f.modules, sources: f.sources,
        original: f.original, recognized: !!f.recognized, matchesPreset: !!f.known, editable: f.ready,
        effect: f.effect, condition: f.condition, requires: f.requires, requiresChoice: f.requiresChoice,
        status: availability(f), excludedVariants: f.excludedVariants, research: Evidence.gaps[f.id],
        missing: f.missing.map(p => ({ id: p.id, module: p.module })), reason: f.reason,
        choices: f.choices, missingChoices: f.expected.filter(v => !offered(f, v)), choiceIssues: f.choiceIssues,
        references: f.references, parts: f.parts, aliases: f.aliases, choiceConditions: f.choiceConditions,
        equipment: f.equipment, comparison: f.comparison,
        choiceEvidence: f.expected.map(value => describeChoice(f, value)),
        evidence: f.bindings.filter(Boolean).map(Evidence.matched),
        candidates: [].concat(...f.targets.map((p, i) => f.bindings[i] ? [] :
            Evidence.forPart(p).map(c => Evidence.describe(c, p))))
    }));
    const published = rows.filter(r => r.sources.length);
    const count = status => published.filter(r => r.status === status).length;
    const first = items.values().next().value;
    return { schema: 2, kind: 'coding-coverage', created: new Date().toISOString(),
        scope: 'Local draft mappings for this source. Fitted equipment and physical behavior require separate confirmation.',
        variant: first && first.variant, sources: unique([].concat(...published.map(r => r.sources))).length,
        features: published.length, mapped: count('mapped'), partial: count('partial'), excluded: count('excluded'),
        alreadySet: count('already set'), equipmentUnconfirmed: count('equipment unconfirmed'),
        prerequisiteUnconfirmed: count('prerequisite unconfirmed'), readNeeded: count('read needed'),
        unresolved: count('unresolved'),
        additions: rows.filter(r => !r.sources.length && (r.status === 'mapped' || r.status === 'partial')).length, rows };
}

// A pair of NCDs can explain settings that are complete on this one ECU.
// Resolve each side independently, including its own local color library.
// Do not infer the rest of a multi-controller decision from one file.
function compareSettings(before, after) {
    if (!before.cafd || before.cafd !== after.cafd || !Maps.identified(before) || !Maps.identified(after)) return null;
    const from = image => resolveOptions([{ image, addr: image.info && image.info.capture && image.info.capture.addr }]);
    return compareItems(from(before), from(after));
}

function sameField(a, b) {
    if (a.read.image.cafd !== b.read.image.cafd || a.module !== b.module ||
        (a.read.addr != null && b.read.addr != null && a.read.addr !== b.read.addr)) return false;
    const field = a.field, other = b.field;
    if (field.at !== other.at || field.mask !== other.mask || field.width !== other.width || field.order !== other.order ||
        field.owner.id !== other.owner.id) return false;
    const imported = f => f.owner.basis === 'Imported field map';
    if (imported(field) || imported(other))
        return imported(field) && imported(other) && a.read.supplied && b.read.supplied &&
            a.read.supplied.sha256 && a.read.supplied.sha256 === b.read.supplied.sha256;
    return true;
}

function compareItems(left, right) {
    const changes = [], omitted = [], sharedByCategory = {};
    let shared = 0;
    for (const id of new Set([...left.keys(), ...right.keys()])) {
        const a = left.get(id), b = right.get(id);
        // A shortcut and its individual controls cover the same bits.
        // Count the individual readings once and identify exactly which
        // one changed, even when a preset now happens to match.
        if ((a || b).combined) continue;
        const present = f => f && f.original && !f.missing.length;
        if (!present(a) && !present(b)) continue;
        let reason;
        if (!present(a)) reason = 'Comparison only';
        else if (!present(b)) reason = 'Baseline only';
        else if (a.bindings.length !== b.bindings.length || !a.bindings.every((c, i) => sameField(c, b.bindings[i])))
            reason = 'Different definitions';
        else if (a.original === b.original && (a.original === 'Custom value' || a.mixed || b.mixed))
            reason = 'Check individual fields';
        if (reason) {
            omitted.push({ id, title: (a || b).title, reason });
            continue;
        }
        shared++;
        sharedByCategory[a.category] = 1 + (sharedByCategory[a.category] || 0);
        if (a.original === b.original) continue;
        changes.push({ id: a.id, title: a.title, category: a.category, effect: a.effect, condition: a.condition,
            before: a.original, after: b.original, fields: a.bindings.map(c => c.field.name),
            beforeColor: a.swatches && a.swatches[a.original], afterColor: b.swatches && b.swatches[b.original],
            locations: a.bindings.map((c, i) => ({
                module: c.module, cafd: c.read.image.cafd, ecu: c.read.addr, function: c.field.name,
                address: c.field.at, mask: c.field.mask, width: c.field.width, order: c.field.order,
                before: c.raw, after: b.bindings[i].raw
            })) });
    }
    return { shared, sharedByCategory, changes, omitted };
}

module.exports = { categories, definitions, resolveOptions, groups, coverage, numberFor, permits,
    availability, describeChoice, compareSettings, compareItems };
