'use strict';

const Ambient = require('./ambient');
const Fields = require('./fields');
const { digest } = require('./library');
const { row, menu } = require('./menu');
const N = require('./ncd');
const { Draft, Planner } = require('./planner');

// Tagged speaker records are not the BDC's RGB palette. A record is usable
// only when the complete six bytes also occur on a routed layer of this file.
// Never manufacture a tag or borrow a color from an inactive layer.
const records = [
    ['W', 'White',  '017801D20190'],
    ['B', 'Bronze', '05D7056E0514'],
    ['O', 'Orange', '0293021A0201'],
    ['U', 'Blue',   '0300032003FE'],
    ['G', 'Green',  '071007FE0732'],
    ['L', 'Lilac',  '0678063C06FE']
];

// Only for 4224_018_002_161 with the verified routing shape. All three
// words must co-occur at a common assignment index in the target layer.
// Preserve 2/2 (mixed tags), 6/3 (unaligned white), 11/3 (white only).
// Matching indexes alone cannot establish the effect on the installed lamps.
const all = 'WBOUGL', color = 'BOUGL';
const permitted = [
    [color, color, all], [all, '', all], [color, color, all],
    [all, color, all], [all, all, all], [color, color, ''],
    [all, color, all], [color, color, all], [all, color, all],
    [color, color, all], ['WBGL', color, '']
];

function planFor(image, variant) {
    const table = Ambient.speakers(image, variant);
    if (!table || !table.known) return null;
    const entries = [], sources = new Map();
    const presets = table.presets.map((preset, p) => {
        const layers = preset.layers.slice(0, 3).map((layer, i) => {
            const original = layer.words.join(''), allowed = permitted[p][i];
            const match = records.find(([id, , value]) => value === original && allowed.includes(id));
            const entry = { at: layer.address, preset: preset.title, number: p + 1, layer, original, allowed,
                reason: !allowed ? 'This layer has a special assignment. Its original words stay together.' :
                    !match ? 'The complete color record in this layer is unrecognized.' : '' };
            if (match && !sources.has(original)) {
                const [id, name] = match;
                sources.set(original, { id, name, value: original, words: layer.words, rgb: layer.rgb,
                    swatch: layer.swatch, from: { preset: preset.title, number: p + 1, layer: layer.number,
                        address: N.address(layer.address) } });
            }
            entries.push(entry);
            return entry;
        });
        return { title: preset.title, layers };
    });
    const colors = records.map(([, , value]) => sources.get(value)).filter(Boolean);
    for (const e of entries) {
        e.options = e.reason ? [] : colors.filter(c => e.allowed.includes(c.id));
        if (!e.reason && e.options.length < 2) e.reason = 'This file has no other matching color for this layer.';
    }
    const targets = entries.filter(e => !e.reason);
    if (!targets.length) return null;
    // A shortcut for three individually valid copies. A special or
    // unknown layer rules out the entire shortcut for that preset.
    for (const p of presets) p.common = p.layers.length === 3 && p.layers.every(e => !e.reason) ?
        colors.filter(c => p.layers.every(e => e.options.includes(c))) : [];
    const key = digest(JSON.stringify(['speaker-colors-v1', image.cafd, permitted, records.map(r => [r[0], r[2]])]));
    const validate = pairs => {
        const next = new Map();
        for (const pair of pairs) {
            if (!Array.isArray(pair) || pair.length !== 2 || next.has(pair[0])) throw new Error('Invalid speaker entry.');
            const [at, value] = pair, target = targets.find(e => e.at === at);
            if (!target || target.original === value || !target.options.some(c => c.value === value))
                throw new Error('This complete speaker record is unavailable for the selected layer.');
            next.set(at, value);
        }
        return next;
    };
    function matchLayers(saved, preset, value) {
        if (!presets.includes(preset) || !preset.common.length ||
            (value !== null && !preset.common.some(c => c.value === value)))
            throw new Error('This color is unavailable for one or more speaker layers.');
        const next = validate(saved);
        for (const e of preset.layers) {
            if (value === null || value === e.original) next.delete(e.at);
            else next.set(e.at, value);
        }
        return next;
    }
    // The generic planner sees individual words only during projection.
    // Storage, validation, undo and review always operate on whole layers.
    function report(selections) {
        const values = validate(selections);
        const descriptor = Ambient.mapFor(image), lookup = new Map();
        for (const f of descriptor.fields) lookup.set(f.address, f);
        const layers = [], changes = new Map();
        for (const e of targets) {
            for (let i = 0; i < 3; i++) {
                const field = lookup.get(e.at + i * 2);
                field.values = {};
                for (const option of e.options) field.values[parseInt(option.words[i], 16)] = option.name;
            }
            if (!values.has(e.at)) continue;
            const c = sources.get(values.get(e.at));
            layers.push({ preset: e.preset, number: e.number, layer: e.layer.number, address: N.address(e.at),
                route: '0x' + e.layer.route, originalWords: e.layer.words, proposedWords: c.words, copiedFrom: c.from,
                original: e.layer.rgb, proposed: c.rgb, color: c.name });
            for (let i = 0; i < 3; i++) {
                if (c.words[i] !== e.layer.words[i]) changes.set(e.at + i * 2, parseInt(c.words[i], 16));
            }
        }
        const json = JSON.stringify(descriptor);
        const map = Fields.parseMap(json);
        map.sha256 = digest(json);
        const draft = new Draft(image, map, new Map());
        const pairs = [];
        for (const [i, field] of map.fields.entries()) {
            if (changes.has(field.at)) pairs.push([i, changes.get(field.at)]);
        }
        draft.restore(pairs);
        return Object.assign(draft.report(), { kind: 'speaker-color-draft', layers, references: Ambient.speakerReferences,
            scope: 'Speaker colors only. Complete records from the original file. Lamp positions and perceived colors are unconfirmed. ' +
                'Routing, inactive layers, cabin colors and other drafts stay separate.' });
    }
    return { key, presets, targets, sources, validate, matchLayers, report };
}

function openSpeakerEditor(nav, image, store, output) {
    const plan = planFor(image);
    if (!plan) { nav.message('No eligible speaker colors in this file.'); return; }
    const id = image.info.id, file = (image.info.sha256 || id).slice(0, 8);
    let saved;
    try { saved = plan.validate(store().loadDraft(id, plan.key)); }
    catch (error) {
        nav.confirm({ heading: 'Couldn’t read the speaker draft', subtitle: 'File ' + file,
            note: 'Keep the draft to try again, or discard just this file’s speaker colors.',
            actions: [{ label: 'Keep draft', run: () => 'close' }, { label: 'Discard speaker draft', run: () => {
                store().saveDraft(id, plan.key, new Map());
                nav.pop();
                openSpeakerEditor(nav, image, store, output);
            } }] });
        return;
    }
    function save(next) {
        const valid = plan.validate(next);
        try { store().saveDraft(id, plan.key, valid); }
        catch (error) { throw new Error('Couldn’t save the speaker draft. Try again.'); }
        saved = valid;
    }
    const current = e => plan.sources.get(saved.get(e.at) || e.original);
    const swatch = e => (current(e) || e.layer).swatch;
    const label = e => 'Layer ' + e.layer.number;
    function edit(e, reviewing) {
        const options = e.options.map(c => ({ value: c.value, label: c.name + ' · ' + c.rgb,
            original: c.value === e.original, swatch: c.swatch,
            help: (c.value === e.original ? 'Original record' : 'From ' + c.from.preset + ', layer ' + c.from.layer) +
                ' · ' + c.words.join('  ') }));
        nav.radio(e.preset + ' · ' + label(e), options, current(e).value, value => {
            if (current(e).value !== value) {
                const next = new Map(saved);
                if (value === e.original) next.delete(e.at);
                else next.set(e.at, value);
                save(next);
            }
            nav.pop();
            if (reviewing && !saved.size) nav.pop();
        }, 'Copy a complete color from this file. Speaker positions are inferred.');
    }
    function layerRow(e, reviewing) {
        const title = reviewing ? e.preset + ' · ' + label(e) : label(e) + ' · ' + e.layer.role;
        const before = plan.sources.get(e.original), now = current(e);
        const value = e.reason ? e.layer.rgb + ' · Read-only' :
            saved.has(e.at) ? before.name + ' → ' + now.name : now.name + ' · ' + now.rgb;
        return Object.assign(row(title, value, e.reason ? undefined : () => edit(e, reviewing)), {
            id: e.at, swatch: swatch(e), help: e.reason || 'Original words · ' + e.layer.words.join('  ')
        });
    }
    function review() {
        nav.push(() => {
            const rows = plan.targets.filter(e => saved.has(e.at)).map(e => layerRow(e, true));
            rows.push(row('Field and byte details', '', () => new Planner(nav, output, store).review(plan.report(saved))),
                row('Export speaker draft', 'JSON', () => {
                    const report = plan.report(saved);
                    output('speaker-colors', () => [JSON.stringify(report, null, 2) + '\n']);
                }),
                row('Discard speaker draft', '', () => nav.confirm({
                    heading: 'Discard speaker colors for this file?', subtitle: 'File ' + file,
                    note: 'Your original file, cabin colors and other drafts stay on this device.',
                    actions: [{ label: 'Keep edits', run: () => 'close' }, { label: 'Discard speaker edits', run: () => {
                        save(new Map());
                        nav.pop();
                        nav.pop();
                        nav.message('Speaker edits removed.', true);
                    } }]
                })));
            const page = menu('Review speaker colors', 'File ' + file + ' · Saved locally · Select a layer to revise or undo.', rows);
            page.limitFocus = saved.size - 1;
            return page;
        }, { continuous: true });
    }
    function page(title, info, rows) {
        const result = menu(title, info, rows);
        if (saved.size) result.action = { label: 'Review speakers (' + saved.size + ')', select: review };
        return result;
    }
    function matchRow(p) {
        const layers = p.layers, changed = layers.some(e => saved.has(e.at));
        const common = p.common.find(c => layers.every(e => current(e) === c));
        const original = p.common.find(c => layers.every(e => e.original === c.value));
        const selected = common ? common.value : changed ? 'mixed' : 'original';
        const names = colors => colors.map(c => c.name).join(' / ');
        const edit = () => {
            const options = p.common.map(c => ({ value: c.value, label: c.name + ' · ' + c.rgb,
                original: c === original, swatch: c.swatch,
                help: 'From ' + c.from.preset + ', layer ' + c.from.layer + ' · ' + c.words.join('  ') }));
            if (!original) options.unshift({ value: 'original', original: true,
                label: names(layers.map(e => plan.sources.get(e.original))), help: 'Restore the three original records.' });
            if (selected === 'mixed') options.unshift({ value: 'mixed', label: names(layers.map(current)),
                help: 'Keep the current draft for these three layers.' });
            nav.radio(p.title + ' · Match layers', options, selected, value => {
                if (value !== selected) save(plan.matchLayers(saved, p, value === 'original' ? null : value));
                nav.pop();
            }, 'A single selection updates all three routed layers of this preset. Other presets stay unchanged.');
        };
        return Object.assign(row('Match all three layers', common ? common.name : 'Different colors', edit),
            { id: 'match', bands: layers.map(swatch), help: 'Only colors available to all three layers are listed.' });
    }
    function openPreset(p) {
        nav.push(() => {
            const rows = p.layers.map(e => layerRow(e, false));
            if (p.common.length) rows.push(matchRow(p));
            return page(p.title + ' · Speakers', 'Each layer uses a complete color record. Lamp positions and swatches are approximate.', rows);
        });
    }
    nav.push(() => page('Plan speaker colors', 'File ' + file + ' · Local speaker draft · To see colors, use Ambient mode and unmute audio.',
        plan.presets.map(p => {
            const count = p.layers.filter(e => saved.has(e.at)).length;
            const available = p.layers.filter(e => !e.reason).length;
            return Object.assign(row(p.title, count ? count + ' edited' : available ? available + ' available' : 'Read-only',
                () => openPreset(p)), { bands: p.layers.map(swatch), help: 'Select a layer to copy a color from the original file.' });
        })));
}

module.exports = { planFor, openSpeakerEditor };
