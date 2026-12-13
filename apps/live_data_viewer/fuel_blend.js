'use strict';
const { pill, readout } = require('./kit/gauges');
const { fmt, fittedText } = require('./instruments');
const { columns, rows, inset } = require('./layout_geometry');
const { FUEL_DECIMALS, sliders, gallons, planFill } = require('./fuel_math');

const center = { align: 'center' }, title = { font: 'bold', align: 'center' };
const fields = [
    { key: 'startGal', label: 'Starting fuel', short: 'Start', volume: true, min: 0, max: 20 },
    { key: 'addGal', label: 'Add fuel', short: 'Add', volume: true, min: 0, max: 20 },
    ...sliders,
];

function reading(cv, t, box, value, unit, size, pump = false) {
    let digits = fmt(value, unit === 'gal' ? FUEL_DECIMALS : 0);
    if (!pump) digits = digits.replace(/(\.\d)00$/, '$1');
    // The kit uses a separate text font for units. Keep the full measured precision in narrow columns.
    const room = box.w - 10 - cv.textWidth(' ' + unit, Math.max(18, Math.round(size * 0.36)));
    const width = cv.textWidth(digits, size, { font: 'num' });
    if (width > room) size *= room / width;
    readout(cv, t, box.x + box.w / 2, box.y + box.h / 2 - size * 0.43,
        { text: digits, unit, align: 'center', size, color: Number.isFinite(value) ? t.text : t.dim });
}

function heading(cv, t, vm, box, spec, value) {
    const { x, y, w, h } = box, cy = y + h / 2;
    if (!spec.volume) {
        fittedText(cv, spec.label, x + w / 2, cy + 7, w - 12, 20, t.text, title);
        return;
    }
    const manual = Number.isFinite(vm.blend[spec.key]);
    const label = w < 155 ? spec.short : spec.label, modeW = w < 155 ? 62 : 68;
    const labelW = Math.min(cv.textWidth(label, 20, title), w - modeW - 18);
    const left = x + (w - labelW - modeW - 8) / 2, modeX = left + labelW + 8;
    fittedText(cv, label, left + labelW / 2, cy + 7, labelW, 20, t.text, title);
    pill(cv, t, modeX, cy - 13, modeW, 26, manual ? 'Manual' : 'Auto',
        { color: manual ? t.accent2 : t.dim, filled: manual ? 0.18 : 0.11, size: 16, spacing: 0 });
    if (!Number.isFinite(value)) return;
    const toggle = () => vm.setVolume(spec.key, manual ? null : value);
    if (cv.own) {
        cv.target(x + 3, y, w - 6, h, toggle, spec.key + 'Mode', 7);
    } else {
        // The standard GPU layout routes slider touches but does not handle page targets.
        cv.sliders.push({ x: x + 3, y, w: w - 6, h, tap: toggle });
    }
}

function track(cv, t, x, top, bottom, { min, max }, value) {
    const height = bottom - top;
    cv.roundRect(x - 7, top - 7, 14, height + 14, 7, t.track);
    for (let mark = min; mark <= max; mark++) {
        const y = bottom - height * (mark - min) / (max - min);
        const major = mark % 5 === 0;
        cv.fillRect(x + 25, y - 1, major ? 12 : 6, major ? 2 : 1, major ? t.tick : t.panelEdge);
        if (major) cv.text(String(mark), x + 43, y + 6, 17, t.dim);
    }
    if (!Number.isFinite(value)) return;
    // Only the thumb position is bounded here. Auto and pinned readings retain their actual values.
    const fraction = Math.max(0, Math.min(1, (value - min) / (max - min)));
    const thumb = bottom - height * fraction;
    if (fraction > 0) cv.roundRect(x - 7, thumb - 7, 14, bottom - thumb + 14, 7, t.gaugeFill);
    cv.roundRect(x - 21, thumb - 10, 42, 20, 9, t.panelBottom);
    cv.roundRect(x - 19, thumb - 8, 38, 16, 7, t.text);
}

function slider(cv, t, vm, box, headH, spec, value) {
    const { key, min, max, volume } = spec;
    const { x, y, w, h } = box, cx = x + w / 2;
    const labelH = Math.min(42, Math.round(headH * 0.46));
    heading(cv, t, vm, { x, y, w, h: labelH }, spec, value);
    reading(cv, t, { x, y: y + labelH, w, h: headH - labelH - 4 },
        value, volume ? 'gal' : '%', Math.min(42, headH * 0.43));

    const top = y + headH + 20, bottom = y + h - 20;
    track(cv, t, Math.round(cx - 18), top, bottom, spec, value);

    const scale = volume ? 10 : 1, pixelsPerStep = volume ? 6 : 20;
    function select(input, released) {
        const snapped = Math.round(input * scale) / scale;
        if (volume) vm.setVolume(key, Math.max(min, Math.min(max, snapped)));
        else vm.setBlend(spec, snapped, released);
    }

    // A track tap is absolute. Dragging the number adjusts in small steps even on the shortest layouts.
    const hitW = Math.min(124, w - 10), original = vm.blend[key];
    cv.sliders.push({ axis: 'y', x: cx - hitW / 2, y: y + labelH, w: hitW, h: h - labelH,
        move(py, released, startY) {
            if (startY < y + headH) {
                const steps = Math.round((startY - py) / pixelsPerStep);
                if (volume && !steps) return vm.setVolume(key, original);
                select((value || 0) + steps / scale, released);
            } else {
                const fraction = Math.max(0, Math.min(1, (bottom - py) / (bottom - top)));
                select(min + fraction * (max - min), released);
            }
        } });

    // The kit rings the top or bottom of a track for one-step controller presses.
    if (cv.own) {
        for (const step of [1, -1]) {
            const end = step > 0 ? top : bottom;
            cv.target(cx - 48, end - 19, 96, 38, () => {
                const current = Number.isFinite(vm.blend[key]) ? vm.blend[key] : value || 0;
                select(current + step / scale, true);
            }, key + (step > 0 ? 'Up' : 'Down'), 7);
        }
    }
}

function controls(cv, t, vm, box, plan) {
    const headH = Math.min(104, Math.round(box.h * 0.27));
    cv.roundRect(box.x, box.y, box.w, headH, 8, t.panelTop);
    const lanes = columns(box, [1, 1, 1, 1, 1], 0);
    fields.forEach((spec, i) => {
        const lane = lanes[i], value = spec.volume ? plan[spec.key] : vm.blend[spec.key];
        if (i) cv.line(lane.x, box.y + 10, lane.x, box.y + headH - 10, 1, t.panelEdge);
        slider(cv, t, vm, lane, headH, spec, value);
    });
}

function results(cv, t, box, plan, stack) {
    cv.roundRect(box.x, box.y, box.w, box.h, 8, t.panelTop);
    const b = inset(box, 12, 6);
    const notes = [];
    if (plan.note) {
        for (const word of plan.note.split(' ')) {
            const i = notes.length - 1;
            if (i < 0 || cv.textWidth(notes[i] + ' ' + word, 18) > b.w) notes.push(word);
            else notes[i] += ' ' + word;
        }
    }
    b.h -= notes.length * 22;
    const cells = stack ? rows(b, [7, 7, 5]) : columns(b, [7, 7, 5], 8);
    const outputs = [['Add 91', plan.gal91], ['Add E85', plan.galE85], ['Tank after fill', plan.totalGal]];
    cells.forEach((cell, i) => {
        if (i && stack) cv.line(cell.x, cell.y - 4, cell.x + cell.w, cell.y - 4, 1, t.panelEdge);
        if (i && !stack) cv.line(cell.x - 4, cell.y + 6, cell.x - 4, cell.y + cell.h - 6, 1, t.panelEdge);
        const [label, value] = outputs[i], pump = i < 2;
        const size = Math.min(pump ? 68 : 44, cell.h * 0.56, cell.w * 0.22);
        const cy = cell.y + cell.h / 2;
        fittedText(cv, label, cell.x + cell.w / 2, cy + 2 - size * 0.42, cell.w - 8, pump ? 23 : 20,
            pump ? t.text : t.dim, title);
        reading(cv, t, { x: cell.x, y: cy + 14 - size / 2, w: cell.w, h: size }, value, 'gal', size, pump);
    });
    notes.forEach((line, i) => cv.text(line, b.x + b.w / 2, b.y + b.h + 16 + 22 * i, 18,
        plan.unreachable ? t.warn : t.dim, center));
}

function blender(cv, t, vm, litres, inputs, pumps, stack) {
    const plan = planFill(gallons(litres), vm.ethanolPct, vm.blend);
    cv.roundRect(inputs.x, inputs.y, inputs.w, inputs.h, 8, t.panelBottom);
    let setup = inset(inputs, 12, 10), output;
    if (pumps) {
        cv.roundRect(pumps.x, pumps.y, pumps.w, pumps.h, 8, t.panelBottom);
        output = inset(pumps, 12, 10);
    } else {
        [setup, output] = rows(setup, vm.instrumentLayout ? [71, 29] : [74, 26], 0);
    }
    controls(cv, t, vm, setup, plan);
    results(cv, t, output, plan, stack);
}

module.exports = { blender };
