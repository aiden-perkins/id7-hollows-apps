'use strict';
const { withAlpha } = require('./kit/canvas');
const { layer } = require('./kit/gauges');
const { getLanguage } = require('./kit/i18n');
const { makeLayer, dropLayer } = require('./kit/record');
const { temperatureColor, text, fittedText, get, calibrated, fmt, ink } = require('./instruments');
const { drawDivider } = require('./appearance');

const temperatures = [
    ['Outside air', ['outsideStatus']], ['Oil', ['oil']], ['Coolant', ['coolant']],
    ['Transmission', ['transmission2']], ['Rear differential', ['rearDifferential']],
    ['Charge air', ['preThrottleAir', 'chargeAirBank2']], ['IAT', ['iatBank1', 'iatBank2']],
];
const pressures = [
    ['HPFP', ['statusFuelHighActual', 'fuelHighTarget']],
    ['Boost', ['statusBoostActual', 'statusBoostTarget'], 1], ['Oil', ['oilPressure'], 1],
];
const readinessKeys = { oil: 'oilCds', coolant: 'coolantCds', transmission2: 'transmission2' };
// Minimum displayed PSI span for each pressure graph. Temperatures use 10 °F.
const pressureSpan = { statusFuelHighActual: 200, statusBoostActual: 4, oilPressure: 10 };
// Viewed from above, with the front of the engine at the top.
const cylinderRows = [[5, 1], [6, 2], [7, 3], [8, 4]];
const misfireIds = [].concat(...cylinderRows).map((cylinder) => 'misfire' + cylinder);
const knockIds = ['knockDme2', 'knockDme1'];
const gaugeIds = temperatures.concat(pressures).reduce((all, [, series]) => all.concat(series), []);
const ids = misfireIds.concat(knockIds, gaugeIds);
const number = { font: 'num' };
const right = { align: 'right', font: 'num' }, centered = { align: 'center', font: 'num' };
const TREND_INTERVAL_MS = 250;
let trendCache = null;
const trendStarts = new WeakMap();

function trendsDue(now) {
    return !trendCache || now < trendCache.at || now - trendCache.at >= TREND_INTERVAL_MS;
}
function clearTrends(display) {
    if (!trendCache) return;
    dropLayer(trendCache.layer);
    if (display && display.gpu) display.gpu.dropLayer(trendCache.layer.layerId);
    trendCache = null;
}

function reading(cv, t, vm, id, x, y, width, options, accent, places = 0, size = 28, drawText = text) {
    const state = get(vm, id);
    const lastValid = vm.model.readings[id].lastValid;
    let value = state.state === 'live' || state.retained ? state.value : lastValid && lastValid.value;
    if (!calibrated(vm.model.definitions[id])) value = null;
    let color = t.dim;
    if (Number.isFinite(value)) {
        color = ink(t, state, accent);
        if (!t.originalColors && readinessKeys[id]) {
            color = temperatureColor(t, readinessKeys[id], { value, live: state.state === 'live' && !state.retained });
        }
    }
    drawText(cv, fmt(value, places), x, y, width, size, color, options);
}
function panel(cv, t, x, y, w, h, title) {
    cv.roundRect(x, y, w, h, 8, t.panelBottom);
    text(cv, title, x + 18, y + 33, w - 36, 19, t.text, { font: 'bold' });
    drawDivider(cv, t, x + 18, x + w - 18, y + 47, t.panelEdge);
}
function header(cv, t, label, x, y, width, color = t.dim) {
    text(cv, label, x, y, width, 15, color, { align: 'right', font: 'bold' });
}
function chartKey(cv, t, label, end, color, style) {
    header(cv, t, label, end, 33, 65, color);
    const x = end - cv.textWidth(label, 15, { font: 'bold' }) - 23, y = 28;
    if (style === 'target') {
        cv.line(x, y, x + 7, y, 2, color);
        cv.line(x + 11, y, x + 16, y, 2, color);
    } else {
        cv.line(x, y, x + 12, y, style === 'bank2' ? 2 : 3, color);
        if (style === 'bank2') cv.arc(x + 15, y, 2, 4, 0, 360, color);
        else cv.circle(x + 15, y, 3, color);
    }
}
function pressureRows(cv, t, vm, left, end, top, step, rowHeight, colors, now, readouts) {
    const targetEnd = end - 4, actualEnd = targetEnd - 100;
    chartKey(cv, t, 'ACTUAL', actualEnd, colors[0], 'primary');
    chartKey(cv, t, 'TARGET', targetEnd, colors[1], 'target');
    const timeX = left + cv.textWidth('PRESSURES · PSI', 19, { font: 'bold' }) + 14;
    text(cv, vm.model.settings.trendSeconds / 60 + ' min', timeX, 33, 65, 15, t.dim);
    pressures.forEach(([label, series, places], index) => {
        const y = top + index * step, baseline = y + 25, plotTop = y + 33;
        text(cv, label, left + 4, baseline, actualEnd - left - 90, 22, t.text, { font: 'bold' });
        series.forEach((id, i) => readouts.push({
            id, x: i === 0 ? actualEnd : targetEnd, y: baseline, width: 90, size: 29,
            options: right, color: colors[i], places,
        }));
        sparkline(cv, t, vm, series, colors, left, plotTop, end - left, rowHeight - 33, now, true, places);
    });
}
function trendPanel(cv, t, vm, x, w, h, title, rows, [firstLabel, secondLabel], colors, now, readouts) {
    panel(cv, t, x, 0, w, h, title);
    const left = x + 18, end = x + w - 18;
    const top = 54, bottom = 12, gap = 6;
    const step = (h - top - bottom + gap) / rows.length, plotHeight = step - gap;
    const instrument = vm.instrumentLayout, pressure = rows === pressures;
    if (instrument && pressure) {
        pressureRows(cv, t, vm, left, end, top, step, plotHeight, colors, now, readouts);
        return;
    }
    const readoutX = left + (instrument ? 4 : 12), valueWidth = instrument ? 60 : 70, labelSize = 18;
    const readoutHeight = Math.min(46, plotHeight - 6), readoutBg = withAlpha(t.panelBottom, 0.75);
    if (instrument) {
        chartKey(cv, t, firstLabel, end - 82, colors[0], 'primary');
        chartKey(cv, t, secondLabel, end, colors[1], 'bank2');
    } else {
        if (t.upstream) {
            chartKey(cv, t, firstLabel, end - 152, colors[0], 'primary');
            chartKey(cv, t, secondLabel, end - 70, colors[1], pressure ? 'target' : 'bank2');
        } else {
            header(cv, t, firstLabel, end - 144, 33, 64, colors[0]);
            header(cv, t, secondLabel, end - 72, 33, 64, colors[1]);
        }
        header(cv, t, vm.model.settings.trendSeconds + ' s', end, 33, 64);
    }
    rows.forEach(([label, series, places], index) => {
        const plotY = top + index * step, mid = plotY + plotHeight / 2;
        const plotX = instrument ? readoutX + valueWidth * 2 + 5 : left;
        sparkline(cv, t, vm, series, colors, plotX, plotY, end - plotX, plotHeight, now, pressure, places);
        const labelWidth = Math.min(cv.textWidth(label, labelSize), valueWidth * 2);
        const readoutWidth = Math.max(labelWidth, series.length * valueWidth - 4);
        if (!instrument) cv.roundRect(readoutX - 6, mid - readoutHeight / 2, readoutWidth + 12, readoutHeight, 5, readoutBg);
        else if (index > 0) cv.line(left, plotY - 3, plotX - 9, plotY - 3, 1, t.panelEdge);
        text(cv, label, readoutX, mid - 4, readoutWidth, labelSize, t.text);
        series.forEach((id, i) => {
            readouts.push({ id, x: readoutX + i * valueWidth, y: mid + 20, width: valueWidth - 4, color: colors[i], places });
        });
    });
}
// Space dashes along the time axis so a steep pressure spike costs no extra segments.
function dashedLine(cv, prior, x, y, color, left) {
    const dx = x - prior.x, dy = y - prior.y;
    const period = 11, dash = 7, phase = (prior.x - left) % period;
    if (dx === 0) {
        if (phase < dash) cv.line(prior.x, prior.y, x, y, 2, color);
        return;
    }
    for (let start = -phase; start < dx; start += period) {
        const a = Math.max(0, start), b = Math.min(dx, start + dash);
        if (b > a) cv.line(prior.x + a, prior.y + dy * a / dx, prior.x + b, prior.y + dy * b / dx, 2, color);
    }
}
function trendSeries(history, staleMs, start, now, width) {
    const points = [], scale = width / (now - start);
    let low = Infinity, high = -Infinity, column = -1, first = -1, last, min, max;
    let previousAt = null;
    function append(point) {
        const n = points.length;
        if (n >= 2 && points[n - 2] && points[n - 1] &&
            points[n - 2].value === point.value && points[n - 1].value === point.value) points[n - 1] = point;
        else points.push(point);
    }
    function flush() {
        if (first < 0) return;
        append(history[first]);
        const a = Math.min(min, max), b = Math.max(min, max);
        if (a > first && a < last) append(history[a]);
        if (b > first && b < last && b !== a) append(history[b]);
        if (last > first) append(history[last]);
        first = -1;
    }
    // Histories append and trim from the front. Reuse the first visible point
    // while the window advances, including after old points have been trimmed.
    const saved = trendStarts.get(history);
    let begin = saved && start >= saved.start ? Math.max(0, history.lastIndexOf(saved.point, saved.index)) : 0;
    while (begin < history.length && history[begin].at < start) begin++;
    if (history.length) {
        const index = Math.min(begin, history.length - 1);
        trendStarts.set(history, { start, index, point: history[index] });
    }
    // Keep first, extrema and last in time order within each plot pixel.
    // Detect breaks before coalescing so long steady runs stay connected.
    for (let i = begin; i < history.length; i++) {
        const { at, value } = history[i];
        const visible = at >= start && at <= now && Number.isFinite(value);
        if (!visible || previousAt !== null && (at < previousAt || at - previousAt > staleMs)) {
            flush();
            if (points.length && points[points.length - 1]) points.push(null);
            previousAt = null;
            if (!visible) continue;
        }
        const pixel = Math.floor((at - start) * scale);
        if (pixel !== column || first < 0) {
            flush(); column = pixel; first = min = max = i;
        } else {
            if (value < history[min].value) min = i;
            if (value > history[max].value) max = i;
        }
        last = i; previousAt = at;
        low = Math.min(low, value); high = Math.max(high, value);
    }
    flush();
    return { points, low, high };
}
function sparkline(cv, t, vm, ids, colors, x, y, w, h, now, pressure, places) {
    const windowMs = vm.model.settings.trendSeconds * 1000, start = now - windowMs;
    cv.roundRect(x, y, w, h, 5, t.panelTop);
    const instrument = vm.instrumentLayout;
    const left = x + 6, top = y + 6, width = w - 12 - (instrument ? 42 : 0), height = h - 12;
    cv.line(left, top + height / 2, left + width, top + height / 2, 1, t.panelEdge);
    for (let i = 1; i < 4; i++) {
        const tick = left + width * i / 4;
        cv.line(tick, top, tick, top + height, 1, t.panelEdge);
    }
    let low = Infinity, high = -Infinity;
    const lines = ids.map((id) => {
        const series = trendSeries(vm.model.readings[id].history, vm.model.definitions[id].staleMs, start, now, width);
        low = Math.min(low, series.low); high = Math.max(high, series.high);
        return series.points;
    });
    if (!Number.isFinite(low)) return;
    const minSpan = instrument ? pressureSpan[ids[0]] || 10 : 1;
    const span = Math.max(high - low, minSpan), base = (high + low - span) / 2;
    if (instrument) {
        const edge = x + w - 4, digits = places || 0;
        text(cv, fmt(base + span, digits), edge, top + 11, 39, 14, t.dim, right);
        text(cv, fmt(base, digits), edge, top + height, 39, 14, t.dim, right);
    }
    lines.forEach((points, series) => {
        const primary = lines.length > 1 && series === 0;
        let prior = null;
        for (const point of points) {
            if (!point) { prior = null; continue; }
            const px = left + width * (point.at - start) / windowMs;
            const py = top + height * (1 - (point.value - base) / span);
            if (prior) {
                if ((instrument || t.upstream) && pressure && series === 1) dashedLine(cv, prior, px, py, colors[series], left);
                else cv.line(prior.x, prior.y, px, py, primary ? 4 : 2, colors[series]);
            } else cv.circle(px, py, primary ? 3 : 2, colors[series]);
            prior = { x: px, y: py };
        }
        if ((instrument || t.upstream) && prior) {
            if (!pressure && series === 1) cv.arc(prior.x, prior.y, 3, 5, 0, 360, colors[series]);
            else cv.circle(prior.x, prior.y, primary ? 3 : 2, colors[series]);
        }
    });
}
function demoCorrection(vm, cylinder) {
    const { decoded, min, max } = vm.model.readings['timingCorrection' + cylinder];
    const fresh = decoded.state === 'live' && Number.isFinite(decoded.value);
    const peak = Number.isFinite(min) && Number.isFinite(max) ? Math.max(Math.abs(min), Math.abs(max)) : null;
    return { current: fresh ? decoded.value : null, peak, fresh };
}
function correctionReadout(vm, cylinder, now) {
    const { current, peak, fresh } = vm.demo ? demoCorrection(vm, cylinder) : vm.timing.cylinderTiming(cylinder, now);
    return { current: (current > 0 ? '+' : '') + fmt(current, 1), peak: fmt(peak, 1), fresh };
}
function liveFlag(vm, id) {
    const state = get(vm, id);
    return state.state === 'live' && !state.retained && Number.isFinite(state.value) && state.value > 0 &&
        calibrated(vm.model.definitions[id]);
}
function combustionPanel(cv, t, vm, x, y, w, h) {
    const left = 18, end = w - 18, gap = 14, cell = (end - left - gap) / 2;
    const top = 99, bottom = h - 70, step = (bottom - top) / cylinderRows.length;
    const cylinderW = 40, peak = cell - 8, valuesW = peak - cylinderW;
    const misfires = cylinderW + valuesW * 0.34, current = cylinderW + valuesW * 0.70;
    const currentW = current - misfires - 4, peakW = peak - current - 4;
    const instrument = vm.instrumentLayout;
    const background = layer(['combustion-panel', t.name, w, h, instrument].join('|'), w, h, (back) => {
        panel(back, t, 0, 0, w, h, 'COMBUSTION');
        knockIds.forEach((_, bank) => {
            const start = left + bank * (cell + gap);
            if (instrument) {
                back.roundRect(start, top, cell, bottom - top - 4, 6, t.panelTop);
                text(back, 'DME ' + (2 - bank), start + 8, top - 31, 58, 15, t.dim, { font: 'bold' });
            }
            fittedText(back, 'TIMING CORR. °', start + peak, top - 31, peak - misfires, 15, t.dim, { align: 'right', font: 'bold' });
            header(back, t, 'MISFIRES', start + misfires, top - 10, 75);
            header(back, t, 'NOW', start + current, top - 10, currentW);
            header(back, t, 'PEAK', start + peak, top - 10, peakW);
            cylinderRows.forEach((cylinders, index) => {
                const row = top + index * step, baseline = row + (step - 6) / 2 + 10;
                if (!instrument) back.roundRect(start, row, cell, step - 6, 5, t.panelTop);
                else if (index) back.line(start + 7, row - 2, start + cell - 7, row - 2, 1, t.panelEdge);
                fittedText(back, 'C' + cylinders[bank], start + 6, baseline, cylinderW - 6, 22, t.text, { font: 'bold' });
            });
            text(back, 'DME ' + (2 - bank), start + cell / 2 - 10, bottom + 52, 65, 15, t.dim, { align: 'right' });
        });
        back.line(left, bottom + 3, end, bottom + 3, 1, t.panelEdge);
        text(back, 'KNOCK FLAGS', (left + end) / 2, bottom + 23, end - left, 15, t.dim,
            { align: 'center', font: 'bold' });
    }, cv.textScale);
    cv.blit(background, x, y);
    const now = Date.now();
    cylinderRows.forEach((cylinders, index) => {
        const row = y + top + index * step, baseline = row + (step - 6) / 2 + 10;
        cylinders.forEach((cylinder, bank) => {
            const start = x + left + bank * (cell + gap), id = 'misfire' + cylinder;
            const timing = correctionReadout(vm, cylinder, now), color = timing.fresh ? t.accent : t.dim;
            const misfire = liveFlag(vm, id);
            if (instrument && misfire) cv.fillRect(start, row + 3, 3, step - 12, t.warn);
            reading(cv, t, vm, id, start + misfires, baseline, misfires - cylinderW, right,
                misfire ? t.warn : t.accent, 0, 20, fittedText);
            fittedText(cv, timing.current, start + current, baseline, currentW, 24, color, right);
            fittedText(cv, timing.peak, start + peak, baseline, peakW, 24, color, right);
        });
    });
    knockIds.forEach((id, bank) => {
        const start = x + left + (cell + gap) * bank;
        const flagged = liveFlag(vm, id);
        if (instrument && flagged) cv.fillRect(start, y + bottom + 34, 3, 22, t.warn);
        reading(cv, t, vm, id, start + cell / 2 + 15, y + bottom + 54, 42, centered, flagged ? t.warn : t.accent);
    });
}

function draw(cv, t, vm, display) {
    const gap = 12, y = vm.contentTop, h = vm.contentBottom - y, instrument = vm.instrumentLayout;
    const pad = 16 + (instrument ? vm.contentLeft : 0);
    const room = (instrument ? vm.contentRight - vm.contentLeft : cv.w) - 32 - gap * 2;
    const left = Math.round(room * (instrument ? 0.32 : 0.30)), middle = Math.round(room * (instrument ? 0.35 : 0.37));
    const now = Date.now(), seconds = vm.model.settings.trendSeconds;
    const key = ['status', instrument, room, h, cv.textScale, t.name, seconds].join('|');
    const cache = layoutTrends(key, vm.model, now, display, () => {
        const readouts = [];
        const layer = makeLayer(left + gap + middle, h, (back) => {
            trendPanel(back, t, vm, 0, left, h, 'TEMPERATURES · °F', temperatures,
                ['BANK 1', 'BANK 2'], [t.trace, t.bank2], now, readouts);
            trendPanel(back, t, vm, left + gap, middle, h, 'PRESSURES · PSI', pressures,
                ['ACTUAL', 'TARGET'], [t.trace, t.target], now, readouts);
        }, cv.textScale);
        return { layer, readouts };
    });
    cv.blit(cache.layer, pad, y);
    for (const row of cache.readouts) {
        reading(cv, t, vm, row.id, pad + row.x, y + row.y, row.width, row.options || number,
            row.color, row.places, row.size || 24);
    }
    combustionPanel(cv, t, vm, pad + left + middle + 2 * gap, y, room - left - middle, h);
}
// Alternate compositions use the same history refresh clock and display-layer lifetime.
function layoutTrends(key, model, now, display, build) {
    const language = getLanguage();
    const sameLayout = trendCache && trendCache.layoutKey === key && trendCache.model === model && trendCache.language === language;
    if (sameLayout && !trendsDue(now)) return trendCache;
    // A cold or silent source has only its initial gap marker. Its grid cannot scroll
    // until at least one real point exists. Keep the normal refresh clock for live text.
    const empty = gaugeIds.every((id) => {
        const history = model.readings[id].history;
        return !history.length || history.length === 1 && history[0].value === null;
    });
    if (sameLayout && empty && trendCache.empty) {
        trendCache.at = now;
        return trendCache;
    }
    const next = build();
    clearTrends(display);
    trendCache = Object.assign(next, { layoutKey: key, model, language, at: now, empty });
    return trendCache;
}

module.exports = { draw, ids, gaugeIds, trendsDue, clearTrends, layoutTrends, temperatures, pressures,
    reading, sparkline, combustionPanel, cylinderRows, knockIds, correctionReadout, liveFlag };
