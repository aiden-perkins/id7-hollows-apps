'use strict';
const { makeLayer } = require('./kit/record');
const { layer } = require('./kit/gauges');
const { text, fittedText } = require('./instruments');
const { pageBox, rows, columns, inset } = require('./layout_geometry');
const { temperatures, pressures, sparkline, layoutTrends, reading, combustionPanel,
    cylinderRows, knockIds, correctionReadout, liveFlag } = require('./status');

const bold = { font: 'bold' }, right = { font: 'num', align: 'right' }, center = { align: 'center' };
const centeredNumber = { font: 'num', align: 'center' };

function regions(layout, page) {
    if (layout === 'race') {
        const [charts, cylinders] = columns(page, [67, 33]);
        const [pressure, temp] = rows(charts, [42, 58]);
        return { temp, pressure, cylinders, tempRows: [4, 3], pressureRows: [3] };
    }
    if (layout === 'dials') {
        const [cylinders, pressure, temp] = columns(page, [34, 31, 35]);
        return { temp, pressure, cylinders, pressureRows: [1, 1, 1] };
    }
    if (layout === 'pit') {
        const [charts, cylinders] = rows(page, [74, 26]);
        const [pressure, temp] = columns(charts, [44, 56]);
        return { temp, pressure, cylinders, strip: true };
    }
    const [cylinders, charts] = rows(page, [26, 74]);
    const [temp, pressure] = columns(charts, [65, 35]);
    return { temp, pressure, cylinders, strip: true, tempRows: [5, 2], pressureRows: [1, 1, 1] };
}

function legend(cv, t, x, y, pressure) {
    const colors = [t.trace, pressure ? t.target : t.bank2];
    (pressure ? ['Actual', 'Target'] : ['Bank 1', 'Bank 2']).forEach((label, i) => {
        const start = x + i * 76;
        if (pressure && i) {
            cv.line(start, y - 5, start + 5, y - 5, 2, colors[i]);
            cv.line(start + 8, y - 5, start + 13, y - 5, 2, colors[i]);
        } else {
            cv.line(start, y - 5, start + 13, y - 5, i ? 2 : 3, colors[i]);
            if (i) cv.arc(start + 13, y - 5, 2, 4, 0, 360, colors[i]);
        }
        text(cv, label, start + 20, y, 56, 16, colors[i]);
    });
}

function trendGroup(cv, t, vm, box, isPressure, groups, now, values) {
    const channels = isPressure ? pressures : temperatures, colors = [t.trace, isPressure ? t.target : t.bank2];
    cv.roundRect(box.x, box.y, box.w, box.h, 7, t.panelBottom);
    const b = inset(box, 11, 7), legendX = b.x + b.w - 150;
    const title = isPressure ? 'Pressures · PSI' : 'Temperatures · °F';
    text(cv, title, b.x, b.y + 21, b.w - 226, 21, t.text, bold);
    text(cv, vm.model.settings.trendSeconds + ' s', legendX - 12, b.y + 21, 63, 16, t.dim, { align: 'right' });
    legend(cv, t, legendX, b.y + 21, isPressure);
    const body = { x: b.x, y: b.y + 32, w: b.w, h: b.h - 32 };
    let index = 0;
    const counts = groups || channels.map(() => 1);
    rows(body, counts.map(() => 1), 5).forEach((row, j) => {
        columns(row, Array(counts[j]).fill(1), 7).forEach((cell) => {
            const [name, ids, places] = channels[index++];
            let plot, valueX, baseline, valueW, size;
            if (!groups) {
                // Common label gutter gives all traces in this stack the same time axis.
                const gutter = isPressure ? 182 : 160;
                const middle = cell.y + cell.h / 2;
                text(cv, name, cell.x + 2, middle - 2, gutter - 7, 17, t.text);
                valueX = cell.x + 2; baseline = middle + 17; valueW = (gutter - 8) / 2; size = 22;
                plot = { x: cell.x + gutter, y: cell.y, w: cell.w - gutter, h: cell.h };
            } else {
                valueW = isPressure ? 66 : 47;
                const nameW = cell.w - valueW * ids.length - 9;
                const stacked = nameW < cv.textWidth(name, 18, bold);
                text(cv, name, cell.x + 3, cell.y + 19, stacked ? cell.w - 6 : nameW, 18, t.text, bold);
                valueX = stacked ? cell.x + 3 : cell.x + cell.w - valueW * ids.length;
                baseline = cell.y + (stacked ? 43 : 21); size = 24;
                const top = cell.y + (stacked ? 49 : 29);
                plot = { x: cell.x, y: top, w: cell.w, h: cell.y + cell.h - top };
            }
            ids.forEach((id, i) => values.push({ id, x: valueX + valueW * i + (groups ? valueW - 4 : 0),
                y: baseline, w: valueW - 4, options: groups ? right : { font: 'num' }, color: colors[i], places, size }));
            sparkline(cv, t, vm, ids, colors, plot.x, plot.y, plot.w, plot.h, now, isPressure, places);
        });
    });
}

function cylinderStrip(cv, t, vm, box) {
    const now = Date.now();
    columns(box, [1, 1]).forEach((bank, i) => {
        const b = inset({ x: 0, y: 0, w: bank.w, h: bank.h }, 14, 4), labelW = 133;
        const cells = columns({ x: b.x + labelW, y: b.y, w: b.w - labelW, h: b.h }, [1, 1, 1, 1], 5);
        const head = b.y + 21, peak = b.y + b.h - 5, step = (peak - head) / 3;
        const misfires = head + step, current = head + step * 2, size = Math.min(23, step - 2);
        const background = layer(['combustion-strip', t.name, bank.w, bank.h, i].join('|'), bank.w, bank.h, (back) => {
            back.roundRect(0, 0, bank.w, bank.h, 7, t.panelBottom);
            text(back, 'DME ' + (2 - i), b.x, head, 58, 19, t.text, bold);
            text(back, 'Knock', b.x + 62, head, 48, 15, t.dim);
            text(back, 'Misfires', b.x, misfires, labelW - 5, 17, t.dim);
            text(back, 'Current corr. °', b.x, current, labelW - 5, 17, t.dim);
            text(back, 'Peak corr. °', b.x, peak, labelW - 5, 17, t.dim);
            cells.forEach((c, j) => {
                back.fillRect(c.x, b.y + 1, c.w, b.h - 1, t.panelTop);
                text(back, 'C' + cylinderRows[j][i], c.x + c.w / 2, head, c.w, 18, t.text, center);
            });
        }, cv.textScale);
        cv.blit(background, bank.x, bank.y);
        const knock = knockIds[i];
        reading(cv, t, vm, knock, bank.x + b.x + labelW - 4, bank.y + head, 32, right, liveFlag(vm, knock) ? t.warn : t.accent, 0, 20);
        cells.forEach((c, j) => {
            const cylinder = cylinderRows[j][i], id = 'misfire' + cylinder, cx = bank.x + c.x + c.w / 2;
            reading(cv, t, vm, id, cx, bank.y + misfires, c.w - 4, centeredNumber,
                liveFlag(vm, id) ? t.warn : t.accent, 0, size);
            const timing = correctionReadout(vm, cylinder, now), color = timing.fresh ? t.accent : t.dim;
            fittedText(cv, timing.current, cx, bank.y + current, c.w - 4, size, color, centeredNumber);
            fittedText(cv, timing.peak, cx, bank.y + peak, c.w - 4, size, color, centeredNumber);
        });
    });
}

function draw(cv, t, vm, layout, display) {
    const page = pageBox(vm), now = Date.now();
    const key = [layout, page.w, page.h, cv.textScale, t.name, vm.model.settings.trendSeconds].join('|');
    const cache = layoutTrends(key, vm.model, now, display, () => {
        const values = [], boxes = regions(layout, { x: 0, y: 0, w: page.w, h: page.h });
        // Keep this history layer within the chart area. All numeric readings remain live.
        const x = Math.min(boxes.temp.x, boxes.pressure.x), y = Math.min(boxes.temp.y, boxes.pressure.y);
        const w = Math.max(boxes.temp.x + boxes.temp.w, boxes.pressure.x + boxes.pressure.w) - x;
        const h = Math.max(boxes.temp.y + boxes.temp.h, boxes.pressure.y + boxes.pressure.h) - y;
        const layer = makeLayer(w, h, (back) => {
            for (const [b, pressure, groups] of [[boxes.temp, false, boxes.tempRows], [boxes.pressure, true, boxes.pressureRows]]) {
                trendGroup(back, t, vm, { x: b.x - x, y: b.y - y, w: b.w, h: b.h }, pressure, groups, now, values);
            }
        }, cv.textScale);
        return { layer, values, x, y, cylinders: boxes.cylinders, strip: boxes.strip };
    });
    const x = page.x + cache.x, y = page.y + cache.y;
    cv.blit(cache.layer, x, y);
    for (const v of cache.values) reading(cv, t, vm, v.id, x + v.x, y + v.y, v.w, v.options, v.color, v.places, v.size);
    const c = cache.cylinders, bank = { x: page.x + c.x, y: page.y + c.y, w: c.w, h: c.h };
    if (cache.strip) cylinderStrip(cv, t, vm, bank);
    else combustionPanel(cv, t, vm, bank.x, bank.y, bank.w, bank.h);
}

module.exports = { draw };
