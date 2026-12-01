'use strict';

const mgu = require('./kit/mgu');
const Feed = require('./feed');
const { channels } = require('./channels');
const { draw, clearTable, pages, cadenceIds, STALE_MS } = require('./view');
const milliseconds = require('./clock');

mgu.run({
    start(ctx) {
        const ui = ctx.ui;
        const cells = new Map(channels.map((c) => [c.id, [null, null]]));
        const trackCadence = new Set(cadenceIds);
        let page = 0, rates = false, status = 'Waiting for the DMEs';
        let loop = null, dirty = true, nextExpiry = Infinity, drawnAt = 0;
        let connection = null, closed = false, generation = 0, active = null;
        let stopping = Promise.resolve();

        const shown = () => !closed && ui.isVisible('MAIN') && !ui.isVisible('SETTINGS') && !ctx.display.sheet &&
            (!ui.hasFocus || ui.hasFocus('MAIN'));
        function kick() {
            if (!loop || !shown()) return;
            // A renderer acknowledgement will wake the loop as soon as it can accept a frame.
            if (ctx.display.gpu && ctx.display.active('MAIN') && ctx.display.gpu.waiting) return;
            loop.kick();
        }
        function redraw() {
            if (!dirty) { dirty = true; kick(); }
        }
        function clearBank(bank) {
            if (bank !== undefined && bank !== null && bank !== 0 && bank !== 1) return;
            for (const pair of cells.values()) {
                if (bank !== 1) pair[0] = null;
                if (bank !== 0) pair[1] = null;
            }
            redraw();
        }
        function accept(updates) {
            if (!Array.isArray(updates)) return;
            const now = milliseconds();
            let changed = false;
            for (const u of updates) {
                if (!u || (u.bank !== 0 && u.bank !== 1) || !Number.isFinite(u.value) ||
                    !Number.isFinite(u.time) || u.time <= 0 || u.time > now) continue;
                const pair = cells.get(u.id);
                if (!pair) continue;
                const old = pair[u.bank];
                if (old && u.time < old.time) continue;
                if (old && u.time === old.time && u.value === old.value) continue;
                let interval = null;
                if (old) interval = u.time > old.time ? Math.round(u.time - old.time) : old.interval;
                const cell = { value: u.value, time: u.time, interval };
                if (trackCadence.has(u.id)) {
                    cell.periods = old ? old.periods : [];
                    if (old && u.time > old.time) {
                        if (cell.periods.length === 21) cell.periods.shift();
                        cell.periods.push(interval);
                    }
                }
                pair[u.bank] = cell;
                changed = true;
            }
            if (changed) redraw();
        }
        function setStatus(message) {
            if (typeof message === 'string' && message && message !== status) {
                status = message;
                redraw();
            }
        }
        function collect() {
            let next = null;
            if (shown()) {
                next = ctx.settings.get('transport');
                if (next === 'enet-local') next += ':' + ctx.settings.get('enetIp3') + '.' + ctx.settings.get('enetIp4');
            }
            if (next === connection) return;
            connection = next;
            const ticket = ++generation;
            clearBank();
            if (active) {
                const feed = active;
                active = null;
                try { stopping = Promise.resolve(feed.stop()).catch((e) => ctx.log.warn(e)); }
                catch (e) { ctx.log.warn(e); }
            }
            if (!next) return;
            setStatus('Connecting to the DMEs');
            const current = () => ticket === generation && !closed;
            stopping.then(() => {
                if (!current()) return;
                active = Feed.create(channels, {
                    onValues(updates) { if (current()) accept(updates); },
                    onInvalidated(bank) { if (current()) clearBank(bank); },
                    onStatus(message) { if (current()) setStatus(message); },
                }, ctx);
                return active.start();
            }).catch((e) => {
                if (current()) setStatus('Telemetry unavailable. ' + (e && e.message || String(e)));
                ctx.log.warn(e);
            });
        }

        function openPage(index) {
            if (!shown() || !Number.isInteger(index) || !pages[index] || index === page) return;
            page = index;
            redraw();
        }
        if (ctx.onTab) ctx.onTab(openPage);
        ui.onClick('BTN_PREV', () => openPage((page + pages.length - 1) % pages.length));
        ui.onClick('BTN_PAGE', () => openPage((page + 1) % pages.length));
        ui.onClick('BTN_RATE', () => {
            if (!shown()) return;
            rates = !rates;
            redraw();
            return ui.text('BTN_RATE', rates ? 'Show values' : 'Show sample intervals');
        });
        ui.onVisible(collect);
        if (ui.onFocus) ui.onFocus(collect);
        ctx.settings.onChange(collect);
        if (ctx.onLayout) ctx.onLayout(redraw);
        function close() {
            if (closed) return;
            closed = true;
            collect();
            if (loop) loop.stop();
            clearTable(ctx.display);
        }
        if (ctx.app && ctx.app.on) ctx.app.on('shutdown', close);
        process.once('exit', close);

        // Data wakes both render paths. Idle ticks only expire individual samples.
        loop = ctx.loop('MAIN', 25, async () => {
            // The renderer draws Settings as a sheet on MAIN; the native HMI opens a separate state.
            collect();
            if (!shown()) return;
            const now = milliseconds();
            if (!dirty && now >= drawnAt && now < nextExpiry) return;
            let count = 0;
            nextExpiry = Infinity;
            for (const pair of cells.values()) {
                for (const cell of pair) {
                    if (!cell || cell.time > now || cell.time + STALE_MS <= now) continue;
                    count++;
                    nextExpiry = Math.min(nextExpiry, cell.time + STALE_MS);
                }
            }
            drawnAt = now;
            dirty = false;
            try {
                await ui.image('MAIN_GFX', draw(ctx, { page, cells, rates, now, count, status }));
            } finally {
                // kick() inside ui.image() is ignored until the current frame finishes.
                if (dirty && !closed) setImmediate(kick);
            }
        });
        collect();
    },
});
