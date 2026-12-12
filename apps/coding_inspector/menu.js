'use strict';

const row = (label, value, select) => ({ label, value: value === '' ? null : value, kind: select ? 'more' : null, select });
const menu = (title, info, rows) => ({ title, info, count: rows.length, at: (i) => rows[i],
    findId: id => rows.findIndex(r => r.id === id) });
const W = 1600, H = 520;
const TABS = ['Customize', 'Expert', 'Diagnostics', 'Settings'];

function moduleLabel(canvas, names, max) {
    for (let n = names.length; n > 0; n--) {
        const s = '(' + names.slice(0, n).join(', ') + (n < names.length ? ' +' + (names.length - n) : '') + ')';
        if (canvas.textWidth(s, 26) <= max) return s;
    }
    return '(+' + names.length + ')';
}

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
        this.stacks = TABS.map(() => []);
        this.activeTab = 0;
        this.previousTab = 0;
        this.serial = 0;
        this.listeners = [];
        this.revision = 0;
        this.dirty = true;
        this.controller = false;
        this.closed = false;
        // The Settings tab can switch this sheet's contents in place.
        this.keepOnBar = true;
    }

    get stack() { return this.stacks[this.activeTab]; }
    listen(fn) { this.listeners.push(fn); }
    changed() { for (const fn of this.listeners) fn(this.current(), this.foreground()); }

    start(roots) {
        const ctx = this.ctx, ui = ctx.ui;
        roots.forEach((make, i) => this.stacks[i].push(this.frame({ make, root: true })));
        const extra = () => this.paused && ctx.kitFirstRows ? ctx.kitFirstRows() : [];
        this.stacks[3].push(this.frame({ sheet: this.kit.listSheet(ctx.settings, 'Settings', { extra }),
            type: 'preferences', root: true }));
        const controls = { BTN_UP: () => this.move(-1), BTN_DOWN: () => this.move(1),
            BTN_SELECT: () => this.press(), BTN_BACK: () => this.back() };
        for (const key of Object.keys(controls)) {
            ctx.hideButton(key);
            ui.onClick(key, () => { if (this.foreground()) controls[key](); });
        }
        ui.onClick('BTN_SETTINGS', () => this.switchTab(this.settings ? this.previousTab : 3));
        ctx.display.inspectorTouch = (phase, x, y) => this.standardTouch(phase, x, y);
        ctx.onTab(i => this.switchTab(i));
        const foregroundChanged = (name, on) => {
            if (name !== 'MAIN') return;
            if (!on) this.interrupt();
            this.refresh();
            this.changed();
        };
        ui.onVisible(foregroundChanged);
        if (ui.onFocus) ui.onFocus(foregroundChanged);
        ctx.onLayout(() => this.refresh());
        ctx.settings.onChange(() => this.refresh());
        if (ctx.app && ctx.app.on) ctx.app.on('shutdown', () => {
            this.closed = true;
            this.interrupt();
            this.changed();
            for (const stack of this.stacks) for (const frame of stack) clearTimeout(frame.notice);
            if (this.loop) this.loop.stop();
            if (ctx.display.sheet === this) ctx.display.closeSheet();
        });
        this.loop = ctx.loop('MAIN', 6, () => this.present());
        this.changed();
    }

    switchTab(i) {
        if (!this.foreground() || !this.stacks[i]) return;
        const same = i === this.activeTab;
        this.interrupt();
        if (this.settings) {
            const sh = this.current().sheet;
            if (sh.open || sh.group || sh.child) sh.back();
        } else {
            this.previousTab = this.activeTab;
            while (this.stack.length > 1 && (same || this.current().transient)) this.drop();
        }
        this.activeTab = i;
        this.barFocus = null;
        if (this.ctx.display.sheet === this) this.ctx.display.sheetHead = false;
        // A retained child can show a projection made several levels up.
        // On return, discard only the branches whose input changed on
        // another tab. A saved-file comparison remains a historical result.
        for (let depth = 1; depth < this.stack.length; depth++) {
            const frame = this.stack[depth];
            const expired = frame.onResume && frame.onResume();
            if (!expired) continue;
            while (this.stack.length > depth) this.drop();
            this.current().awaitFrame = true;
            this.message(expired, true);
            break;
        }
        this.refresh();
        this.changed();
    }

    home(i) {
        if (i !== this.activeTab) this.switchTab(i);
        if (this.stack.length > 1) this.switchTab(i);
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
    push(make, opts) { return this.enter(Object.assign({ make }, opts)); }
    pushSheet(sheet, type) {
        sheet.controller = this.controller;
        return this.enter({ sheet, type, transient: true });
    }
    frame(spec) {
        const key = 'inspector_' + (++this.serial);
        delete this.kit.list.scroll[key];
        return Object.assign({ key, offset: 0, focus: 0, note: '' }, spec);
    }
    enter(spec) {
        this.interrupt();
        const frame = this.frame(spec);
        this.stack.push(frame);
        this.refresh();
        this.changed();
        return frame;
    }
    drop() {
        this.interrupt();
        const f = this.stack.pop();
        clearTimeout(f.notice);
        delete this.kit.list.scroll[f.key];
        if (f.leave) f.leave();
    }
    pop() {
        if (this.stack.length === 1) return;
        this.drop();
        this.refresh();
        this.changed();
    }
    back() {
        if (!this.foreground()) return;
        if (this.barFocus != null) { this.barFocus = null; this.redraw(); return; }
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
    message(text, briefly) {
        const f = this.current();
        f.note = text;
        this.refresh();
        clearTimeout(f.notice);
        if (briefly) f.notice = setTimeout(() => {
            if (f.note !== text) return;
            f.note = '';
            if (this.current() === f) this.refresh();
        }, 2400);
    }
    redraw() {
        this.dirty = true;
        if (!this.closed && this.loop && !this.ctx.display.sheet) this.loop.kick();
    }
    refresh() {
        this.revision++;
        const f = this.current();
        if (f && f.view) {
            const chosen = f.view.rows[f.focus];
            f.selectedId = chosen && chosen.id;
            f.selectedRow = chosen;
            const index = f.view.start + f.focus - f.view.controls;
            if (index >= f.view.start && index < f.view.end)
                f.position = { index, size: f.view.size };
            f.header = f.focus < 0 ? (f.focus === -1 && f.view.action ? 'action' : 'back') : null;
            f.view = null;
        }
        // A sheet release is matched by the kit by rectangle index. Cancel
        // an in-flight tap when its rows are replaced beneath a finger.
        const d = this.ctx.display;
        if (d.sheet === this && !d.dragging && /^sheet:/.test(d.ownDown || '')) d.ownDown = null;
        this.redraw();
    }

    focus(id) {
        const f = this.current(), i = this.view(f).rows.findIndex(r => r.id === id);
        if (i >= 0) { f.focus = i; this.redraw(); }
    }

    confirm(spec) {
        return this.pushSheet(this.kit.cardSheet(spec), 'confirm');
    }

    // Owner choices always scroll continuously, independently of the
    // browser page preference. The radio mark follows the saved selection.
    radio(title, options, current, change, info) {
        const selected = options.findIndex(o => o.value === current);
        return this.push(() => menu(title, info, options.map(o => ({
            id: o.value, label: o.label, value: o.original ? 'Original' : o.badge || null, swatch: o.swatch,
            help: o.help, kind: 'radio', on: o.value === current, select: () => change(o.value)
        }))), { transient: true, continuous: true, focus: Math.max(0, selected), type: 'radio' });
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
            this.push(make, { transient: true });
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
        const width = Math.ceil((hi - lo + 1) / 6), size = this.pageSize();
        this.push(() => ({ title: 'Go to page', info: '', count: Math.ceil((hi - lo + 1) / width), at: i => {
            const a = lo + i * width, b = Math.min(hi, a + width - 1);
            if (a !== b) return row('Pages ' + (a + 1) + ' – ' + (b + 1), '', () => this.jump(owner, a, b));
            return row('Page ' + (a + 1), '', () => {
                while (this.current() !== owner) this.pop();
                this.changePage(owner, a);
            });
        } }), { onResume: () => size !== this.pageSize() && 'Page size changed. Open the page list again.' });
    }
    view(f) {
        if (f.view) return f.view;
        try {
            const src = f.make(), size = f.continuous || this.activeTab === 0 ? Math.max(1, src.count) : this.pageSize();
            const pages = Math.max(1, Math.ceil(src.count / size));
            // Returning from Settings can move a row across a page
            // boundary. Keep the underlying index, excluding page controls.
            const moved = f.position && this.activeTab !== 0 && !f.continuous && f.position.size !== size;
            if (moved) f.offset = Math.min(f.position.index, Math.max(0, src.count - 1));
            if (f.selectedId != null && pages > 1 && src.findId) {
                const index = src.findId(f.selectedId);
                if (index >= 0) f.offset = index;
            }
            const page = Math.min(Math.floor(f.offset / size), pages - 1), start = page * size;
            const rows = [];
            if (pages > 1) rows.push(row('Go to page', (page + 1) + ' / ' + pages, () => this.jump(f, 0, pages - 1)));
            if (page > 0) rows.push(row('Previous page', '', () => this.changePage(f, page - 1)));
            const controls = rows.length, end = Math.min(src.count, start + size);
            if (moved) {
                f.focus = controls + f.offset - start;
                delete this.kit.list.scroll[f.key];
            }
            f.position = null;
            for (let i = start; i < end; i++) rows.push(src.at(i));
            if (page + 1 < pages) rows.push(row('Next page', '', () => this.changePage(f, page + 1)));
            if (f.selectedId != null) {
                const index = rows.findIndex(r => r.id === f.selectedId);
                if (index >= 0) {
                    const before = f.selectedRow, next = rows[index];
                    if (before && (before.kind !== next.kind || before.on !== next.on || before.live !== next.live ||
                        before.label !== next.label || (!before.modules && before.value !== next.value)))
                        f.awaitFrame = true;
                    f.focus = index;
                }
                else {
                    f.awaitFrame = true;
                    if (src.limitFocus != null) f.focus = Math.min(f.focus, src.limitFocus);
                }
                f.selectedId = null;
                f.selectedRow = null;
            } else if (f.selectedRow) {
                const before = f.selectedRow, next = rows[f.focus];
                if (!next || before.label !== next.label || before.value !== next.value ||
                    before.kind !== next.kind || !!before.select !== !!next.select) f.awaitFrame = true;
                f.selectedRow = null;
            }
            const action = src.action;
            if (f.header === 'back') f.focus = action ? -2 : -1;
            if (f.header === 'action' && !action) {
                f.focus = f.lastRow || 0;
                f.awaitFrame = true;
            }
            f.header = null;
            // A transient empty screen can precede the first usable read.
            // Retain list focus rather than silently selecting Done while
            // waiting. An intentional visit to the header still persists.
            f.focus = Math.max(action ? -2 : -1, Math.min(f.focus, Math.max(0, rows.length - 1)));
            f.view = { title: src.title, info: src.info || '', action, rows, hint: src.hint,
                start, end, size, controls };
        } catch (error) {
            f.view = { title: 'Coding Inspector', info: error.message || String(error), rows: [] };
        }
        return f.view;
    }

    act(run) {
        const f = this.current();
        if (f.error && f.note === f.error) f.note = '';
        f.error = '';
        try {
            const result = run();
            if (this.current() === f && (result === 'close' || (f.type === 'picker' && !f.sheet.open))) {
                if (this.settings) this.switchTab(this.previousTab);
                else this.pop();
            }
        } catch (error) {
            const note = error.message || String(error);
            if (f.sheet) this.push(() => menu('Selection unavailable', note, [row('Back to choices', '', () => this.back())]));
            else f.note = f.error = note;
        }
        this.refresh();
    }
    top() {
        const f = this.current();
        return f.sheet ? f.sheet.top() : f.focus === (this.view(f).action ? -2 : -1);
    }
    move(delta) {
        if (!this.foreground()) return;
        const f = this.current(), d = this.ctx.display;
        this.controller = true;
        if (this.barFocus != null) this.barFocus = Math.max(0, Math.min(TABS.length - 1, this.barFocus + delta));
        else if (!d.canSheet() && delta < 0 && this.top()) this.barFocus = this.activeTab;
        else if (d.sheet === this && d.gpu && d.gpu.native && d.gpu.info && !d.gpu.info.controller &&
            delta < 0 && this.top()) {
            // FrontCCU reserves north for the HMI without a controller
            // gate. One more detent above Done reaches the same tab bar.
            d.sheetHead = true;
            d._focus({ k: 'tab:' + this.activeTab, tab: this.activeTab });
        }
        else if (f.sheet) {
            const index = f.sheet.open ? f.sheet.sub : f.sheet.focus;
            if (index >= 0) f.lastRow = index;
            f.sheet.move(delta);
        }
        else {
            const v = this.view(f);
            if (f.focus >= 0 && v.rows[f.focus]) {
                f.lastRow = f.focus;
                f.lastRowId = v.rows[f.focus].id;
            }
            f.focus = Math.max(v.action ? -2 : -1, Math.min(v.rows.length - 1, f.focus + delta));
        }
        this.redraw();
    }
    returnToList() {
        const f = this.current();
        if (f.sheet) {
            f.sheet.move(1 + (f.lastRow || 0));
        } else {
            const rows = this.view(f).rows;
            const index = f.lastRowId == null ? -1 : rows.findIndex(r => r.id === f.lastRowId);
            f.focus = index >= 0 ? index : Math.max(0, Math.min(f.lastRow || 0, rows.length - 1));
        }
        this.redraw();
    }
    press() {
        if (!this.foreground()) return;
        const f = this.current();
        this.controller = true;
        if (this.barFocus != null) this.switchTab(this.barFocus);
        else if (f.touchScroll && f.focusHidden) {
            // After a drag the rotary target can be off screen. The first
            // press brings it back. Never activate a hidden control.
            const key = f.sheet ? f.sheet.key() : f.key;
            const scroll = this.kit.list.scroll[key];
            if (scroll) { scroll.drag = false; scroll.focus = null; }
            this.redraw();
        }
        else if (f.sheet) this.act(() => f.sheet.press());
        else {
            // Resolve identity before taking the index. A reply can arrive
            // between the last frame and a press of the controller.
            const v = this.view(f);
            if (f.awaitFrame) return;
            if (f.focus === -1 && v.action) this.act(v.action.select);
            else if (f.focus < 0) this.back();
            else this.select(f, f.focus);
        }
    }
    select(f, index) {
        if (f.job) return;
        const item = this.view(f).rows[index];
        f.focus = index;
        if (item && item.select) this.act(item.select);
    }
    scroll(dy) {
        const f = this.current();
        f.touchScroll = true;
        if (f.sheet) { if (f.sheet.scroll) f.sheet.scroll(dy); }
        else {
            const st = this.kit.list.scroll[f.key];
            if (st) { st.y += dy; st.drag = true; }
        }
        this.redraw();
    }
    release() {
        const f = this.current();
        if (f.sheet) { if (f.sheet.release) f.sheet.release(); }
        else if (this.kit.list.scroll[f.key]) this.kit.list.scroll[f.key].drag = false;
    }

    checkTouch(phase, x, y, key) {
        const d = this.ctx.display;
        const hit = key && key.startsWith('sheet:') ? (d.sheetTargets || [])[Number(key.slice(6))] : null;
        if (phase === 1) {
            this.touch = { x, y, index: hit && hit.i, revision: hit && hit.revision };
            if (hit && d.sheetHead) { d.sheetHead = false; d._focus(null); }
            if (hit) this.barFocus = null;
            return;
        }
        const start = this.touch;
        if (!start || Math.abs(start.x - x) > 14 || Math.abs(start.y - y) > 14 ||
            (start.revision != null && start.revision !== this.revision) ||
            (phase === 3 && start.index !== (hit && hit.i))) d.ownDown = null;
        if (phase === 3) this.touch = null;
    }

    // The native renderer's standard layout displays our canvas directly
    // instead of opening a sheet. Use its logical coordinates and current
    // targets, with the same motion threshold and stable row identity.
    standardTouch(phase, x, y) {
        if (!this.foreground()) { this.pointer = null; return; }
        const d = this.ctx.display;
        const inside = q => x >= q.x && x < q.x + q.w && y >= q.y && y < q.y + q.h;
        const tab = (d.tabs || []).find(inside);
        const target = !tab && (d.pageTargets || []).slice().reverse().find(inside);
        const key = tab ? 'tab:' + tab.i : target && target.key;
        if (phase === 1) {
            this.pointer = { key, x, y, lastY: y, revision: this.revision, frame: this.current() };
            this.barFocus = null;
            return;
        }
        const p = this.pointer;
        if (!p) return;
        if (Math.abs(p.x - x) > 14 || Math.abs(p.y - y) > 14) p.moved = true;
        if (phase === 2 && p.frame === this.current() && p.revision === this.revision) {
            if (Math.abs(p.y - y) > 14 && !(p.key || '').startsWith('tab:')) p.scroll = true;
            if (p.scroll) this.scroll(p.lastY - y);
            p.lastY = y;
        } else if (phase === 3) {
            this.pointer = null;
            if (p.scroll && p.frame === this.current()) this.release();
            if (!key || key !== p.key || p.moved) return;
            if (tab) this.switchTab(tab.i);
            else if (target && p.revision === this.revision) target.run();
        }
    }

    visibleTargets(f, targets) {
        for (const q of targets) q.revision = this.revision;
        if (f.touchScroll) {
            const focus = f.sheet ? (f.sheet.open ? f.sheet.sub : f.sheet.focus) : f.focus;
            f.focusHidden = focus >= 0 && targets.some(t => t.i != null) &&
                !targets.some(t => t.i === focus && t.h >= 65.5);
            if (!f.focusHidden) f.touchScroll = false;
        }
        return targets;
    }

    // The renderer routes touches and CCU events to this sheet. Reject an old
    // hit rectangle if an async import or a quick second tap changed the page.
    draw(r, theme) {
        const f = this.current(), ticket = this.revision;
        const guard = fn => () => {
            if (this.foreground() && this.current() === f && ticket === this.revision) fn();
        };
        const focus = this.controller && !this.ctx.display.sheetHead && this.barFocus == null;
        if (f.sheet) {
            f.sheet.controller = focus;
            return this.visibleTargets(f, f.sheet.draw(r, theme).map(q =>
                Object.assign({}, q, { act: guard(() => this.act(q.act)) })));
        }
        const v = this.view(f), top = this.kit.TOP;
        f.awaitFrame = false;
        r.clear(theme.bg);
        const bold = { font: 'bold' };
        r.text(fit(r, v.title, 32, W - (v.action || this.activeTab === 0 ? 615 : 270), bold), 44, top + 40, 32, theme.text, bold);
        const label = this.stack.length === 1 ? 'Done' : 'Back';
        const targets = [{ x: W - 200, y: top + 2, w: 170, h: 58, act: guard(() => this.back()) }];
        this.kit.pill(r, theme, W - 190, top + 8, 150, 46, label, focus && f.focus === (v.action ? -2 : -1));
        if (v.action) {
            this.kit.pill(r, theme, W - 544, top + 8, 330, 46, v.action.label, focus && f.focus === -1);
            targets.push({ x: W - 552, y: top + 2, w: 346, h: 58, act: guard(() => this.act(v.action.select)) });
        }
        let y = top + 76;
        const item = v.rows[f.focus];
        const hint = item && item.help || v.hint;
        const status = this.activeTab === 0 ? (f.note || hint || v.info || ' ') :
            [f.note, v.info, hint].filter(Boolean).join('\n');
        for (const line of status.split('\n').filter(Boolean).slice(0, 5)) {
            r.text(fit(r, line, 22, W - 90), 44, y, 22, theme.dim);
            y += this.activeTab === 0 ? 24 : 27;
        }
        for (const item of v.rows) if (item.modules) {
            const room = W - 194 - r.textWidth(item.label, 28);
            item.value = moduleLabel(r, item.modules, Math.min(560, Math.max(180, room)));
        }
        const list = this.kit.list;
        // On first open show the checked row immediately. A restored sheet
        // retains its fractional touch scroll until the controller moves.
        if (!list.scroll[f.key] && f.focus > 0) {
            const start = Math.max(0, f.focus * 74 - 148);
            const pos = Math.min(start, Math.max(0, v.rows.length * 74 - 8 + y - 512 - (r.extra || 0)));
            list.scroll[f.key] = { show: pos, y: pos, focus: -1, drag: false };
        }
        const hits = list(r, theme, f.key, v.rows, f.focus, y, focus);
        for (const q of hits) {
            const { swatch: s, bands, label, value } = v.rows[q.i];
            if (s && q.h > 12) {
                const h = q.h - 10, radius = Math.min(6, h / 2);
                r.roundRect(q.x + 5, q.y + 5, 12, h, radius, s);
                // Dark paint samples need an edge on the dark list.
                r.strokeRoundRect(q.x + 5, q.y + 5, 12, h, radius, 1, theme.tick || theme.dim);
            }
            if (bands && q.h > 54) {
                // The shared list draws both text columns first. Allow for
                // its insets, value cap and chevron, even at long RGB names.
                const left = q.x + 56 + r.textWidth(label, 28);
                const right = q.x + q.w - 90 - r.textWidth(value || '', 26);
                const w = Math.max(0, Math.min(250, right - left));
                const x = Math.max(left, Math.min(q.x + (q.w - w) / 2, right - w));
                const h = bands.length === 2 ? 15 : 10;
                let top = q.y + (q.h - bands.length * (h + 5) + 5) / 2;
                for (const color of bands) {
                    if (color && w >= h) r.roundRect(x, top, w, h, h / 2, color);
                    top += h + 5;
                }
            }
            targets.push(Object.assign(q, { act: guard(() => this.select(f, q.i)) }));
        }
        return this.visibleTargets(f, targets);
    }

    async present() {
        if (!this.foreground()) return;
        const ctx = this.ctx, display = ctx.display, owned = display.canSheet();
        if (display.sheet === this && !owned) display.closeSheet();
        if (display.sheet) return;
        const f = this.current();
        const scroll = this.kit.list.scroll[f.sheet && f.sheet.key ? f.sheet.key() : f.key];
        if (this.dirty || owned !== this.lastOwned || (scroll && Math.abs(scroll.y - scroll.show) > 0.5)) {
            this.dirty = false;
            this.lastOwned = owned;
            const r = ctx.canvas(W, H), theme = ctx.theme();
            const targets = this.draw(r, theme);
            const tabs = owned ? TABS.slice(0, -1) : TABS, sel = this.barFocus != null ? this.barFocus : this.activeTab;
            this.chrome(r, theme, tabs, sel, []);
            if (!r.chrome) r.tabInfo = { tabs, sel, badges: [] };
            targets.forEach((q, i) => r.target(q.x, q.y, q.w, q.h, q.act,
                q.revision + (q.i == null ? '_button_' + i : '_row_' + q.i)));
            await ctx.ui.image('MAIN_GFX', r);
        }
        if (this.foreground() && !display.sheet && display.canSheet()) ctx.sheet(this);
    }
}

module.exports = { Menus, menu, row, moduleLabel };
