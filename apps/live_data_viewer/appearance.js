'use strict';
const { THEMES } = require('./kit/themes');
const { HMI } = require('./kit/display');
const { stripes } = require('./kit/gauges');

const { m_tricolour: tricolour, m_red: red, ice, amber } = THEMES;
const palettes = new Map();

function register(id, base, name, roles) {
    // Both the HMI backing image and the kit's Settings sheet look up this same theme.
    const theme = Object.assign({}, base, { name, bg: HMI.headBg });
    THEMES[id] = theme;
    palettes.set(theme, Object.assign({}, theme, {
        accent: theme.text, trace: theme.accent, bank2: theme.accent2, target: theme.accent2,
        gaugeFill: theme.bar, gaugeTip: theme.marker, rpmFill: theme.bar, unit: theme.dim, selectedFill: theme.sel,
        shiftUp: tricolour.accent2, shiftDown: tricolour.text,
        cold: tricolour.cold, crit: tricolour.crit, warn: tricolour.warn,
    }, roles));
}

// Keep the IDs saved by previous releases. The stock kit palettes have their own entries.
register('m_tricolour', tricolour, 'Original', {
    originalColors: true, gaugeFill: tricolour.accent, gaugeTip: tricolour.text,
    rpmFill: tricolour.accent, target: '#f6df00', selectedFill: '#ffffff',
});
const vividRed = Object.assign({}, red, {
    panelTop: '#191719', panelBottom: '#0e0c0e', panelEdge: '#34292d', track: '#292125',
    accent: '#ff2640', accent2: '#ff4654', bar: '#f51c35', sel: '#ff2640', selText: '#ffffff', stripes: ['#ff2640'],
});
register('m_red', vividRed, 'M Red', { trace: red.text, rpmFill: red.text });

// The classic instrument backlight is orange-red. Lighter numerals and darker wells keep its hue.
const orange = '#ff671f';
const classicAmber = Object.assign({}, amber, {
    panelTop: '#171210', panelBottom: '#0e0b0a', panelEdge: '#382820', track: '#302019',
    tick: '#77513d', dim: '#bd876e', text: '#ff914e', tab: '#ffa064',
    accent: orange, accent2: '#ffad72', bar: orange, sel: orange, selText: '#ffac76',
    stripes: [orange], marker: '#ffc093', glow: '#ff671f40',
});
register('amber', classicAmber, 'Night Amber', { accent2: orange });

for (const [id, base] of [['kit_tricolour', tricolour], ['kit_red', red], ['ice', ice], ['kit_amber', amber]]) {
    register(id, base, base.name + ' (upstream)', {
        upstream: true, rpmFill: base === tricolour || base === red ? base.text : base.bar,
    });
}

function viewerTheme(base) { return palettes.get(base) || palettes.get(THEMES.m_tricolour); }

function drawDivider(cv, t, left, right, y, color) {
    cv.line(left, y, right, y, 1, color);
    if (!t.originalColors) stripes(cv, t, left, y - 2, 64);
}

module.exports = { viewerTheme, drawDivider };
