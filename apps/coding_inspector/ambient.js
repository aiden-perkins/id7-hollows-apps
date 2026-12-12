'use strict';
const N = require('./ncd');
const { profileForCafd } = require('./coding-profiles');
const { identityBytes } = require('./coding-read');

// Two layouts of this BDC revision occur in the saved M850i files. In both,
// 360D selects colors by index. Even the first preset in the working read
// differs from the backup. Never apply one image's color names to another.
const BDC = 'CAFD_000051DD_017_072_004';
const RAM = 'CAFD_00004224_018_002_161';
const MASTER = 'CAFD_00007083_029_060_008';
const LIBRARY = 0x360A00, PROFILES = 0x360D00;
const FIRST_RGB = LIBRARY + 0x23, RECORD_SIZE = 5;
const PRESETS = ['Bronze', 'Bronze and white', 'Orange', 'Orange and white', 'White',
    'Blue', 'Blue and white', 'Green', 'Green and white', 'Lilac', 'Lilac and white'];
const LAMPS = ['Contour strips', 'Footwells', 'Overhead accent'];
const MAX_CHANNEL = 254;

// RGB here is the actual three-byte lamp value. The swatch is an approximate
// screen color. In particular BMW's white calibration looks green as sRGB.
const COLORS = [
    ['White', '#90E090', '#FFFFFF'], ['Bronze', '#D76E14'], ['Orange', '#931A01', '#F65A13'],
    ['Blue', '#0020FE'], ['Green', '#10FE32'], ['Lilac', '#783CFE'],
    ['Red', '#FE0000'], ['Amber', '#FE9900'], ['Yellow', '#FEFE00'], ['Cyan', '#00FEFE'],
    ['Violet', '#6600FE'], ['Purple', '#9800FE'], ['Rose', '#FE0066'], ['Pink', '#FE00CC'],
    ['Bright white', '#FEFEFE']
].map(([title, rgb, swatch]) => ({ title, rgb, swatch: swatch || rgb }));

// The G14/G15 reference puts bronze records before white, but its first
// index points to white. The orange map light differs by one blue step.
// Indexes 6 and higher may serve unrelated events. Never redefine those.
const FIRST = [3, 0, 6, 9, 12, 15, 18, 19, 21, 23, 26, 28];
const COUNTS = [3, 3, 3, 3, 3, 3, 1, 2, 2, 3, 2, 2];
const SPEAKER_REFERENCES = [
    'https://manualsfile.com/product/yvjpkrmxk.html',
    'https://www.bowerswilkins.com/en-us/about-us/collaborations/bmw.html',
    'https://www.bimmerpost.com/goodiesforyou/8/g15/pressrelease/8-series-press-release.pdf#page=10',
    'https://www.bmwclub.ru/threads/kodirovanie-g05-delimsja-opytom.1325229/page-54',
    'https://f92.bimmerpost.com/forums/showthread/1732153/replace-the-stock-hk-sound-system-with-b-amp-w/page/4?p=32185922',
    'https://g05.bimmerpost.com/forums/showthread/1738645/diy-change-ambient-lighting-colors-for-g05-x5-g06-x6-to-new-colors-amp-combos/page/2?p=26458987'
];
const REFERENCES = [
    'https://manualsfile.com/product/yvjpkrmxk.html',
    'https://f92.bimmerpost.com/forums/attachment.php?attachmentid=1948428&d=1543869051#page=21',
    'https://g20.bimmerpost.com/forums/showthread/1789488/bimmercode-expert-mode-cheat-sheet/page/3?p=27166884',
    'https://faq.bmwusa.com/s/article/FAQ-How-do-I-turn-on-and-adjust-the-ambient-lighting-in-my-BMW-0iLTV',
    'https://f90.bimmerpost.com/forums/attachment.php?attachmentid=2528852&d=1613348714#page=10',
    'https://g05.bimmerpost.com/forums/showthread/1738645/diy-change-ambient-lighting-colors-for-g05-x5-g06-x6-to-new-colors-amp-combos?p=26426459',
    'https://g80.bimmerpost.com/forums/showthread.php?p=29553633',
    'https://github.com/shamair28/OpenCAFDMap/blob/76550928254328f60bf3a98bf2a80eb68fe26751/names/BDC_BODY3.tsv#L162-L167'
];

// The exact 51DD CAF's 360A/360D choice 1 matches the G14G15_code1 index,
// reference RGB and preset order. The 12-slot extension occurs in saved
// custom files. The F90 and G05 guides identify lower first, then upper.
// The exact 4224 CAF gives the word locations. OpenCAFDMap provides family
// ensemble names. Physical lamp and RAM layer assignments aren't car-tested.
function block(image, address, size) {
    const span = image.spans.find(s => s.start === address && s.bytes.length === size);
    return span && span.bytes;
}

function matches(image, cafd) {
    if (!image || image.format !== 'srecord' || image.cafd !== cafd || image.headerCafd !== cafd ||
        !Array.isArray(image.spans)) return false;
    const profile = profileForCafd(cafd);
    const identity = profile && block(image, profile.identityDid * 256, 8);
    return identity && identity[0] === 5 && identityBytes(profile).every((b, i) => b === identity[i + 1]);
}

// BDC group 3073 holds the lighting mode and possible mode-change
// indications. The selectable palette and zone assignments live in 51DD.
function master(image) {
    if (!matches(image, MASTER)) return null;
    const data = block(image, 0x307300, 86);
    if (!data) return null;
    const modes = ['Base', 'Traction', 'Comfort', 'Sport', 'Sport Plus', 'Eco', 'Eco Plus', 'Race'];
    const events = modes.map((title, i) => {
        const start = 2 + i * 6;
        return { title, at: 0x307300 + start, ambient: Array.from(data.slice(start, start + 3)),
            group: Array.from(data.slice(start + 3, start + 6)) };
    });
    return { mode: data[1], door: data[50] & 1, layer: data[51], brightness: data[54], events,
        nonzero: events.filter(e => e.ambient.concat(e.group).some(v => v)).length };
}

function layoutFor(image) {
    if (!matches(image, BDC)) return null;
    const data = block(image, LIBRARY, 184), profiles = block(image, PROFILES, 25);
    if (!data || !profiles || profiles[0] !== PRESETS.length || profiles[1] !== 2 || profiles[2] !== 3)
        return null;
    const count = data[1], records = data[33];
    if (data[0] !== 0 || data[32] !== 0 || (count !== 10 && count !== 12) ||
        records !== (count === 10 ? 26 : 30)) return null;
    const slots = [];
    for (let index = 0; index < count; index++) {
        const first = data[index * 2 + 2], size = data[index * 2 + 3];
        if (first !== FIRST[index] || size !== COUNTS[index]) return null;
        const lamps = [];
        for (let i = 0; i < size; i++) {
            const record = first + i, at = 34 + RECORD_SIZE * record;
            const type = data[at], control = data[at + 4];
            if (type !== (index === 6 ? 2 : i + 1) ||
                control !== (index === 6 ? 0xFE : type === 2 ? 0 : 0xFF)) return null;
            const rgb = '#' + data.toString('hex', at + 1, at + 4).toUpperCase();
            lamps.push({ record, rgb, type, control, title: LAMPS[type - 1] });
        }
        slots.push({ index, lamps, uses: [] });
    }
    const assignments = Array.from(profiles.slice(3), (index, offset) => {
        const preset = PRESETS[Math.floor(offset / 2)], zone = offset % 2 ? 'Upper' : 'Lower';
        if (slots[index]) slots[index].uses.push(preset + ' · ' + zone);
        return { preset, zone, offset, index, name: 'LIC_LCI_COLOR_PROFILES_DATA[' + offset + '] · ' + zone };
    });
    return { slots, assignments, records };
}

function validColor(number) {
    return Number.isInteger(number) && number >= 0 && number <= 0xFEFEFE &&
        ((number >> 8) & 255) <= MAX_CHANNEL && (number & 255) <= MAX_CHANNEL;
}

const packed = rgb => parseInt(rgb.slice(1), 16);

function choicesFor(slots) {
    const choices = [], values = {}, swatches = {}, rgb = {}, choiceConditions = {};
    const candidates = [];
    for (const slot of slots) {
        if (slot.index === 6 || (slot.index >= 6 && !slot.uses.length)) continue;
        const value = slot.lamps[0].rgb;
        // A mixed custom color cannot be represented by one honest swatch.
        // Leave it available as the original only, like an unknown index.
        if (!validColor(packed(value)) || !slot.lamps.every((lamp, i) => lamp.rgb === value ||
            (i === 2 && value === '#931A01' && lamp.rgb === '#931A00'))) continue;
        candidates.push({ index: slot.index, value });
    }
    for (const { index, value } of candidates) {
        // One owner choice must resolve to exactly one index in this read.
        if (candidates.some(other => other.index !== index && other.value === value)) continue;
        const known = COLORS.find(c => c.rgb === value);
        const label = known ? known.title : 'Custom ' + value;
        choices.push(label);
        values[index] = label;
        swatches[label] = known ? known.swatch : value;
        rgb[label] = value;
        const lamps = slots[index].lamps;
        if (lamps.length < 3) choiceConditions[label] = 'This slot has no overhead accent record.';
        else if (lamps[2].rgb !== value) choiceConditions[label] = 'The overhead accent uses ' + lamps[2].rgb + '.';
    }
    return { choices, values, swatches, rgb, choiceConditions };
}

function featuresFor(image) {
    const layout = layoutFor(image);
    if (!layout) return [];
    const { choices, swatches, rgb, choiceConditions } = choicesFor(layout.slots);
    if (!choices.length) return [];
    return layout.assignments.map(({ preset, zone, offset, name }) => ({
        id: 'AMBIENT_PROFILE_' + (Math.floor(offset / 2) + 1) + '_' + zone.toUpperCase(),
        sources: [], category: 'interior', modules: ['BDC_BODY3'], field: name,
        title: zone + ' lights · ' + preset,
        effect: 'Sets the ' + zone.toLowerCase() + ' cabin color when you choose ' + preset + ' in iDrive.',
        condition: 'Turn on ambient lighting. Preset names stay the same. Speaker lights can use a separate palette.',
        preset, zone, choices, swatches, rgb, choiceConditions, references: REFERENCES
    }));
}

// Read-only views retain mixed, unreferenced and unknown slots that cannot
// be offered as a single color in Customize. Slot numbers are zero-based.
function cabin(image) {
    const data = layoutFor(image);
    if (!data) return null;
    for (const slot of data.slots) {
        const first = slot.lamps[0].rgb;
        const mixed = slot.lamps.some(l => l.rgb !== first);
        const known = COLORS.find(c => c.rgb === first);
        slot.summary = mixed ? 'Mixed RGB' : known ? known.title : first;
        for (const lamp of slot.lamps) {
            const color = COLORS.find(c => c.rgb === lamp.rgb);
            lamp.swatch = color ? color.swatch : lamp.rgb;
            lamp.address = FIRST_RGB + lamp.record * RECORD_SIZE;
        }
    }
    for (const a of data.assignments) a.address = PROFILES + 3 + a.offset;
    return data;
}

// Friendly interpretations of whole FDL positions. Subfields remain in
// the regular map, so a lamp name can never stand for the entire table.
const cabinTables = [
    { at: LIBRARY, width: 32, mask: 255, name: 'Cabin color index', cabin: 'slots' },
    { at: LIBRARY + 32, width: 152, mask: 255, name: 'Cabin lamp records', cabin: 'slots' },
    { at: PROFILES, width: 3, mask: 255, name: 'Cabin preset dimensions', cabin: 'presets' },
    { at: PROFILES + 3, width: 22, mask: 255, name: 'Cabin preset zones', cabin: 'presets' }
];

// Read-only RAM fields. Each 16-bit word includes a tag and a channel value.
// Neither the six layer numbers nor the 11 × 36-byte table imply that a
// particular grille, logo or even color-capable speaker hardware is installed.
function ramMap(image) {
    if (!matches(image, RAM) || !block(image, 0x300400, 252) || !block(image, 0x300500, 252))
        return null;
    const fields = [];
    PRESETS.forEach((preset, p) => {
        const start = p < 7 ? 0x300400 + p * 36 : 0x300500 + (p - 7) * 36;
        for (let layer = 1; layer <= 6; layer++) {
            const subgroups = [(p + 1) + ' · ' + preset, 'Layer ' + layer];
            for (let channel = 0; channel < 3; channel++) fields.push({
                group: (p < 7 ? '3004' : '3005') + ' · Ambient colors (RAM)',
                subgroups, name: 'AMBIENTE_FARBE_ENSEMBLE_' + (p + 1) + '_LAYER_' + layer + '_' + 'RGB'[channel],
                address: start + (layer - 1) * 6 + channel * 2, width: 2
            });
        }
    });
    return { schema: 1, cafd: RAM, fields };
}

// The 6F1 reference partitions seven LIN nodes into two, four, and one.
// This agrees with B&W's illuminated driver counts and related-model reports.
// Keep the high byte of every word. Tags can differ even within one triplet.
function speakers(image, variant) {
    if (!matches(image, RAM)) return null;
    const profile = profileForCafd(RAM);
    const group = did => block(image, did * 256, profile.blocks.find(b => b[0] === did)[1]);
    const base = group(0x3000), config = group(0x3003);
    const first = group(0x3004), last = group(0x3005);
    if (!first || !last) return null;
    const routing = [0x70000024, 0x7000001b, 0x70000040, 0, 0, 0];
    const routes = routing.map((_, i) => last.readUInt32BE(0x97 + 4 * i));
    const nodes = [2, 2, 1, 2, 2, 1, 1];
    // The node count alone cannot exclude a contradictory assignment in
    // nodes 8–26 or a further route in layers 7–11. A brightness limit in
    // the fourth byte of an unused node is normal, even without a lamp.
    function unused() {
        for (let at = 0x37; at < 0x83; at += 4)
            if (config[at] || (config[at + 1] & 7) || (config[at + 2] & 31)) return false;
        for (let at = 0xaf; at < 0xc3; at += 4)
            if (last.readUInt32BE(at)) return false;
        return true;
    }
    const known = !!((!variant || variant === 'G15') && base && config &&
        (base[0] & 0x0f) === 0 && [2, 3].includes(base[2] >>> 5) &&
        base[1] === 0x16 && (base[3] & 0x1f) === 0x12 && (config[0x15] & 1) &&
        nodes.every((group, i) => config[0x1b + i * 4] === i + 5 &&
            (config[0x1c + i * 4] & 7) === group && (config[0x1d + i * 4] & 31) === i + 5) &&
        config[0x83] === 7 && (last[0x90] & 1) && routing.every((r, i) => routes[i] === r) && unused());
    const roles = ['Likely tweeters', 'Likely midrange speakers', 'Likely center logo'];
    const presets = PRESETS.map((title, p) => {
        const data = p < 7 ? first : last, offset = (p % 7) * 36;
        const layers = routes.map((route, i) => {
            const at = offset + i * 6;
            const words = [0, 2, 4].map(n => N.hex(data.readUInt16BE(at + n), 4));
            const rgb = '#' + words.map(w => w.slice(-2)).join('');
            const white = words.join('') === '017801D20190';
            return { number: i + 1, address: (p < 7 ? 0x300400 : 0x300500) + at, route: N.hex(route, 8),
                role: known ? roles[i] || 'No assigned nodes' : '', words, rgb,
                swatch: white ? '#FFFFFF' : rgb, white };
        });
        return { title, layers };
    });
    return { known, presets };
}

// Compare actual stored lamp records independently of the names assigned
// to cabin zones. Arbitrary colors and mixed lamps stay fully visible here.
// The 10- and 12-slot tables share the same first 26 record positions.
function colorTable(image, variant) {
    if (image.cafd === RAM) {
        const data = speakers(image, variant);
        if (!data) return null;
        const records = [];
        for (const p of data.presets) for (const l of p.layers) {
            records.push({ title: p.title + ' · Layer ' + l.number, address: N.address(l.address), rgb: l.rgb,
                swatch: l.swatch, words: l.words, route: l.route, role: l.role, layer: l.number });
        }
        return { kind: 'speakers', cafd: RAM, known: data.known, records };
    }
    const layout = layoutFor(image);
    if (!layout) return null;
    const records = [];
    for (const slot of layout.slots) for (const [i, lamp] of slot.lamps.entries()) {
        const color = COLORS.find(c => c.rgb === lamp.rgb);
        const title = slot.index < 6 ? COLORS[slot.index].title + ' slot · ' + lamp.title :
            'Slot ' + slot.index + ' · Record ' + (i + 1);
        records.push({ title, address: N.address(FIRST_RGB + lamp.record * RECORD_SIZE), rgb: lamp.rgb,
            swatch: color ? color.swatch : lamp.rgb, slot: slot.index, references: slot.uses });
    }
    return { kind: 'cabin', cafd: BDC, records };
}

function compareColors(before, after, firstVariant, secondVariant) {
    if (!before || !after || before.cafd !== after.cafd) return null;
    const a = colorTable(before, firstVariant), b = colorTable(after, secondVariant);
    if (!a || !b) return null;
    const speakers = a.kind === 'speakers', routing = speakers && a.known && b.known;
    const changes = [];
    const shared = Math.min(a.records.length, b.records.length);
    for (let i = 0; i < Math.max(a.records.length, b.records.length); i++) {
        const x = a.records[i], y = b.records[i];
        if (x && y && (speakers ? x.words.join('') === y.words.join('') : x.rgb === y.rgb)) continue;
        changes.push({ title: (x || y).title, address: (x || y).address, before: x, after: y,
            routed: routing ? x.layer <= 3 : undefined });
    }
    return { kind: a.kind, cafd: a.cafd, shared, changes, routingConfirmed: speakers ? routing : undefined };
}

function mapFor(image) {
    if (image && image.cafd === RAM) return ramMap(image);
    const layout = layoutFor(image);
    if (!layout) return null;
    const { values } = choicesFor(layout.slots);
    const fields = layout.assignments.map(({ preset, offset, name }) => ({
        name, group: '360D · Color profiles', subgroups: [preset], address: PROFILES + 3 + offset, values
    }));
    // Display RGB changes in Expert comparisons even when a profile keeps its
    // index. These fields stay read-only in the normal file planner.
    for (let i = 0; i < layout.records; i++) fields.push({
        group: '360A · Color library', name: 'Record ' + i + ' · RGB',
        address: FIRST_RGB + i * RECORD_SIZE, width: 3
    });
    return { schema: 1, cafd: BDC, fields, tables: cabinTables };
}

// Separate Expert draft. Only the six regular cabin colors can be edited.
// An RGB triplet never includes the adjacent lamp type, control byte, palette
// index or preset assignment. Keep the draft hash independent of custom picks.
function paletteMapFor(image) {
    const layout = layoutFor(image);
    if (!layout) return null;
    const fields = [];
    const palette = layout.slots.slice(0, 6).map(({ index, lamps, uses }) => ({
        index, title: COLORS[index].title, uses,
        lamps: lamps.map(({ record, title, rgb }) => {
            const field = 'LIC_LCI_COLOR_LIBRARY_DATA[' + record + ']';
            const factory = index === 2 && record === 8 ? '#931A00' : COLORS[index].rgb;
            const values = {};
            COLORS.forEach(c => { values[packed(c.rgb)] = c.title; });
            if (!values[packed(factory)]) values[packed(factory)] = 'Orange (map light)';
            fields.push({ name: field, group: '360A · Cabin palette', subgroups: [COLORS[index].title, title],
                address: FIRST_RGB + record * RECORD_SIZE, width: 3, values });
            return { field, title, rgb, factory };
        })
    }));
    return { schema: 1, cafd: BDC, fields, palette, colors: COLORS, maxChannel: MAX_CHANNEL };
}

// Call on the parsed palette field before selecting or restoring a custom
// value. Restrict both the triplet and the coordinate, even for stored drafts.
function allowColor(field, number) {
    const record = field && (field.at - FIRST_RGB) / RECORD_SIZE;
    if (!Number.isInteger(record) || record < 0 || record >= 18 ||
        field.name !== 'LIC_LCI_COLOR_LIBRARY_DATA[' + record + ']' ||
        field.width !== 3 || field.mask !== 0xFFFFFF || field.order !== 'big' || !field.values)
        throw new Error('Choose a cabin color in the Expert palette.');
    if (!validColor(number)) throw new Error('Choose a value from 0 to 254 for each color channel.');
    if (!field.values[number]) field.values[number] = 'Custom #' + N.hex(number, 6);
    return number;
}

// A familiar color and a complete set of assignments have different
// meanings. Only label a combination after merging all edits to its table.
function tableHint(checks, palette) {
    const at = palette ? LIBRARY + 32 : PROFILES + 3;
    const table = checks && checks.locations.find(l => Number(l.address) === at && l.width === (palette ? 152 : 22));
    if (!table) return '';
    if (table.proposed === 'unlisted') return palette ? 'Custom palette' : 'Custom color combination';
    if (table.proposed === 'listed') return palette ? 'Listed palette' : 'Listed color combination';
    return '';
}

module.exports = { BDC, RAM, MASTER, master, mapFor, featuresFor, paletteMapFor, validColor, allowColor, speakers, compareColors, tableHint, cabin,
    cabinReferences: REFERENCES, speakerReferences: SPEAKER_REFERENCES };
