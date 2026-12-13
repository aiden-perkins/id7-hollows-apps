'use strict';
const { physical } = require('./dynamics');
const { fmt, text } = require('./instruments');
const { readout } = require('./kit/gauges');
const { blender } = require('./fuel_blend');
const { CAPACITY_GAL, FUEL_DECIMALS, gallons, tankPercent } = require('./fuel_math');

const ids = ['tankTotal', 'tankLeft', 'tankRight', 'voltage', 'odometer', 'refuelDistance', 'refuelMpg'];
const number = { font: 'num' }, bold = { font: 'bold' }, right = { align: 'right' };

// Large numeric atlases contain digits, but omit the lowercase l in "gal".
function quantity(cv, t, amount, unit, x, baseline, size, unitSize, color) {
    const digits = cv.text(fmt(amount, FUEL_DECIMALS), x, baseline, size, color, number);
    return digits + 5 + cv.text(unit, x + digits + 5, baseline, unitSize, Number.isFinite(amount) ? t.unit : t.dim);
}
function tankVolumes(cv, t, litres, x, baseline, primary, secondary, color) {
    const width = quantity(cv, t, gallons(litres), 'gal', x, baseline, primary, Math.round(primary * 0.62), color);
    quantity(cv, t, litres, 'L', x + width + 16, baseline, secondary, Math.round(secondary * 0.8), t.dim);
}

function tankHeader(cv, t, vm, total, x, y, w, compact = false) {
    const left = x + 14, end = x + w - 14;
    const labelY = y + (compact ? 23 : 28), valueY = y + (compact ? 49 : 82);
    cv.roundRect(x, y, w, compact ? 58 : 104, 8, t.panelTop);
    text(cv, 'Fuel remaining', left, labelY, w / 2 - 14, 21, t.text, bold);
    text(cv, 'Current ethanol', end, labelY, w / 2 - 14, 21, t.text, { font: 'bold', align: 'right' });
    text(cv, fmt(vm.ethanolPct, FUEL_DECIMALS) + '%', end, valueY, w / 2 - 14, compact ? 25 : 40,
        Number.isFinite(vm.ethanolPct) ? t.text : t.dim, { font: 'num', align: 'right' });
    const percent = tankPercent(gallons(total));
    const level = fmt(percent, FUEL_DECIMALS) + '% of ' + CAPACITY_GAL + ' gal';
    if (compact) text(cv, level, left, valueY, w / 2 - 14, 20, t.dim);
    else {
        tankVolumes(cv, t, total, left, valueY, 44, 26, total === null ? t.dim : t.text);
        const barW = end - left - cv.textWidth('100.000% of ' + CAPACITY_GAL + ' gal', 19) - 18;
        cv.roundRect(left, y + 128, barW, 8, 4, t.track);
        if (percent > 0) cv.roundRect(left, y + 128, barW * percent / 100, 8, Math.min(4, barW * percent / 200), t.gaugeFill);
        text(cv, level, end, y + 139, end - left - barW, 19, t.dim, right);
    }
}

function tank(cv, t, vm, total, x, y, w, h) {
    cv.roundRect(x, y, w, h, 8, t.panelBottom);
    tankHeader(cv, t, vm, total, x + 12, y + 10, w - 24);
    const cy = y + (h + 156) / 2;
    cv.line(x + w / 2, cy - 28, x + w / 2, cy + 28, 1, t.panelEdge);
    [['Left tank', 'tankLeft'], ['Right tank', 'tankRight']].forEach(([label, id], i) => {
        const bx = x + 26 + i * w / 2, side = physical(vm, id, 'L');
        text(cv, label, bx, cy - 8, w / 2 - 40, 20, t.dim);
        tankVolumes(cv, t, side.live ? side.value : null, bx, cy + 25, 29, 20, side.live ? t.text : t.dim);
    });
}

function vehicle(cv, t, vm, x, y, w, h) {
    cv.roundRect(x, y, w, h, 8, t.panelBottom);
    cv.line(x + w / 2, y + 18, x + w / 2, y + h - 18, 1, t.panelEdge);
    const metrics = [
        ['Odometer', 'odometer', 'mi', 0], ['Battery voltage', 'voltage', 'V', 2],
        ['Distance since fill-up', 'refuelDistance', 'mi', 1], ['Avg MPG since fill-up', 'refuelMpg', 'MPG', 1],
    ];
    metrics.forEach(([label, id, unit, places], i) => {
        const value = physical(vm, id, unit);
        const bx = x + 26 + (i % 2) * w / 2, cy = y + (Math.floor(i / 2) + 0.5) * h / 2;
        text(cv, label, bx, cy - 8, w / 2 - 40, 20, t.dim);
        const amount = id === 'odometer' && value.live ? Math.floor(value.value) : value.value;
        readout(cv, t, bx, cy + 2, { value: value.live ? amount : null, decimals: places, size: 32, unit });
    });
}

function draw(cv, t, vm) {
    const x = 16 + (vm.instrumentLayout ? vm.contentLeft : 0), y = vm.contentTop, gap = 12, h = vm.contentBottom - y;
    const room = (vm.instrumentLayout ? vm.contentRight - vm.contentLeft : cv.w) - 32 - gap;
    const leftW = vm.instrumentLayout ? Math.round(room * 0.36) : 656;
    const tankH = Math.round(h * (vm.instrumentLayout ? 0.55 : 0.53));
    const reading = physical(vm, 'tankTotal', 'L'), total = reading.live ? reading.value : null;
    tank(cv, t, vm, total, x, y, leftW, tankH);
    vehicle(cv, t, vm, x, y + tankH + gap, leftW, h - tankH - gap);
    blender(cv, t, vm, total, { x: x + leftW + gap, y, w: room - leftW, h });
}

module.exports = { draw, ids, tankHeader, tankVolumes, vehicle };
