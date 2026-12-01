'use strict';
const G = require('./kit/gauges');
const { FULL } = require('./kit/display');
const { text } = require('./instruments');
const { viewerTheme } = require('./appearance');
const driving = require('./driving');
const { draw: status } = require('./status');
const fuel = require('./fuel');
const alternatePages = { driving: require('./drive_layouts'), status: require('./status_layouts'), fuel: require('./fuel_layouts') };

const titles = { driving: 'Driving', status: 'Car Status', fuel: 'Fuel' };
const pages = Object.keys(titles);

function draw(ctx, vm) {
    const cv = ctx.canvas(1600, 520), t = viewerTheme(ctx.theme());
    cv.clear(t.bg);
    cv.sliders = [];
    cv.targets = [];
    const tabs = pages.map((id) => titles[id]);
    if (!(cv.chrome && ctx.display && ctx.display.own && ctx.display.own())) tabs.push('Settings');
    const sel = pages.indexOf(vm.page);
    const badges = vm.demo ? [{ text: 'DEMO', color: t.accent }] : ctx.preview ? [{ text: 'PREVIEW', color: t.accent }] : [];
    G.frame(cv, t, tabs, sel, badges);
    if (!cv.chrome) cv.tabInfo = { tabs, sel, badges };
    const full = cv.chrome && cv.place && cv.place.full;
    const headH = cv.chrome ? FULL.headH : 0;
    const contentTop = full ? (headH - cv.place.oy) / cv.place.scale + 8 : G.TOP;
    const contentBottom = full ? (cv.place.h - cv.place.oy) / cv.place.scale - 8 : cv.h - 8;
    const contentLeft = full ? FULL.src.x : 0;
    const contentRight = full ? FULL.src.x + FULL.src.w : cv.w;
    const layout = ctx.settings.get('viewerLayout'), alternate = alternatePages.driving.hasLayout(layout);
    const instrumentLayout = layout === 'instrument' || alternate;
    const page = Object.assign({}, vm, { contentTop, contentBottom, contentLeft, contentRight, instrumentLayout });
    if (alternate && alternatePages[vm.page]) alternatePages[vm.page].draw(cv, t, page, layout, ctx.display);
    else if (vm.page === 'driving') driving(cv, t, page);
    else if (vm.page === 'status') status(cv, t, page, ctx.display);
    else if (vm.page === 'fuel') fuel.draw(cv, t, page);

    if (vm.notice) {
        cv.roundRect(330, contentBottom - 31, 850, 28, 5, t.panelTop);
        text(cv, vm.notice, 755, contentBottom - 12, 830, 14, t.warn, { align: 'center' });
    }
    return cv;
}
module.exports = { pages, draw };
