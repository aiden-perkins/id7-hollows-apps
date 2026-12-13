'use strict';
const mgu = require('./kit/mgu');
const { Diag } = require('./kit/diag');
const { Storage, bulkDeletable } = require('./storage');
const { Sources, mono } = require('./sources');
const { Recorder } = require('./recorder');
const V = require('./view');
const Dashboard = require('./dashboard');
const Menus = require('./menus');
const Demo = require('./demo');

const PAGES = ['trip', 'elevation', 'fuel', 'gears', 'history', 'records'];
const TABS = ['Trip', 'Elevation', 'Fuel', 'Gears', 'History', 'Records'];
const DATA_PAGES = PAGES.slice(0, 4);
const RECORDS_ROWS = 4, BAND_ROWS = 8, GEAR_ROWS = 9;
const MENU_INPUT = {
    BTN_MENU_PREV: (sheet) => sheet.move(-1),
    BTN_MENU_NEXT: (sheet) => sheet.move(1),
    BTN_MENU_SELECT: (sheet) => sheet.press(),
    BTN_MENU_BACK: (sheet) => sheet.back(),
};
const action = (id, label, run, options) => Object.assign({ id, label, run }, options);
const pageCount = (items, size) => Math.max(1, Math.ceil(items.length / size));

function background(ctx) {
    const storage = new Storage(ctx.dataDir, ctx.spec && ctx.spec.version);
    const model = { storage, projection: null, onChange: null, closed: false };
    let graphGap = false;
    function changed(event) {
        if (model.closed) return;
        if (event && event.type === 'start') {
            graphGap = false;
            model.projection = new V.Projection(event.trip.policy);
        } else if (event && event.type === 'discard') {
            model.projection = null;
        } else if (event && event.type === 'sample' && model.projection) {
            try {
                // A missed disk write can mark this row for replay while the live graph saw every sample.
                model.projection.add(event.row, graphGap, event.fuelPoints);
                graphGap = false;
            } catch (error) {
                if (!graphGap) ctx.log.warn(error);
                graphGap = true;
            }
        } else if (event && event.type === 'finish') {
            if (model.projection) model.projection.addFuel(event.fuelPoints);
            event.projection = model.projection;
            model.projection = null;
        }
        if (model.onChange) model.onChange(event);
    }
    const sources = new Sources(ctx, changed, Diag);
    const recorder = new Recorder(storage, sources, changed, ctx.log);
    Object.assign(model, { sources, recorder });
    if (!ctx.preview && process.env.MGU_EMU_CLOSED === undefined && ctx.spec && ctx.spec.id === 'trip_data')
        storage.connect(ctx.log, () => changed({ type: 'storage' }));
    recorder.setVehicleEnabled(!ctx.preview && ctx.settings.get('demo') !== 'on');

    function close() {
        if (model.closed) return;
        model.closed = true;
        try { recorder.close(); } catch (error) { ctx.log.warn(error); }
        if (model.onChange) model.onChange({ type: 'closed' });
    }
    if (ctx.app && ctx.app.on) ctx.app.on('shutdown', close);
    process.once('exit', close);
    if (!ctx.preview) {
        const terminate = () => { close(); process.exit(0); };
        process.once('SIGTERM', terminate);
        process.once('SIGINT', terminate);
    }
    return model;
}

mgu.run({
    background,
    start(ctx) {
        const { ui, log } = ctx;
        const model = ctx.background || background(ctx);
        const { storage, sources, recorder } = model;
        const initial = ctx.settings.get('section');
        const state = {
            page: PAGES.includes(initial) ? initial : 'trip', saved: null, backPage: null, detail: null,
            history: [], records: [], recordsPage: 0, selection: null,
            fuelPage: 0, gearPage: 0, tableMode: { fuel: 'mpg', gears: 'mpg' }, modal: null, draft: null,
            notice: '', noticeUntil: 0, revision: 0,
        };
        let loop, demo = null, dirty = true, historyDirty = true;
        const historyScroll = { y: 0, max: 0 };
        let historyControls = null, historyScrolled = false;
        let lastDraw = -Infinity, lastRecord = -Infinity, fallbackRecord = null, liveError = '';
        let menu = null, browseDetails = false, recordLabel = '';
        let barInMenu = null;

        function tell(message) {
            state.notice = message;
            state.noticeUntil = mono() + 5500;
            dirty = true;
        }
        function report(error) {
            log.warn(error);
            tell(error.message || String(error));
        }
        function invalidate() {
            state.revision++;
            historyControls = null;
            dirty = true;
        }
        function route(page, saved = state.saved) {
            if ((saved && saved.id) !== (state.saved && state.saved.id)) {
                state.detail = null;
                state.fuelPage = 0; state.gearPage = 0;
                state.tableMode = { fuel: 'mpg', gears: 'mpg' };
            }
            if (page !== 'history') state.selection = null;
            state.page = page;
            state.saved = saved;
            if (!saved) state.backPage = null;
            invalidate();
        }
        function markHistoryDirty() {
            historyDirty = true;
            dirty = true;
        }
        function refreshHistory() {
            if (!historyDirty) return;
            historyDirty = false;
            state.history = demo ? [demo.saved] : recorder.history();
            const saved = state.history.filter((trip) => !recorder.pending.has(trip.id));
            state.records = V.records(demo ? saved : storage.recordHistory(saved));
            state.recordsPage = Math.min(state.recordsPage, pageCount(state.records, RECORDS_ROWS) - 1);
            if (state.selection) {
                state.selection = new Set(state.history.filter((trip) => bulkDeletable(trip) && state.selection.has(trip.id)).map((trip) => trip.id));
            }
            invalidate();
        }
        function openPage(page) {
            const list = page === 'history' || page === 'records';
            const current = page === 'trip' && state.page === 'trip';
            route(page, list || current ? null : state.saved);
            if (list) {
                historyDirty = true;
                refreshHistory();
            }
        }
        function openSaved(trip, backPage, projection, page = 'trip') {
            if (trip.compact) trip = recorder.saved(trip.id);
            route(page, trip);
            state.backPage = backPage;
            if (trip.demo || projection) {
                state.detail = { projection: trip.demo ? demo.savedProjection : projection };
                return;
            }
            if (state.detail) return;
            const detail = { loading: true };
            state.detail = detail;
            const cancelled = () => model.closed || state.detail !== detail;
            V.load(storage, trip, recorder.pendingSamples(trip.id), cancelled).then((result) => {
                if (!cancelled()) Object.assign(detail, result);
            }).catch((error) => {
                if (!cancelled()) {
                    log.warn(error);
                    detail.error = true;
                }
            }).then(() => {
                if (!cancelled()) {
                    detail.loading = false;
                    dirty = true;
                }
            });
        }

        model.onChange = (event) => {
            dirty = true;
            if (!event) return;
            if (event.type === 'closed') {
                if (loop) loop.stop();
                if (menu) closeMenu();
            } else if (event.type === 'start') {
                if (DATA_PAGES.includes(state.page) && !state.backPage && !state.modal) route(state.page, null);
                state.noticeUntil = 0;
            } else if (event.type === 'discard') {
                tell('Zero-mile trip skipped');
            } else if (event.type === 'finish') {
                markHistoryDirty();
                if (DATA_PAGES.includes(state.page) && !state.saved && !state.modal)
                    openSaved(event.trip, null, event.projection, state.page);
                tell(recorder.pending.has(event.trip.id) ? recorder.notice() :
                    event.trip.samplesOmitted ? 'Trip totals saved with gaps in the recorded samples.' : 'Trip saved');
            } else if (event.type === 'rolled') {
                if (state.saved && state.saved.id === event.id) {
                    state.modal = state.draft = null;
                    route('history', null);
                }
                markHistoryDirty();
            } else if (event.type === 'stored' || event.type === 'storage') {
                markHistoryDirty();
            }
        };

        function recordAction() {
            const activeId = recorder.active && recorder.active.id;
            const label = activeId ? 'End trip' : demo ? 'Start real trip' : 'Start trip';
            return action('record-trip', label, () => {
                const now = mono();
                if (activeId !== (recorder.active && recorder.active.id) || now - lastRecord < 350) return;
                lastRecord = now;
                if (activeId) recorder.finish();
                else {
                    if (demo) chooseDemo(false);
                    recorder.start();
                    route('trip', null);
                }
            }, { tone: activeId ? 'end' : 'start', width: 230 });
        }
        async function activate(item, revision = state.revision) {
            if (model.closed || !item || item.disabled || revision !== state.revision) return;
            try { await item.run(); } catch (error) { report(error); }
            dirty = true;
        }
        function closeModal() {
            if (!state.modal) return;
            state.modal = null;
            invalidate();
        }
        function confirmDelete(trips, bulk, title) {
            if (!trips.length) return;
            const ids = trips.map((trip) => trip.id);
            state.modal = {
                title,
                message: bulk ? ids.length + (ids.length === 1 ? ' trip will be deleted.' : ' trips will be deleted.') : V.tripTitle(trips[0]),
                detail: bulk ? 'Favorited trips are kept.' : 'The trip and its saved samples will be deleted.',
                actions: [
                    action('cancel-delete', 'Cancel', closeModal),
                    action('confirm-delete', 'Delete', () => {
                        const result = recorder.deleteTrips(ids, bulk);
                        result.failures.forEach((error) => log.warn(error));
                        if (!result.deleted) {
                            tell(result.failures[0] ? result.failures[0].message : 'Could not delete the trip');
                            return;
                        }
                        closeModal();
                        state.selection = null;
                        if (!bulk) route('history', null);
                        markHistoryDirty();
                        refreshHistory();
                        tell('Deleted ' + result.deleted + (result.deleted === 1 ? ' trip' : ' trips') +
                            (result.failures.length ? '. ' + result.failures.length + ' could not be deleted.' : '.'));
                    }, { tone: 'end' }),
                ],
            };
            state.noticeUntil = 0;
            invalidate();
        }
        function edit() {
            const trip = state.saved;
            state.draft = { id: trip.id, name: trip.name, annotation: trip.annotation || '', field: 'name', caret: trip.name.length, lower: false };
            route('edit');
        }
        function finishEdit() {
            state.draft = null;
            route('trip');
        }
        function editor() {
            const d = state.draft, limit = d.field === 'name' ? 48 : 160;
            const insert = (character) => {
                const value = d[d.field];
                if (value.length >= limit) { tell('Character limit reached'); return; }
                d[d.field] = value.slice(0, d.caret) + character + value.slice(d.caret);
                d.caret++;
            };
            const keys = (d.lower ? 'abcdefghijklmnopqrstuvwxyz' : 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') + '0123456789 -,./:_';
            return {
                title: d.field === 'name' ? 'Trip name' : 'Trip note',
                tools: [
                    action('field', d.field === 'name' ? 'Edit note' : 'Edit name', () => {
                        d.field = d.field === 'name' ? 'annotation' : 'name';
                        d.caret = d[d.field].length;
                        invalidate();
                    }, { width: 142 }),
                    action('case', d.lower ? 'ABC' : 'abc', () => { d.lower = !d.lower; invalidate(); }, { width: 94 }),
                    action('caret-left', '<', () => { d.caret = Math.max(0, d.caret - 1); }, { width: 66 }),
                    action('caret-right', '>', () => { d.caret = Math.min(d[d.field].length, d.caret + 1); }, { width: 66 }),
                    action('erase', 'Erase', () => {
                        if (d.caret > 0) {
                            d[d.field] = d[d.field].slice(0, d.caret - 1) + d[d.field].slice(d.caret);
                            d.caret--;
                        }
                    }, { width: 109 }),
                    action('clear', 'Clear', () => { d[d.field] = ''; d.caret = 0; }, { width: 109 }),
                    action('cancel-edit', 'Cancel', finishEdit, { width: 112 }),
                    action('save-edit', 'Save', () => {
                        state.saved = recorder.edit(d.id, d.name, d.annotation);
                        finishEdit();
                        markHistoryDirty();
                        tell('Trip details saved');
                    }, { width: 110, tone: 'start' }),
                ],
                keys: keys.split('').map((character) => action('key:' + character, character === ' ' ? 'Space' : character, () => insert(character))),
            };
        }
        function pageTools(current, total, set) {
            if (total <= 1) return [];
            return [
                action('prev', 'Prev', () => { set(current - 1); invalidate(); }, { disabled: current === 0, width: 92 }),
                action('next', 'Next', () => { set(current + 1); invalidate(); }, { disabled: current + 1 === total, width: 92 }),
            ];
        }
        function historyView() {
            if (historyControls) return historyControls;
            const count = state.history.length;
            const selection = state.selection;
            const tools = [];
            const eligible = demo ? [] : state.history.filter(bulkDeletable);
            if (selection) {
                const selected = eligible.filter((trip) => selection.has(trip.id));
                tools.push(action('cancel-select', 'Cancel', () => { state.selection = null; invalidate(); }, { width: 115 }));
                tools.push(action('delete-selected', 'Delete (' + selected.length + ')',
                    () => confirmDelete(selected, true, 'Delete selected trips?'), { width: 146, disabled: !selected.length }));
            } else if (eligible.length) {
                tools.push(action('select', 'Select', () => { state.selection = new Set(); invalidate(); }, { width: 108 }));
                tools.push(action('delete-unfavorited', 'Delete unfavorited',
                    () => confirmDelete(eligible, true, 'Delete unfavorited trips?'), { width: 230 }));
            }
            const rows = state.history.map((trip) => ({
                trip, checked: !!selection && selection.has(trip.id), status: V.tripStatus(trip, recorder.pending.has(trip.id)),
                action: action('trip:' + trip.id, V.tripTitle(trip), () => {
                    if (!selection) openSaved(trip, 'history');
                    else {
                        if (selection.has(trip.id)) selection.delete(trip.id);
                        else selection.add(trip.id);
                        invalidate();
                    }
                }, { disabled: !!selection && !bulkDeletable(trip) }),
            }));
            historyControls = {
                title: selection ? selection.size + ' selected' : count + (count === 1 ? ' trip' : ' trips'),
                tools, rows, selection: !!selection, scroll: historyScroll,
            };
            return historyControls;
        }
        function recordsView() {
            const page = state.recordsPage, total = pageCount(state.records, RECORDS_ROWS);
            return {
                title: 'Trip records',
                subtitle: 'At least 95% coverage' + (total > 1 ? '  /  Page ' + (page + 1) + ' of ' + total : ''),
                tools: pageTools(page, total, (value) => { state.recordsPage = value; }),
                rows: state.records.slice(page * RECORDS_ROWS, (page + 1) * RECORDS_ROWS).map((record) => ({
                    record, action: action('record:' + record.id, record.label, () => openSaved(record.trip, 'records'),
                        { disabled: !record.trip || record.trip.archived }),
                })),
            };
        }
        const selectedTrip = () => state.saved ? Object.assign({}, state.saved, state.detail && state.detail.restored) :
            demo ? demo.trip : recorder.active;
        function pageView() {
            if (state.page === 'history') return historyView();
            if (state.page === 'records') return recordsView();
            if (state.page === 'edit') return editor();
            const saved = state.saved, tools = [];
            const trip = selectedTrip();
            const title = saved ? V.tripTitle(saved) : demo ? 'Demo trip' : recorder.active ? 'Recording trip' : 'Ready to record';
            const started = trip && V.date(trip.startedAt);
            const context = state.page === 'trip' ? '' : 'M850i / US';
            let subtitle = [started, context].filter(Boolean).join('  /  ');
            if (saved) {
                subtitle = [V.tripStatus(saved, recorder.pending.has(saved.id)), title === started ? '' : started,
                    context, saved.favorite ? 'Favorite' : '', saved.annotation].filter(Boolean).join('  /  ');
                const back = state.backPage ? 'Back to ' + TABS[PAGES.indexOf(state.backPage)].toLowerCase() : 'History';
                tools.push(action('back-to-list', back, () => openPage(state.backPage || 'history'), { width: state.backPage ? 180 : 120 }));
                if (state.page === 'trip' && !saved.demo) {
                    tools.push(action('favorite', saved.favorite ? 'Unfavorite' : 'Favorite', () => {
                        state.saved = recorder.favorite(saved.id);
                        markHistoryDirty();
                        invalidate();
                    }, { width: 150 }));
                    tools.push(action('edit', 'Edit details', edit, { width: 154 }));
                    tools.push(action('delete', 'Delete', () => confirmDelete([saved], false, 'Delete this trip?'), { width: 112 }));
                }
            }
            const bands = trip && Array.isArray(trip.policy.speedBands) && trip.policy.speedBands.length ? trip.policy.speedBands : recorder.settings.speedBands;
            if (state.page === 'fuel') {
                const pages = Math.ceil((bands.length + 2) / BAND_ROWS);
                state.fuelPage = Math.min(state.fuelPage, pages - 1);
                tools.push(...pageTools(state.fuelPage, pages, (value) => { state.fuelPage = value; }));
            } else if (state.page === 'gears') {
                const pages = pageCount(V.gearNames(trip && trip.stats), GEAR_ROWS);
                state.gearPage = Math.min(state.gearPage, pages - 1);
                tools.push(...pageTools(state.gearPage, pages, (value) => { state.gearPage = value; }));
            }
            if (state.page === 'fuel' || state.page === 'gears') {
                const page = state.page;
                const next = { mpg: 'totals', totals: 'coverage', coverage: 'mpg' }[state.tableMode[page]];
                tools.push(action('coverage', { mpg: 'Show MPG', totals: 'Show totals', coverage: 'Show coverage' }[next], () => {
                    state.tableMode[page] = next;
                    invalidate();
                }, { width: 185 }));
            }
            return { title, subtitle, tools, bands };
        }

        function browseView() {
            const notice = state.noticeUntil > mono() ? state.notice : '';
            if (state.modal) return {
                group: state.modal, title: state.modal.title,
                detail: notice || state.modal.message + '  ' + state.modal.detail, items: state.modal.actions,
            };
            if (!browseDetails || !state.saved && !['history', 'records'].includes(state.page)) {
                const items = PAGES.map((page, i) => action('view:' + page, TABS[i], () => {
                    openPage(page);
                    if (page === 'history' || page === 'records') browseDetails = true;
                    else return closeMenu();
                }));
                items.push(action('settings', 'Settings', openPreferences));
                if (state.saved && state.page === 'trip') items.unshift(action('manage-trip', 'Saved trip options', () => { browseDetails = true; invalidate(); }));
                if (state.page === 'fuel' || state.page === 'gears') items.unshift(...pageView().tools.filter((item) => item.id !== 'back-to-list'));
                return { group: 'pages', title: 'Browse Trip Data', detail: notice, items };
            }
            if (state.page === 'history' || state.page === 'records') refreshHistory();
            const view = pageView(), items = [action('browse', 'All pages', () => { browseDetails = false; invalidate(); })];
            if (state.saved) {
                items.push(action('show-trip', 'View trip', closeMenu));
                for (const item of view.tools) {
                    if (item.id !== 'edit') items.push(item);
                    else if (ctx.display.own()) items.push(action(item.id, item.label, () => { closeMenu(); edit(); }));
                }
            } else {
                items.push(...view.tools);
                view.rows.forEach((row) => {
                    const label = row.trip ? (row.checked ? '[Selected] ' : '') + row.action.label +
                        (row.trip.favorite ? ' [Favorite]' : '') + (row.status ? ' / ' + row.status : '') :
                        row.action.label + (row.record.trip ? ' / ' + V.number(row.record.value, row.record.unit) : ' / Unavailable');
                    items.push(Object.assign({}, row.action, { label }));
                });
            }
            return { group: state.saved || state.page, title: view.title, detail: notice || view.subtitle, items };
        }
        function updateBar() {
            if (barInMenu === !!menu) return;
            barInMenu = !!menu;
            // Fixed button positions also match the kit's slim bar on older renderers.
            Object.keys(MENU_INPUT).forEach((id) => ui.enabled(id, barInMenu));
            ui.enabled('BTN_RECORD', !barInMenu);
        }
        function closeMenu() {
            const previous = menu;
            menu = null;
            if (previous && ctx.display.sheet === previous) ctx.display.closeSheet();
            closeModal();
            dirty = true;
            updateBar();
            if (loop) loop.kick();
        }
        function openMenu(sheet) {
            menu = sheet;
            sheet.onClose = () => { if (menu === sheet) closeMenu(); };
            // A sheet needs a submitted canvas frame. On cold entry the draw
            // loop supplies that first frame before handing it to the display.
            if (Number.isFinite(lastDraw)) ctx.sheet(sheet);
            dirty = true;
            updateBar();
            if (loop) loop.kick();
        }
        function openBrowse() {
            browseDetails = false;
            const sheet = Menus.browse(browseView, () => state.revision, (item, revision) => {
                if (menu === sheet) return activate(item, revision);
            }, () => {
                if (state.modal) closeModal();
                else if (browseDetails) { browseDetails = false; invalidate(); }
                else return 'close';
            });
            openMenu(sheet);
        }
        function openPreferences() {
            let usage = 'Unavailable';
            try {
                usage = (storage.usage() / 1048576).toFixed(3) + ' MiB' + (storage.usageIncomplete ? ' (partial)' : '');
            } catch (error) { log.warn(error); }
            function status() {
                const notice = state.noticeUntil > mono() ? state.notice : '';
                const vehicle = sources.lifecycle(mono());
                const provider = vehicle.driveState === null && !demo ? 'Waiting for drive-readiness data. Engine status is the auto-start fallback.' :
                    'Trips end when drive readiness ends.';
                return recorder.settingsError || recorder.notice() || notice || recorder.historyError || storage.historyErrors[0] || storage.errors[0] || provider;
            }
            const get = (key) => {
                if (key === 'section') return ctx.settings.get(key) || 'trip';
                if (key === 'demo') return !!demo;
                return recorder.settings[key];
            };
            const set = (key, value) => { if (key === 'demo') chooseDemo(value); else configure(key, value); };
            openMenu(Menus.preferences(TABS, PAGES, get, set, () => [
                { label: 'Browse Trip Data', open: openBrowse },
                { label: 'Reconnect vehicle data', open: () => { recorder.retrySources(); tell('Reconnecting to vehicle data'); } },
                Menus.infoRow('Auto-start status', () => recorder.automaticStatus()),
                Menus.infoRow('Trip storage', () => usage),
                Menus.infoRow('Recording status', status),
            ]));
        }
        function configure(key, value) {
            recorder.configure(key, value);
            Object.assign(ctx.settings.values, recorder.settings);
        }
        function setDemo(on) {
            if (on === !!demo) return true;
            if (on && recorder.active) { tell('End the recording to open demo data'); return false; }
            try { demo = on ? new Demo(recorder.settings) : null; }
            catch (error) { report(error); return false; }
            recorder.setVehicleEnabled(!demo && !ctx.preview);
            historyScroll.y = 0;
            state.recordsPage = 0;
            state.selection = null;
            state.modal = null;
            state.draft = null;
            markHistoryDirty();
            route('trip', null);
            return true;
        }
        function chooseDemo(on) {
            if (setDemo(on)) configure('demo', on ? 'on' : 'off');
        }

        const bind = (name, fn) => ui.onClick(name, async () => {
            try { await fn(); } catch (error) { report(error); }
        });
        if (ctx.display.hideButton) ctx.display.hideButton('BTN_RECORD');
        bind('BTN_RECORD', () => {
            if (ctx.display.own() || menu || state.modal || state.page === 'edit') return;
            return activate(fallbackRecord || (!recorder.active ? recordAction() : null));
        });
        bind('BTN_SETTINGS', () => {
            if (state.modal || state.page === 'edit') return;
            if (ctx.display.own()) openPreferences(); else openBrowse();
        });
        Object.keys(MENU_INPUT).forEach((id) => {
            ctx.hideButton(id);
            bind(id, async () => {
                if (!menu || ctx.display.own()) return;
                const current = menu;
                if (await MENU_INPUT[id](current) === 'close' && menu === current) closeMenu();
                dirty = true;
                if (loop) loop.kick();
            });
        });
        updateBar();
        ctx.settings.onChange((key) => {
            if (key === 'demo') {
                if (!setDemo(ctx.settings.get('demo') === 'on')) ctx.settings.values.demo = demo ? 'on' : 'off';
                recorder.settings.demo = ctx.settings.get('demo');
            } else if (key === 'section') recorder.settings.section = ctx.settings.get('section');
        });
        if (ctx.onTab) ctx.onTab((index) => {
            if (state.modal || state.page === 'edit' || !PAGES[index]) return;
            if (menu) closeMenu();
            openPage(PAGES[index]);
        });
        if (ctx.onScroll) ctx.onScroll((dy) => {
            if (state.page !== 'history' || menu || state.modal) return false;
            const y = Math.max(0, Math.min(historyScroll.max, historyScroll.y + dy));
            if (y === historyScroll.y) return false;
            historyScroll.y = y;
            historyScrolled = true;
            return true;
        });
        ui.onVisible((name, visible) => {
            if (name === 'MAIN' && !visible) closeMenu();
            dirty = true;
        });
        if (ctx.onLayout) ctx.onLayout(() => {
            if (!ctx.display.own()) {
                if (state.page === 'edit') finishEdit();
                if (!menu) closeModal();
            }
            dirty = true;
        });

        function liveSnapshot(now) {
            if (demo) return demo.live;
            try {
                const values = sources.sample(now, false);
                liveError = '';
                return values;
            } catch (error) {
                if (liveError !== error.message) log.warn(error);
                liveError = error.message;
                return {};
            }
        }
        Object.assign(ctx.settings.values, recorder.settings);
        if (ctx.settings.get('demo') === 'on') {
            setDemo(true);
            route(PAGES.includes(initial) ? initial : 'trip', null);
        }
        recorder.setVehicleEnabled(!demo && !ctx.preview);
        loop = ctx.loop('MAIN', 8, async () => {
            if (model.closed) return;
            const now = mono(), elapsed = now - lastDraw;
            if (menu && ctx.display.sheet === menu && ctx.display.canSheet()) return;
            if (menu && !ctx.display.own() && ctx.display.sheet === menu) {
                const current = menu, onClose = current.onClose;
                current.onClose = null;
                ctx.display.closeSheet();
                current.onClose = onClose;
            }
            if (!historyScrolled && (elapsed < (ctx.display.own() ? 100 : 200) || (!dirty && !demo && elapsed < 900))) return;
            historyScrolled = false;
            if (menu) {
                const current = menu, frame = ctx.canvas(1600, 520);
                if (!frame.own) current.controller = true;
                current.draw(frame, ctx.theme());
                if (frame.chrome) frame.chrome.tabs = { tabs: TABS, sel: PAGES.indexOf(state.page) };
                dirty = false;
                lastDraw = now;
                await ui.image('MAIN_GFX', frame);
                if (menu === current && !ctx.display.sheet) ctx.sheet(current);
                return;
            }
            if (demo) demo.advance(Math.min(Date.now(), demo.at + 1000));
            if (state.page === 'history' || state.page === 'records') refreshHistory();

            dirty = false;
            lastDraw = now;
            const trip = selectedTrip(), saved = !!state.saved, detail = state.detail;
            const revision = state.revision, controls = pageView();
            const toast = state.noticeUntil > now ? state.notice : '';
            const record = recordAction();
            const frame = Dashboard.draw(ctx, Object.assign({}, controls, {
                tabs: TABS, selectedTab: state.page === 'edit' ? 0 : PAGES.indexOf(state.page), page: state.page,
                trip, saved, demo: !!demo, recording: !!recorder.active, modal: state.modal, draft: state.draft,
                notice: toast || recorder.notice(), toast, record, activate: (item) => activate(item, revision), bandRows: BAND_ROWS,
                tablePage: state.page === 'gears' ? state.gearPage : state.fuelPage, gearRows: GEAR_ROWS,
                tableMode: state.tableMode[state.page], smoothing: recorder.settings.smoothing,
                live: !saved && state.page === 'trip' ? liveSnapshot(now) : null,
                projection: saved ? detail && detail.projection : demo ? demo.projection : model.projection,
                graphLoading: saved && detail && detail.loading, graphError: saved && detail && detail.error,
                graphSkipped: saved && detail && detail.skipped,
            }));
            if (!frame.own) {
                fallbackRecord = record;
                if (recordLabel !== record.label) {
                    recordLabel = record.label;
                    ui.text('BTN_RECORD', recordLabel);
                }
            } else fallbackRecord = null;
            await ui.image('MAIN_GFX', frame);
        });
    },
});
