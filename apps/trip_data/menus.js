'use strict';

const { listSheet, cardSheet, list, pill, TOP } = require('./kit/sheet');

function preferences(tabs, pages, get, set, extra) {
    const schema = [
        { key: 'automatic', label: 'Auto-start trips', type: 'bool' },
        { key: 'smoothing', label: 'Smooth graphs', type: 'bool' },
        { key: 'section', label: 'Startup page', type: 'choice', options: pages.map((page, i) => [page, tabs[i]]) },
        { key: 'demo', label: 'Demo data', type: 'bool' },
    ];
    // Let the recorder validate and persist changes, including refusing demo
    // mode during a recording. Only the sheet's controls belong to the kit.
    const settings = { schema, get, set, display: () => tabs[pages.indexOf(get('section'))] || tabs[0] };
    const sheet = listSheet(settings, 'Trip Data settings', { extra });
    sheet.settings = true;
    return sheet;
}

function infoRow(label, value) {
    return { label, value, open: () => cardSheet({ heading: label, note: value }) };
}

function browse(view, revision, activate, back) {
    let focus = 0, items = [], drawnAt, group;
    const key = 'trip-browse';
    const sheet = {
        title: 'Browse Trip Data',
        controller: false,
        top: () => focus === -1,
        move(delta) {
            this.controller = true;
            focus = Math.max(-1, Math.min(items.length - 1, focus + delta));
        },
        press() {
            this.controller = true;
            return focus === -1 ? back() : activate(items[focus], drawnAt);
        },
        back,
        scroll(delta) {
            const scroll = list.scroll[key];
            if (scroll) { scroll.y += delta; scroll.drag = true; }
        },
        release() { if (list.scroll[key]) list.scroll[key].drag = false; },
        draw(cv, theme) {
            const page = view();
            items = page.items;
            drawnAt = revision();
            if (group !== page.group) {
                // In particular, a newly opened delete confirmation starts on Cancel.
                group = page.group;
                focus = 0;
                delete list.scroll[key];
            }
            focus = Math.min(focus, items.length - 1);
            cv.clear(theme.bg);
            cv.clip(40, TOP, 1340, 60);
            cv.text(page.title, 44, TOP + 42, 28, theme.text, { font: 'bold' });
            cv.noclip();
            if (page.detail) cv.text(page.detail, 44, TOP + 84, 22, theme.dim);
            pill(cv, theme, 1410, TOP + 8, 150, 46, 'Back', this.controller && focus === -1);
            const targets = [{ x: 1400, y: TOP + 2, w: 170, h: 58, act: back }];
            const rows = items.map((item) => ({ label: item.label, value: item.disabled ? 'Unavailable' : undefined }));
            const version = drawnAt;
            list(cv, theme, key, rows, focus, TOP + (page.detail ? 104 : 74), this.controller).forEach((q) => {
                const item = items[q.i];
                targets.push(Object.assign(q, { act: () => { focus = q.i; return activate(item, version); } }));
            });
            return targets;
        },
    };
    return sheet;
}

module.exports = { preferences, infoRow, browse };
