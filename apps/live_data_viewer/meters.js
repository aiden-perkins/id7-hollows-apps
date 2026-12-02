'use strict';
const I = require('./instruments');
const { layer } = require('./kit/gauges');
const { text, get, numeric, fmt, ink } = I;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
function bounds(vm, id, base, step) {
    const defs = vm.model.definitions;
    const r = vm.model.readings[id], n = numeric(vm, id);
    let lo = base[0], hi = base[1];
    if (defs[id].numeric && defs[id].decoder !== 'unscaled' && !/^raw\b/i.test(defs[id].unit || '')) [n, r.min, r.max].forEach((v) => {
        if (!Number.isFinite(v)) return;
        if (v < lo) lo = Math.floor((v - step * 0.1) / step) * step;
        if (v > hi) hi = Math.ceil((v + step * 0.1) / step) * step;
    });
    return [lo, hi];
}
function point(cx, cy, radius, angle) {
    const a = angle * Math.PI / 180;
    return [cx + Math.sin(a) * radius, cy - Math.cos(a) * radius];
}
function diamond(cv, x, y, size, color) {
    cv.quad([[x, y - size], [x + size, y], [x, y + size], [x - size, y]], color);
}
function status(vm, id) {
    const defs = vm.model.definitions;
    const s = get(vm, id);
    if (s.retained) return s.state === 'live' ? 'HELD' : 'HELD / ' + s.state.toUpperCase();
    if (s.state !== 'live') return s.state.toUpperCase();
    return defs[id].decoder === 'unscaled' || /^raw\b/i.test(defs[id].unit || '') ? 'CALIBRATION REQUIRED' : '';
}
function rangeRail(cv, t, vm, id, x, y, w, range, color) {
    const r = vm.model.readings[id], d = vm.model.definitions[id], s = get(vm, id), n = numeric(vm, id);
    const px = (v) => x + w * clamp((v - range[0]) / (range[1] - range[0]), 0, 1);
    cv.roundRect(x, y - 2, w, 4, 2, t.track);
    if (!d.numeric || d.decoder === 'unscaled' || /^raw\b/i.test(d.unit || '')) return;
    if (Number.isFinite(r.min) && Number.isFinite(r.max)) {
        cv.line(px(r.min), y, px(r.max), y, 4, color + '60');
        cv.circle(px(r.min), y, 3, color);
        diamond(cv, px(r.max), y, 4, color);
    }
    if (n !== null) {
        const p = px(n), c = ink(t, s, color);
        cv.line(p, y - 7, p, y + 7, 2, c);
        cv.circle(p, y, 2, t.text);
    }
}
const references = {
    boost: { psi: [0, 40, 10], bar: [0, 3, 1], kPa: [0, 300, 100] },
    horsepower: { hp: [0, 1000, 200], kW: [0, 750, 150], PS: [0, 1000, 200] },
    torque: { 'lb-ft': [0, 1000, 200], Nm: [0, 1400, 250], 'N m': [0, 1400, 250] },
};
const defaults = { boost: 'psi', horsepower: 'hp', torque: 'lb-ft' };
function dial(cv, t, vm, id, title, box, color) {
    const d = vm.model.definitions[id], unit = d.unit || defaults[id], spec = references[id][unit];
    const supported = !!d.unit && !!spec && d.numeric && d.decoder !== 'unscaled' && !/^raw\b/i.test(d.unit);
    const range = spec || references[id][defaults[id]], s = get(vm, id), r = vm.model.readings[id];
    // Presentation only: retain the signed physical samples and extrema in the model.
    const displayed = (value) => Number.isFinite(value) ? Math.max(0, value) : null;
    const n = displayed(supported ? numeric(vm, id) : null);
    const scale = Math.min(box.w / 352, box.h / 320);
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2 + 12 * scale;
    const angle = (value) => -130 + 260 * clamp((value - range[0]) / (range[1] - range[0]), 0, 1);
    const radius = Math.ceil(166 * scale) + 1;
    const face = layer(['viewer-dial', t.name, scale, range[0], range[1]].join('|'), 2 * radius, 2 * radius, (back) => {
        back.arc(radius, radius, 137 * scale, 151 * scale, -130, 130, t.track);
        back.arc(radius, radius, 123 * scale, 128 * scale, -130, 130, t.accent + '60');
        for (let i = 0; i <= 20; i++) {
            const a = -130 + 13 * i, major = i % 5 === 0;
            const p = point(radius, radius, 155 * scale, a), q = point(radius, radius, (major ? 164 : 160) * scale, a);
            back.line(p[0], p[1], q[0], q[1], (major ? 2 : 1.5) * scale, t.tick);
            if (major) {
                const z = point(radius, radius, 107 * scale, a);
                text(back, fmt(range[0] + (range[1] - range[0]) * i / 20, 0), z[0], z[1] + 6 * scale,
                    56 * scale, 17 * scale, t.dim, { align: 'center', font: 'num' });
            }
        }
    }, cv.textScale);
    cv.blit(face, cx - radius, cy - radius);
    const max = displayed(supported ? r.max : null);
    if (max !== null) { const p = point(cx, cy, 158 * scale, angle(max)); diamond(cv, p[0], p[1], 5 * scale, t.accent); }
    if (n !== null) {
        const a = angle(n), p = point(cx, cy, 134 * scale, a), q = point(cx, cy, 153 * scale, a), c = ink(t, s, color);
        if (a > -130) cv.arc(cx, cy, 137 * scale, 151 * scale, -130, a, c);
        cv.line(p[0], p[1], q[0], q[1], 3 * scale, t.text);
    }
    const readout = fmt(n, id === 'boost' ? 1 : 0), options = { align: 'center', font: 'num' };
    const maxSize = 84 * scale;
    const size = Math.min(maxSize, maxSize * 292 * scale / Math.max(1, cv.textWidth(readout, maxSize, options)));
    cv.text(readout, cx, cy + 34 * scale, size, ink(t, s, color), options);
    text(cv, unit, cx, cy + 76 * scale, 292 * scale, 24 * scale, t.dim, { align: 'center' });
    text(cv, title, cx, cy + 110 * scale, 300 * scale, 24 * scale, t.text, { align: 'center', font: 'bold' });
    text(cv, 'MAX ' + fmt(max, id === 'boost' ? 1 : 0), cx, cy + 135 * scale, 300 * scale, 18 * scale, t.dim, options);
}
function linear(cv, t, vm, id, title, box, reference, color, places) {
    const d = vm.model.definitions[id], s = get(vm, id), x = box.x, y = box.y, w = box.w;
    const h = box.h === undefined ? 122 : box.h;
    const calibrated = d.decoder !== 'unscaled' && !/^raw\b/i.test(d.unit || '');
    const n = calibrated ? numeric(vm, id) : null;
    const range = bounds(vm, id, reference, Math.max((reference[1] - reference[0]) / 5, 1));
    text(cv, title, x, y + 18, w, 16, t.dim, { font: 'bold' });
    text(cv, fmt(n, places === undefined ? 0 : places) + (n !== null && d.unit ? ' ' + d.unit : ''), x, y + h * 0.42, w, 30, ink(t, s, color), { font: 'num' });
    rangeRail(cv, t, vm, id, x + 2, y + h * 0.62, w - 4, range, color);
    text(cv, fmt(range[0], 0), x, y + h * 0.79, w / 2, 14, t.dim);
    text(cv, fmt(range[1], 0) + (calibrated && d.unit ? ' ' + d.unit : ' / scale'), x + w, y + h * 0.79, w, 14, t.dim, { align: 'right' });
    text(cv, status(vm, id), x, y + h - 8, w, 14, ink(t, s, color));
}
module.exports = { bounds, diamond, rangeRail, dial, linear, status };
