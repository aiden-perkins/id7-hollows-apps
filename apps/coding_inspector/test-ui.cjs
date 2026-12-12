'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const root = process.env.CODING_INSPECTOR_JS || __dirname;
const packaged = fs.existsSync(path.join(root, 'kit/readonly-diag.js'));
const kit = packaged ? path.join(root, 'kit') : path.resolve(__dirname, '../../dist/coding_inspector/source/javascript/kit');
const spec = require(packaged ? path.join(root, 'kit/app-spec.json') : './app.json');
const tick = () => new Promise(resolve => setImmediate(resolve));

async function waitFor(check, context) {
    const until = Date.now() + 10000;
    while (!check()) {
        if (Date.now() >= until) assert.fail('Timed out waiting for ' + context());
        await new Promise(resolve => setTimeout(resolve, 5));
    }
}

class HeadUnitUI {
    constructor(renderer) {
        this.renderer = renderer;
        this.visible = true;
        this.focused = true;
        this.buttons = new Map();
        this.Recorder = require(path.join(kit, 'record')).Recorder;
        this.theme = require(path.join(kit, 'themes')).theme();
        this.display = { sheet: null, canSheet: () => this.renderer && this.visible && this.focused,
            closeSheet: () => { this.display.sheet = null; } };
    }
    onClick(id, fn) {
        assert.ok(spec.screens[0].buttons.some(b => b[0] === id), 'Unknown bar control ' + id);
        this.buttons.set(id, fn);
    }
    onVisible(fn) { this.visibility = fn; }
    onFocus(fn) { this.focus = fn; }
    isVisible(name) { return name === 'MAIN' && this.visible; }
    hasFocus(name) { return name === 'MAIN' && this.focused; }
    async close(name) {
        assert.equal(name, 'MAIN');
        this.visible = false;
        this.display.closeSheet();
        this.visibility(name, false);
    }
    canvas() {
        const r = new this.Recorder(1600, 520);
        r.labels = [];
        r.circles = [];
        r.chrome = this.renderer ? {} : null;
        const record = r.text.bind(r);
        let drawingText = false;
        r.text = (s, x, y, size, ink, style) => {
            // One logical label can contain several glyph runs and a vector arrow.
            if (drawingText) return record(s, x, y, size, ink, style);
            r.labels.push({ s, x, y, size, align: style && style.align });
            drawingText = true;
            try { return record(s, x, y, size, ink, style); }
            finally { drawingText = false; }
        };
        const circle = r.circle.bind(r);
        r.circle = (x, y, radius, ink) => {
            r.circles.push({ x, y, radius });
            return circle(x, y, radius, ink);
        };
        return r;
    }
    async image(id, r) {
        assert.equal(id, spec.screens[0].graphic);
        this.display.tabInfo = r.chrome ? r.chrome.tabs : r.tabInfo;
        this.recording = r;
        this.base = { labels: r.labels, circles: r.circles, hits: r.targets };
    }
    paint() {
        if (!this.display.sheet) return this.base || { labels: [], circles: [], hits: [] };
        const r = this.canvas();
        const hits = this.display.sheet.draw(r, this.theme);
        this.recording = r;
        return { labels: r.labels, circles: r.circles, hits };
    }
    state() {
        const labels = this.paint().labels;
        const title = labels.find(l => l.x === 44 && l.size === 32);
        return title ? title.s : labels.some(l => l.s === 'Done') ? 'Settings' : '';
    }
    info() { return this.paint().labels.filter(l => l.x === 44 && l.size === 22).map(l => l.s).join('\n'); }
    rows() {
        const { labels, circles, hits } = this.paint();
        const rowHits = hits.filter(h => h.x === 40);
        return labels.filter(l => l.x === 68 && l.size === 28).map((l, i) => {
            const value = labels.find(v => v.align === 'right' && v.y === l.y - 1);
            const checked = circles.some(c => c.radius === 6 && c.y === l.y - 10);
            return { title: l.s, detail: value ? value.s : '', checked, hit: rowHits[i] };
        });
    }
    findRow(label, detailPart) {
        const find = () => this.rows().find(r => r.title === label && (!detailPart || r.detail.includes(detailPart)));
        let item = find();
        if (item) return item;
        const sh = this.display.sheet;
        assert.ok(sh, 'Row outside the visible software frame ' + label);
        sh.scroll(-100000);
        for (let i = 0; i < 55; i++) {
            item = find();
            if (item) break;
            sh.scroll(200);
            this.paint();
        }
        sh.release();
        assert.ok(item, 'Missing ' + label + ' on ' + this.state());
        return item;
    }
    async choose(label, detailPart) {
        const hit = this.findRow(label, detailPart).hit;
        (hit.act || hit.run)();
        await tick();
    }
    async action(label) {
        const { labels, hits } = this.paint();
        const l = labels.find(a => a.s === label);
        assert.ok(l, 'Missing action ' + label + ' in ' + labels.map(a => a.s).join(' | '));
        const hit = hits.find(q => l.x >= q.x && l.x <= q.x + q.w && l.y >= q.y && l.y <= q.y + q.h);
        assert.ok(hit, 'No hit area for ' + label);
        (hit.act || hit.run)();
        await tick();
    }
    async switchTo(i) {
        this.tab(i);
        await this.render();
        await tick();
    }
    async hardwareBack() {
        if (this.display.sheet) this.display.sheet.back();
        else this.buttons.get('BTN_BACK')();
        await tick();
    }
    async expect(title) {
        await waitFor(() => this.state() === title, () => title + ' (current ' + this.state() + ', ' + this.info() + ')');
        await tick();
    }
}

async function boot(t, options = {}) {
    const out = path.resolve(__dirname, '../../out');
    fs.mkdirSync(out, { recursive: true });
    const data = options.dataDir || fs.mkdtempSync(path.join(out, 'coding-inspector-ui-'));
    const entry = path.join(root, packaged ? 'app.js' : 'main.js');
    const load = Module._load;
    const ui = new HeadUnitUI(options.renderer !== false), app = new EventEmitter(), warnings = [];
    const log = { info() {}, debug() {}, warn(m) { warnings.push(m); }, error(m) { warnings.push(m); } };
    let implementation;
    // Route native calls to in-memory fixtures and canvas controls to the packaged kit.
    Module._load = function(request, parent, isMain) {
        if (parent && parent.filename === entry && request === './kit/mgu')
            return { run(impl) { implementation = impl; } };
        if (!packaged && parent && path.dirname(parent.filename) === root && request.startsWith('./kit/'))
            return load.call(this, path.join(kit, path.basename(request)), parent, isMain);
        if (parent && parent.filename === path.join(root, 'vehicle.js')) {
            if (request === 'codings') return options.codings || {};
        }
        return load.call(this, request, parent, isMain);
    };
    let stopped = false;
    const stop = () => {
        if (stopped) return;
        stopped = true;
        app.emit('shutdown');
        Module._load = load;
        delete require.cache[entry];
    };
    t.after(() => {
        stop();
        if (!options.dataDir) fs.rmSync(data, { recursive: true, force: true });
    });
    delete require.cache[entry];
    require(entry);
    assert.ok(implementation);
    const values = new Map(spec.settings.map(s => [s.key, s.default]));
    const settings = { schema: spec.settings, get: k => values.get(k),
        display(k) { return this.schema.find(s => s.key === k).options.find(o => o[0] === this.get(k))[1]; },
        set(k, v) { values.set(k, v); this.changed(k, v); }, onChange(fn) { this.changed = fn; } };
    let timer;
    await implementation.start({ ui, app, spec, settings, dataDir: data, log, preview: false, display: ui.display,
        sheet(sh) { assert.ok(ui.display.canSheet()); ui.display.sheet = sh; return true; },
        hideButton(id) { assert.ok(spec.screens[0].buttons.some(b => b[0] === id)); },
        canvas: () => ui.canvas(), theme: () => ui.theme,
        kitFirstRows: options.kitFirstRows,
        onPanic(fn) { ui.panic = fn; }, onTab(fn) { ui.tab = fn; }, onLayout(fn) { ui.layout = fn; },
        loop(name, fps, fn) {
            assert.equal(name, 'MAIN');
            const kick = () => { if (!timer) timer = setImmediate(() => { timer = null; fn().catch(e => warnings.push(e.message)); }); };
            ui.render = fn;
            kick();
            return { kick, stop() { clearImmediate(timer); } };
        },
        signals: options.signals || { hasNative: () => false } });
    if (options.expert) ui.tab(1);
    await ui.render();
    await tick();
    if (options.expert) await ui.expect('Expert');
    return { ui, warnings, data, settings, stop, seed(folder, file, bytes) {
        const dir = path.join(data, 'inbox', folder);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, file), bytes);
    } };
}

module.exports = { boot, waitFor, tick, root, kit, spec, packaged, HeadUnitUI };
