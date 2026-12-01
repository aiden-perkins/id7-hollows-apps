'use strict';
const { physical } = require('./dynamics');
const { fmt, get, text } = require('./instruments');
const { CAPACITY_GAL, FUEL_DECIMALS, sliders, gallons, tankPercent, planFill } = require('./fuel_math');

const ids = ['tankTotal', 'tankLeft', 'tankRight', 'voltage', 'odometer', 'refuelDistance', 'refuelMpg'];
const number = { font: 'num' }, bold = { font: 'bold' }, right = { align: 'right' };

function volume(litres) {
    return fmt(gallons(litres), FUEL_DECIMALS) + ' gal / ' + fmt(litres, FUEL_DECIMALS) + ' L';
}

function tank(cv, t, vm, total, x, y, w, h) {
    const left = x + 24, end = x + w - 24;
    const percent = tankPercent(gallons(total));
    const color = total === null ? t.dim : t.accent;
    cv.roundRect(x, y, w, h, 8, t.panelBottom);
    text(cv, 'Fuel remaining', left, y + 35, w / 2, 24, t.text, bold);
    text(cv, fmt(percent, FUEL_DECIMALS) + '% of ' + CAPACITY_GAL + ' gal', end, y + 35, w / 2, 23, color, right);
    text(cv, volume(total), left, y + h * 0.44, w - 48, 42, color, number);

    const barY = y + h * 0.53, barW = end - left;
    cv.roundRect(left, barY, barW, 8, 4, t.track);
    if (percent > 0) cv.roundRect(left, barY, barW * percent / 100, 8, Math.min(4, barW * percent / 200), color);
    [['Left tank', 'tankLeft'], ['Right tank', 'tankRight']].forEach(([label, id], i) => {
        const bx = left + i * (w / 2), side = physical(vm, id, 'L');
        text(cv, label, bx, y + h - 52, w / 2 - 24, 20, t.dim);
        text(cv, volume(side.live ? side.value : null), bx, y + h - 18, w / 2 - 30, 26, side.live ? t.text : t.dim, number);
    });
}

function vehicle(cv, t, vm, x, y, w, h) {
    cv.roundRect(x, y, w, h, 8, t.panelBottom);
    const metrics = [
        ['Odometer', 'odometer', 'mi', 0], ['Battery voltage', 'voltage', 'V', 2],
        ['Distance since fill-up', 'refuelDistance', 'mi', FUEL_DECIMALS], ['Avg MPG since fill-up', 'refuelMpg', 'MPG', FUEL_DECIMALS],
    ];
    metrics.forEach(([label, id, unit, places], i) => {
        const value = physical(vm, id, unit);
        const bx = x + 24 + (i % 2) * w / 2, cy = y + (Math.floor(i / 2) + 0.5) * h / 2;
        text(cv, label, bx, cy - 8, w / 2 - 40, 20, t.dim);
        if (id === 'refuelDistance' && !value.live) {
            const periods = ['historyReset3', 'historyReset2'].map((key) => get(vm, key)).filter((s) => s.state === 'live');
            if (periods.length && periods.every((period) => period.value !== 'REFUEL')) {
                text(cv, 'Select “Since refuel” in iDrive', bx, cy + 24, w / 2 - 40, 19, t.dim);
                return;
            }
        }
        const amount = id === 'odometer' && value.live ? Math.floor(value.value) : value.value;
        text(cv, fmt(value.live ? amount : null, places) + ' ' + unit, bx, cy + 29, w / 2 - 40, 32,
            value.live ? t.text : t.dim, number);
    });
}

function slider(cv, t, vm, spec, x, cy, w) {
    const value = vm.blend[spec.key], end = x + w;
    const valueEnd = cv.own ? end - 100 : end;
    const rail = x + 256, railW = valueEnd - 116 - rail;
    const thumb = rail + railW * (value - spec.min) / (spec.max - spec.min);
    text(cv, spec.label, x, cy + 7, 205, 23, t.text);
    text(cv, spec.min + '%', rail - 16, cy + 6, 49, 17, t.dim, right);
    text(cv, spec.max + '%', rail + railW + 16, cy + 6, 49, 17, t.dim);
    cv.roundRect(rail, cy - 3, railW, 6, 3, t.track);
    if (thumb > rail) cv.roundRect(rail, cy - 3, thumb - rail, 6, Math.min(3, (thumb - rail) / 2), t.accent);
    cv.circle(thumb, cy, 9, t.text);
    text(cv, value + '%', valueEnd, cy + 9, 68, 28, t.accent, { font: 'num', align: 'right' });
    cv.sliders.push({ x: rail - 10, y: cy - 24, w: railW + 20, h: 48, move(px, released) {
        const fraction = Math.max(0, Math.min(1, (px - rail) / railW));
        vm.setBlend(spec, spec.min + Math.round(fraction * (spec.max - spec.min)), released);
    } });
    if (!cv.own) return;
    [-1, 1].forEach((step, i) => {
        const bx = end - 90 + i * 48, by = cy - 22;
        cv.roundRect(bx, by, 42, 44, 6, t.panelTop);
        cv.strokeRoundRect(bx, by, 42, 44, 6, 1, t.tick);
        cv.line(bx + 13, cy, bx + 29, cy, 2, t.text);
        if (step === 1) cv.line(bx + 21, cy - 8, bx + 21, cy + 8, 2, t.text);
        cv.targets.push({ key: spec.key + (i ? 'Up' : 'Down'), x: bx, y: by, w: 42, h: 44,
            run: () => vm.setBlend(spec, vm.blend[spec.key] + step, true) });
    });
}

function blender(cv, t, vm, total, x, y, w, h) {
    cv.roundRect(x, y, w, h, 8, t.panelBottom);
    const left = x + 24, end = x + w - 24, ethanol = vm.ethanolPct;
    text(cv, 'Blend to ' + CAPACITY_GAL + ' gal', left, y + 38, w / 2, 27, t.text, bold);
    text(cv, 'Current ethanol  ' + fmt(ethanol, FUEL_DECIMALS) + '%', end, y + 38, w / 2, 24,
        Number.isFinite(ethanol) ? t.accent : t.dim, right);
    const resultY = y + h * 0.68;
    const rowH = (resultY - (y + 56)) / sliders.length;
    sliders.forEach((spec, i) => slider(cv, t, vm, spec, left, y + 56 + rowH * (i + 0.5), end - left));

    const fill = planFill(gallons(total), ethanol, vm.blend);
    cv.line(left, resultY, end, resultY, 1, t.panelEdge);
    [['Add 91', fill.gal91], ['Add E85', fill.galE85]].forEach(([label, amount], i) => {
        const bx = left + i * (w / 2);
        text(cv, label, bx, resultY + 30, w / 2 - 48, 22, t.text, bold);
        text(cv, fmt(amount, FUEL_DECIMALS) + ' gal', bx, resultY + 78, w / 2 - 48, 42,
            Number.isFinite(amount) ? t.accent : t.dim, number);
    });
    if (fill.note) text(cv, fill.note, left, y + h - 16, w - 48, 20, fill.unreachable ? t.warn : t.dim);
}

function draw(cv, t, vm) {
    const x = 16, y = vm.contentTop, gap = 12, h = vm.contentBottom - y;
    const leftW = 656, tankH = Math.round(h * 0.53);
    const reading = physical(vm, 'tankTotal', 'L'), total = reading.live ? reading.value : null;
    tank(cv, t, vm, total, x, y, leftW, tankH);
    vehicle(cv, t, vm, x, y + tankH + gap, leftW, h - tankH - gap);
    blender(cv, t, vm, total, x + leftW + gap, y, cv.w - 2 * x - leftW - gap, h);
}

module.exports = { draw, ids };
