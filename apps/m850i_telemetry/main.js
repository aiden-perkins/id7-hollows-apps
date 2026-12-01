'use strict';

const mgu = require('./kit/mgu');
const Feed = require('./feed');
const { channels } = require('./channels');
const { draw, clearGrid, displayValue, cadenceIds, STALE_MS } = require('./view');
const milliseconds = require('./clock');

function observe(history, ms) {
    if (history.length === 21) history.shift();
    history.push(ms);
}

function medians(pair) {
    return pair.map((history) => {
        if (!history.length) return '--';
        const sorted = history.slice().sort((a, b) => a - b), mid = Math.floor(sorted.length / 2);
        return Math.round((sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2);
    }).join('/');
}

mgu.run({
    start(ctx) {
        const ui = ctx.ui, cells = new Map(channels.map((c) => [c.id, { channel: c, banks: [null, null] }]));
        const cadence = new Map(cadenceIds.map((id) => [id, [[], []]])), replies = [[], []], epochs = [0, 0];
        let rates = ctx.settings.get('gridReading') === 'intervals', status = 'Waiting for the DMEs';
        let summary = '', metricsChanged = true, nextSummary = 0;
        let loop = null, dirty = true, nextExpiry = Infinity, nextSoftwarePaint = 0, paintTimer = null;
        let connection = null, idleTimer = null, closed = false, generation = 0, active = null;
        let stopping = Promise.resolve();

        const focused = (name) => ui.isVisible(name) && (!ui.hasFocus || ui.hasFocus(name));
        const foreground = () => !closed && (focused('MAIN') || focused('SETTINGS'));
        const shown = () => !closed && focused('MAIN') && !ui.isVisible('SETTINGS') && !ctx.display.sheet;
        function kick() {
            if (!loop || !shown()) return;
            if (ctx.display.active('MAIN')) {
                if (ctx.display.gpu && ctx.display.gpu.waiting) return;
            } else {
                const wait = nextSoftwarePaint - milliseconds();
                if (wait > 0) {
                    if (!paintTimer) paintTimer = setTimeout(() => { paintTimer = null; kick(); }, Math.ceil(wait));
                    return;
                }
            }
            if (paintTimer) { clearTimeout(paintTimer); paintTimer = null; }
            loop.kick();
        }
        function redraw() {
            if (!dirty) { dirty = true; kick(); }
        }
        function resetTiming(bank) {
            // The old timestamp still controls its five-second tint. The next
            // sample starts a new interval history after an actual connection gap.
            for (let i = 0; i < 2; i++) {
                if (bank !== undefined && bank !== i) continue;
                epochs[i]++;
                replies[i].length = 0;
                for (const pair of cadence.values()) pair[i].length = 0;
            }
            metricsChanged = true;
        }
        function accept(updates, bank, roundTrip) {
            const now = milliseconds();
            if (Number.isFinite(roundTrip) && roundTrip >= 0) {
                observe(replies[bank], roundTrip);
                metricsChanged = true;
            }
            let changed = false;
            for (const u of updates) {
                const entry = cells.get(u.id);
                if (!entry || (u.bank !== 0 && u.bank !== 1) || !Number.isFinite(u.value) ||
                    !Number.isFinite(u.time) || u.time <= 0 || u.time > now) continue;
                let cell = entry.banks[u.bank];
                if (!cell) {
                    cell = entry.banks[u.bank] = { value: NaN, text: '--', time: -Infinity, epoch: -1,
                        interval: null, intervalText: '--', intervalTime: -Infinity };
                    changed = true;
                }
                if (u.time < cell.time) continue;
                const oldText = rates ? cell.intervalText : cell.text;
                const oldStamp = rates ? cell.intervalTime : cell.time;
                const oldCorrection = entry.channel.section === 'correction' && cell.value < 0;
                if (u.time > cell.time && cell.epoch === epochs[u.bank]) {
                    const period = u.time - cell.time, interval = Math.round(period);
                    if (interval !== cell.interval) { cell.interval = interval; cell.intervalText = String(interval); }
                    cell.intervalTime = u.time;
                    const pair = cadence.get(u.id);
                    if (pair) { observe(pair[u.bank], period); metricsChanged = true; }
                }
                if (u.value !== cell.value) {
                    cell.value = u.value;
                    cell.text = displayValue(u.value, entry.channel.digits);
                }
                cell.time = u.time;
                cell.epoch = epochs[u.bank];
                if (oldText !== (rates ? cell.intervalText : cell.text) || now - oldStamp >= STALE_MS ||
                    (!rates && entry.channel.section === 'correction' && oldCorrection !== (cell.value < 0))) changed = true;
            }
            if (changed) redraw();
        }

        function setStatus(message) {
            if (message && message !== status) { status = message; redraw(); }
        }
        function collect() {
            let next = null;
            if (foreground()) {
                next = ctx.settings.get('transport');
                if (next === 'enet-local') next += ':' + ctx.settings.get('enetIp3') + '.' + ctx.settings.get('enetIp4');
            } else if (!closed && connection) {
                // The HMI can announce the old state hidden before the new
                // state is visible, including when moving into our own Settings.
                if (!idleTimer) idleTimer = setTimeout(() => {
                    idleTimer = null;
                    if (!foreground()) switchConnection(null);
                }, 250);
                return;
            }
            if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
            switchConnection(next);
        }
        function switchConnection(next) {
            if (next === connection) return;
            connection = next;
            const ticket = ++generation;
            resetTiming();
            if (active) {
                const previous = active;
                active = null;
                stopping = previous.stop().catch((e) => ctx.log.warn(e));
            }
            if (!next) return;
            setStatus('Connecting to the DMEs');
            const current = () => ticket === generation && !closed;
            stopping.then(() => {
                if (!current()) return;
                active = Feed.create(channels, {
                    onValues(updates, bank, rtt) { if (current()) accept(updates, bank, rtt); },
                    onInvalidated(bank) { if (current()) resetTiming(bank); },
                    onStatus(message) { if (current()) setStatus(message); },
                }, ctx);
                return active.start();
            }).catch((e) => {
                if (current()) setStatus('Telemetry unavailable. ' + (e.message || String(e)));
                ctx.log.warn(e);
            });
        }

        ui.onVisible(collect);
        if (ui.onFocus) ui.onFocus(collect);
        ctx.settings.onChange(() => {
            rates = ctx.settings.get('gridReading') === 'intervals';
            collect();
            redraw();
        });
        if (ctx.onLayout) ctx.onLayout(redraw);
        function close() {
            if (closed) return;
            closed = true;
            collect();
            if (paintTimer) clearTimeout(paintTimer);
            if (loop) loop.stop();
            clearGrid(ctx.display);
        }
        if (ctx.app && ctx.app.on) ctx.app.on('shutdown', close);
        process.once('exit', close);

        // Fresh samples wake the loop immediately. This lower software idle
        // rate also avoids the kit's forced GC every three ticks on a steady grid.
        loop = ctx.loop('MAIN', 8, async () => {
            collect();
            if (!shown()) return;
            const now = milliseconds();
            if (metricsChanged && now >= nextSummary) {
                const parts = cadenceIds.map((id) => medians(cadence.get(id)));
                const next = 'Median ms   Reply ' + medians(replies) + '     Boost ' + parts[0] +
                    '     RAM boost ' + parts[1] + '     Timing corr. C1 ' + parts[2];
                if (summary !== next) { summary = next; dirty = true; }
                metricsChanged = false;
                nextSummary = now + 500;
            }
            if (!dirty && now < nextExpiry) return;
            const gpu = ctx.display.active('MAIN');
            if (!gpu && now < nextSoftwarePaint) { kick(); return; }
            dirty = false;
            try {
                const frame = draw(ctx, { cells, rates, now, status, cadence: summary });
                nextExpiry = frame.nextExpiry;
                const push = ui.image('MAIN_GFX', frame.canvas);
                if (!gpu) {
                    // The software HMI encodes its PNG on this same JS thread.
                    // Leave time for diagnostic callbacks after expensive frames.
                    const painted = milliseconds();
                    nextSoftwarePaint = Math.max(now + 33, painted + Math.min(100, (painted - now) / 2));
                }
                await push;
            } finally {
                if (dirty && !closed) setImmediate(kick);
            }
        });
        collect();
    },
});
