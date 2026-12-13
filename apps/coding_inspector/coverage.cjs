'use strict';

// Rebuild with node apps/coding_inspector/coverage.cjs or add --check.
// This is a developer report. No vehicle archive or network access needed.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = process.env.CODING_INSPECTOR_JS || __dirname;
const Catalog = require(path.join(root, 'catalog'));
const Maps = require(path.join(root, 'definitions'));
const Evidence = require(path.join(root, 'option-evidence'));
const { categories } = require(path.join(root, 'options'));
const N = require(path.join(root, 'ncd'));
const code = s => '\x60' + s + '\x60';
const link = (text, url) => '[' + text + '](<' + url + '>)';
const unique = a => Array.from(new Set(a));
const editable = c => ['conditional', 'custom'].includes(c.kind);
const status = rows => rows.every(editable) ? 'complete' : rows.some(editable) ? 'partial' : 'unresolved';
const titles = { complete: 'Complete', partial: 'Partial', unresolved: 'Unresolved' };
const total = (rows, key) => rows.filter(row => row.status === key).length;
const kinds = [
    ['conditional', 'In definition'], ['custom', 'Custom'], ['read-only', 'Read-only'], ['unresolved', 'Unverified']
];

function choices(feature, parts, values, direct) {
    return values.map(value => {
        const aliasOf = feature.choiceAliases && feature.choiceAliases[value];
        const kind = Evidence.staticChoice(parts, aliasOf || value, direct);
        return { value, aliasOf, kind };
    });
}

function analyze(feature) {
    const instances = Evidence.expand(feature);
    const targets = instances.flatMap(Evidence.partsFor);
    const values = choices(feature, targets, feature.choices, false);
    const entries = (feature.parts || []).filter(p => feature.sources.includes(p.id)).map(part => {
        const parts = feature.parts.length === 1 ? targets : [part];
        const resolved = choices(feature, parts, part.choices, true);
        return { part, targets: parts, choices: resolved, status: status(resolved) };
    });
    return { feature, targets, instances, choices: values, entries, status: status(values) };
}

const features = Catalog.map(analyze);
const published = features.flatMap(f => f.entries);
const sourceChoices = published.flatMap(p => p.choices);
const ownerChoices = features.flatMap(f => f.choices);
const additions = Maps.extras.map(analyze);
const sections = unique(published.map(r => r.part.section));
assert.equal(sections.length, 28);
assert.equal(published.length, 105);
assert.equal(new Set(published.map(r => r.part.id)).size, 105);
assert.equal(sourceChoices.length, 459);
assert.equal(features.length, 99);
assert.equal(ownerChoices.length, 448);
for (const r of features.concat(additions)) {
    if (r.status !== 'complete') assert(Evidence.gaps[r.feature.id], 'Explain missing choices for ' + r.feature.id);
    for (const p of r.targets) assert(Evidence.forPart(p).length <= 1, 'Ambiguous static definition for ' + p.id);
}

function corresponding(targets) {
    return targets.flatMap(p => Evidence.forPart(p).map(c => Evidence.describe(c, p)));
}

function location(f) {
    const ecu = f.ecu == null ? '' : ' @ 0x' + N.hex(f.ecu);
    return code(f.module + ecu) + ' ' + code(f.cafd.slice(5)) + ' · ' + code(f.function) +
        ' ' + code(f.address + '/' + f.mask) + (f.inspectOnly ?
            ' · Raw only ' + f.factoryValues.map(n => code('0x' + N.hex(n))).join(', ') : '');
}

function labels(choices) {
    return kinds.map(([kind, name]) => {
        const list = choices.filter(c => c.kind === kind);
        return list.length ? '**' + name + '** · ' + list.map(c => c.value +
            (c.aliasOf ? ' (= ' + c.aliasOf + ')' : '')).join(', ') : '';
    }).filter(Boolean).join('<br>');
}

function links(feature, fields) {
    const refs = unique((feature.references || []).concat(...fields.map(f => f.links || []))
        .filter(url => url && !url.startsWith('https://bimmercode.app/vehicles/g15/#')));
    return refs.map((url, i) => link(i + 1, url)).join(' ');
}

function row(features, entry) {
    const f = features.feature, item = entry || features;
    const fields = corresponding(item.targets);
    const where = unique(fields.map(location));
    if (f.equipment) {
        const { id, cafd, test } = f.equipment;
        where.push('Equipment only · ' + code(cafd.slice(5)) + ' · ' + code(id) + ' ' +
            code(N.address(test.address) + '/' + N.hex(test.mask)));
    }
    const reference = entry ? link(code(entry.part.id), entry.part.url) : code(f.id);
    const detail = entry && entry.part.condition;
    const condition = unique([detail, f.condition, f.excludedVariants && 'Excludes ' + f.excludedVariants.join(', ') + '.']
        .filter(Boolean)).join(' ');
    const incomplete = features.status !== 'complete' && Evidence.gaps[f.id];
    const count = item.choices.filter(editable).length + '/' + item.choices.length;
    const quantity = entry ? ' · ' + code(entry.part.module) + ' · ' + entry.part.section :
        features.instances.length > 1 ? ' · Driver and passenger' : '';
    const effect = '**' + f.title + '**<br>' + f.effect;
    const references = links(f, fields);
    const evidence = where.length ? where.join('<br>') : 'No verified complete binding';
    const blocked = entry && features.status === 'unresolved' && entry.status !== 'unresolved';
    const notes = Object.entries(f.choiceConditions || {}).map(([label, note]) => '**' + label + '** · ' + note);
    for (const [heading, , detail] of f.profile && f.profile.notes || [])
        notes.push('**' + heading + '** · ' + detail);
    const limits = [condition, blocked && 'One required part is missing.', incomplete, ...notes].filter(Boolean).join('<br>');
    const cells = [effect + '<br>' + reference + quantity, '**' + titles[item.status] + ' ' + count + '**<br>' +
        labels(item.choices), evidence + (references ? '<br>References ' + references : ''), limits];
    return '| ' + cells.map(c => c.replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ') + ' |';
}

function table(lines, rows, published) {
    for (const [key, title] of categories) {
        const items = rows.filter(r => r.feature.category === key);
        if (!items.length) continue;
        lines.push('### ' + title, '', '| Setting and effect | Choices | Location and sources | Requirements and open questions |',
            '| --- | --- | --- | --- |');
        for (const feature of items) {
            if (published) for (const entry of feature.entries) lines.push(row(feature, entry));
            else lines.push(row(feature));
        }
        lines.push('');
    }
}

function generate() {
    const lines = [
        '# Coding Inspector coverage for the iDrive 7 8 Series', '',
        'The [published 8 Series list](https://bimmercode.app/vehicles/g15/) was checked on December 13, 2026 UTC. ' +
            'It includes the G14, G15, G16, F91, F92 and F93. This report measures known draft encodings across that list. ' +
            'It does not measure fitted equipment or promise a physical result. See the [offline validation](README.md#offline-validation) for results from archived files.', '',
        'Beyond that list, [additional controls](#additional-controls) cover ' + additions.length + ' behaviors, or ' +
            additions.reduce((n, r) => n + r.instances.length, 0) + ' controls when split by seat, plus up to 22 cabin lighting zones. ' +
            'The [community guide](CODING_INSPECTOR_COMMUNITY.md) explains the headlight profiles, COMFORT PLUS, Assisted Driving View and other examples. ' +
            'Open **Customize → Find a setting** to see unavailable options as well as editable ones.', '',
        '| Counting method | Complete | Partial | Unresolved | Total |',
        '| --- | ---: | ---: | ---: | ---: |'
    ];
    for (const [title, rows] of [['Published entries in ' + sections.length + ' sections', published],
        ['Owner settings, counting a combined setting once', features]]) {
        lines.push('| ' + title + ' | ' + ['complete', 'partial', 'unresolved'].map(k => total(rows, k)).join(' | ') +
            ' | ' + rows.length + ' |');
    }
    lines.push('', '| Choice labels | In definition | Custom | Read-only | Unverified | Total |',
        '| --- | ---: | ---: | ---: | ---: | ---: |');
    for (const [name, rows] of [['Published', sourceChoices], ['Owner', ownerChoices]]) {
        lines.push('| ' + name + ' | ' + kinds.map(([k]) => rows.filter(r => r.kind === k).length).join(' | ') +
            ' | ' + rows.length + ' |');
    }
    const usesCustom = published.filter(r => r.status === 'complete' && r.choices.some(c => c.kind === 'custom')).length;
    lines.push('', 'Of the ' + total(published, 'complete') + ' complete published entries, ' + usesCustom +
        ' use at least one custom number. These include relative siren presets inferred from other BMW models. ' +
        'The exact siren software lists only Normal for pitch and duration.', '', '## Reading the tables', '',
        '- **In definition** means the unshifted number appears in at least one condition for the exact CAFD. Expert flags listed codes explicitly excluded from automatic selection for G015. Other codes may still have unresolved conditions. A field name or meaning may depend on a related model, recipe or owner report.',
        '- **Custom** means a documented example or numeric scale supports a draft outside that set. **Read-only** preserves an observed label. **Unverified** needs more evidence. Only the first two contribute to the mapped fraction.',
        '- The location is the module, exact CAFD, function, record address and mask. Use Expert → Coding files → Option guide for individual codes, fitted-equipment checks and a JSON export with per-choice sources.',
        '- Body style, configuration flags, compatible software, complete data and prerequisites still apply. A complete published row can be one part of a blocked setting. For example, lane change assistance also needs the missing SAS2 part.',
        '- Automatic seat heating combines the body controller and two iDrive fields. The ventilation bits are preserved. The driver and passenger memory controls are counted once here and separately when evaluating a source. The two engine controllers must agree. The brief fuel reminder has two unit labels for one code.', '',
        '## Published entries', '');
    table(lines, features, true);
    lines.push('## Additional controls', '',
        'There are ' + additions.length + ' additional behaviors, or ' +
        additions.reduce((n, r) => n + r.instances.length, 0) + ' individually addressable choices after splitting the front seats. ' +
        'The ambient palette adds up to 22 more zone controls when the selected file has a recognized library and profile table. ' +
        'The [lighting editor](README.md#interior-lighting) also handles individual lamp records. ' +
        'A separate [speaker draft](README.md#speaker-lighting) can copy eligible complete colors from the same file. ' +
        'Routing and individual speaker words remain read-only.', '');
    table(lines, additions, false);
    lines.push('---', '', 'Generated by [coverage.cjs](coverage.cjs) from the catalog and exact field definitions. Run ' +
        code('node apps/coding_inspector/coverage.cjs --check') + ' from the repository root to check for drift.', '');
    return lines.join('\n');
}

if (require.main === module) {
    const file = path.join(__dirname, 'CODING_INSPECTOR_COVERAGE.md');
    const text = generate();
    if (process.argv.includes('--check')) assert.equal(fs.readFileSync(file, 'utf8') === text, true, 'Regenerate the coverage report.');
    else fs.writeFileSync(file, text);
    console.log(text.split('\n').slice(6, 15).join('\n'));
}

module.exports = { generate, features, published, sourceChoices, ownerChoices, additions };
