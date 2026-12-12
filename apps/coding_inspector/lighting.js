'use strict';

const Ambient = require('./ambient');
const N = require('./ncd');
const { row, menu } = require('./menu');
const { when } = require('./session');

function layerRow(nav, layer) {
    const title = 'Layer ' + layer.number + (layer.role ? ' · ' + layer.role : '');
    const open = () => {
        const rows = layer.words.map((w, i) => row(['Red', 'Green', 'Blue'][i], '0x' + w));
        rows.push(row('Record address', N.address(layer.address)), row('LIN route', '0x' + layer.route));
        const info = layer.white ? 'The stored speaker white is calibrated differently from cabin white.' :
            'The swatch uses the low bytes. The original tagged words are shown below.';
        if (layer.saved) rows.push(row('Saved speaker reading', layer.saved));
        nav.push(() => menu(title, info + '\nPhysical lamp positions are unconfirmed. These values are read-only.', rows));
    };
    return Object.assign(row(title, layer.white ? 'White · ' + layer.rgb : layer.rgb, open), {
        id: 'speaker/' + layer.number, swatch: layer.swatch, help: layer.words.join('  ')
    });
}

function speakerPreset(nav, table, preset) {
    const note = table.known ? 'Routing matches the G15 reference. Speaker roles are inferred.' :
        'Speaker routing is unconfirmed. Layer numbers describe data only.';
    nav.push(() => menu(preset.title + ' · Speaker lighting', note + '\nRead-only · Select a layer to inspect its words.',
        preset.layers.map(layer => layerRow(nav, layer))));
}

function openSpeakers(nav, table) {
    const rows = table.presets.map(p => {
        const rowData = row(p.title, '6 layers', () => speakerPreset(nav, table, p));
        if (table.known) rowData.bands = p.layers.slice(0, 3).map(l => l.swatch);
        return rowData;
    });
    const description = table.known ? 'Swatches show the first three routed layers. Actual colors can differ.' :
        'The six stored layers are available even when the speaker hardware is unknown.';
    nav.push(() => menu('Speaker lighting', 'RAM · Read-only · Muting audio can turn speaker lighting off.\n' + description, rows));
}

// A different BDC revision holds the 11 selectable presets. Keep these
// six-byte mode indications separate, including when all channels are 00.
function setupRow(inspect, image) {
    const data = Ambient.master(image);
    if (!data) return null;
    const nav = inspect.nav;
    const hex = n => '0x' + N.hex(n);
    const mode = require('./fdl-notes').lightingMode[N.hex(data.mode)] || hex(data.mode);
    const open = () => {
        const Fdl = require('./fdl'), map = require('./definitions').builtInMap(image);
        const fields = Array.from(Fdl.positions(map, 0x307300));
        const link = (label, at, mask, value) => {
            const f = fields.find(p => p.at === at && p.width === 1 && p.mask === mask);
            const display = f && require('./fdl-notes').describe(f.note, N.hex(value));
            return Object.assign(row(label, display ? display + ' · ' + hex(value) : hex(value),
                f ? () => Fdl.details(inspect, image, f, null, map, true) : undefined), { help: N.address(at) });
        };
        const channels = e => {
            const labels = ['Red', 'Green', 'Blue'];
            const list = e.ambient.concat(e.group).map((v, i) =>
                link((i < 3 ? 'Ambient · ' : 'Group 0 · ') + labels[i % 3], e.at + i, 255, v));
            nav.push(() => menu(e.title + ' · Stored channels',
                'Read-only · The definition lists only 00 for each channel. Physical effects are unconfirmed.', list));
        };
        const events = () => nav.push(() => menu('Drive mode indications',
            'Potential temporary indications, separate from the cabin palette. Some modes may be absent.\n' +
            'Ambient / group 0 · Each triplet is in red, green, blue order.',
            data.events.map(e => row(e.title, N.byteText(e.ambient) + ' / ' + N.byteText(e.group), () => channels(e)))));
        const rows = [
            link('Interior lighting mode', 0x307301, 255, data.mode),
            link('Drive mode lighting layer', 0x307333, 255, data.layer),
            row('Drive mode indications', data.nonzero ? data.nonzero + ' with data' : 'All channels zero', events),
            link('Door-opening color sweep', 0x307332, 1, data.door),
            link('Lighting brightness control', 0x307336, 255, data.brightness)
        ];
        const info = 'BDC_BODY3 · 7083 · Group 3073 · Read-only\n' +
            'For the 11 cabin presets, open the 51DD file. Speaker colors are in RAM 4224.';
        nav.push(() => menu('Cabin lighting setup', info, rows));
    };
    return row('Cabin lighting setup', mode, open);
}

// Follow the file's actual zero-based indexes, including unused records.
// No Customize draft or palette selection is folded into this inspection.
function cabinRow(nav, image, kind, side) {
    const table = Ambient.cabin(image);
    if (!table) return null;
    const presets = kind === 'presets';
    const title = (side ? side + ' · ' : '') + (presets ? 'Stored preset zones' : 'Stored color slots');
    function slotDetails(slot, assignment) {
        const name = 'Slot ' + slot.index;
        const heading = assignment ? assignment.preset + ' · ' + assignment.zone : name;
        const rows = slot.lamps.map((lamp, i) => {
            const label = slot.index < 6 ? lamp.title : 'Lamp record ' + (i + 1);
            const address = N.address(lamp.address);
            const open = () => nav.push(() => menu(label, name + ' · Original record from this file', [
                row('Lamp type', '0x' + N.hex(lamp.type)), row('RGB address', address),
                ...['Red', 'Green', 'Blue'].map((n, j) => {
                    const v = lamp.rgb.slice(j * 2 + 1, j * 2 + 3);
                    return row(n, parseInt(v, 16) + ' · 0x' + v);
                }), row('Control byte', '0x' + N.hex(lamp.control))
            ]));
            return Object.assign(row(label, lamp.rgb, open), { swatch: lamp.swatch, help: address });
        });
        if (assignment) rows.push(row('Zone address', N.address(assignment.address)));
        rows.push(row('Linked zones', String(slot.uses.length), slot.uses.length ? () =>
            nav.push(() => menu(name + ' · Linked zones', 'Individual lamps can serve different zones.',
                slot.uses.map(zone => row(zone, '')))) : undefined));
        const scope = slot.index < 6 ? 'Lamp names are inferred.' : 'This slot may serve other lighting events.';
        nav.push(() => menu(heading, name + ' · ' + slot.summary + ' · Read-only\n' + scope +
            ' Screen colors are approximate.', rows));
    }
    const list = presets ? table.assignments : table.slots;
    function describe(entry) {
        const slot = table.slots[entry.index], name = 'Slot ' + entry.index;
        const label = presets ? entry.preset + ' · ' + entry.zone : name;
        if (!slot) return row(label, 'Unknown slot ' + entry.index);
        const value = (presets ? name + ' · ' : '') + slot.summary;
        const link = () => slotDetails(slot, presets ? entry : null);
        return Object.assign(row(label, value, link), {
            bands: slot.lamps.map(lamp => lamp.swatch),
            help: presets ? N.address(entry.address) : slot.uses.length + ' linked zones'
        });
    }
    const open = () => nav.push(() => menu(title, 'Stored values · Slot numbers start at zero.\n' +
        'Open a slot for individual RGB records and the preset zones that reference it.', list.map(describe)));
    return row(title, String(list.length), open);
}

function zonePair(draft, n) {
    const prefix = 'AMBIENT_PROFILE_' + n + '_';
    const pair = ['UPPER', 'LOWER'].map(zone => draft.items.get(prefix + zone));
    return pair.every(item => item && (item.ready || item.known && !item.missing.length)) ? pair : null;
}

// Customize uses the current draft's zone choices. The RAM values come only
// from this same selected source and stay independent of all cabin edits.
function preview(customize) {
    const { nav, session } = customize;
    const table = () => {
        const reads = Array.from(session.reads.values()).filter(r => r.image.cafd === Ambient.RAM);
        if (reads.length !== 1) return null;
        const variant = (customize.draft.items.get('ALEV4_REDUCED_ON_DRIVE') || {}).variant;
        const read = reads[0], data = Ambient.speakers(read.image, variant);
        if (data && read.at && (!read.fresh || read.observation !== session.observation)) {
            data.saved = when(read.at);
            for (const preset of data.presets) for (const layer of preset.layers) layer.saved = data.saved;
        }
        return data;
    };
    const missing = () => menu('Lighting preview', 'The selected read no longer has these presets.',
        [row('Back to settings', '', () => nav.pop())]);
    function openPreset(n) {
        nav.push(() => {
            const draft = customize.draft, pair = zonePair(draft, n);
            if (!pair) return missing();
            const ram = table();
            const rows = pair.map(item => {
                const label = item.zone + ' cabin lights', chosen = draft.proposed(item);
                const r = item.ready || draft.get(item.id) ? customize.option(item) :
                    { id: item.id, swatch: item.swatches[chosen], value: chosen };
                r.label = label;
                if (!draft.get(item.id) && item.rgb[chosen]) r.value = chosen + ' · ' + item.rgb[chosen];
                r.help = customize.savedHint(item, item.ready ?
                    'Only this zone changes. Other presets and speaker colors keep their own values.' :
                    'This zone has no other recognized color in the selected file.');
                return r;
            });
            if (ram) {
                const preset = ram.presets[n - 1];
                if (ram.known) rows.push(...preset.layers.slice(0, 3).map(layer => {
                    const r = layerRow(nav, layer);
                    r.help = (ram.saved ? 'Saved · ' + ram.saved + ' · ' : '') +
                        'Read-only speaker values. The lamp positions are inferred from G15 routing.';
                    return r;
                }));
                rows.push(row('All speaker layers', ram.saved ? 'Saved · ' + ram.saved : 'Read-only',
                    () => speakerPreset(nav, ram, preset)));
            } else rows.push(row('Speaker lighting', 'No matching read'));
            return customize.header(menu(pair[0].preset, 'Swatches approximate the recorded colors.', rows));
        }, { category: 'interior' });
    }
    nav.push(() => {
        const draft = customize.draft, rows = [];
        for (let n = 1; n <= 11; n++) {
            const pair = zonePair(draft, n);
            if (!pair) continue;
            const colors = pair.map(f => draft.proposed(f));
            const edits = pair.map(f => draft.get(f.id)).filter(Boolean);
            const label = pair[0].preset + (edits.some(e => draft.status(e) !== 'pending') ?
                ' · Check change' : edits.length ? ' · Edited' : '');
            rows.push(Object.assign(row(label, colors.join(' / '), () => openPreset(n)), {
                id: 'preset/' + n, bands: pair.map((f, i) => f.swatches[colors[i]]),
                help: customize.savedHint(pair[0], 'Upper / lower cabin colors · Open to inspect both zones and speaker lighting.')
            }));
        }
        return rows.length ? customize.header(menu('Lighting preview',
            'Upper / lower cabin colors · Open a preset to check the speaker lights or revise a zone.', rows)) : missing();
    }, { category: 'interior' });
}

function compareRow(nav, result) {
    const speaker = result.kind === 'speakers', changes = result.changes;
    const title = speaker ? 'Speaker color records' : 'Cabin lamp records';
    const routed = changes.filter(c => c.routed).length;
    const info = !speaker ? 'Lamp values only. Preset assignments are compared in settings.' :
        result.routingConfirmed ? routed + ' routed · ' + (changes.length - routed) + ' with no assigned nodes. Positions are inferred.' :
            'Routing is unconfirmed. The six layers describe stored data only.';
    function detail(c) {
        const rows = [];
        for (const [label, side] of [['Baseline', c.before], ['Comparison', c.after]]) {
            rows.push(Object.assign(row(label, side ? side.rgb : 'No record'), { swatch: side && side.swatch }));
            if (!side) continue;
            if (speaker) rows.push(row(label + ' words', side.words.join('  ')), row(label + ' route', '0x' + side.route));
            else if (side.references.length) rows.push(row(label + ' zones', String(side.references.length),
                () => nav.push(() => menu(label + ' zones', 'These zones reference this slot. Individual lamps can differ.',
                    side.references.map(name => row(name, ''))))));
            else rows.push(row(label + ' zones', 'No linked presets'));
        }
        nav.push(() => menu(c.title, c.address + ' · ' + (result.routingConfirmed ? c.before.role : 'Stored lamp data') +
            '\nScreen colors are approximate. Compare the full records below.', rows));
    }
    const open = () => nav.push(() => menu(title, 'Baseline → comparison · ' + result.shared + ' shared records\n' + info,
        changes.map(c => {
            const a = c.before, b = c.after;
            const value = !a ? 'Added · ' + b.rgb : !b ? 'Removed · ' + a.rgb :
                a.rgb === b.rgb ? 'Tags changed' : a.rgb + ' → ' + b.rgb;
            return Object.assign(row(c.title, value, () => detail(c)), {
                id: c.address, bands: a && b ? [a.swatch, b.swatch] : undefined,
                swatch: !a || !b ? (a || b).swatch : undefined,
                help: result.routingConfirmed ? a.role : c.address
            });
        })));
    return Object.assign(row(title, changes.length + ' changed', changes.length ? open : undefined), { help: info });
}

module.exports = { openSpeakers, preview, compareRow, cabinRow, setupRow };
