'use strict';
const { layer } = require('./kit/gauges');
const { text, get, fmt, calibrated, temperatureColor, rpmColor, RPM_MAX, RPM_REDLINE } = require('./instruments');
const { physical, chassis, gMeter, pedalStatus, centeredNumber, drawDamperCurrent } = require('./dynamics');
const { BARS, M850I_GEAR_RATIOS, FOOTER_READOUTS, barReading, footerValue, readout, exhaustControls } = require('./driving');
const { dial } = require('./meters');
const { ethanol } = require('./footer_icons');
const { pageBox, columns, rows, inset } = require('./layout_geometry');

const center = { align: 'center' }, right = { align: 'right' }, bold = { font: 'bold' };
const num = { font: 'num' }, centerNum = { font: 'num', align: 'center' };
const fraction = (value, max) => Math.max(0, Math.min(1, value / max));

function forwardGear(vm) {
    const actual = get(vm, 'gear'), gear = actual.state === 'live' ? actual : get(vm, 'gearSelection');
    return gear.state === 'live' && !gear.retained && Number.isInteger(gear.value) && gear.value > 0 ?
        gear.value : null;
}

function tachometer(cv, t, vm, box, large) {
    const b = inset(box, 12, 0), gear = forwardGear(vm), rpm = barReading(vm, BARS[0]);
    const middle = b.y + b.h / 2, gearW = large ? 105 : 55, digitsW = large ? 165 : 94;
    const left = b.x + gearW + digitsW + 12, width = b.x + b.w - left - 5;
    const h = large ? 24 : 10, y = Math.round(middle - h / 2 - 3);
    cv.roundRect(box.x, box.y, box.w, box.h, 7, t.panelBottom);
    for (const [label, value, x, w, color] of [
        ['GEAR', gear || '--', b.x, gearW, gear ? t.text : t.dim],
        ['RPM', rpm.text, b.x + gearW, digitsW, rpm.live ? rpmColor(t, rpm.value) : t.dim],
    ]) {
        const size = large ? 52 : 35;
        text(cv, label, x + w / 2, middle - size * 0.46, w - 4, large ? 16 : 13, t.dim, center);
        text(cv, value, x + w / 2, middle + size * 0.52, w - 4, size, color, centerNum);
    }
    const segments = 28, step = width / segments;
    function segment(canvas, i, color, x, top) {
        const slant = Math.min(6, step / 4), from = x + i * step, end = from + step - 2;
        canvas.quad([[from, top + h], [from + slant, top], [end, top], [end - slant, top + h]], color);
    }
    const scale = layer(['layout-tach', t.name, width, h].join('|'), width + 12, h + 21, (back) => {
        for (let i = 0; i < segments; i++) segment(back, i, i * RPM_MAX / segments >= RPM_REDLINE ? t.crit + '60' : t.track, 0, 0);
        for (let i = 0; i <= 7; i++) {
            const x = Math.max(6, Math.min(width - 10, width * i / 7));
            text(back, i ? i + 'k' : '0', x, h + 16, 26, 14, t.dim, center);
        }
    }, cv.textScale);
    cv.blit(scale, left, y);
    const lit = Math.ceil(fraction(rpm.value, RPM_MAX) * segments);
    for (let i = 0; i < lit; i++) {
        segment(cv, i, rpm.live ? (i * RPM_MAX / segments >= RPM_REDLINE ? t.crit : t.rpmFill) : t.dim, left, y);
    }
    const ratio = M850I_GEAR_RATIOS[gear - 1];
    if (!ratio || !rpm.live || rpm.value <= 0) return;
    for (const delta of [-1, 1]) {
        const adjacent = M850I_GEAR_RATIOS[gear - 1 + delta];
        if (!adjacent) continue;
        const predicted = rpm.value * adjacent / ratio;
        const px = left + fraction(predicted, RPM_MAX) * width;
        const color = predicted > RPM_MAX ? t.crit : delta > 0 ? t.shiftUp : t.shiftDown;
        const wing = delta > 0 ? y - 8 : y - 2, point = delta > 0 ? y - 2 : y - 8;
        cv.polyline([[px - 4, wing], [px, point], [px + 4, wing]], 2, color);
        cv.line(px, y + 1, px, y + h - 1, 2, color);
    }
}

function bar(cv, t, vm, field, box, upright = false) {
    const b = inset(box, 10, 4), r = barReading(vm, field);
    const color = r.live ? field.color || t.gaugeFill : t.dim;
    const valueColor = r.live ? (field.pedal && r.value !== 0 ? color : t.text) : t.dim;
    const level = fraction(r.value, r.max || field.max), cx = b.x + b.w / 2;
    cv.roundRect(box.x, box.y, box.w, box.h, 6, t.panelBottom);
    const size = upright ? 30 : Math.min(33, b.h * 0.50);
    const options = r.value === null && r.text !== '--' ? (upright ? center : right) :
        { font: 'num', align: upright ? 'center' : 'right' };
    if (upright) {
        text(cv, field.label, cx, b.y + 18, b.w, 16, t.dim, center);
        const y = b.y + 27, h = b.h - 88, w = Math.min(32, b.w * 0.4);
        cv.roundRect(cx - w / 2, y, w, h, 4, t.track);
        if (level > 0) cv.fillRect(cx - w / 2 + 2, y + (1 - level) * h, w - 4, level * h, color);
        const fitted = Math.min(size, size * b.w / Math.max(1, cv.textWidth(r.text, size, options)));
        text(cv, r.text, cx, b.y + b.h - 23, b.w, fitted, valueColor, options);
        text(cv, r.unit, cx, b.y + b.h - 3, b.w, 17, t.unit, center);
    } else {
        const y = b.y + b.h * 0.54, unitWidth = r.unit ? cv.textWidth(r.unit, 16) + 5 : 0;
        text(cv, field.label, b.x, y, b.w * 0.4, 16, t.dim, bold);
        const room = b.w * 0.60 - unitWidth;
        const fitted = Math.min(size, size * room / Math.max(1, cv.textWidth(r.text, size, options)));
        text(cv, r.text, b.x + b.w - unitWidth, y + 2, room, fitted, valueColor, options);
        text(cv, r.unit, b.x + b.w, y + 1, unitWidth, 16, t.unit, right);
        cv.roundRect(b.x, b.y + b.h - 9, b.w, 5, 2, t.track);
        if (level > 0) cv.fillRect(b.x, b.y + b.h - 9, b.w * level, 5, color);
    }
}

function wheelReport(cv, t, vm, box) {
    const b = inset(box, 13, 8);
    cv.roundRect(box.x, box.y, box.w, box.h, 7, t.panelBottom);
    const widths = [0.18, 0.09, 0.09, 0.14, 0.16, 0.17, 0.17], widthsPx = widths.map((v) => v * b.w);
    const centers = [];
    let edge = b.x;
    for (const width of widthsPx) { centers.push(edge + width / 2); edge += width; }
    const step = Math.min(62, (b.h * 0.56 - 22) / 4);
    ['Wheel', 'PSI', '°F', 'MPH', 'Steer °', 'Comp A', 'Reb A'].forEach((value, i) =>
        text(cv, value, centers[i], b.y + 16, widthsPx[i], 17, t.dim, center));
    let front = physical(vm, 'frontAxleNative', 'deg');
    if (!front.live) {
        const diag = physical(vm, 'frontAxle', 'deg');
        if (diag.live || front.value === null) front = diag;
    }
    const rear = physical(vm, 'rearAxle', 'deg');
    ['FLH', 'FRH', 'RLH', 'RRH'].forEach((wheel, i) => {
        const y = b.y + 23 + step * (i + 0.5), angle = i < 2 ? front : rear;
        cv.line(b.x, y - step / 2, b.x + b.w, y - step / 2, 1, t.panelEdge);
        text(cv, ['Front L', 'Front R', 'Rear L', 'Rear R'][i], centers[0], y + 7, widthsPx[0], 19, t.text, center);
        for (const [column, prefix, unit, places] of [[1, 'pressure', 'psi', 0], [2, 'tyreTemp', 'F', 0], [3, 'wheelSpeed', 'mph', 1]]) {
            const r = physical(vm, prefix + wheel, unit);
            const color = unit === 'F' ? temperatureColor(t, prefix, r) : r.live ? t.text : t.dim;
            centeredNumber(cv, fmt(r.value, places), centers[column], y + 8, widthsPx[column] - 3, 24, color);
        }
        const w = Math.min(60, widthsPx[4] - 6), h = Math.min(32, step - 7);
        cv.strokeRoundRect(centers[4] - w / 2, y - h / 2, w, h, 6, 1.5, t.tick);
        centeredNumber(cv, fmt(angle.value, 1) + '°', centers[4], y + 7, w - 3, 20, angle.live ? t.accent2 : t.dim);
        drawDamperCurrent(cv, t, vm, 'damperCompression' + wheel, centers[5], y + 8, widthsPx[5] - 3);
        drawDamperCurrent(cv, t, vm, 'damperRebound' + wheel, centers[6], y + 8, widthsPx[6] - 3);
    });
    const top = b.y + 26 + step * 4, rowH = (b.y + b.h - top) / 4;
    const xs = [b.x, b.x + b.w * 0.45, b.x + b.w * 0.70, b.x + b.w * 0.94];
    ['Axle', 'HP', 'Sway Nm', 'Split %'].forEach((s, i) =>
        text(cv, s, xs[i], top + rowH * 0.6, b.w * 0.26, 16, t.dim, i ? right : bold));
    const share = physical(vm, 'rearTorqueShare', '%');
    ['Front', 'Rear'].forEach((name, i) => {
        const y = top + rowH * (i + 1.62);
        const power = physical(vm, i ? 'rearPower' : 'frontPower', 'hp');
        const sway = physical(vm, 'sway' + name + 'MotorActual', 'Nm');
        const split = share.value === null || i === 1 ? share.value : 100 - share.value;
        text(cv, name, xs[0], y, b.w * 0.23, 20, t.text);
        for (const [j, value, live, places] of [[1, power.live ? power.value : null, power.live, 0],
            [2, sway.value, sway.live, 2], [3, split, share.live, 1]]) {
            text(cv, fmt(value, places), xs[j], y, b.w * 0.22, 23, live ? t.text : t.dim, { align: 'right', font: 'num' });
        }
    });
    const diff = physical(vm, 'rearDiffLockTorque', 'Nm'), bottom = b.y + b.h;
    cv.line(b.x, bottom - rowH, b.x + b.w, bottom - rowH, 1, t.panelEdge);
    text(cv, 'Rear differential lock', b.x, bottom - 4, b.w * 0.62, 17, t.dim);
    text(cv, fmt(diff.live ? diff.value : null, 0) + ' Nm', xs[3], bottom - 4, b.w * 0.33, 22, diff.live ? t.text : t.dim, right);
}

function traces(cv, t, vm, box) {
    const now = Date.now(), windowMs = 20000, start = now - windowMs;
    const b = inset(box, 12, 6), labelW = 116, width = b.w - labelW - 44, left = b.x + labelW;
    cv.roundRect(box.x, box.y, box.w, box.h, 7, t.panelBottom);
    const lanes = rows({ x: b.x, y: b.y, w: b.w, h: b.h - 23 }, [1, 1, 1, 1], 3);
    lanes.forEach((lane, index) => {
        const field = BARS[index], r = barReading(vm, field), d = vm.model.definitions[field.id];
        const color = index % 2 ? t.bank2 : t.trace, top = lane.y + 4, h = lane.h - 8;
        text(cv, field.label + (r.unit ? ' · ' + r.unit : ''), b.x, lane.y + lane.h * 0.39, labelW - 5, 16, t.dim, bold);
        text(cv, r.text, b.x, lane.y + lane.h * 0.82, labelW - 5, 29, r.live ? (index ? t.text : rpmColor(t, r.value)) : t.dim, num);
        cv.fillRect(left, top, width, h, t.panelTop);
        for (let i = 1; i < 4; i++) cv.line(left + width * i / 4, top, left + width * i / 4, top + h, 1, t.panelEdge);
        text(cv, String(field.max), b.x + b.w, top + 13, 42, 14, t.dim, right);
        text(cv, '0', b.x + b.w, top + h - 1, 42, 14, t.dim, right);
        if (!calibrated(d) || d.unit !== field.unit) return;
        const history = vm.model.readings[field.id].history;
        let first = history.length;
        while (first && history[first - 1].at >= start) first--;
        let previous = null;
        for (let i = first; i < history.length; i++) {
            const p = history[i];
            if (!Number.isFinite(p.value) || p.at > now) { previous = null; continue; }
            const x = left + (p.at - start) / windowMs * width, y = top + h - 2 - fraction(p.value, field.max) * (h - 4);
            if (previous && p.at - previous.at <= d.staleMs) cv.line(previous.x, previous.y, x, y, 2.5, color);
            else cv.circle(x, y, 2, color);
            previous = { x, y, at: p.at };
        }
    });
    text(cv, '-20 s', left, b.y + b.h - 1, 60, 16, t.dim);
    text(cv, '-10 s', left + width / 2, b.y + b.h - 1, 60, 16, t.dim, center);
    text(cv, 'Now', left + width, b.y + b.h - 1, 60, 16, t.dim, right);
}

function forcePlot(cv, t, vm, box) {
    // The shared G-meter reserves 140 px for the switches and caption in its original column.
    // These layouts put the switches in the footer and reserve only its peak caption here.
    const radius = Math.min(108, (box.w - 32) / 2, (box.h - 42) / 2);
    const frameH = 2 * radius + 140, cy = box.y + (box.h - 27) / 2;
    gMeter(cv, t, vm, { x: box.x, y: cy - frameH / 2, w: box.w, h: frameH });
}

function race(cv, t, vm, b) {
    const [rev, body] = rows(b, [23, 77]);
    tachometer(cv, t, vm, rev, true);
    const [stats, car, force] = columns(body, [23, 50, 27]);
    rows(stats, [1, 1, 1, 1, 1], 4).forEach((slot, i) => bar(cv, t, vm, BARS[i + 1], slot));
    chassis(cv, t, vm, car);
    const [plot, axes] = rows(force, [81, 19], 0);
    forcePlot(cv, t, vm, plot);
    columns(axes, [1, 1], 4).forEach((cell, i) => {
        const value = physical(vm, i ? 'gLong' : 'gLat', 'g'), cx = cell.x + cell.w / 2;
        text(cv, i ? 'Longitudinal' : 'Lateral', cx, cell.y + cell.h * 0.31, cell.w, 16, t.dim, center);
        text(cv, fmt(value.value, 2) + ' G', cx, cell.y + cell.h * 0.85, cell.w, 26, value.live ? t.text : t.dim, centerNum);
    });
}

function sport(cv, t, vm, b) {
    const [cluster, report] = columns(b, [54, 46]);
    const [rev, dials, metrics] = rows(cluster, [18, 64, 18], 5);
    tachometer(cv, t, vm, rev, false);
    const [power, torque] = columns(dials, [1, 1], 4);
    dial(cv, t, vm, 'horsepower', 'Power', power, t.trace);
    dial(cv, t, vm, 'torque', 'Torque', torque, t.bank2);
    columns(metrics, [1, 1, 1], 6).forEach((slot, i) => bar(cv, t, vm, BARS[i + 3], slot));
    const [force, wheels] = columns(report, [34, 66], 6);
    forcePlot(cv, t, vm, force);
    wheelReport(cv, t, vm, wheels);
}

function pit(cv, t, vm, b) {
    const [history, inputs, wheels] = columns(b, [46, 21, 33], 10);
    const [rev, plot] = rows(history, [18, 82]);
    tachometer(cv, t, vm, rev, false);
    traces(cv, t, vm, plot);
    const [force, pedals] = rows(inputs, [67, 33], 4);
    forcePlot(cv, t, vm, force);
    rows(pedals, [1, 1], 4).forEach((slot, i) => bar(cv, t, vm, BARS[i + 4], slot));
    wheelReport(cv, t, vm, wheels);
}

function corner(cv, t, vm, b) {
    const [handling, drivetrain] = columns(b, [49, 51]);
    const [rev, car] = rows(drivetrain, [16, 84], 6);
    const [body, engine] = rows(handling, [80, 20], 5);
    tachometer(cv, t, vm, rev, false);
    const [brake, force, accel] = columns(body, [18, 64, 18], 6);
    bar(cv, t, vm, BARS[4], brake, true);
    bar(cv, t, vm, BARS[5], accel, true);
    const amount = physical(vm, 'gForce', 'g');
    text(cv, fmt(amount.value, 2) + ' G', force.x + force.w / 2, force.y + 34, force.w, 38, amount.live ? t.accent : t.dim, centerNum);
    forcePlot(cv, t, vm, { x: force.x, y: force.y + 39, w: force.w, h: force.h - 39 });
    columns(engine, [1, 1, 1], 6).forEach((slot, i) => bar(cv, t, vm, BARS[i + 1], slot));
    chassis(cv, t, vm, car);
}

const layouts = new Map([['race', race], ['dials', sport], ['pit', pit], ['corner', corner]]);
function draw(cv, t, vm, layout) {
    const page = pageBox(vm), footerH = 66;
    layouts.get(layout)(cv, t, vm, { x: page.x, y: page.y, w: page.w, h: page.h - footerH - 8 });
    const y = page.y + page.h - footerH, cy = y + footerH / 2;
    const [vitals, switches, exhaust] = columns({ x: page.x, y, w: page.w, h: footerH }, [52, 18, 30]);
    cv.line(page.x, y, page.x + page.w, y, 1, t.panelEdge);
    const cells = columns(vitals, [1, 1, 1, 1, 1], 4);
    FOOTER_READOUTS.forEach(([id, icon, unit, places], i) => readout(cv, t, vm, id, icon, unit, cells[i].x, cy, cells[i].w, places));
    const live = Number.isFinite(vm.ethanolPct);
    footerValue(cv, ethanol, live ? fmt(vm.ethanolPct, 1) + '%' : '--', live ? t.accent : t.dim, cells[4].x, cy, cells[4].w);
    columns(switches, [1, 1], 6).forEach((cell, i) => pedalStatus(cv, t, vm, i ? 'kickdown' : 'parkingBrake',
        i ? 'KICKDOWN' : 'PARKING BRAKE', cell.x + cell.w / 2, cy - 16, cell.w));
    exhaustControls(cv, t, vm, exhaust, cy);
}

module.exports = { draw, hasLayout: (id) => layouts.has(id) };
