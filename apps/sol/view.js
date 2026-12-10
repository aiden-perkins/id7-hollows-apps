'use strict';

const G = require('./kit/gauges');
const { mix } = require('./kit/canvas');
const { hex } = require('./scenes');
const { MODES, EFFECTS } = require('./interior');
const { PRESETS, presetFor } = require('./presets');
const { FUNCTIONS, FUNCTION_PAIRS, OUTPUT_PAIRS } = require('./exterior');
const { exteriorAnimations } = require('./animation-ui');

const TABS = ['Interior colors', 'Interior modes', 'Interior animations', 'Exterior control', 'Exterior animations'];
const C = { bg: '#10151d', panel: '#171f2a', line: '#2e3a4a', soft: '#223042', text: '#f4f6fa', muted: '#acb9c9', accent: '#ffc56e', red: '#ff8e83' };
const EXT_PAGES = [['functions', 'Lamp functions'], ['outputs', 'Lamp outputs']];
const LAMP_MODES = [[false, 'Off'], [true, 'On'], [null, 'Vehicle control']];
const SIDES = ['Left', 'Right'];
const FUNCTION_PANELS = [
    FUNCTION_PAIRS.map(([label, left, right]) => [label, [left, right]]),
    [
        ['Headlamps', ['high'], ['High beams']],
        ['Fog lamps', ['fog', 'rearFog'], ['Front', 'Rear']],
        ['Rear lamps', ['brake', 'reverse'], ['Brake', 'Reverse']],
    ],
];
const OUTPUT_PANELS = [OUTPUT_PAIRS.map(([label, left, right]) => [label, [left[0], right[0]]])];

function text(cv, label, x, y, size, color, options) {
    cv.text(label, x, y, size, color || C.text, Object.assign({ literal: true }, options));
}

function panel(cv, x, y, w, h, active) {
    cv.roundRect(x, y, w, h, 16, C.panel);
    cv.strokeRoundRect(x, y, w, h, 16, active ? 2 : 1, active ? C.accent : C.line);
}

function button(cv, x, y, w, h, label, run, key, options) {
    const o = options || {};
    const color = o.danger ? C.red : C.accent;
    cv.roundRect(x, y, w, h, 10, o.selected ? color : o.disabled ? C.panel : C.soft);
    cv.strokeRoundRect(x, y, w, h, 10, 1, o.selected || o.danger ? color : C.line);
    text(cv, label, x + w / 2, y + h / 2 + 8, o.size || 23, o.selected ? C.bg : o.disabled ? C.muted : o.danger ? C.red : C.text,
        { align: 'center', font: 'bold' });
    if (!o.disabled && run) cv.target(x, y, w, h, run, key, 10);
}

function slider(cv, data, tracks, group, index, label, value, max, ramp) {
    const y = 129 + index * 59, x = 226, w = 510, h = 43;
    text(cv, label, 60, y + 29, 24);
    text(cv, String(value) + (max === 100 ? '%' : ''), 821, y + 29, 25, C.text, { align: 'right', font: 'num' });
    // Each new rampRect color pair consumes a renderer slot for the life of the app.
    // Draw the changing gradient inline so dragging never exhausts those slots.
    const top = y + 11, radius = 7, height = 22;
    cv.roundRect(x, top, 2 * radius, height, radius, ramp[0]);
    cv.roundRect(x + w - 2 * radius, top, 2 * radius, height, radius, ramp[1]);
    for (let left = radius; left < w - radius; left += 4) {
        // Overlap adjacent colors so fractional display scaling cannot open seams.
        const width = Math.min(8, w - radius - left);
        cv.fillRect(x + left, top, width, height, mix(ramp[0], ramp[1], (left + 2) / w));
    }
    cv.strokeRoundRect(x, top, w, height, radius, 1, '#596779');
    const thumb = x + w * value / max;
    cv.roundRect(thumb - 8, y + 3, 16, 38, 7, C.bg);
    cv.roundRect(thumb - 5, y + 5, 10, 34, 5, '#ffffff');
    button(cv, 842, y, 55, h, '-', data.act(() => data.adjust(group, -1)), 'down-' + group);
    button(cv, 903, y, 55, h, '+', data.act(() => data.adjust(group, 1)), 'up-' + group);
    tracks.push({ x, y, w, h, max, group });
}

function presetSwatch(cv, x, y, w, h, colors) {
    const upper = colors && colors.upper, lower = colors && colors.lower;
    const band = (top, height, rgb) => {
        cv.fillRect(x, top, w, height, rgb || C.panel);
        if (!rgb) cv.line(x + 2, top + height - 2, x + w - 2, top + 2, 1, C.muted);
    };
    if (upper === lower) band(y, h, upper);
    else {
        const half = Math.floor(h / 2);
        band(y, half, upper);
        band(y + half, h - half, lower);
    }
    cv.strokeRoundRect(x, y, w, h, 1, 1, C.muted);
}

function presetText(preset, colors, notice) {
    if (!colors) return preset.label + ' · ' + notice;
    if (colors.upper === colors.lower) return preset.label + ' · ' + colors.upper;
    return preset.label + ' · Lower ' + colors.lower + ' / Upper ' + colors.upper;
}

function colors(cv, data, tracks) {
    const { interior, state, palette, vehicle } = data;
    const { profile } = interior, rgb = data.rgb(), editing = state.editMode;
    const selection = editing ? state.draft : interior.baseColor();
    const selectedPreset = editing ? presetFor(state.draft) : vehicle.reportedPreset();
    const mode = MODES.find(([key]) => key === editing);
    panel(cv, 30, 54, 950, 392);
    panel(cv, 998, 54, 572, 392);
    text(cv, mode ? mode[1] + ' color' : 'Custom RGB', 59, 112, 37, C.text, { font: 'bold' });
    cv.roundRect(740, 79, 68, 36, 8, rgb);
    cv.strokeRoundRect(740, 79, 68, 36, 8, 1, C.muted);
    text(cv, hex(rgb).toUpperCase(), 824, 109, 24, C.text, { font: 'num' });

    ['Red', 'Green', 'Blue'].forEach((channel, i) => {
        const low = rgb.slice(), high = rgb.slice();
        low[i] = 0;
        high[i] = 255;
        slider(cv, data, tracks, i, i, channel, rgb[i], 255, [low, high]);
    });
    if (!editing) slider(cv, data, tracks, 'brightness', 3, 'Brightness', profile.brightness, 100, [C.bg, rgb]);
    else text(cv, 'Custom RGB uses the cabin brightness setting.', 60, 337, 23, C.muted);

    button(cv, 60, 378, 258, 50, 'Use custom RGB', data.act(() => data.selectColor(rgb.slice())), 'enable-color', { selected: Array.isArray(selection) });
    if (editing) {
        button(cv, 565, 378, 135, 50, 'Cancel', data.act(data.cancelMode), 'cancel-mode');
        button(cv, 712, 378, 246, 50, 'Save mode color', data.act(data.saveMode), 'save-mode', { selected: true });
    }

    text(cv, 'iDrive presets', 1025, 86, 29, C.text, { font: 'bold' });
    const caption = selectedPreset ? presetText(selectedPreset, palette.colors(selectedPreset), palette.notice) :
        editing ? (Array.isArray(selection) ? 'Custom RGB' : 'Cabin default') :
        vehicle.factoryAmbient === false ? 'Ambient lighting off' : palette.rows ? 'Waiting for iDrive selection' : palette.notice;
    text(cv, caption, 1025, 112, 19, C.muted);
    PRESETS.forEach((preset, i) => {
        const x = 1025 + i % 2 * 264, y = 124 + Math.floor(i / 2) * 51;
        button(cv, x, y, 252, 45, preset.label, data.act(() => data.selectColor(preset.id)), 'preset-' + preset.id,
            { selected: selectedPreset === preset, size: 19 });
        presetSwatch(cv, x + 11, y + 12, 18, 21, palette.colors(preset));
    });
    button(cv, 1289, 379, 252, 45, editing ? 'Use cabin default' : 'Use vehicle setting', data.act(() => data.selectColor(null)),
        'preset-default', { selected: !selectedPreset && selection === null, size: 19 });
}

function modes(cv, data) {
    const { interior, vehicle } = data, profile = interior.profile;
    text(cv, 'Follow the driving mode', 32, 94, 29, C.text, { font: 'bold' });
    button(cv, 1218, 55, 351, 53, profile.follow ? 'Mode colors on' : 'Mode colors off',
        data.act(() => interior.setFollow(!profile.follow)), 'mode-follow', { selected: profile.follow });
    MODES.forEach(([mode, label], i) => {
        const x = 30 + i * 518, w = 504, active = vehicle.mode === mode, color = profile.modes[mode];
        const preset = presetFor(color);
        panel(cv, x, 124, w, 322, active);
        text(cv, label, x + 27, 184, 41, C.text, { font: 'bold' });
        if (active) text(cv, 'Current', x + w - 27, 183, 23, C.accent, { align: 'right' });
        const coded = data.palette.colors(preset);
        if (preset) presetSwatch(cv, x + 28, 209, 448, 83, coded);
        else cv.roundRect(x + 28, 209, 448, 83, 12, color || C.soft);
        const description = preset ? presetText(preset, coded, data.palette.notice) : color ? hex(color).toUpperCase() : 'Cabin default';
        text(cv, description, x + 29, 326, preset ? 18 : 23, C.muted, { font: color && !preset ? 'num' : 'label' });
        button(cv, x + 27, 359, 216, 61, 'Set color', data.act(() => data.editMode(mode)), 'mode-edit-' + mode);
        button(cv, x + 254, 359, 223, 61, 'Use default', data.act(() => interior.setColor(null, mode)), 'mode-clear-' + mode, { disabled: !color });
    });
}

function interiorAnimations(cv, data) {
    EFFECTS.forEach(([id, name, description], i) => {
        const x = i < 4 ? 30 : 807, y = 56 + i % 4 * 99, w = 763;
        const on = data.interior.effectOn(id);
        panel(cv, x, y, w, 88, on);
        text(cv, name, x + 25, y + 35, 27, C.text, { font: 'bold' });
        text(cv, description, x + 25, y + 66, 22, C.muted);
        button(cv, x + w - 111, y + 19, 86, 48, on ? 'On' : 'Off', null, '', { selected: on });
        cv.target(x, y, w, 88, data.act(() => data.interior.toggleEffect(id)), 'effect-' + id, 16);
    });
}

function lampButton(cv, theme, x, y, w, h, label, run, key, selected) {
    if (G.button(cv, theme, x, y, w, h, label, run, { key, primary: selected, busy: !run })) return;
    // The kit draws its page buttons only when it owns the renderer.
    button(cv, x, y, w, h, label, run, key, { selected, disabled: !run });
}

function lampControl(data, id) {
    const { exterior, state } = data;
    if (state.exterior === 'outputs') {
        const output = exterior.outputs.find(([key]) => key === id);
        if (!output) return null;
        const job = exterior.job && exterior.job.kind === 'outputs' ? exterior.job : null;
        const mode = exterior.outputMode(id);
        const held = exterior.needsOutputRelease(id);
        const pending = job && mode === undefined && (job.wanted.has(id) || held || job.confirmed.has(id));
        const reading = exterior.outputReadings.get(id);
        const hint = reading && (reading.state === 0 || reading.state === 1) ?
            'Last ' + reading.source + ' reading · ' + (reading.state ? 'On' : 'Off') :
            (reading ? reading.source + ' output' : 'Output') + ' state unknown';
        return {
            id, label: output[1], mode, pending, hint,
            releaseUnconfirmed: !pending && held && mode === undefined,
            canSet: () => exterior.canSetOutput(id), apply: (mode) => exterior.setOutput(id, mode),
        };
    }
    const lamp = FUNCTIONS.find(([key]) => key === id);
    if (!lamp) return null;
    const job = exterior.functionJob;
    const unconfirmed = exterior.unconfirmedFunctions.has(id);
    if (!exterior.functionsSupported) return null;
    const mode = exterior.functionMode(id);
    let hint = id === 'high' ? 'Individual beam requests are on Lamp outputs.' : 'This function supports On and Vehicle control.';
    if (exterior.unconfirmedFunctions.size && !unconfirmed) {
        const outstanding = FUNCTIONS.find(([key]) => exterior.unconfirmedFunctions.has(key));
        if (outstanding) hint = 'Select ' + outstanding[1].toLowerCase() + ' and retry Vehicle control.';
    }
    return {
        id, label: lamp[1], mode, hint,
        pending: mode === undefined && job && (job.name === id || job.nextName === id),
        releaseUnconfirmed: unconfirmed && !job,
        canSet: (mode) => exterior.canSetFunction(id, mode), apply: (mode) => exterior.setFunction(id, mode),
    };
}

function lampActions(cv, theme, data, lamp) {
    const { state, exterior } = data;
    const outputs = state.exterior === 'outputs';
    const title = lamp ? lamp.label : outputs ? 'Select a lamp output' : 'Select a lamp function';
    let hint = lamp && lamp.hint;
    if (lamp && lamp.releaseUnconfirmed) hint = lamp.canSet(null) ? 'Release unconfirmed. Choose Vehicle control to retry.' : 'Release unconfirmed.';
    if (!lamp && !(outputs ? exterior.outputs.length : exterior.functionsSupported)) {
        const type = outputs ? 'individual outputs' : 'diagnostic functions';
        hint = exterior.scanned ? 'The controller did not report ' + type + '.' : 'Use Detect lamps to find ' + type + '.';
    }
    panel(cv, 30, 346, 1540, 104);
    text(cv, title, 51, 378, 26, C.text, { font: 'bold' });
    if (hint) text(cv, hint, 782, 417, 22, C.muted);
    LAMP_MODES.forEach(([mode, label], i) => {
        const selected = !!lamp && lamp.mode === mode;
        const enabled = lamp && (selected || lamp.canSet(mode));
        const run = enabled && data.act(() => {
            if (state.lamps[state.exterior] !== lamp.id) return;
            const live = lampControl(data, lamp.id);
            if (live && live.mode !== mode && live.canSet(mode)) return live.apply(mode);
        });
        const key = 'lamp-mode-' + (lamp ? lamp.id : 'none') + '-' + mode;
        lampButton(cv, theme, 51 + i * 205, 387, i === 2 ? 281 : 191, 50, label, run, key, selected);
    });
}

function lampPicker(cv, theme, data) {
    const { state } = data, outputs = state.exterior === 'outputs';
    const panels = outputs ? OUTPUT_PANELS : FUNCTION_PANELS;
    const width = outputs ? 1540 : 762;
    let selected = null;
    panels.forEach((rows, column) => {
        const x = 30 + column * 778;
        panel(cv, x, 120, width, 218);
        const stride = outputs ? 53 : 70;
        rows.forEach(([label, ids, captions = SIDES], row) => {
            const y = (outputs ? 125 : 130) + row * stride, h = outputs ? 46 : 56;
            text(cv, label, x + 22, y + h / 2 + 9, 26, C.text, { font: 'bold' });
            const start = outputs ? 510 : 253;
            const w = (width - start - 18 - (ids.length - 1) * 14) / ids.length;
            ids.forEach((id, i) => {
                const lamp = lampControl(data, id), picked = !!lamp && state.lamps[state.exterior] === id;
                let caption = captions[i];
                if (lamp && typeof lamp.mode === 'boolean') caption += lamp.mode ? ' · On' : ' · Off';
                else if (lamp && lamp.releaseUnconfirmed) caption += ' · ?';
                else if (lamp && lamp.pending) caption += ' · …';
                const pick = lamp && data.act(() => data.selectLamp(id));
                lampButton(cv, theme, x + start + i * (w + 14), y, w, h, caption, pick, 'pick-lamp-' + id, picked);
                // The knob follows target insertion order. One click after the picked lamp reaches its modes.
                if (picked) { selected = lamp; lampActions(cv, theme, data, lamp); }
            });
        });
    });
    if (!selected) lampActions(cv, theme, data, null);
}

function exteriorControl(cv, data, _tracks, theme) {
    const { exterior, state } = data;
    const busy = exterior.busy || exterior.active;
    EXT_PAGES.forEach(([id, label], i) => {
        lampButton(cv, theme, 30 + i * 250, 58, 232, 51, label, data.act(() => data.selectExterior(id)), 'ext-' + id, state.exterior === id);
    });
    if (state.exterior === 'outputs' && exterior.suggestHeadlightRead) {
        const read = !busy && !exterior.blocked('headlights') && data.act(() => exterior.readHeadlights());
        lampButton(cv, theme, 950, 58, 320, 51, 'Read FLM02 channels', read, 'read-headlights', false);
    }
    const detect = !busy && !exterior.blocked('scan') && data.act(() => exterior.detect());
    lampButton(cv, theme, 1288, 58, 282, 51, 'Detect lamps', detect, 'detect-lamps', false);
    lampPicker(cv, theme, data);
}

function render(cv, theme, data) {
    const { state, exterior, interior, vehicle } = data;
    const tracks = [];
    cv.clear(C.bg);
    const pageStatus = state.page === 4 ? exteriorAnimations(cv, theme, data, lampButton) :
        [colors, modes, interiorAnimations, exteriorControl][state.page](cv, data, tracks, theme);
    cv.fillRect(30, 458, 1540, 1, C.line);
    let status;
    if (state.page < 3) {
        status = interior.status();
        if (state.page === 1 && vehicle.mode === null) status = 'Waiting for driving mode';
        if (exterior.busy && !interior.blocked()) status = 'Cabin updates paused during exterior diagnostics';
    } else status = pageStatus || exterior.status();
    text(cv, status, 33, 498, 25, C.muted);
    if (exterior.active) button(cv, 1262, 466, 308, 48, 'Stop exterior', data.act(() => exterior.stop()), 'stop-exterior', { danger: true });
    G.frame(cv, theme, TABS, state.page, []);
    return tracks;
}

module.exports = { TABS, render };
