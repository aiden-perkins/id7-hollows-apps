'use strict';

// Exercise the actual packaged kit event routing and tab geometry. The socket,
// BMW UI and vehicle are absent. Only the final display transport is stubbed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot, spec, kit, root, tick, waitFor, HeadUnitUI } = require('./test-ui.cjs');
const { body, hu, submit } = require('./synthetic.cjs');
const { Display } = require(path.join(kit, 'display'));
const { frame } = require(path.join(kit, 'gauges'));
const { Recorder } = require(path.join(kit, 'record'));

const doors = 'Doors, Windows & Mirrors';
const amount = 'Reverse mirror tilt amount';
const titles = ['Customize', 'Expert', 'Diagnostics', 'Settings'];

async function controller(t) {
    const dataDir = fs.mkdtempSync(path.resolve(__dirname, '../../out/coding-inspector-control-'));
    t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    await submit(dataDir, [body(), hu()]);
    const { ui, settings } = await boot(t, { dataDir });
    await waitFor(() => /Saved settings/.test(ui.info()), () => ui.info());
    const display = ui.display, nav = display.sheet;
    const screen = spec.screens[0];
    const failures = [];
    Object.setPrototypeOf(display, Display.prototype);
    Object.assign(display, {
        ui, screen, active: () => true, theme: () => ui.theme, barH: () => 0,
        gpu: { native: true, ready: true, touch: true },
        place: { full: true, x: 0, ox: 0, oy: 0, w: 1600, h: 520, scale: 1, extra: 0 },
        log: { error: (...args) => failures.push(args), info() {}, warn() {} },
        last: { name: 'MAIN' }, _send() {},
        _compose() {
            const r = new Recorder(1600, 520);
            const { tabs, sel, badges } = this._tabList();
            frame(r, ui.theme, tabs, sel, badges);
            this.chromeRec = r;
        },
        _claimTabs(rects) { this.tabs = rects; }
    });
    const paint = () => display._paintSheet();
    paint();
    assert.deepEqual(display._tabList().tabs, titles);
    assert.equal(display._tabList().sel, 0);
    assert.ok(display.own());
    assert.equal(display.tabs.length, 4);
    t.after(() => assert.deepEqual(failures, []));
    const current = () => nav.view(nav.current()).rows[nav.current().focus];
    let counter = 65534;
    const update = (pb = 0, df = 0) => display._ccu({ frontRotaryEncoderOperation: counter,
        frontRotaryEncoderPushButton: pb, frontRotaryEncoderDeflection: df });
    const turn = n => { counter = (counter + n) & 65535; update(); };
    const press = async () => { update(1); update(2); update(); await tick(); paint(); };
    const tilt = async n => { update(0, n); update(); await tick(); paint(); };
    const point = (phase, x, y) => display._touch(phase, x, y);
    const tap = async (hit, nearRight) => {
        assert.ok(hit && hit.h > 0);
        const x = hit.x + (nearRight ? hit.w - 3 : hit.w / 2), y = hit.y + hit.h / 2;
        point(1, x, y); point(3, x, y); await tick(); paint();
    };
    const tab = async index => {
        await tap(display.tabs[index]);
        assert.equal(display._tabList().sel, index);
        assert.equal(display.sheet, nav);
    };
    const row = label => {
        const i = nav.view(nav.current()).rows.findIndex(r => r.label === label);
        return display.sheetTargets.find(h => h.i === i);
    };
    update();
    return { ui, settings, nav, display, current, paint, turn, press, tilt, point, tap, tab, row };
}

test('real kit routes CCU wraparound, held presses, tilted Back, Review, tabs and settings', async t => {
    const { nav, ui, display, current, press, turn, tilt, settings, paint } = await controller(t);
    assert.equal(current().label, doors);
    await press();
    assert.equal(ui.state(), doors);
    const items = nav.view(nav.current()).rows;
    turn(items.findIndex(r => r.label === amount));
    assert.equal(current().label, amount);
    await press();
    assert.equal(current().label, '80%');
    const choices = nav.view(nav.current()).rows;
    turn(choices.findIndex(r => r.label === '60%') - nav.current().focus);
    assert.equal(current().label, '60%');
    assert.equal(current().on, false);
    assert.equal(choices.find(r => r.on).label, '80%');
    await press();
    assert.equal(current().value, '80% → 60%');
    turn(-nav.current().focus - 1);
    await press();
    assert.equal(ui.state(), 'Review changes');
    assert.equal(current().label, amount);
    await tilt(10);
    assert.equal(ui.state(), doors);
    turn(-1);
    await tilt(1);
    assert.equal(display.sheetHead, true);
    turn(1);
    await tilt(7);
    assert.equal(display.sheetHead, false);
    assert.equal(nav.activeTab, 0);
    assert.equal(current().label, amount);
    turn(-nav.current().focus - 2);
    await tilt(1);
    turn(1); await press();
    assert.equal(ui.state(), 'Expert');
    turn(-1); await tilt(1); turn(2); await press();
    assert.equal(nav.activeTab, 3);
    await press(); turn(1); await press();
    assert.equal(settings.get('rowsPerPage'), 96);
    await tilt(10);
    assert.equal(nav.activeTab, 1);
    turn(-1); await tilt(1); turn(-1); await press();
    assert.equal(ui.state(), doors);
    assert.equal(nav.current().focus, -2);
    turn(2 + items.findIndex(r => r.label === amount));
    assert.equal(current().label, amount);
    display.place.extra = 230;
    paint();
    assert.ok(display.sheetTargets.some(r => r.y > 520 && r.h === 66));
});

test('real kit drag, interrupted tap, edge tap, picker cancellation and reselected tab', async t => {
    const { ui, nav, display, point, row, tab, tap, paint } = await controller(t);
    const down = row(doors);
    point(1, 1280, down.y + 18);
    nav.refresh(); paint();
    point(3, 1280, down.y + 18);
    assert.equal(ui.state(), 'Imported folder · Test');
    await tap(row(doors), true);
    assert.equal(ui.state(), doors);
    await tap(row(amount));
    assert.equal(ui.state(), amount);
    point(1, 950, 250); point(2, 950, 440); point(3, 950, 440);
    paint();
    assert.equal(ui.state(), amount);
    assert.equal(nav.view(nav.current()).rows[nav.current().focus].label, '80%');
    await tab(2);
    assert.equal(ui.state(), 'Diagnostics');
    await tab(0);
    assert.equal(ui.state(), doors);
    assert.equal(ui.findRow(amount).detail, '80%');
    await tap(row('Fold mirrors when locking'));
    assert.equal(ui.findRow('Fold mirrors when locking').detail, 'Was on');
    await tab(0);
    assert.equal(ui.state(), 'Imported folder · Test');
    await tab(3);
    assert.equal(display._tabList().settings, 3);
    assert.equal(ui.state(), 'Settings');
    await tab(1);
    assert.equal(ui.state(), 'Expert');
});

test('both renderer paths draw change arrows as strokes and use matching text widths', () => {
    const r = new Recorder(1600, 520);
    const { display } = require(path.join(root, 'canvas-text'));
    const original = r.line.bind(r), lines = [];
    r.line = (...args) => { lines.push(args); return original(...args); };
    const value = '−2 °C → 1 °C';
    const style = { align: 'right' };
    const width = r.textWidth(value, 26, style);
    assert.equal(display('driver’s Gran Coupé'), "driver's Gran Coupe");
    assert.equal(r.text(value, 1300, 220, 26, '#eeeeee', style), width);
    assert.equal(lines.length, 3);
    assert.ok(lines.every(([x, y, end]) => x > 1300 - width && end < 1300 && y < 220));
    assert.equal(width, r.textWidth('-2 °C → 1 °C', 26, style));
});

test('the longest review values retain both choices and the gap beside every catalog title', () => {
    const ui = new HeadUnitUI(true), r = ui.canvas();
    const { list } = require(path.join(kit, 'sheet'));
    const { definitions } = require(path.join(root, 'options'));
    let wide = 0;
    for (const def of definitions) {
        let longest = '', width = 0;
        for (const before of def.choices) for (const after of def.choices) {
            if (before === after) continue;
            const value = before + ' → ' + after;
            const measured = r.textWidth(value, 26);
            if (measured > width) { longest = value; width = measured; }
        }
        if (!width) continue;
        if (width > 560) wide++;
        r.reset();
        r.labels.length = 0;
        const row = { label: def.title, kind: 'more', value: longest };
        list(r, ui.theme, 'inspector-test-width', [row], 0, 146, true);
        const label = r.labels.find(l => l.size === 28), value = r.labels.find(l => l.align === 'right');
        assert.equal(label.s, row.label);
        assert.equal(value.s, row.value);
        assert.ok(value.x - width >= label.x + r.textWidth(label.s, 28) + 40, def.id);
    }
    assert.ok(wide > 0, 'Include the M Performance speedometer comparison');
    delete list.scroll['inspector-test-width'];
});

test('a swipe, a release after large movement and a second down on the previous frame cannot change a switch', async t => {
    const { nav, point, row, display, paint, ui } = await controller(t);
    const y = row(doors).y + 30;
    point(1, 550, y); point(3, 550, y);
    point(1, 550, y); await tick(); paint(); point(3, 550, y);
    await tick(); paint();
    const first = () => nav.view(nav.current()).rows[0];
    assert.equal(first().label, 'Fold mirrors when locking');
    assert.equal(first().on, true);
    point(1, 1400, y); point(2, 210, y); point(2, 1400, y); point(3, 1400, y);
    point(1, 550, y); point(3, 550, y + 25);
    await tick(); paint();
    assert.equal(first().on, true);
    assert(!nav.view(nav.current()).action);
    const q = display.tabs[1], tx = q.x + q.w / 2, ty = q.y + q.h / 2;
    point(1, tx, ty); nav.refresh(); paint(); point(3, tx, ty);
    await tick(); paint();
    assert.equal(ui.state(), 'Expert');
});

test('a gliding list rejects a release on a different row and a knob press reveals hidden focus before acting', async t => {
    const { nav, point, row, display, paint, tap, press, turn, ui } = await controller(t);
    await tap(row(doors));
    point(1, 520, 500); point(2, 520, 156); point(3, 520, 156);
    assert(!row('Fold mirrors when locking'));
    await press();
    for (let i = 0; i < 30; i++) paint();
    assert(row('Fold mirrors when locking'));
    assert(!nav.view(nav.current()).action);
    await tap(row(amount));
    for (let i = 0; i < 30; i++) paint();
    turn(-15);
    const y = 263;
    const at = () => display.sheetTargets.find(h => h.y <= y && h.y + h.h > y);
    const start = at();
    point(1, 550, y);
    for (let i = 0; i < 3; i++) paint();
    assert.notEqual(at().i, start.i);
    point(3, 550, y);
    await tick(); paint();
    assert.equal(ui.state(), amount);
    assert.equal(nav.view(nav.current()).rows.find(r => r.on).label, '80%');
    await ui.hardwareBack();
    assert(!nav.view(nav.current()).action);
});

test('touch leaves the controller tab ring and FrontCCU reaches it without a north tilt', async t => {
    const { nav, display, turn, tilt, tap, row, paint, ui } = await controller(t);
    turn(-1);
    assert.equal(nav.view(nav.current()).action.label, 'Find a setting');
    assert.equal(nav.current().focus, -1);
    turn(-1); await tilt(1); turn(1);
    assert(display.sheetHead);
    await tap(row(doors));
    assert(!display.sheetHead);
    await tap(row(amount));
    turn(1);
    assert.equal(ui.state(), amount);
    assert.equal(nav.view(nav.current()).rows[nav.current().focus].label, '90%');
    nav.home(0); paint();
    display.gpu.info = { controller: false };
    let event;
    display.frontCcu({ watch: async (iface, instance, callbacks) => {
        event = callbacks.statusRotaryEncoderState;
        return {};
    } });
    display._frontCcuWanted();
    const send = (k, p = 0, df = 0) => event({ frontRotaryEncoderOperation: k,
        frontRotaryEncoderPushButton: p, frontRotaryEncoderDeflection: df });
    send(20); send(19); send(19, 0, 1); send(19);
    assert(!display.sheetHead);
    send(18);
    assert(!display.sheetHead);
    send(17);
    assert(display.sheetHead);
    send(18); send(18, 1); send(18);
    await tick(); paint();
    assert.equal(ui.state(), 'Expert');
});

test('standard GPU canvas routes list taps, drag, tab changes and the settings picker', async t => {
    const { nav, display, ui, point, settings } = await controller(t);
    display.sheet = null;
    display.place.full = false;
    display.canSheet = () => false;
    ui.image = async (id, r) => { display.pageTargets = r.targets; display.tabs = r.tabRects; };
    ui.canvas = () => new Recorder(1600, 520);
    const present = async () => { await tick(); await nav.present(); };
    const tap = async q => {
        const x = q.x + q.w / 2, y = q.y + q.h / 2;
        point(1, x, y); point(3, x, y); await present();
    };
    nav.refresh(); await present();
    await tap(display.pageTargets[1]);
    assert.equal(nav.view(nav.current()).title, 'Find a setting');
    await tap(display.pageTargets[0]);
    await tap(display.pageTargets[2]);
    assert.equal(nav.view(nav.current()).title, doors);
    const q = display.pageTargets[1];
    point(1, 1250, q.y + 20); point(2, 680, q.y + 20); point(3, 680, q.y + 20); await present();
    assert.equal(nav.view(nav.current()).rows[0].on, true);
    point(1, 530, 489); point(2, 530, 210); await present(); point(3, 530, 210); await present();
    assert(nav.kit.list.scroll[nav.current().key].y > 0);
    assert(!nav.view(nav.current()).action);
    await tap(display.tabs[1]);
    await tap(display.pageTargets[3]);
    assert.equal(nav.view(nav.current()).title, 'Coding files');
    await tap(display.tabs[3]);
    await tap(display.pageTargets[1]);
    await tap(display.pageTargets[3]);
    assert.equal(settings.get('rowsPerPage'), 96);
});
