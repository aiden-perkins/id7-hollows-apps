'use strict';
const { RPM_MAX, RPM_REDLINE, PEDAL_COLORS, rpmColor, temperatureColor, text, get, fmt } = require('./instruments');
const { chassis, gMeter, pedalStatus, physical, liveRaw } = require('./dynamics');
const Icons = require('./footer_icons');
const { layer } = require('./kit/gauges');
const { gallons, tankPercent } = require('./fuel_math');

const M850I_GEAR_RATIOS = [5.500, 3.520, 2.200, 1.720, 1.317, 1.000, 0.823, 0.640];
const EXHAUST_BUTTONS = [
    { mode: 'open', key: 'exhaustOpen' },
    { mode: 'closed', key: 'exhaustClosed' },
    { mode: 'oem', key: 'exhaustOEM' },
];
// Fixed display references, not measured mechanical limits.
const BARS = [
    { id: 'rpm', label: 'RPM', unit: 'rpm', shownUnit: '', max: RPM_MAX, places: 0 },
    { id: 'horsepower', label: 'POWER', unit: 'hp', shownUnit: 'HP', max: 1000, places: 0 },
    { id: 'torque', label: 'TORQUE', unit: 'lb-ft', shownUnit: 'lb-ft', max: 1000, places: 0 },
    { id: 'boost', label: 'BOOST', unit: 'psi', shownUnit: 'PSI', max: 32, places: 1 },
    { id: 'brakePressure', label: 'BRAKE', unit: 'bar', shownUnit: 'bar', max: 84, places: 1,
        color: PEDAL_COLORS.brake, pedal: true, rawId: 'brakeStatus' },
    { id: 'acceleratorNative', label: 'ACCEL', unit: '%', shownUnit: '%', max: 100, places: 0,
        color: PEDAL_COLORS.accelerator, pedal: true },
];
function rpmRedline(cv, t, x, width, yAt, current) {
    const top = yAt(RPM_MAX), bottom = yAt(RPM_REDLINE);
    const fill = yAt(Math.max(RPM_REDLINE, current.value || 0));
    if (fill > top) cv.fillRect(x + 3, top, width - 6, fill - top, t.crit + '55');
    if (fill < bottom) cv.fillRect(x + 3, fill, width - 6, bottom - fill, current.live ? t.crit : t.dim);
}
function shiftMarkers(cv, t, vm, x, width, yAt, rpm) {
    if (rpm <= 0) return;
    const actual = get(vm, 'gear');
    const gear = actual.state === 'live' ? actual : get(vm, 'gearSelection');
    if (gear.state !== 'live') return;
    const index = gear.value - 1, ratio = M850I_GEAR_RATIOS[index];
    if (!ratio) return;
    const markers = [
        { next: M850I_GEAR_RATIOS[index + 1], from: x - 6, to: x + width - 4, color: t.accent2 },
        { next: M850I_GEAR_RATIOS[index - 1], from: x + 4, to: x + width + 6, color: t.text },
    ];
    for (const { next, from, to, color } of markers) {
        if (!next) continue;
        // Estimate the RPM in the adjacent ratio at the same road speed.
        const predicted = rpm * next / ratio, y = yAt(predicted);
        cv.line(from, y, to, y, 5, t.bg);
        cv.line(from, y, to, y, 2, predicted > RPM_MAX ? t.crit : color);
    }
}
function barReading(vm, field) {
    if (field.id === 'acceleratorNative') {
        const signal = get(vm, field.id);
        if (signal.state !== 'live') return { value: null, live: false, text: 'no data', unit: '' };
        if (typeof signal.value !== 'number') return { value: null, live: true, text: signal.value, unit: '' };
        return { value: signal.value, live: true, text: signal.value.toFixed(field.places).replace(/^-0$/, '0'), unit: field.shownUnit };
    }
    const raw = field.rawId ? liveRaw(vm, field.rawId) : null;
    if (raw !== null) return { value: raw, live: true, text: fmt(raw, 0), unit: 'RAW', max: vm.model.definitions[field.rawId].invalidFrom - 1 };
    const current = physical(vm, field.id, field.unit);
    const value = current.value === null || field.pedal ? current.value : Math.max(0, current.value);
    return { value, live: current.live, text: fmt(value, field.places), unit: field.shownUnit };
}
function bars(cv, t, vm, box) {
    const column = box.w / BARS.length, width = 48;
    const top = box.y + 96, bottom = box.y + box.h - 8;
    const scales = layer(['driving-bars', t.name, box.w, box.h].join('|'), box.w, box.h, (back) => {
        BARS.forEach((field, index) => {
            const cx = column * (index + 0.5), x = cx - width / 2, height = bottom - top;
            text(back, field.label, cx, 22, column - 4, 16, t.dim, { align: 'center', font: 'bold' });
            back.roundRect(x, 96, width, height, 6, t.track);
            back.strokeRoundRect(x, 96, width, height, 6, 2, t.tick);
            for (let tick = 0; tick <= 4; tick++) {
                const y = box.h - 8 - height * tick / 4;
                back.line(x + width + 3, y, x + width + 8, y, 1, t.tick);
            }
        });
    }, cv.textScale);
    cv.blit(scales, box.x, box.y);
    BARS.forEach((field, index) => {
        const cx = box.x + column * (index + 0.5), x = cx - width / 2;
        const current = barReading(vm, field), value = current.value;
        const rpm = field.id === 'rpm';
        const color = current.live ? field.color || t.accent : t.dim;
        const readoutColor = rpm && current.live ? rpmColor(t, value) : color;
        const shown = current.text, options = { align: 'center', font: 'num' };
        const size = Math.min(34, 34 * (column - 8) / Math.max(1, cv.textWidth(shown, 34, options)));
        text(cv, shown, cx, box.y + 60, column - 8, size, readoutColor, options);
        text(cv, current.unit, cx, box.y + 83, column - 8, 17, t.dim, { align: 'center' });
        const max = current.max || field.max;
        const yAt = (v) => bottom - 3 - (bottom - top - 6) * Math.max(0, Math.min(1, v / max));
        const y = yAt(value || 0), height = bottom - 3 - y;
        if (height > 0) cv.roundRect(x + 3, y, width - 6, height, Math.min(4, height / 2), color);
        if (rpm) rpmRedline(cv, t, x, width, yAt, current);
        if (height > 4) cv.line(x + 7, y + 2, x + width - 7, y + 2, 2, current.live ? t.text : t.dim);
        if (rpm && current.live) shiftMarkers(cv, t, vm, x, width, yAt, value);
    });
}
function footerValue(cv, icon, shown, color, x, cy, width, maxSize = 36) {
    const valueX = x + 44, available = width - 44, options = { font: 'num' };
    const size = Math.min(maxSize, maxSize * (available - 2) / Math.max(1, cv.textWidth(shown, maxSize, options)));
    const symbol = layer('driving-icon|' + icon.name + '|' + color, 44, 44,
        (back) => icon(back, 22, 22, color), cv.textScale);
    cv.blit(symbol, x - 4, cy - 22);
    cv.text(shown, valueX, cy + size * 0.36, size, color, options);
}
function readout(cv, t, vm, id, icon, unit, x, cy, width, places) {
    const current = physical(vm, id, unit), shown = fmt(current.value, places) + ' ' + (unit === 'F' ? '°F' : unit);
    const color = unit === 'F' ? temperatureColor(t, id, current) : (current.live ? t.accent : t.dim);
    footerValue(cv, icon, shown, color, x, cy, width);
}
function fuel(cv, t, vm, x, cy, width) {
    const current = physical(vm, 'tankTotal', 'L');
    const gal = gallons(current.value);
    const shown = fmt(gal, 2) + ' G  ' + fmt(tankPercent(gal), 0) + '%';
    footerValue(cv, Icons.fuel, shown, current.live ? t.accent : t.dim, x, cy, width, 32);
}
function exhaustControls(cv, t, vm, x, cy) {
    const w = 140, h = 56, gap = 14, by = cy - h / 2;
    EXHAUST_BUTTONS.forEach(({ mode, key }, index) => {
        const bx = x + index * (w + gap);
        const selected = vm.exhaustMode === mode;
        const button = layer(['driving-exhaust', t.name, mode, selected].join('|'), w + 4, h + 4, (back) => {
            const fill = selected ? '#ffffff' : t.panelTop, ink = selected ? '#11151a' : t.text;
            const cx = w / 2 + 2, middle = h / 2 + 2;
            back.roundRect(2, 2, w, h, 7, fill);
            back.strokeRoundRect(2, 2, w, h, 7, 1.5, selected ? fill : t.tick);
            if (mode === 'oem') back.text('OEM', cx, middle + 9, 25, ink, { font: 'bold', align: 'center', literal: true });
            else Icons.exhaustValve(back, cx, middle, ink, fill, mode === 'open');
        }, cv.textScale);
        cv.blit(button, bx - 2, by - 2);
        cv.targets.push({ key, x: bx, y: by, w, h, run: () => vm.setExhaust(mode) });
    });
}
module.exports = function driving(cv, t, vm) {
    const top = vm.contentTop + 4, bottom = vm.contentBottom - 4;
    const footerTop = bottom - 88, height = footerTop - 12 - top;
    gMeter(cv, t, vm, { x: 16, y: top, w: 256, h: height });
    pedalStatus(cv, t, vm, 'parkingBrake', 'PARKING BRAKE', 78, top + height - 32, 124);
    pedalStatus(cv, t, vm, 'kickdown', 'KICKDOWN', 210, top + height - 32, 124);
    chassis(cv, t, vm, { x: 288, y: top, w: 740, h: height });
    bars(cv, t, vm, { x: 1056, y: top, w: 528, h: height });
    cv.line(16, footerTop, 1584, footerTop, 1, t.track);
    const footerMiddle = footerTop + 44;
    readout(cv, t, vm, 'oilCds', Icons.oil, 'F', 16, footerMiddle, 152, 0);
    readout(cv, t, vm, 'coolantCds', Icons.coolant, 'F', 184, footerMiddle, 152, 0);
    readout(cv, t, vm, 'transmission2', Icons.transmission, 'F', 352, footerMiddle, 152, 0);
    readout(cv, t, vm, 'voltage', Icons.battery, 'V', 520, footerMiddle, 168, 2);
    fuel(cv, t, vm, 704, footerMiddle, 236);
    const liveEthanol = Number.isFinite(vm.ethanolPct);
    footerValue(cv, Icons.ethanol, liveEthanol ? fmt(vm.ethanolPct, 1) + '%' : '--',
        liveEthanol ? t.accent : t.dim, 956, footerMiddle, 156);
    cv.line(1124, footerMiddle - 24, 1124, footerMiddle + 24, 1, t.track);
    exhaustControls(cv, t, vm, 1136, footerMiddle);
};
