'use strict';
const Ambient = require('./ambient');
const Fields = require('./fields');
const { digest } = require('./library');
const { row, menu } = require('./menu');
const { hex } = require('./ncd');
const { Draft, Planner } = require('./planner');

const rgb = n => '#' + hex(n, 6);
const number = text => parseInt(text.slice(1), 16);
const common = values => values.every(v => v === values[0]) ? values[0] : null;
const channelText = value => value === null ? 'Mixed' : value + ' · ' + hex(value);
const channels = ['Red', 'Green', 'Blue'];

// Two short radio lists reach every allowed value, including the last
// partial range. Neither moving the controller nor Back commits a value.
function chooseChannel(nav, channel, values, max, choose) {
    const shift = 16 - channel * 8, title = channels[channel];
    const current = common(values.map(n => (n >> shift) & 255));
    const replace = (n, v) => (n & ~(255 << shift)) | (v << shift);
    const ranges = [];
    for (let start = 0; start <= max; start += 16) {
        const end = Math.min(start + 15, max);
        ranges.push({ value: start, label: start + '–' + end + '  ·  ' + hex(start) + '–' + hex(end),
            swatch: rgb(replace(values[0], end)) });
    }
    nav.radio(title + ' · Choose range', ranges, current === null ? null : current & 0xF0, start => {
        const options = [];
        for (let v = start; v <= Math.min(start + 15, max); v++)
            options.push({ value: v, label: channelText(v), swatch: rgb(replace(values[0], v)) });
        nav.radio(title + ' · Choose value', options, current, value => {
            choose(values.map(n => replace(n, value)));
            nav.pop();
            nav.pop();
        }, 'Only the ' + title.toLowerCase() + ' channel changes.');
    }, 'Decimal and hex · Current value ' + channelText(current));
}

function openPalette(nav, image, store, output) {
    const source = Ambient.paletteMapFor(image);
    if (!source) { nav.message('This read has no supported cabin palette.'); return; }
    const { fields, palette, colors, maxChannel } = source;
    const id = image.info.id, file = (image.info.sha256 || id).slice(0, 8);
    // File and layout identify this independent draft. A changed color or
    // translated label must not change its identity or another planner's key.
    const key = digest(JSON.stringify(['cabin-palette-v1', source.cafd, fields.map(f => [f.address, f.width])]));
    const schema = JSON.stringify({ schema: 1, cafd: source.cafd, fields });
    const mapHash = digest(schema);
    const entries = [];
    for (const slot of palette) for (const lamp of slot.lamps) {
        lamp.index = fields.findIndex(f => f.name === lamp.field);
        entries.push({ slot, lamp });
    }
    function restore(pairs) {
        const map = Fields.parseMap(schema);
        map.sha256 = mapHash;
        const draft = new Draft(image, map, new Map()), seen = new Set();
        for (const pair of pairs) {
            if (!Array.isArray(pair) || pair.length !== 2 || seen.has(pair[0])) throw new Error('Invalid palette entry.');
            const [index, value] = pair, choice = draft.choices.find(c => c.index === index);
            if (!choice) throw new Error('Unknown lamp.');
            seen.add(index);
            draft.select(choice, Ambient.allowColor(choice.field, value));
        }
        return draft;
    }

    let draft;
    try { draft = restore(store().loadDraft(id, key)); }
    catch (error) {
        nav.confirm({ heading: 'Couldn’t read the palette draft', subtitle: 'File ' + file,
            note: 'Keep the draft to try again later, or discard just this file’s palette edits.',
            actions: [{ label: 'Keep draft', run: () => 'close' }, { label: 'Discard palette draft', run: () => {
                store().saveDraft(id, key, new Map());
                nav.pop();
                openPalette(nav, image, store, output);
            } }] });
        return;
    }

    function save(selections) {
        // Validate a complete replacement before saving, including all three
        // lamp edits. Publish it to the UI only after the atomic file write.
        const next = restore(selections);
        try { store().saveDraft(id, key, next.selections); }
        catch (error) { throw new Error('Couldn’t save the palette draft. Try again.'); }
        draft = next;
    }
    const original = lamp => number(lamp.rgb);
    const reference = lamp => number(lamp.factory);
    const current = lamp => draft.selections.has(lamp.index) ? draft.selections.get(lamp.index) : original(lamp);
    const color = n => colors.find(c => c.rgb === rgb(n));
    const swatch = n => n === null ? null : (color(n) || {}).swatch || rgb(n);
    const summary = n => n === null ? 'Mixed colors' : (color(n) ? color(n).title + ' · ' : '') + rgb(n);
    function lampRow(slot, lamp, reviewing) {
        const n = current(lamp), label = (reviewing ? slot.title + ' · ' : '') + lamp.title;
        const value = n === original(lamp) ? summary(n) : lamp.rgb + ' → ' + rgb(n);
        return Object.assign(row(label, value, () => edit(slot, [lamp], reviewing)),
            { id: lamp.field, swatch: swatch(n) });
    }

    function edit(slot, lamps, reviewing) {
        const all = lamps.length > 1, title = slot.title + ' · ' + (all ? 'All three lamps' : lamps[0].title);
        let pending = lamps.map(current);
        function choosePreset() {
            const options = colors.map(c => ({ value: number(c.rgb), label: c.title + ' · ' + c.rgb,
                swatch: c.swatch, original: lamps.every(l => l.rgb === c.rgb) }));
            nav.radio('Choose a color', options, common(pending), n => {
                pending = lamps.map(() => n);
                nav.pop();
            }, 'Swatches are approximate. The hex value is the stored RGB color.');
        }
        function commit() {
            const selections = new Map(draft.selections);
            lamps.forEach((lamp, i) => {
                if (pending[i] === original(lamp)) selections.delete(lamp.index);
                else selections.set(lamp.index, pending[i]);
            });
            const changed = lamps.some((l, i) => current(l) !== pending[i]);
            if (changed) save(selections);
            nav.pop();
            if (reviewing && !draft.selections.size) nav.pop();
            if (changed) nav.message(draft.selections.size ? 'Palette draft saved on this device.' : 'Palette edits removed.', true);
        }
        nav.push(() => {
            const value = common(pending), before = common(lamps.map(original)), factory = common(lamps.map(reference));
            const rows = [Object.assign(row('Choose a color', summary(value), choosePreset), { swatch: swatch(value) })];
            channels.forEach((name, i) => {
                const n = common(pending.map(v => (v >> (16 - i * 8)) & 255));
                rows.push(row(name, channelText(n), () => chooseChannel(nav, i, pending, maxChannel, next => { pending = next; })));
            });
            rows.push(row('Use original file values', before === null ? 'Per lamp' : rgb(before), () => { pending = lamps.map(original); }),
                row('Use G15 reference values', factory === null ? 'Per lamp' : rgb(factory), () => { pending = lamps.map(reference); }));
            const page = menu(title, 'RGB 0–' + maxChannel + ' · Back cancels. Save to keep these values in this file’s draft.', rows);
            page.action = { label: 'Save to draft', select: commit };
            return page;
        }, { transient: true, continuous: true });
    }

    function review() {
        nav.push(() => {
            const changed = entries.filter(e => draft.selections.has(e.lamp.index));
            const hint = Ambient.tableHint(draft.report().assignmentChecks, true);
            const rows = changed.map(({ slot, lamp }) => lampRow(slot, lamp, true));
            rows.push(row('Field and byte details', '', () => new Planner(nav, output, store).review(draft.report())),
                row('Export palette draft', 'JSON', () => {
                    const report = draft.report();
                    report.references = Ambient.cabinReferences;
                    report.scope = 'Cabin palette only. Customize and other file edits are separate. Lamp labels are inferred. ' +
                        'The listed zones reference the slot. An individual lamp record may serve only some of them.';
                    report.lamps = changed.map(({ slot, lamp }) => ({ field: lamp.field, slot: slot.title, lamp: lamp.title,
                        slotReferences: slot.uses, original: lamp.rgb, proposed: rgb(current(lamp)) }));
                    output('ambient-palette', () => [JSON.stringify(report, null, 2) + '\n']);
                }),
                row('Discard palette draft', '', () => nav.confirm({
                    heading: 'Discard palette edits for this file?', subtitle: 'File ' + file,
                    note: 'Your original file, Customize choices and other drafts stay on this device.',
                    actions: [{ label: 'Keep edits', run: () => 'close' }, { label: 'Discard palette edits', run: () => {
                        save(new Map());
                        nav.pop();
                        nav.pop();
                        nav.message('Palette edits removed.', true);
                    } }]
                })));
            const page = menu('Review palette', 'File ' + file + ' · Saved locally' +
                (hint ? ' · ' + hint : '') + ' · Select a lamp to revise or undo.', rows);
            page.limitFocus = changed.length - 1;
            return page;
        });
    }

    function page(title, info, rows) {
        const result = menu(title, info, rows);
        if (draft.selections.size) result.action = { label: 'Review palette (' + draft.selections.size + ')', select: review };
        return result;
    }
    function openSlot(slot) {
        nav.push(() => {
            const n = common(slot.lamps.map(current));
            const rows = [Object.assign(row('Set all three lamps', summary(n), () => edit(slot, slot.lamps)),
                { swatch: swatch(n) })].concat(slot.lamps.map(lamp => lampRow(slot, lamp)));
            if (slot.uses.length) rows.push(row('Linked preset zones', String(slot.uses.length), () => nav.push(() =>
                menu(slot.title + ' · Linked zones', 'These zones reference this slot. Each zone can use different lamps.',
                    slot.uses.map(s => row(s, ''))))));
            const note = slot.uses.length ? 'Lamp names are inferred. Editing one lamp leaves other records and speaker lighting alone.' :
                'None of the 11 presets in this file currently uses this slot.';
            return page(slot.title + ' slot', note, rows);
        });
    }
    nav.push(() => page('Cabin color palette', 'File ' + file + ' · Local draft separate from Customize and other file edits.',
        palette.map(slot => {
            const n = common(slot.lamps.map(current));
            const edits = slot.lamps.filter(l => draft.selections.has(l.index)).length;
            const factory = n === null && slot.lamps.every(l => current(l) === reference(l));
            const value = factory ? 'G15 reference' : summary(n);
            return Object.assign(row(slot.title + ' slot', (edits ? edits + ' edited · ' : '') + value, () => openSlot(slot)),
                { id: slot.index, swatch: swatch(factory ? reference(slot.lamps[0]) : n) });
        })));
}

module.exports = { openPalette };
