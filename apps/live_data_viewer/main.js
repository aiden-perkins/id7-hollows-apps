'use strict';
const mgu = require('./kit/mgu');
const D = require('./definitions');
const { Storage, normalizeSettings } = require('./storage');
const { Model } = require('./model');
const { Services, FAST_POLL_MS, expand } = require('./services');
const { SampleVisit } = require('./sample_visit');
const { ChannelLog } = require('./channel_log');
const V = require('./view');
const Demo = require('./demo');
const { StatusTiming } = require('./bm3_feed');
const Status = require('./status');
const Fuel = require('./fuel');
const { sliders } = require('./fuel_math');
const { SensorClient } = require('./sensor-client');

const NANO_AP_ADDRESS = '192.168.4.1';
const statusIds = ['driveMode'].concat(Status.ids);
const drivingIds = D.definitions.filter((d) => d.page === 'driving' || d.pages && d.pages.includes('driving'))
    .map((d) => d.id);
const ratesByPage = {
    driving: Array.from(expand(drivingIds)).concat('ethanolPct'),
    status: Array.from(expand(statusIds)).concat(...Status.cylinderRows.map((row) => row.map((n) => 'timingCorrection' + n))),
    fuel: Array.from(expand(Fuel.ids)).concat('ethanolPct'),
};

function normalizeAppearance(settings) {
    // The Store kit otherwise applies its old theme migration after a fresh install's first save.
    settings.values._themeV = 2;
    if (settings.get('theme') === 'graphite') settings.values.theme = 'ice';
    for (const key of ['theme', 'viewerLayout']) {
        const item = settings.item(key);
        if (!item.options.some(([id]) => id === settings.get(key))) settings.values[key] = item.default;
    }
}

mgu.run({
    async start(ctx) {
        const ui = ctx.ui, storage = new Storage(ctx.dataDir);
        let closed = false, loop = null, dirty = true, lastDraw = 0;
        let softwarePending = false, resumeSoftware = null;
        const displayed = new Map();
        normalizeSettings(ctx.settings.values);
        const state = { page: ctx.settings.get('section'), exhaustMode: null, notice: '', noticeUntil: 0 };
        // Gallon overrides belong to this fill, never to the saved pump preferences.
        const blend = { startGal: null, addGal: null };
        for (const { key, min, max, initial } of sliders) {
            const value = ctx.settings.get(key);
            blend[key] = Number.isInteger(value) && value >= min && value <= max ? value : initial;
        }
        const gpuActive = () => ctx.display && ctx.display.gpu && ctx.display.active('MAIN');
        const kick = () => {
            if (closed || !loop) return;
            if (gpuActive() ? ctx.display.gpu.waiting : softwarePending) return;
            loop.kick();
        };
        const waitForSoftware = () => new Promise((resolve) => { resumeSoftware = resolve; });
        const resumeDraw = () => {
            if (resumeSoftware) {
                resumeSoftware(); resumeSoftware = null;
                // The kit clears its running flag after the returned promise settles.
                if (dirty) setImmediate(() => { if (dirty) kick(); });
            } else if (dirty) kick();
        };
        const redraw = () => {
            if (closed || dirty) return;
            dirty = true;
            // A replacement frame is already owed. Further deliveries still publish,
            // but need no comparisons with the superseded frame.
            displayed.clear();
            kick();
        };
        let visit = null, channelLog = null;
        const sample = (id, at) => { if (visit) visit.sample(id, at); };
        const model = new Model(storage, redraw, (error) => { tell(error.message); ctx.log.warn(error); }, displayed, sample);
        Object.assign(ctx.settings.values, model.settings);
        normalizeAppearance(ctx.settings);
        if (storage.error) ctx.log.warn(storage.error);
        // The emulator stub receives this flag even when it launches with the app open.
        const emulator = process.env.MGU_EMU_CLOSED !== undefined;
        const canDemo = emulator || ctx.preview;
        const ethanol = new SensorClient();
        let displayedEthanol = null;
        ethanol.on('update', (value) => {
            if (!demo && value.ethanol_pct !== displayedEthanol) redraw();
        });
        ethanol.on('sample', (at, payload) => {
            sample('ethanolPct', at);
            if (channelLog) {
                const source = 'Nano /api/ethanol';
                channelLog.sample(at, 'ethanolPct', source, 'sensor', payload.ethanol_pct, payload.ethanol_pct, '%');
                channelLog.sample(at, 'frequency_hz', source, 'sensor', payload.frequency_hz, payload.frequency_hz, 'Hz');
            }
        });
        const demoDriveMode = () => ctx.settings.get('demoDriveMode') || 'SPORT EXPERT';
        let demo = canDemo && ctx.settings.get('demo') === 'on' ? new Demo(model.settings, demoDriveMode()) : null;
        const services = new Services(ctx, model);
        services.diagnostic.onRequest = (op, error, at) => { if (visit) visit.request(op, error, at); };
        const timing = new StatusTiming(ctx, services.diagnostic, () => {
            if (state.page === 'status') redraw();
        }, (id, at, value, bank, pid) => {
            sample(id, at);
            if (channelLog) {
                const source = 'DME 0x' + bank.target.toString(16) + '/' + bank.rom + '/RAM 0x' + pid;
                channelLog.sample(at, id, source, 'diagnostic', null, value, 'deg');
            }
        }, (engine) => {
            if (model.engineFamily === engine) return;
            model.engineFamily = engine;
            collect();
        });
        let collection = null, collectionEngine = null, collectingSpeed = false, timingEnabled = false;
        let collectionGeneration = 0, timingGeneration = 0, timingTransition = Promise.resolve();
        const shown = () => ui.isVisible('MAIN') && !ui.isVisible('SETTINGS') &&
            !(ctx.display && ctx.display.sheet) && (!ui.hasFocus || ui.hasFocus('MAIN'));
        const tell = (message) => {
            state.notice = message; state.noticeUntil = Date.now() + 5000;
            redraw();
        };
        function stopLogging() {
            model.onReading = null;
            const log = channelLog;
            channelLog = null;
            if (log) log.close();
        }
        function loggingFailed(error) {
            const message = 'Channel recording stopped: ' + error.message;
            try { stopLogging(); } catch (e) { ctx.log.warn(e); }
            if (!closed && ctx.settings.get('recordChannels') === true) ctx.settings.set('recordChannels', false);
            tell(message); ctx.log.warn(message);
        }
        function updateLogging() {
            try {
                if (ctx.settings.get('recordChannels') !== true || demo) stopLogging();
                else if (!channelLog) {
                    channelLog = new ChannelLog(ctx.dataDir, loggingFailed, canDemo ? null : ctx.spec.id, (message, fallback) => {
                        if (fallback) {
                            ctx.log.warn(message);
                            tell('HDD unavailable. Recording to flash (96 MiB).');
                        } else ctx.log.info(message);
                    });
                    model.onReading = (d, r, at) => channelLog.reading(d, r, at, model);
                }
            } catch (e) { loggingFailed(e); }
        }
        function finishVisit(defer = false) {
            if (!visit) return;
            const completed = visit, end = Date.now();
            visit = null;
            if (defer) setImmediate(() => completed.log(ctx.log, end));
            else completed.log(ctx.log, end);
        }
        function collect(visible = shown()) {
            if (closed) return;
            const next = demo ? 'demo' : visible ? state.page : 'background';
            const engine = model.engineFamily;
            if (next === collection && collectingSpeed === !!channelLog) {
                if (engine !== collectionEngine) {
                    collectionEngine = engine;
                    services.refreshDiagnostics(next);
                }
                return;
            }
            if (next !== collection) {
                collectionGeneration++;
                finishVisit(true);
                if (ratesByPage[next]) visit = new SampleVisit(next, ratesByPage[next], Date.now());
            }
            collection = next; collectionEngine = engine;
            collectingSpeed = !!channelLog;
            const readEthanol = (next === 'driving' || next === 'fuel') && !canDemo;
            if (ethanol.running !== readEthanol) ethanol.configure(NANO_AP_ADDRESS, readEthanol);
            const foreground = next === 'driving' ? drivingIds : next === 'fuel' ? Fuel.ids : [];
            services.activate(foreground, false, next, demo ? [] : statusIds, collectingSpeed);

            // Keep the same timing session across tabs so its cylinder peaks include the drive.
            const live = !demo && !ctx.preview && ctx.signals.hasNative();
            if (live === timingEnabled) return;
            timingEnabled = live;
            const revision = ++timingGeneration;
            timingTransition = timing.stop().then(() => {
                if (!closed && revision === timingGeneration && live) timing.start();
            }).catch((e) => { if (!closed) { tell(e.message); ctx.log.warn(e); } });
        }
        async function setExhaust(mode) {
            if (closed || state.page !== 'driving' || !shown()) return;
            try {
                if (demo) throw new Error('Exhaust disabled in demo');
                const revision = collectionGeneration;
                await timingTransition;
                if (closed || revision !== collectionGeneration || state.page !== 'driving' || !shown()) return;
                await services.setExhaust(mode);
                if (!closed && !demo) state.exhaustMode = mode;
            } catch (e) {
                tell(e.message || 'Exhaust request failed'); ctx.log.warn(e);
            }
            if (!closed) redraw();
        }
        function configure(key, value) {
            model.configure(key, value);
            Object.assign(ctx.settings.values, model.settings);
            if (demo) demo.settings = model.settings;
        }
        function setBlend({ key, min, max }, input, released) {
            if (closed || state.page !== 'fuel' || !shown()) return;
            const value = Math.max(min, Math.min(max, input));
            if (blend[key] !== value) { blend[key] = value; redraw(); }
            if (released && ctx.settings.get(key) !== value) {
                try { configure(key, value); }
                catch (e) { tell(e.message); ctx.log.warn(e); }
            }
        }
        function setVolume(key, input) {
            if (closed || state.page !== 'fuel' || !shown()) return;
            const value = input === null ? null : Math.max(0, input);
            if (blend[key] !== value) { blend[key] = value; redraw(); }
        }
        ctx.settings.onChange((key) => {
            if (closed) return;
            try {
                if (key === 'theme' || key === 'viewerLayout') normalizeAppearance(ctx.settings);
                else if (key === 'recordChannels') { updateLogging(); collect(); }
                else if (key === 'trendSeconds') configure(key, ctx.settings.get(key));
                else if (canDemo && key === 'demoDriveMode' && demo) demo.driveMode = demoDriveMode();
                else if (canDemo && key === 'demo') {
                    const enabled = ctx.settings.get('demo') === 'on';
                    if (enabled === !!demo) return;
                    demo = enabled ? new Demo(model.settings, demoDriveMode()) : null;
                    blend.startGal = blend.addGal = null;
                    state.exhaustMode = null;
                    updateLogging();
                    collect();
                }
            } catch (e) {
                tell(e.message || 'Settings save failed'); ctx.log.warn(e);
            }
            redraw();
        });
        if (ctx.onTab) ctx.onTab((index) => {
            if (closed) return;
            if (index === V.pages.length) {
                const button = ui.comp('BTN_SETTINGS');
                if (button) button.emit('action', {});
                return;
            }
            if (!V.pages[index]) return;
            state.page = V.pages[index];
            collect(); redraw();
        });
        ui.onVisible(() => {
            if (closed) return;
            collect(); redraw();
        });
        if (ui.onFocus) ui.onFocus(() => { if (!closed) { collect(); redraw(); } });
        if (ctx.onLayout) ctx.onLayout(() => {
            // A newly available GPU can present a dirty frame during an HMI upload.
            if (closed) return;
            dirty = true;
            displayed.clear();
            if (gpuActive()) resumeDraw();
            else kick();
        });
        const demoTimer = emulator ? setInterval(() => {
            if (demo && !shown()) demo.advance(Date.now());
        }, 500) : null;
        if (demoTimer) demoTimer.unref();
        const close = async () => {
            if (closed) return;
            closed = true;
            try { stopLogging(); } catch (e) { ctx.log.warn(e); }
            finishVisit();
            ethanol.stop();
            if (loop) loop.stop();
            if (resumeSoftware) { resumeSoftware(); resumeSoftware = null; }
            clearInterval(demoTimer);
            Status.clearTrends(ctx.display);
            services.activate([], true, 'status');
            try { await timing.stop(); }
            catch (e) { ctx.log.warn(e); }
            finally { services.close(); }
        };
        if (ctx.app && ctx.app.on) ctx.app.on('shutdown', close);
        process.once('exit', close);
        loop = ctx.loop('MAIN', canDemo ? 60 : 1000 / FAST_POLL_MS, () => {
            if (closed) return;
            const visible = shown(), sheet = ctx.display && ctx.display.sheet;
            collect(visible);
            if (!visible && !(sheet && ui.isVisible('MAIN') && !ui.isVisible('SETTINGS'))) return;
            if (!visible && !dirty) return;
            const gpu = gpuActive();
            if (!gpu && softwarePending) return waitForSoftware();
            const now = Date.now();
            const frameVisit = visit;
            // A changed frame also advances the G trail and Pit wall's time axis.
            const due = state.page === 'status' ? Status.trendsDue(now) :
                demo || now - lastDraw >= (state.page === 'driving' ? FAST_POLL_MS : 1000);
            if (!dirty && !due) return;
            if (demo && visible) demo.advance(now);
            dirty = false; lastDraw = now;
            displayed.clear();
            displayedEthanol = demo ? demo.ethanolPct : ethanol.running ? ethanol.snapshot().ethanol_pct : null;
            const frame = V.draw(ctx, Object.assign({}, state, { model: demo || model, demo: !!demo,
                displayed, timing, setExhaust, blend, setBlend, setVolume, ethanolPct: displayedEthanol,
                notice: state.noticeUntil > now ? state.notice : '' }));
            const presented = Promise.resolve(ui.image('MAIN_GFX', frame)).then(() => {
                if (frameVisit && frameVisit === visit) frameVisit.draws++;
            }, (error) => ctx.log.error('Viewer image', error));
            // The GPU has already consumed the recorder. Its tick can draw again even
            // while the separate HMI background image is uploading on first show.
            // Software needs the HMI acknowledgement before rasterizing another frame.
            if (!gpu) {
                softwarePending = true;
                presented.then(() => { softwarePending = false; resumeDraw(); });
                return waitForSoftware();
            }
            // If the frame was invalidated during drawing, a deduplicated GPU
            // submission has no renderer acknowledgement to wake the loop.
            if (dirty) setImmediate(() => { if (dirty) kick(); });
        });
        updateLogging(); collect(); kick();
    },
});
