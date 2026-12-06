'use strict';

const row = (label, value, select) => ({ label, value: value === '' ? null : value, kind: select ? 'more' : null, select });
const menu = (title, info, rows) => ({ title, info, count: rows.length, at: (i) => rows[i] });
const W = 1600, H = 520;
const TABS = ['Inspector'];

function fit(canvas, text, size, width, style) {
    if (canvas.textWidth(text, size, style) <= width) return text;
    let low = 0, high = text.length;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (canvas.textWidth(text.slice(0, middle) + '…', size, style) <= width) low = middle;
        else high = middle - 1;
    }
    return text.slice(0, low) + '…';
}

class Menus {
    constructor(ctx) {
        this.ctx = ctx;
        this.kit = require('./kit/sheet');
        this.chrome = require('./kit/gauges').frame;
        this.stack = [];
        this.revision = 0;
        this.dirty = true;
        this.controller = false;
        this.closed = false;
        // The Settings tab can switch this sheet's contents in place.
        this.keepOnBar = true;
    }

    start() {
        const ctx = this.ctx, ui = ctx.ui;
        const controls = { BTN_UP: () => this.move(-1), BTN_DOWN: () => this.move(1),
            BTN_SELECT: () => this.press(), BTN_BACK: () => this.back() };
        for (const key of Object.keys(controls)) {
            ctx.hideButton(key);
            ui.onClick(key, () => { if (this.foreground()) controls[key](); });
        }
        const preferences = () => this.pushSheet(this.kit.listSheet(ctx.settings, 'Settings'), 'preferences');
        ui.onClick('BTN_SETTINGS', () => {
            if (!this.foreground()) return;
            if (this.settings) this.pop();
            else preferences();
        });
        ctx.onTab(i => {
            if (!this.foreground()) return;
            if (i === 0 && this.settings) this.pop();
            if (i === 1 && !this.settings) preferences();
            this.redraw();
        });
        const foregroundChanged = (name, on) => {
            if (name !== 'MAIN') return;
            if (!on) this.interrupt();
            this.redraw();
        };
        ui.onVisible(foregroundChanged);
        if (ui.onFocus) ui.onFocus(foregroundChanged);
        ctx.onLayout(() => this.redraw());
        ctx.settings.onChange(() => this.refresh());
        if (ctx.app && ctx.app.on) ctx.app.on('shutdown', () => {
            this.closed = true;
            this.interrupt();
            if (this.loop) this.loop.stop();
            if (ctx.display.sheet === this) ctx.display.closeSheet();
        });
        this.loop = ctx.loop('MAIN', 6, () => this.present());
    }

    current() { return this.stack[this.stack.length - 1]; }
    get settings() { const f = this.current(); return !!f && f.type === 'preferences'; }
    foreground() {
        const ui = this.ctx.ui;
        return !this.closed && ui.isVisible('MAIN') && (!ui.hasFocus || ui.hasFocus('MAIN'));
    }
    pageSize() {
        const size = this.ctx.settings.get('rowsPerPage');
        return [24, 48, 96].includes(size) ? size : 48;
    }

    // A logical page uses one resident list of rows, even for a multi-megabyte NCD.
    push(make) { this.enter({ make, offset: 0, focus: 0 }); }
    pushSheet(sheet, type) {
        sheet.controller = this.controller;
        this.enter({ sheet, type });
    }
    enter(frame) {
        this.interrupt();
        frame.key = 'inspector_' + this.stack.length;
        if (!frame.sheet) delete this.kit.list.scroll[frame.key];
        frame.note = '';
        this.stack.push(frame);
        this.refresh();
    }
    pop() {
        this.interrupt();
        const f = this.stack.pop();
        delete this.kit.list.scroll[f.key];
        this.refresh();
    }
    back() {
        if (!this.foreground()) return;
        const f = this.current();
        if (f.sheet) { this.act(() => f.sheet.back()); return; }
        if (this.stack.length > 1) this.pop();
        else this.ctx.ui.close('MAIN').catch(error => this.message(error.message));
    }
    interrupt() {
        const f = this.current();
        if (f && f.job) {
            const job = f.job;
            f.job = null;
            if (!job.finished) {
                f.note = 'Action interrupted.';
                if (job.cancel) job.cancel();
            }
            this.refresh();
        }
    }
    message(text) { this.current().note = text; this.refresh(); }
    redraw() {
        this.dirty = true;
        if (!this.closed && this.loop && !this.ctx.display.sheet) this.loop.kick();
    }
    refresh() {
        this.revision++;
        const f = this.current();
        if (f) f.view = null;
        this.redraw();
    }

    work(label, operation, done) {
        const f = this.current(), job = {};
        if (f.job) return;
        f.job = job;
        this.message(label);
        const active = () => this.foreground() && this.current() === f && f.job === job;
        setImmediate(async () => {
            try {
                if (!active()) return;
                const result = await operation(active, cancel => { job.cancel = cancel; });
                if (!active()) return;
                job.finished = true;
                f.note = '';
                done(result);
            } catch (error) {
                if (active()) {
                    f.note = error.message || String(error);
                    this.ctx.log.warn(f.note);
                }
            } finally {
                if (f.job === job) f.job = null;
                if (this.current() === f) this.refresh();
            }
        });
    }

    // Small enumerations use the kit's Settings radio picker itself. A large
    // imported enumeration uses the same radio rows in bounded browser pages.
    pick(title, options, current, change) {
        if (options.length > this.pageSize()) {
            const make = () => ({ title, info: '', count: options.length, at: i => {
                const [value, label] = options[i];
                return { label, kind: 'radio', on: value === current, select: () => { change(value); this.pop(); } };
            } });
            const selected = Math.max(0, options.findIndex(o => o[0] === current));
            this.push(make);
            const f = this.current(), size = this.pageSize();
            f.offset = Math.floor(selected / size) * size;
            f.focus = selected - f.offset + (f.offset ? 2 : 1);
            return;
        }
        const setting = { key: 'inspector_choice', label: title, type: 'choice', options };
        const model = { schema: [setting], get: () => current, set: (_, value) => change(value) };
        const sh = this.kit.listSheet(model, title);
        sh.choose(); // open this setting directly, with the retained value focused
        delete this.kit.list.scroll[sh.key()];
        this.pushSheet(sh, 'picker');
    }

    changePage(f, page) {
        f.offset = page * this.pageSize();
        f.focus = 0;
        delete this.kit.list.scroll[f.key];
        this.refresh();
    }
    jump(owner, lo, hi) {
        const width = Math.ceil((hi - lo + 1) / 6);
        this.push(() => ({ title: 'Go to page', info: '', count: Math.ceil((hi - lo + 1) / width), at: i => {
            const a = lo + i * width, b = Math.min(hi, a + width - 1);
            if (a !== b) return row('Pages ' + (a + 1) + ' – ' + (b + 1), '', () => this.jump(owner, a, b));
            return row('Page ' + (a + 1), '', () => {
                while (this.current() !== owner) this.pop();
                this.changePage(owner, a);
            });
        } }));
    }
    view(f) {
        if (f.view) return f.view;
        try {
            const src = f.make(), size = this.pageSize(), pages = Math.max(1, Math.ceil(src.count / size));
            const page = Math.min(Math.floor(f.offset / size), pages - 1), start = page * size;
            const rows = [];
            if (pages > 1) rows.push(row('Go to page', (page + 1) + ' / ' + pages, () => this.jump(f, 0, pages - 1)));
            if (page > 0) rows.push(row('Previous page', '', () => this.changePage(f, page - 1)));
            for (let i = start; i < Math.min(src.count, start + size); i++) rows.push(src.at(i));
            if (page + 1 < pages) rows.push(row('Next page', '', () => this.changePage(f, page + 1)));
            f.focus = Math.min(f.focus, rows.length - 1);
            f.view = { title: src.title, info: [f.note, src.info].filter(Boolean).join('\n'), rows };
        } catch (error) {
            f.view = { title: 'Coding Inspector', info: error.message || String(error), rows: [] };
        }
        return f.view;
    }

    act(run) {
        const f = this.current();
        try {
            const result = run();
            if (this.current() === f && (result === 'close' || (f.type === 'picker' && !f.sheet.open))) this.pop();
        } catch (error) {
            const note = error.message || String(error);
            if (f.sheet) this.push(() => menu('Selection unavailable', note, [row('Back to choices', '', () => this.back())]));
            else f.note = note;
        }
        this.refresh();
    }
    top() {
        const f = this.current();
        return f.sheet ? f.sheet.top() : f.focus === -1;
    }
    move(delta) {
        if (!this.foreground()) return;
        const f = this.current();
        this.controller = true;
        if (f.sheet) f.sheet.move(delta);
        else f.focus = Math.max(-1, Math.min(this.view(f).rows.length - 1, f.focus + delta));
        this.redraw();
    }
    press() {
        if (!this.foreground()) return;
        const f = this.current();
        this.controller = true;
        if (f.sheet) this.act(() => f.sheet.press());
        else if (f.focus === -1) this.back();
        else this.select(f, f.focus);
    }
    select(f, index) {
        if (f.job) return;
        const item = this.view(f).rows[index];
        f.focus = index;
        if (item && item.select) this.act(item.select);
    }
    scroll(dy) {
        const f = this.current();
        if (f.sheet) f.sheet.scroll(dy);
        else {
            const st = this.kit.list.scroll[f.key];
            if (st) { st.y += dy; st.drag = true; }
        }
        this.redraw();
    }
    release() {
        const f = this.current();
        if (f.sheet) f.sheet.release();
        else if (this.kit.list.scroll[f.key]) this.kit.list.scroll[f.key].drag = false;
    }

    // The renderer routes touches and CCU events to this sheet. Reject an old
    // hit rectangle if an async import or a quick second tap changed the page.
    draw(r, theme) {
        const f = this.current(), ticket = this.revision;
        const guard = fn => () => {
            if (this.foreground() && this.current() === f && ticket === this.revision) fn();
        };
        if (f.sheet) return f.sheet.draw(r, theme).map(q => Object.assign({}, q, { act: guard(() => this.act(q.act)) }));
        const v = this.view(f), top = this.kit.TOP;
        r.clear(theme.bg);
        const bold = { font: 'bold' };
        r.text(fit(r, v.title, 32, W - 270, bold), 44, top + 40, 32, theme.text, bold);
        const label = this.stack.length === 1 ? 'Done' : 'Back';
        this.kit.pill(r, theme, W - 190, top + 8, 150, 46, label, this.controller && f.focus === -1);
        let y = top + 76;
        for (const line of v.info.split('\n').filter(Boolean)) {
            r.text(fit(r, line, 22, W - 90), 44, y, 22, theme.dim);
            y += 27;
        }
        const hits = this.kit.list(r, theme, f.key, v.rows, f.focus, y, this.controller);
        return [{ x: W - 200, y: top + 2, w: 170, h: 58, act: guard(() => this.back()) }]
            .concat(hits.map(q => Object.assign(q, { act: guard(() => this.select(f, q.i)) })));
    }

    async present() {
        if (!this.foreground()) return;
        const ctx = this.ctx, display = ctx.display, owned = display.canSheet();
        if (display.sheet === this && !owned) display.closeSheet();
        if (display.sheet) return;
        const f = this.current();
        const scroll = this.kit.list.scroll[f.sheet ? f.sheet.key() : f.key];
        if (this.dirty || owned !== this.lastOwned || (scroll && Math.abs(scroll.y - scroll.show) > 0.5)) {
            this.dirty = false;
            this.lastOwned = owned;
            const r = ctx.canvas(W, H), theme = ctx.theme();
            const targets = this.draw(r, theme);
            const tabs = owned ? TABS : ['Inspector', 'Settings'], sel = !owned && this.settings ? 1 : 0;
            this.chrome(r, theme, tabs, sel, []);
            if (!r.chrome) r.tabInfo = { tabs, sel, badges: [] };
            targets.forEach((q, i) => r.target(q.x, q.y, q.w, q.h, q.act, 'row_' + i));
            await ctx.ui.image('MAIN_GFX', r);
        }
        if (this.foreground() && !display.sheet && display.canSheet()) ctx.sheet(this);
    }
}

module.exports = { Menus, menu, row };
