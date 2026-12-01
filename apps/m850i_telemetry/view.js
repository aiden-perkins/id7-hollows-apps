'use strict';

const G = require('./kit/gauges');
const { makeLayer, dropLayer } = require('./kit/record');
const { channels } = require('./channels');

const STALE_MS = 500;
const TABLE_LEFT = 24, TABLE_TOP = G.TOP + 6, PANEL_WIDTH = 767, GAP = 18, HEADER_H = 48;
const byId = new Map(channels.map((c) => [c.id, c]));
const BOOST = 'Boost (Pre-Throttle)';
const CORRECTION = '(RAM) Ignition Timing Corr. Cyl. 1';
const cadenceIds = [BOOST, '(RAM) Boost (Pre-Throttle)', CORRECTION];

function panel(title, section, mixed) {
    return { title, rows: channels.filter((c) => c.section === section), mixed };
}

const correction = panel('RAM timing correction', 'correction');
const pages = [
    { tab: 'Overview', panels: [
        { title: 'Boost & speed', mixed: true, rows: [
            BOOST, 'Boost pressure (Target)', '(RAM) Boost (Pre-Throttle)', '(RAM) Boost (MAP)',
            '(RAM) Boost Pressure (Manifold Target)', 'Engine speed', 'Vehicle Speed',
        ].map((id) => byId.get(id)) },
        correction,
    ] },
    { tab: 'Boost', panels: [panel('Charge pressure', 'pressure'), panel('RAM boost control', 'ramBoost')] },
    { tab: 'Timing', panels: [panel('Ignition & knock', 'ignition'), correction] },
    { tab: 'Fuel', panels: [panel('High-pressure fuel', 'fuel', true), panel('Mixture & trims', 'mixture')] },
    { tab: 'Engine', panels: [panel('Driving & temperatures', 'running'), panel('Air & valve timing', 'air', true)] },
    { tab: 'Torque', panels: [panel('RAM cylinder filling', 'fill'), panel('RAM torque control', 'torque')] },
    { tab: 'Turbine', panels: [panel('RAM turbine flow', 'flow'), panel('RAM turbine power', 'power')] },
];
const tabs = pages.map((p) => p.tab);
const unitText = { '-': '', '1/min': 'rpm', F: '°F', C: '°C', deg: '°' };

// The export drops fractional places towards zero. Tolerate floating-point noise
// immediately below a decimal boundary, e.g. on an exact thousandth.
function displayValue(value, digits) {
    const scale = Math.pow(10, digits);
    const scaled = Math.abs(value) * scale;
    const tolerance = Math.min(1e-7, Number.EPSILON * Math.max(1, scaled) * 4);
    const whole = Math.floor(scaled + tolerance);
    return (value < 0 && whole > 0 ? '-' : '') + (whole / scale).toFixed(digits);
}

function text(cv, str, x, baseline, width, size, color, font, align) {
    const options = { font, align: align || 'left', literal: true };
    const measured = cv.textWidth(str, size, options);
    cv.text(str, x, baseline, measured > width ? size * width / measured : size, color, options);
}

function fresh(cell, now) {
    return cell && now >= cell.time && now - cell.time < STALE_MS;
}

function panelLabels(cv, t, group, x, rowHeight, rates, slots) {
    const right = x + PANEL_WIDTH - 18, bank1 = x + PANEL_WIDTH * 0.75 - 10, unitEnd = x + PANEL_WIDTH * 0.53;
    const bankWidth = PANEL_WIDTH * 0.20, labelWidth = unitEnd - x - (rates ? 22 : 100);
    cv.fillRect(x, 0, PANEL_WIDTH, HEADER_H, t.panelTop);
    cv.fillRect(x, 9, 4, HEADER_H - 18, t.accent2);
    text(cv, group.title, x + 17, 33, PANEL_WIDTH * 0.57, 28, t.text, 'bold');
    const suffix = rates ? ' (ms)' : '';
    text(cv, 'DME' + suffix, bank1, 32, bankWidth, 21, t.tab, 'bold', 'right');
    text(cv, 'DME2' + suffix, right, 32, bankWidth, 21, t.accent2, 'bold', 'right');
    group.rows.forEach((c, i) => {
        const top = HEADER_H + i * rowHeight, baseline = top + rowHeight / 2 + 9;
        cv.fillRect(x, top, PANEL_WIDTH, rowHeight - 1, i % 2 ? t.bg : t.panelBottom);
        cv.fillRect(x + 12, top + rowHeight - 1, PANEL_WIDTH - 24, 1, t.panelEdge);
        const label = group.mixed && c.id.indexOf('(RAM) ') === 0 ? 'RAM ' + c.label : c.label;
        text(cv, label, x + 16, baseline, labelWidth, 24, t.text, 'label');
        if (!rates) {
            const unit = Object.prototype.hasOwnProperty.call(unitText, c.unit) ? unitText[c.unit] : c.unit;
            text(cv, unit, unitEnd, baseline, 76, 18, t.dim, 'label', 'right');
        }
        slots.push({ channel: c, x: [TABLE_LEFT + bank1, TABLE_LEFT + right], y: TABLE_TOP + baseline,
            width: bankWidth, size: Math.min(40, rowHeight * 0.63) });
    });
}

let table = null;
function clearTable(display) {
    if (!table) return;
    dropLayer(table.layer);
    if (display && display.gpu) display.gpu.dropLayer(table.layer.layerId);
    table = null;
}

function drawTable(ctx, cv, t, vm) {
    // Labels, units and backgrounds are uploaded once. Only the two columns of readings
    // per panel change on each data event. Keep a single page layer on the head unit.
    if (!table || table.page !== vm.page || table.rates !== vm.rates || table.theme !== t.name || table.scale !== cv.textScale) {
        clearTable(ctx.display);
        const groups = pages[vm.page].panels, slots = [];
        const maxRows = Math.max(groups[0].rows.length, groups[1].rows.length);
        const rowHeight = Math.min(85, 361 / maxRows);
        const layer = makeLayer(2 * PANEL_WIDTH + GAP, HEADER_H + 361, (back) => {
            panelLabels(back, t, groups[0], 0, rowHeight, vm.rates, slots);
            panelLabels(back, t, groups[1], PANEL_WIDTH + GAP, rowHeight, vm.rates, slots);
        }, cv.textScale);
        table = { page: vm.page, rates: vm.rates, theme: t.name, scale: cv.textScale, layer, slots };
    }
    cv.blit(table.layer, TABLE_LEFT, TABLE_TOP);
    for (const slot of table.slots) {
        const c = slot.channel;
        const pair = vm.cells.get(c.id);
        for (let bank = 0; bank < 2; bank++) {
            const cell = pair[bank], live = fresh(cell, vm.now);
            if (!cell || (live && vm.rates && cell.interval === null)) {
                text(cv, '--', slot.x[bank], slot.y, slot.width, 23, t.dim, 'label', 'right');
                continue;
            }
            if (!live) {
                const previous = vm.rates ? (cell.interval === null ? '--' : String(cell.interval)) : displayValue(cell.value, c.digits);
                text(cv, previous + ' · stale', slot.x[bank], slot.y, slot.width, 23, t.dim, 'label', 'right');
                continue;
            }
            const value = vm.rates ? String(cell.interval) : displayValue(cell.value, c.digits);
            const correctionActive = !vm.rates && c.section === 'correction' && cell.value < 0;
            const ink = correctionActive ? t.warn : bank ? t.accent2 : t.text;
            text(cv, value, slot.x[bank], slot.y, slot.width, slot.size, ink, 'num', 'right');
        }
    }
}

function medians(vm, id) {
    return vm.cells.get(id).map((cell) => {
        if (!fresh(cell, vm.now) || !cell.periods || !cell.periods.length) return '--';
        const sorted = cell.periods.slice().sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        return String(sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2));
    }).join('/');
}

function draw(ctx, vm) {
    const cv = ctx.canvas(1600, 520), t = ctx.theme();
    cv.clear(t.bg);
    G.frame(cv, t, tabs, vm.page, []);
    if (!cv.chrome) cv.tabInfo = { tabs, sel: vm.page, badges: [] };
    drawTable(ctx, cv, t, vm);

    cv.fillRect(24, 469, 1552, 1, t.panelEdge);
    text(cv, vm.status, 30, 498, 611, 20, t.text, 'label');
    text(cv, vm.count + ' / ' + channels.length * 2 + ' fresh', 796, 498, 146, 19, t.dim, 'bold', 'right');
    const cadence = vm.rates ? 'Latest sample interval per cell · BM3 median was 90 ms' :
        'Median ms · DME/DME2    Boost ' + medians(vm, cadenceIds[0]) + '    RAM boost ' + medians(vm, cadenceIds[1]) +
        '    Cyl. 1 correction ' + medians(vm, cadenceIds[2]);
    text(cv, cadence, 1572, 498, 750, 20, t.dim, 'label', 'right');
    return cv;
}

module.exports = { draw, clearTable, pages, cadenceIds, STALE_MS };
