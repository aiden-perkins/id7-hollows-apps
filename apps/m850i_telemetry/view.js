'use strict';

const G = require('./kit/gauges');
const { Recorder, makeLayer, dropLayer } = require('./kit/record');
const { channels } = require('./channels');

const STALE_MS = 5000;
const WIDTH = 1600, HEIGHT = 520, LEFT = 18, TOP = G.TOP + 1, COLUMNS = 7, GAP = 3;
const tabs = ['Telemetry'];
const cadenceIds = ['Boost (Pre-Throttle)', '(RAM) Boost (Pre-Throttle)', '(RAM) Ignition Timing Corr. Cyl. 1'];
const firstRow = ['Vehicle Speed', 'Engine speed', cadenceIds[0], cadenceIds[1], '(RAM) Boost (MAP)',
    '(RAM) Boost Pressure (Target)', '(RAM) Boost Deviation'];
const byId = new Map(channels.map((c) => [c.id, c]));
const gridChannels = firstRow.map((id) => byId.get(id)).concat(channels.filter((c) => c.section === 'correction'),
    channels.filter((c) => !firstRow.includes(c.id) && c.section !== 'correction'));
const units = { '-': '', '1/min': 'rpm', F: '°F', C: '°C', deg: '°', 'Grad KW': '° crank' };
const left = { font: 'label', literal: true };
const label = { font: 'bold', literal: true };
const right = { font: 'label', literal: true, align: 'right' };
const numeric = { font: 'num', literal: true, align: 'right' };
const shortTitles = {
    '(RAM) Torque at Clutch Pre-DrivDynmcs (Target)': 'RAM Clutch tgt, pre-dyn.',
    '(RAM) Turbine MAF Target (After Corr.)': 'RAM Turbine MAF tgt, corr.',
    '(RAM) Turbine Distribution Factor (Turbine/Wastegate)': 'RAM Turbine/WG split',
    '(RAM) Boost Pressure (Manifold Target)': 'RAM Manifold boost tgt',
    '(RAM) Vanos Exhaust (Actual)': 'RAM VANOS exh. actual',
    '(RAM) Vanos Exhaust (Target)': 'RAM VANOS exh. target',
    'Intake manifold absolute pressure measured': 'Manifold press., measured',
};

function tileLabel(c) {
    if (shortTitles[c.id]) return shortTitles[c.id];
    if (c.section === 'correction') return c.id.endsWith('(Total)') ? 'RAM timing corr. total' :
        'RAM timing corr. cyl. ' + c.id.slice(-1);
    if (c.section === 'power') return 'RAM turbine power ' + c.label.toLowerCase();
    return c.id.startsWith('(RAM) ') ? 'RAM ' + c.label : c.label;
}

// The BM3 export drops fractional places towards zero. Ignore floating-point
// noise immediately below an exact decimal boundary.
function displayValue(value, digits) {
    const scale = Math.pow(10, digits);
    const scaled = Math.abs(value) * scale;
    const tolerance = Math.min(1e-7, Number.EPSILON * Math.max(1, scaled) * 4);
    const whole = Math.floor(scaled + tolerance);
    return (value < 0 && whole > 0 ? '-' : '') + (whole / scale).toFixed(digits);
}

function fitted(cv, str, x, y, width, size, ink, style) {
    const w = cv.textWidth(str, size, style);
    cv.text(str, x, y, w > width ? size * width / w : size, ink, style);
}

let grid = null;
function clearGrid(display) {
    if (!grid) return;
    dropLayer(grid.layer);
    if (display && display.gpu) display.gpu.dropLayer(grid.layer.layerId);
    grid = null;
}

function buildGrid(cv, t, cells, rates, bottom) {
    const rowCount = Math.ceil(gridChannels.length / COLUMNS);
    const step = (bottom - 33 - TOP) / rowCount, width = WIDTH - 2 * LEFT;
    const rows = [];
    const titleSize = Math.min(19, step * 0.40), numberSize = Math.min(29, step * 0.58);
    const layer = makeLayer(WIDTH, bottom + 1, (back) => {
        gridChannels.forEach((c, i) => {
            const col = i % COLUMNS, rowIndex = Math.floor(i / COLUMNS);
            if (col === 0) rows.push({ slots: [], rec: new Recorder(WIDTH, bottom + 1, { textScale: cv.textScale }) });
            const x = LEFT + Math.floor(col * width / COLUMNS), y = TOP + Math.floor(rowIndex * step);
            const w = LEFT + Math.floor((col + 1) * width / COLUMNS) - GAP - x;
            const h = TOP + Math.floor((rowIndex + 1) * step) - GAP - y;
            const mid = x + Math.floor(w / 2), heading = Math.round(h * 0.46);
            back.fillRect(x, y, w, h, t.panelEdge);
            back.fillRect(x + 1, y + 1, w - 2, heading, t.panelTop);
            back.fillRect(x + 1, y + 1 + heading, w - 2, h - heading - 2, t.panelBottom);
            back.fillRect(mid, y + heading + 3, 1, h - heading - 6, t.panelEdge);
            const unit = rates ? 'ms' : (units[c.unit] === undefined ? c.unit : units[c.unit]);
            const unitSize = Math.min(15, titleSize - 2);
            const unitWidth = unit ? back.textWidth(unit, unitSize, right) + 8 : 0;
            const base = y + heading - 2;
            fitted(back, tileLabel(c), x + 6, base, w - 12 - unitWidth, titleSize, t.text, label);
            if (unit) back.text(unit, x + w - 6, base, unitSize, t.dim, right);

            const bankWidth = Math.floor(w / 2) - 14;
            // Size the 32-bit torque flags once so toggling high bits never moves the columns.
            const widest = c.section === 'torque' && c.id.endsWith('(Flag)') && !rates ?
                displayValue(4294967295, c.digits) : '';
            const widePx = widest ? back.textWidth(widest, numberSize, numeric) : 0;
            rows[rowIndex].slots.push({ banks: cells.get(c.id).banks, correction: c.section === 'correction',
                x: [mid - 7, x + w - 7], y: y + h - 4, size: widePx > bankWidth ? numberSize * bankWidth / widePx : numberSize,
                width: bankWidth, text: [null, null], ink: [null, null] });
        });
        back.fillRect(LEFT, bottom - 29, width - GAP, 1, t.panelEdge);
        back.text('DME left', LEFT + 1, bottom - 7, 18, t.text, label);
        back.text('DME2 right', LEFT + 83, bottom - 7, 18, t.accent2, label);
    }, cv.textScale);
    return { layer, rows, scale: cv.textScale, theme: t.name, bottom, rates };
}

function draw(ctx, vm) {
    const cv = ctx.canvas(WIDTH, HEIGHT), t = ctx.theme(), bottom = G.pageBottom(cv);
    if (!grid || grid.scale !== cv.textScale || grid.theme !== t.name || grid.rates !== vm.rates || grid.bottom !== bottom) {
        clearGrid(ctx.display);
        grid = buildGrid(cv, t, vm.cells, vm.rates, bottom);
    }
    cv.clear(t.bg);
    G.frame(cv, t, tabs, 0, []);
    if (!cv.chrome) cv.tabInfo = { tabs, sel: 0, badges: [] };
    cv.blit(grid.layer, 0, 0);
    let nextExpiry = Infinity;
    for (const row of grid.rows) {
        let changed = false;
        for (const slot of row.slots) {
            for (let bank = 0; bank < 2; bank++) {
                const cell = slot.banks[bank];
                const expires = !cell ? -Infinity : (vm.rates ? cell.intervalTime : cell.time) + STALE_MS;
                const live = vm.now < expires;
                if (live) nextExpiry = Math.min(nextExpiry, expires);
                const str = !cell ? '--' : vm.rates ? cell.intervalText : cell.text;
                let ink = bank ? t.accent2 : t.text;
                if (!live) ink = t.dim;
                else if (!vm.rates && slot.correction && cell.value < 0) ink = t.warn;
                if (slot.text[bank] === str && slot.ink[bank] === ink) continue;
                slot.text[bank] = str;
                slot.ink[bank] = ink;
                changed = true;
            }
        }
        // Reuse the glyph commands for steady rows on both the GPU and software paths.
        if (changed) {
            row.rec.reset();
            for (const slot of row.slots) {
                for (let bank = 0; bank < 2; bank++) {
                    fitted(row.rec, slot.text[bank], slot.x[bank], slot.y, slot.width, slot.size, slot.ink[bank], numeric);
                }
            }
        }
        cv.append(row.rec);
    }
    fitted(cv, vm.status, 210, bottom - 7, 442, 17, t.tab, left);
    fitted(cv, vm.cadence, WIDTH - LEFT - GAP, bottom - 7, WIDTH - LEFT - 672, 17, t.tab, right);
    return { canvas: cv, nextExpiry };
}

module.exports = { draw, clearGrid, displayValue, cadenceIds, STALE_MS };
