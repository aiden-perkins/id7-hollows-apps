'use strict';
const { RPM_MAX, RPM_REDLINE, PEDAL_COLORS, rpmColor, readinessColor, temperatureColor, text, fittedText, get, fmt } = require('./instruments');
const { chassis, gMeter, pedalStatus, physical, liveRaw } = require('./dynamics');
const Icons = require('./footer_icons');
const { layer } = require('./kit/gauges');

const PAGE_GUTTER = 16;
const GAUGE_GAP = 24;
const M850I_GEAR_RATIOS = [5.500, 3.520, 2.200, 1.720, 1.317, 1.000, 0.823, 0.640];
const FOOTER_READOUTS = [
    ['oilCds', Icons.oil, 'F', 0],
    ['coolantCds', Icons.coolant, 'F', 0],
    ['transmission2', Icons.transmission, 'F', 0],
    ['voltage', Icons.battery, 'V', 2],
];
const EXHAUST_BUTTONS = [
    { mode: 'open', key: 'exhaustOpen' },
    { mode: 'closed', key: 'exhaustClosed' },
    { mode: 'oem', key: 'exhaustOEM' },
];
// Display only the three BMW states inferred from the drive logs.
const BRAKE_STATUSES = new Map([
    [0, brakeIndicator('OFF', 0)],
    [7, brakeIndicator('ON', 1)],
    [23, brakeIndicator('STOPPED', 1)],
]);
const BRAKE_UNAVAILABLE = brakeIndicator('—', null);
const BRAKE_BAR = { id: 'brakePressure', label: 'BRAKE', unit: 'bar', shownUnit: 'bar', max: 84, places: 1,
    color: PEDAL_COLORS.brake, pedal: true };
// Fixed display references, not measured mechanical limits.
const BARS = [
    { id: 'rpm', label: 'RPM', unit: 'rpm', shownUnit: '', max: RPM_MAX, places: 0 },
    { id: 'horsepower', label: 'POWER', unit: 'hp', shownUnit: 'HP', max: 1000, places: 0 },
    { id: 'torque', label: 'TORQUE', unit: 'lb-ft', shownUnit: 'lb-ft', max: 1000, places: 0 },
    { id: 'boost', label: 'BOOST', unit: 'psi', shownUnit: 'PSI', max: 32, places: 1 },
    BRAKE_BAR,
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
        { next: M850I_GEAR_RATIOS[index + 1], from: x - 6, to: x + width - 4, color: t.shiftUp, left: true },
        { next: M850I_GEAR_RATIOS[index - 1], from: x + 4, to: x + width + 6, color: t.shiftDown, left: false },
    ];
    for (const { next, from, to, color, left } of markers) {
        if (!next) continue;
        // Estimate the RPM in the adjacent ratio at the same road speed.
        const predicted = rpm * next / ratio, y = yAt(predicted);
        cv.line(from, y, to, y, 5, t.bg);
        const stroke = predicted > RPM_MAX ? t.crit : color;
        cv.line(from, y, to, y, 2, stroke);
        if (vm.instrumentLayout) {
            const edge = left ? from : to, tip = left ? edge + 6 : edge - 6;
            cv.polyline([[edge, y - 4], [tip, y], [edge, y + 4]], 2, stroke);
        }
    }
}
function brakeIndicator(text, value) {
    const track = value === null ? '#151619' : value ? PEDAL_COLORS.brake : '#24262b';
    return { text, unit: '', live: value !== null, value, max: 1, indicator: true, track };
}
function barReading(vm, field) {
    if (field.id === 'acceleratorNative') {
        const signal = get(vm, field.id);
        if (signal.state !== 'live') return { value: null, live: false, text: 'no data', unit: '' };
        if (typeof signal.value !== 'number') return { value: null, live: true, text: signal.value, unit: '' };
        return { value: signal.value, live: true, text: signal.value.toFixed(field.places).replace(/^-0$/, '0'), unit: field.shownUnit };
    }
    if (field.id === BRAKE_BAR.id) {
        const code = liveRaw(vm, 'brakeStatus');
        if (code !== null) return BRAKE_STATUSES.get(code) || BRAKE_UNAVAILABLE;
    }
    const current = physical(vm, field.id, field.unit);
    if (field.id === BRAKE_BAR.id && !current.live) return BRAKE_UNAVAILABLE;
    const value = current.value === null || field.pedal ? current.value : Math.max(0, current.value);
    return { value, live: current.live, text: fmt(value, field.places), unit: field.shownUnit };
}
function bars(cv, t, vm, box) {
    // Let ticks and centered labels extend past the outer tracks.
    const layerX = box.x - GAUGE_GAP / 2, layerWidth = box.w + GAUGE_GAP;
    const pedalGap = vm.instrumentLayout ? 18 : 0;
    const column = (layerWidth - pedalGap) / BARS.length, width = column - GAUGE_GAP;
    const center = (index) => column * (index + 0.5) + (BARS[index].pedal ? pedalGap : 0);
    const top = box.y + 96, bottom = box.y + box.h - 8;
    const brake = barReading(vm, BRAKE_BAR);
    const scales = layer(['driving-bars', t.name, pedalGap, layerWidth, box.h, brake.indicator].join('|'), layerWidth, box.h, (back) => {
        BARS.forEach((field, index) => {
            const cx = center(index), x = cx - width / 2, height = bottom - top;
            const indicator = field === BRAKE_BAR && brake.indicator;
            const labelColor = !t.originalColors && field.pedal && !indicator ? field.color : t.dim;
            text(back, field.label, cx, 22, column - 4, 16, labelColor, { align: 'center', font: 'bold' });
            if (indicator) return;
            back.roundRect(x, 96, width, height, 6, t.track);
            back.strokeRoundRect(x, 96, width, height, 6, 2, t.tick);
            for (let tick = 0; tick <= 4; tick++) {
                const y = box.h - 8 - height * tick / 4;
                back.line(x + width + 3, y, x + width + 8, y, 1, t.tick);
            }
        });
    }, cv.textScale);
    cv.blit(scales, layerX, box.y);
    BARS.forEach((field, index) => {
        const cx = layerX + center(index), x = cx - width / 2;
        const current = field === BRAKE_BAR ? brake : barReading(vm, field), value = current.value;
        if (current.indicator) {
            const ink = !current.live ? t.dim : value ? field.color : t.text;
            fittedText(cv, current.text, cx, box.y + 68, column - 8, 30, ink, { align: 'center', font: 'bold', literal: true });
            cv.roundRect(x, top, width, bottom - top, 6, current.track);
            return;
        }
        const rpm = field.id === 'rpm';
        const color = current.live ? field.color || (rpm ? t.rpmFill : t.gaugeFill) : t.dim;
        const activePedal = field.pedal && (t.originalColors || value !== 0);
        let readoutColor = current.live ? t.accent : t.dim;
        if (current.live && rpm) readoutColor = rpmColor(t, value);
        if (current.live && activePedal) readoutColor = field.color;
        const shown = current.text;
        const font = vm.instrumentLayout && value === null && shown !== '--' ? 'label' : 'num';
        const options = { align: 'center', font };
        fittedText(cv, shown, cx, box.y + 60, column - 8, 34, readoutColor, options);
        text(cv, current.unit, cx, box.y + 83, column - 8, 17, t.unit, { align: 'center' });
        const max = current.max || field.max;
        const yAt = (v) => bottom - 3 - (bottom - top - 6) * Math.max(0, Math.min(1, v / max));
        const y = yAt(value || 0), height = bottom - 3 - y;
        if (height > 0) cv.roundRect(x + 3, y, width - 6, height, Math.min(4, height / 2), color);
        if (rpm) rpmRedline(cv, t, x, width, yAt, current);
        const cap = field.pedal || rpm ? t.text : t.gaugeTip;
        if (height > 4) cv.line(x + 7, y + 2, x + width - 7, y + 2, 2, current.live ? cap : t.dim);
        if (rpm && current.live) shiftMarkers(cv, t, vm, x, width, yAt, value);
    });
}
function footerValue(cv, icon, shown, color, x, cy, width) {
    const valueX = x + 44, available = width - 44, options = { font: 'num' };
    const size = Math.min(36, 36 * (available - 2) / Math.max(1, cv.textWidth(shown, 36, options)));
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
function ethanolReadout(cv, t, percent, x, cy, width) {
    if (!Number.isFinite(percent)) {
        footerValue(cv, Icons.ethanol, '--', t.dim, x, cy, width);
        return;
    }
    const shown = fmt(percent, 1);
    const color = readinessColor(t, 'ethanolPct', Number(shown));
    footerValue(cv, Icons.ethanol, shown + '%', color, x, cy, width);
}
function exhaustControls(cv, t, vm, barBox, cy) {
    const h = 56, by = cy - h / 2;
    const w = (barBox.w - GAUGE_GAP * (EXHAUST_BUTTONS.length - 1)) / EXHAUST_BUTTONS.length;
    EXHAUST_BUTTONS.forEach(({ mode, key }, index) => {
        const bx = barBox.x + index * (w + GAUGE_GAP);
        const selected = vm.exhaustMode === mode;
        const button = layer(['driving-exhaust', t.name, vm.instrumentLayout, mode, selected, w].join('|'), w + 4, h + 4, (back) => {
            const inverted = selected && !vm.instrumentLayout;
            const fill = inverted ? t.selectedFill : t.panelTop, ink = inverted ? '#11151a' : t.text;
            const cx = w / 2 + 2, middle = h / 2 + 2;
            back.roundRect(2, 2, w, h, 7, fill);
            back.strokeRoundRect(2, 2, w, h, 7, 1.5, inverted ? fill : t.tick);
            if (mode === 'oem') back.text('OEM', cx, middle + 9, 25, ink, { font: 'bold', align: 'center', literal: true });
            else Icons.exhaustValve(back, cx, middle, ink, fill, mode === 'open');
            if (selected && vm.instrumentLayout) back.line(cx - 20, h - 2, cx + 20, h - 2, 3, t.sel);
        }, cv.textScale);
        cv.blit(button, bx - 2, by - 2);
        cv.targets.push({ key, x: bx, y: by, w, h, run: () => vm.setExhaust(mode) });
    });
}
module.exports = function driving(cv, t, vm) {
    const left = vm.contentLeft + PAGE_GUTTER, right = vm.contentRight - PAGE_GUTTER;
    const top = vm.contentTop + 4, bottom = vm.contentBottom - 4;
    const footerTop = bottom - 88, height = footerTop - 12 - top;
    const meterBox = { x: left, y: top, w: 256, h: height };
    const chassisBox = { x: left + meterBox.w + PAGE_GUTTER, y: top, w: 740, h: height };
    const divider = chassisBox.x + chassisBox.w, barLeft = divider + PAGE_GUTTER;
    const barBox = { x: barLeft, y: top, w: right - barLeft, h: height };
    gMeter(cv, t, vm, meterBox);
    const pedalWidth = 124, pedalY = top + height - 32;
    pedalStatus(cv, t, vm, 'parkingBrake', 'PARKING BRAKE', left + pedalWidth / 2, pedalY, pedalWidth);
    pedalStatus(cv, t, vm, 'kickdown', 'KICKDOWN', left + meterBox.w - pedalWidth / 2, pedalY, pedalWidth);
    chassis(cv, t, vm, chassisBox);
    bars(cv, t, vm, barBox);
    cv.line(left, footerTop, right, footerTop, 1, t.track);
    const footerMiddle = footerTop + 44;
    const column = (divider - left) / (FOOTER_READOUTS.length + 1);
    FOOTER_READOUTS.forEach(([id, icon, unit, places], index) => {
        readout(cv, t, vm, id, icon, unit, left + index * column, footerMiddle, column - PAGE_GUTTER, places);
    });
    ethanolReadout(cv, t, vm.ethanolPct, divider - column, footerMiddle, column - PAGE_GUTTER);
    cv.line(divider, footerMiddle - 24, divider, footerMiddle + 24, 1, t.track);
    exhaustControls(cv, t, vm, barBox, footerMiddle);
};

Object.assign(module.exports, { BARS, M850I_GEAR_RATIOS, FOOTER_READOUTS, barReading, readout, ethanolReadout, exhaustControls });
