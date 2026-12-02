'use strict';
const { PEDAL_COLORS, temperatureColor, text, fittedText, get, calibrated, fmt } = require('./instruments');
const { layer } = require('./kit/gauges');
const { drawCoupe } = require('./coupe');

// Fixed display scales.
const MOTOR_TORQUE_FULL_SCALE_NM = 10;
const REAR_DIFF_LOCK_FULL_SCALE_NM = 1500;
// All eight valve currents share this display range. The numeric readout can exceed it.
const DAMPER_SCALE_A = 2, DAMPER_HEADER_HEIGHT = 20;
const DAMPER_VALVES = [
    { prefix: 'damperCompression', label: 'Comp', side: -1, color: 'accent' },
    { prefix: 'damperRebound', label: 'Reb', side: 1, color: 'accent2' },
];
const WHEEL_OFFSET = 180, WHEEL_DATA_OFFSET = 306, WHEEL_HALF_WIDTH = 30, WHEEL_HALF_HEIGHT = 52;
const POWER_BOX_HALF_WIDTH = 52, POWER_BOX_HALF_HEIGHT = 22, POWER_BOX_RADIUS = 6;
const G_TRAIL_MS = 10000;
const wheelFields = [
    { prefix: 'pressure', unit: 'psi', label: 'PSI', places: 0, size: 30 },
    { prefix: 'tyreTemp', unit: 'F', label: '°F', places: 0, size: 23 },
    { prefix: 'wheelSpeed', unit: 'mph', label: 'MPH', places: 1, size: 21 },
];
function reading(vm, id) {
    const state = get(vm, id);
    const live = state.state === 'live' && !state.retained;
    // Keep the last validated sample visible without promoting it to live data.
    return { sample: live ? state : vm.model.readings[id].lastValid, live };
}
function physical(vm, id, unit) {
    const definition = vm.model.definitions[id], current = reading(vm, id), sample = current.sample;
    const value = calibrated(definition) && definition.unit === unit && sample &&
        sample.unit === unit && Number.isFinite(sample.value) ? sample.value : null;
    return { value, live: current.live && value !== null };
}
function liveRaw(vm, id) {
    const state = get(vm, id);
    return state.state === 'live' && !state.retained && state.unit === 'raw' && Number.isFinite(state.value) ? state.value : null;
}
function gMeter(cv, t, vm, box) {
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
    const radius = Math.max(1, Math.min(108, (box.w - 32) / 2, (box.h - 140) / 2));
    const now = Date.now(), cutoff = now - G_TRAIL_MS;
    const size = Math.ceil(radius * 2) + 12, center = size / 2;
    const grid = layer(['driving-g-meter', t.name, radius].join('|'), size, size, (back) => {
        back.line(center - radius - 4, center, center + radius + 4, center, 1, t.track);
        back.line(center, center - radius - 4, center, center + radius + 4, 1, t.track);
        for (const value of [0.5, 1, 1.5]) {
            const r = radius * value / 1.5;
            back.arc(center, center, r - 1, r + 1, 0, 360, t.tick);
            text(back, String(value), center + r - 6, center - 8, 40, 16, t.dim, { align: 'right', font: 'num' });
        }
    }, cv.textScale);
    cv.blit(grid, cx - center, cy - center);
    const force = physical(vm, 'gForce', 'g');
    const lateral = physical(vm, 'gLat', 'g'), longitudinal = physical(vm, 'gLong', 'g');
    const live = force.live && lateral.live && longitudinal.live;
    // A held marker uses one combined sample rather than mixing old and fresh axes.
    const point = live ? { value: force.value, lateral: lateral.value, longitudinal: longitudinal.value } :
        vm.model.readings.gForce.lastValid;
    let marker = null;
    if (point && Number.isFinite(point.value) && Number.isFinite(point.lateral) && Number.isFinite(point.longitudinal)) {
        const scale = radius / Math.max(1.5, point.value);
        marker = { x: cx - point.lateral * scale, y: cy - point.longitudinal * scale };
    }
    const history = vm.model.readings.gForce.history;
    let start = history.length, previousAt = null, previousX, previousY, previousUnderMarker;
    while (start > 0 && history[start - 1].at >= cutoff) start--;
    for (let i = start; i < history.length; i++) {
        const point = history[i];
        if (point.at > now || !Number.isFinite(point.value) ||
            !Number.isFinite(point.lateral) || !Number.isFinite(point.longitudinal)) {
            previousAt = null; continue;
        }
        const scale = radius / Math.max(1.5, point.value);
        const x = cx - point.lateral * scale, y = cy - point.longitudinal * scale;
        // Repeated stationary points are entirely covered by the opaque marker.
        const underMarker = marker && x === marker.x && y === marker.y;
        if (previousAt !== null && !(previousUnderMarker && underMarker) && point.at - previousAt <= vm.model.definitions.gForce.staleMs) {
            const alpha = Math.round(220 * (1 - (now - previousAt) / G_TRAIL_MS));
            cv.line(previousX, previousY, x, y, 3, t.accent2 + alpha.toString(16).padStart(2, '0'));
        }
        previousAt = point.at; previousX = x; previousY = y; previousUnderMarker = underMarker;
    }
    if (marker) cv.circle(marker.x, marker.y, 7, live ? t.accent2 : t.dim);
    const peaks = ['gLat', 'gLong'].map((id) => {
        const reading = vm.model.readings[id];
        return fmt(Number.isFinite(reading.min) && Number.isFinite(reading.max) ?
            Math.max(Math.abs(reading.min), Math.abs(reading.max)) : null, 1).replace(/\.0$/, '');
    });
    const caption = vm.instrumentLayout ? 'Peak lat ' + peaks[0] + 'G | Peak long ' + peaks[1] + 'G' :
        'Lat ' + peaks[0] + 'G | Long ' + peaks[1] + 'G';
    text(cv, caption, cx, cy + radius + 26, box.w, 18, t.text,
        { align: 'center', font: vm.instrumentLayout ? 'label' : 'num' });
}
function pedalStatus(cv, t, vm, id, title, cx, y, width) {
    const current = reading(vm, id), value = current.sample ? current.sample.value : null;
    const active = value === 'APPLIED' || value === 'ENGAGED';
    const changing = value === 'LOCKING' || value === 'RELEASING';
    const activeColor = id === 'parkingBrake' ? PEDAL_COLORS.brake : PEDAL_COLORS.accelerator;
    const color = !current.live ? t.dim : changing ? t.warn : active ? activeColor : t.dim;
    if (vm.instrumentLayout) {
        cv.line(cx - width / 2 + 6, y - 3, cx + width / 2 - 6, y - 3, 2,
            current.live && (active || changing) ? color : t.panelEdge);
    } else {
        cv.roundRect(cx - width / 2, y, width, 32, 6, active || changing ? color + '20' : t.panelTop);
        cv.strokeRoundRect(cx - width / 2, y, width, 32, 6, 1.5, color);
    }
    text(cv, title, cx, y + 13, width - 8, 12, t.text, { align: 'center', font: 'bold' });
    text(cv, value || '--', cx, y + 27, width - 8, 12, color, { align: 'center', font: 'bold' });
}
function wheel(cv, t, x, y, cosine, sine, scale) {
    const point = (dx, dy) => [x + dx * cosine - dy * sine, y + dx * sine + dy * cosine];
    const line = (ax, ay, bx, by, width, color) => {
        const a = point(ax, ay), b = point(bx, by);
        cv.line(a[0], a[1], b[0], b[1], width, color);
    };
    const body = (inset, color) => {
        const w = WHEEL_HALF_WIDTH * scale - inset, h = WHEEL_HALF_HEIGHT * scale - inset, r = 10 * scale - inset;
        cv.quad([point(-w, -h + r), point(w, -h + r), point(w, h - r), point(-w, h - r)], color);
        line(-w + r, -h + r, w - r, -h + r, r * 2, color);
        line(-w + r, h - r, w - r, h - r, r * 2, color);
    };
    body(-1, t.tick);
    body(1, t.panelTop);
    if (scale < 1) {
        const w = WHEEL_HALF_WIDTH * scale * 0.62, h = WHEEL_HALF_HEIGHT * scale * 0.52;
        for (const dy of [-h, h]) line(-w, dy, w, dy, 1.5, t.tick);
    }
}
function centeredNumber(cv, shown, x, y, width, maxSize, color) {
    const opts = { align: 'center', font: 'num' };
    fittedText(cv, shown, x, y, width, maxSize, color, opts);
}
function drawDamperPair(cv, t, vm, wheelId, cx, top, width, height, headingY) {
    const barWidth = Math.min(14, Math.round(height / 3)), barOffset = (barWidth + 6) / 2;
    const numberWidth = (width - 42) / 2, numberOffset = (width - numberWidth) / 2;
    const headings = Number.isFinite(headingY);
    const baseline = 15, headroom = headings ? baseline + Math.round(top - headingY) : 5;
    const guides = layer(['damper-pair', t.name, width, height, headroom].join('|'), width, headroom + height, (back) => {
        const middle = width / 2;
        if (headings) text(back, '0–' + DAMPER_SCALE_A + ' A', middle, baseline, 42, 14, t.dim, { align: 'center' });
        for (const { label, side } of DAMPER_VALVES) {
            back.fillRect(middle + side * barOffset - barWidth / 2, headroom, barWidth, height, t.track);
            if (headings) text(back, label, middle + side * numberOffset, baseline, numberWidth, 16, t.text, { align: 'center' });
        }
        back.fillRect(middle - 3, headroom + Math.floor(height / 2), 6, 1, t.tick);
    }, cv.textScale);
    cv.blit(guides, cx - width / 2, top - headroom);
    for (const { prefix, side, color } of DAMPER_VALVES) {
        const current = physical(vm, prefix + wheelId, 'A');
        centeredNumber(cv, fmt(current.live ? current.value : null, 3), cx + side * numberOffset,
            top + height / 2 + 7, numberWidth - 2, 22, current.live ? t[color] : t.dim);
        const x = cx + side * barOffset - barWidth / 2;
        if (!current.live) {
            const middle = top + height / 2;
            cv.line(x, middle + 3, x + barWidth, middle - 3, 1.5, t.dim);
            continue;
        }
        const fill = height * Math.min(1, current.value / DAMPER_SCALE_A);
        if (fill > 0) cv.fillRect(x, top + height - fill, barWidth, fill, t[color]);
        if (current.value > DAMPER_SCALE_A) {
            cv.polyline([[x, top - 1], [x + barWidth / 2, top - 4], [x + barWidth, top - 1]], 2, t[color]);
        }
    }
}
function wheelData(cv, t, vm, wheelId, x, y) {
    const options = { align: 'center', font: 'num' };
    wheelFields.forEach((field, index) => {
        const current = physical(vm, field.prefix + wheelId, field.unit);
        const value = fmt(current.value, field.places), baseline = y - 20 + index * 28;
        const color = field.unit === 'F' ? temperatureColor(t, field.prefix, current) : (current.live ? t.accent : t.dim);
        if (vm.instrumentLayout) {
            text(cv, value, x + 14, baseline, 69, field.size, color, { align: 'right', font: 'num' });
            text(cv, field.label, x + 20, baseline, 40, 16, t.unit);
            return;
        }
        const shown = value + ' ' + field.label;
        fittedText(cv, shown, x, baseline, 108, 26, color, options);
    });
}
function progress(cv, t, cx, y, end, value, color, thickness) {
    cv.line(cx, y, end, y, thickness, t.track);
    if (value === null) return;
    const fill = Math.min(1, value / MOTOR_TORQUE_FULL_SCALE_NM);
    if (fill > 0) cv.line(cx, y, cx + (end - cx) * fill, y, thickness - 4, color);
}
function axle(cv, t, vm, name, cx, cy, bodyLength, damperHeight) {
    const motorTorque = physical(vm, 'sway' + name + 'MotorActual', 'Nm');
    const front = name === 'Front';
    let roadAngle = physical(vm, front ? 'frontAxleNative' : 'rearAxle', 'deg');
    let visualAngle = (roadAngle.value || 0) * (front ? 2 : 10);
    if (front && !roadAngle.live) {
        const diagnostic = physical(vm, 'frontAxle', 'deg');
        if (diagnostic.live || roadAngle.value === null) roadAngle = diagnostic;
        const noCrc = physical(vm, 'steeringNoCrc', 'deg');
        const driver = noCrc.live ? noCrc : physical(vm, 'steeringCrc', 'deg');
        // The driver angle can animate the graphic while the numeric label still shows axle angle.
        visualAngle = driver.live ? Math.max(-60, Math.min(60, driver.value / 8)) : (roadAngle.value || 0) * 2;
    }
    const rotation = -visualAngle * Math.PI / 180;
    const cosine = Math.cos(rotation), sine = Math.sin(rotation);
    const torqueColor = motorTorque.live ? t.accent2 : t.dim;
    const instrument = vm.instrumentLayout, scale = instrument ? bodyLength / 780 : 1;
    const wheelOffset = instrument ? bodyLength * 0.178 : WHEEL_OFFSET;
    const railStart = instrument ? wheelOffset + scale * Math.hypot(WHEEL_HALF_WIDTH, WHEEL_HALF_HEIGHT) + 6 : POWER_BOX_HALF_WIDTH;
    const railEnd = instrument ? 216 : wheelOffset;
    // The coupe leaves space above each sway rail. The original diagram has room beside
    // the tire readings, between each wheel and the horizontal divider.
    const damperWidth = instrument ? Math.round(WHEEL_DATA_OFFSET - 62 - railStart) : 148;
    const damperOffset = instrument ? railStart + damperWidth / 2 : WHEEL_DATA_OFFSET - 16;
    const damperTop = instrument ? cy - 8 - damperHeight :
        front ? cy + WHEEL_HALF_HEIGHT + DAMPER_HEADER_HEIGHT : cy - WHEEL_HALF_HEIGHT - damperHeight;
    if (instrument) cv.line(cx - wheelOffset, cy, cx + wheelOffset, cy, 3, t.tick);
    [-1, 1].forEach((side) => {
        const start = cx + side * railStart, end = cx + side * railEnd, wheelX = cx + side * wheelOffset;
        const torque = motorTorque.value === null ? null : Math.max(0, motorTorque.value * side);
        progress(cv, t, start, cy, end, torque, torqueColor, instrument ? 8 : 14);
        wheel(cv, t, wheelX, cy, cosine, sine, scale);
        centeredNumber(cv, fmt(roadAngle.value, 1) + '°', wheelX, cy + 10 * scale,
            54 * scale, 30 * scale, roadAngle.live ? t.accent2 : t.dim);
        const wheelId = (front ? 'F' : 'R') + (side < 0 ? 'LH' : 'RH');
        wheelData(cv, t, vm, wheelId, cx + side * WHEEL_DATA_OFFSET, cy);
        drawDamperPair(cv, t, vm, wheelId, cx + side * damperOffset, damperTop, damperWidth, damperHeight, damperTop - 7);
        const torqueX = instrument ? (start + end) / 2 : start + side * 54;
        centeredNumber(cv, fmt(torque, 2) + ' Nm', torqueX, cy + (instrument ? 28 : 43), 92, 20, torqueColor);
    });
}
function powerBox(cv, t, vm, id, cx, cy, halfWidth) {
    const power = physical(vm, id, 'hp');
    const shown = fmt(power.live ? power.value : null, 0) + ' HP';
    const x = cx - halfWidth, y = cy - POWER_BOX_HALF_HEIGHT;
    const w = halfWidth * 2, h = POWER_BOX_HALF_HEIGHT * 2;
    cv.roundRect(x, y, w, h, POWER_BOX_RADIUS, t.panelTop);
    cv.strokeRoundRect(x, y, w, h, POWER_BOX_RADIUS, 2, t.tick);
    centeredNumber(cv, shown, cx, cy + 8, w - 12, 22, power.live ? t.accent : t.dim);
}
function torqueSplit(cv, t, vm, cx, frontY, rearY) {
    const current = physical(vm, 'rearTorqueShare', '%'), rear = current.value, middle = (frontY + rearY) / 2;
    const color = current.live ? t.accent2 : t.dim;
    const front = rear === null ? null : 100 - rear, top = frontY - 16, bottom = rearY + 16;
    const half = vm.instrumentLayout ? 8 : 14;
    cv.fillRect(cx - half, top, half * 2, bottom - top, t.track);
    if (front !== null && front > 0) {
        const height = (middle - top) * front / 100;
        cv.fillRect(cx - half + 3, middle - height, (half - 3) * 2, height, color);
    }
    if (rear !== null && rear > 0) cv.fillRect(cx - half + 3, middle, (half - 3) * 2, (bottom - middle) * rear / 100, color);
    cv.line(cx - half - 4, middle, cx + half + 4, middle, 2, t.tick);
}
function rearDiffLock(cv, t, vm, cx, cy, halfWidth) {
    const current = physical(vm, 'rearDiffLockTorque', 'Nm');
    const shown = current.live ? fmt(current.value, 0) + ' Nm' : '--';
    const color = current.live ? t.accent2 : t.dim;
    text(cv, 'DIFF ' + shown, cx, cy + 44, 112, 15, color, { align: 'center' });
    if (!current.live || current.value <= 0) return;

    const stroke = 3, inset = stroke / 2, radius = POWER_BOX_RADIUS;
    const x = halfWidth - radius, y = POWER_BOX_HALF_HEIGHT - radius;
    const sideX = halfWidth - inset;
    const top = cy - POWER_BOX_HALF_HEIGHT + inset, bottom = cy + POWER_BOX_HALF_HEIGHT - inset;
    const quarterArc = (radius - inset) * Math.PI / 2;
    let remaining = Math.min(1, current.value / REAR_DIFF_LOCK_FULL_SCALE_NM) * 2 * (x + y + quarterArc);
    const line = (offsetX, startY, dx, dy) => {
        if (remaining <= 0) return;
        const length = Math.abs(dx) + Math.abs(dy);
        const fill = Math.min(1, remaining / length);
        const endX = offsetX + dx * fill, endY = startY + dy * fill;
        cv.line(cx + offsetX, startY, cx + endX, endY, stroke, color);
        cv.line(cx - offsetX, startY, cx - endX, endY, stroke, color);
        remaining -= length;
    };
    const corner = (cornerY, angle) => {
        if (remaining <= 0) return;
        const endAngle = angle + 90 * Math.min(1, remaining / quarterArc);
        cv.arc(cx + x, cornerY, radius - stroke, radius, angle, endAngle, color);
        cv.arc(cx - x, cornerY, radius - stroke, radius, 360 - endAngle, 360 - angle, color);
        remaining -= quarterArc;
    };
    // Both halves advance from the top center to the bottom center.
    line(0, top, x, 0);
    corner(cy - y, 0);
    line(sideX, cy - y, 0, 2 * y);
    corner(cy + y, 90);
    line(x, bottom, -x, 0);
}
function chassis(cv, t, vm, box) {
    const cx = box.x + box.w / 2, top = box.y + 8, bottom = box.y + box.h - 8;
    const middle = (top + bottom) / 2, bodyLength = Math.min(440, bottom - top);
    let frontY, rearY, halfWidth = POWER_BOX_HALF_WIDTH;
    if (vm.instrumentLayout) {
        const nose = middle - bodyLength / 2;
        frontY = nose + bodyLength * 0.224;
        rearY = nose + bodyLength * 0.795;
        halfWidth = bodyLength * 0.094;
        drawCoupe(cv, t, cx, nose, bodyLength);
    } else {
        const spacing = Math.min(222, bottom - top - (WHEEL_HALF_HEIGHT + 12) * 2);
        frontY = middle - spacing / 2;
        rearY = middle + spacing / 2;
        [-1, 1].forEach((side) => {
            const outer = cx + side * box.w / 2;
            cv.line(outer, top, outer, bottom, 2, t.tick);
            cv.line(outer, middle, cx + side * POWER_BOX_HALF_WIDTH, middle, 2, t.tick);
        });
    }
    const damperRoom = vm.instrumentLayout ? frontY - top - 8 : middle - frontY - WHEEL_HALF_HEIGHT - 6;
    const damperHeight = Math.max(14, Math.min(44, Math.floor(damperRoom) - DAMPER_HEADER_HEIGHT));
    axle(cv, t, vm, 'Front', cx, frontY, bodyLength, damperHeight);
    axle(cv, t, vm, 'Rear', cx, rearY, bodyLength, damperHeight);
    torqueSplit(cv, t, vm, cx, frontY, rearY);
    powerBox(cv, t, vm, 'frontPower', cx, frontY, halfWidth);
    powerBox(cv, t, vm, 'rearPower', cx, rearY, halfWidth);
    rearDiffLock(cv, t, vm, cx, rearY, halfWidth);
}
module.exports = { chassis, gMeter, pedalStatus, physical, liveRaw, centeredNumber, drawDamperPair };
