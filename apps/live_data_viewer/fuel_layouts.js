'use strict';
const { text, fmt } = require('./instruments');
const { physical } = require('./dynamics');
const { quantity, tankVolumes, vehicle, slider } = require('./fuel');
const { CAPACITY_GAL, FUEL_DECIMALS, sliders, gallons, tankPercent, planFill } = require('./fuel_math');
const { pageBox, columns, rows, inset } = require('./layout_geometry');

const bold = { font: 'bold' }, right = { align: 'right' };
const center = { align: 'center' }, centerNum = { align: 'center', font: 'num' };

function panel(cv, t, box) {
    cv.roundRect(box.x, box.y, box.w, box.h, 8, t.panelBottom);
    return inset(box, 19, 12);
}
function litres(vm, id) {
    const r = physical(vm, id, 'L');
    return r.live ? r.value : null;
}
function levelBar(cv, t, b, y, pct) {
    cv.roundRect(b.x, y, b.w, 8, 4, t.track);
    if (pct > 0) cv.roundRect(b.x, y, b.w * pct / 100, 8, Math.min(4, b.w * pct / 200), t.gaugeFill);
}
function tank(cv, t, vm, box, style, total) {
    const b = panel(cv, t, box), pct = tankPercent(gallons(total)), color = total === null ? t.dim : t.text;
    const sides = [litres(vm, 'tankLeft'), litres(vm, 'tankRight')];
    text(cv, 'Fuel remaining', b.x, b.y + 23, b.w * 0.48, 24, t.text, bold);
    text(cv, fmt(pct, FUEL_DECIMALS) + '% of ' + CAPACITY_GAL + ' gal', b.x + b.w, b.y + 23, b.w * 0.52, 19, color, right);
    const content = { x: b.x, y: b.y + 35, w: b.w, h: b.h - 35 };
    if (style === 'ledger') {
        const labelX = b.x + b.w * 0.46, galX = b.x + b.w * 0.70, litresX = b.x + b.w - 3;
        levelBar(cv, t, { x: labelX, w: litresX - labelX }, b.y + 32, pct);
        const line = content.h / 4;
        text(cv, 'US gal', galX, content.y + line * 0.84, b.w * 0.25, 16, t.dim, right);
        text(cv, 'Litres', litresX, content.y + line * 0.84, b.w * 0.25, 16, t.dim, right);
        [total, ...sides].forEach((value, i) => {
            const y = content.y + (i + 1.84) * line, ink = value === null ? t.dim : t.text;
            text(cv, ['Total', 'Left tank', 'Right tank'][i], b.x, y, b.w * 0.45, 20, i ? t.dim : t.text);
            text(cv, fmt(gallons(value), FUEL_DECIMALS), galX, y, b.w * 0.26, 26, ink, { align: 'right', font: 'num' });
            text(cv, fmt(value, FUEL_DECIMALS), litresX, y, b.w * 0.27, 26, ink, { align: 'right', font: 'num' });
        });
        return;
    }
    if (style === 'dial') {
        const [face, levels] = columns(content, [43, 57], 8);
        const cx = face.x + face.w / 2, cy = face.y + face.h * 0.55;
        const radius = Math.min(face.w * 0.46, face.h * 0.51);
        cv.arc(cx, cy, radius - 9, radius, -118, 118, t.track);
        if (pct > 0) cv.arc(cx, cy, radius - 9, radius, -118, -118 + 236 * pct / 100, t.gaugeFill);
        text(cv, fmt(pct, 1) + '%', cx, cy + 9, face.w - 10, 32, color, centerNum);
        text(cv, 'E', cx - radius * 0.90, cy + radius * 0.64, 30, 16, t.dim, center);
        text(cv, 'F', cx + radius * 0.90, cy + radius * 0.64, 30, 16, t.dim, center);
        rows(levels, [1, 1, 1], 2).forEach((line, i) => {
            const value = i ? sides[i - 1] : total;
            text(cv, ['Total', 'Left tank', 'Right tank'][i], line.x, line.y + line.h * 0.36, line.w, 17, t.dim);
            tankVolumes(cv, t, value, line.x, line.y + line.h * 0.88, i ? 25 : 32, 20, value === null ? t.dim : t.text);
        });
        return;
    }
    const balanced = style === 'balance';
    const totalY = balanced ? content.y + content.h - 7 : content.y + content.h * 0.33;
    if (balanced) text(cv, 'Total', b.x, totalY, 55, 20, t.dim);
    tankVolumes(cv, t, total, b.x + (balanced ? 61 : 0), totalY, balanced ? 36 : 42, 24, color);
    if (!balanced) levelBar(cv, t, b, content.y + content.h * 0.46, pct);
    const pair = columns(content, [1, 1], 14), base = balanced ? content.y + 18 : content.y + content.h * 0.72;
    pair.forEach((side, i) => {
        const value = sides[i], ink = value === null ? t.dim : balanced ? (i ? t.bank2 : t.trace) : t.text;
        text(cv, i ? 'Right tank' : 'Left tank', side.x, base, side.w, 18, t.dim);
        tankVolumes(cv, t, value, side.x, base + 30, 27, 19, ink);
    });
    if (balanced) {
        const y = content.y + content.h * 0.56, barY = y + 9;
        text(cv, 'Left / right share', b.x, y, b.w, 16, t.dim);
        cv.fillRect(b.x, barY, b.w, 8, t.track);
        if (sides.every((v) => v !== null && v >= 0) && sides[0] + sides[1] > 0) {
            const leftW = b.w * sides[0] / (sides[0] + sides[1]);
            if (leftW > 0) cv.fillRect(b.x, barY, leftW, 8, t.trace);
            if (leftW < b.w) cv.fillRect(b.x + leftW, barY, b.w - leftW, 8, t.bank2);
            if (leftW > 1 && leftW < b.w - 1) cv.line(b.x + leftW, barY - 2, b.x + leftW, barY + 10, 2, t.text);
        }
    }
}

function controls(cv, t, vm, box) {
    const b = panel(cv, t, box);
    text(cv, 'Blend to ' + CAPACITY_GAL + ' gal', b.x, b.y + 25, b.w / 2, 25, t.text, bold);
    text(cv, 'Current ethanol  ' + fmt(vm.ethanolPct, FUEL_DECIMALS) + '%', b.x + b.w, b.y + 25,
        b.w / 2, 21, Number.isFinite(vm.ethanolPct) ? t.text : t.dim, right);
    const lanes = rows({ x: b.x, y: b.y + 34, w: b.w, h: b.h - 34 }, [1, 1, 1], 0);
    sliders.forEach((spec, i) => {
        const s = lanes[i];
        if (i === 2) cv.line(s.x, s.y, s.x + s.w, s.y, 1, t.panelEdge);
        slider(cv, t, vm, spec, s.x, s.y + s.h / 2, s.w);
    });
}

function noteLines(cv, note, width) {
    const lines = [];
    if (!note) return lines;
    for (const word of note.split(' ')) {
        const i = lines.length - 1;
        if (i < 0 || cv.textWidth(lines[i] + ' ' + word, 18) > width) lines.push(word);
        else lines[i] += ' ' + word;
    }
    return lines;
}
function results(cv, t, vm, box, total, stack) {
    const b = panel(cv, t, box), fill = planFill(gallons(total), vm.ethanolPct, vm.blend);
    const notes = noteLines(cv, fill.note, b.w);
    const usable = { x: b.x, y: b.y, w: b.w, h: b.h - notes.length * 21 };
    const cells = stack ? rows(usable, [1, 1]) : columns(usable, [1, 1], 16);
    cells.forEach((c, i) => {
        const value = i ? fill.galE85 : fill.gal91, color = Number.isFinite(value) ? t.text : t.dim;
        if (i && stack) cv.line(c.x, c.y - 4, c.x + c.w, c.y - 4, 1, t.panelEdge);
        if (i && !stack) cv.line(c.x - 8, c.y + 6, c.x - 8, c.y + c.h - 6, 1, t.panelEdge);
        const size = Math.min(68, Math.max(32, c.h * 0.48), c.w * 0.21);
        text(cv, i ? 'Add E85' : 'Add 91', c.x, c.y + c.h * 0.35, c.w, 22, t.text, bold);
        quantity(cv, t, value, 'gal', c.x, c.y + c.h * 0.78, size, 22, color);
    });
    notes.forEach((line, i) => text(cv, line, b.x, b.y + b.h - (notes.length - 1 - i) * 21 - 2,
        b.w, 18, fill.unreachable ? t.warn : t.dim));
}

function draw(cv, t, vm, layout) {
    const page = pageBox(vm), total = litres(vm, 'tankTotal');
    let level, trip, inputs, pumps, style;
    if (layout === 'race') {
        const [car, blend, fill] = columns(page, [34, 42, 24]);
        [level, trip] = rows(car, [53, 47]);
        inputs = blend; pumps = fill; style = 'level';
    } else if (layout === 'dials') {
        const [car, blend] = columns(page, [42, 58]);
        [level, trip] = rows(car, [59, 41]);
        [pumps, inputs] = rows(blend, [38, 62]);
        style = 'dial';
    } else if (layout === 'pit') {
        const [summary, setup] = rows(page, [44, 56]);
        [level, pumps] = columns(summary, [43, 57]);
        [inputs, trip] = columns(setup, [58, 42]);
        style = 'ledger';
    } else {
        const [blend, car] = columns(page, [54, 46]);
        [inputs, trip] = rows(blend, [57, 43]);
        [level, pumps] = rows(car, [62, 38]);
        style = 'balance';
    }
    tank(cv, t, vm, level, style, total);
    vehicle(cv, t, vm, trip.x, trip.y, trip.w, trip.h);
    controls(cv, t, vm, inputs);
    results(cv, t, vm, pumps, total, layout === 'race');
}

module.exports = { draw };
