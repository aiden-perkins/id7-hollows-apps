'use strict';
const { layer } = require('./kit/gauges');
const { withAlpha } = require('./kit/canvas');

// Each section gives a half-width and a distance from the nose, relative to the body.
const shell = [
    [0.31, 0.01], [0.61, 0.018], [0.81, 0.038], [0.92, 0.071], [0.97, 0.12],
    [1, 0.19], [1, 0.25], [0.96, 0.34], [0.93, 0.46], [0.93, 0.64],
    [0.98, 0.73], [1, 0.79], [0.99, 0.86], [0.95, 0.92], [0.88, 0.96],
    [0.73, 0.979], [0.51, 0.99],
];
const windscreen = [[0.36, 0.309], [0.65, 0.317], [0.85, 0.35], [0.71, 0.443], [0.55, 0.451]];
const rearGlass = [[0.51, 0.626], [0.70, 0.637], [0.83, 0.738], [0.69, 0.768], [0.42, 0.778]];

function drawCoupe(cv, t, cx, nose, length) {
    const halfWidth = length * 0.20, width = Math.ceil(halfWidth * 2.4);
    const body = layer(['driving-coupe', t.name, length].join('|'), width, Math.ceil(length), (back) => {
        const point = (side, xy) => [width / 2 + side * halfWidth * xy[0], length * xy[1]];
        const edge = withAlpha(t.tick, 0.8);
        function surface(sections, fill, outline, weight) {
            const left = sections.map((p) => point(-1, p)), right = sections.map((p) => point(1, p));
            for (let i = 1; i < sections.length; i++) {
                back.quad([left[i - 1], right[i - 1], right[i], left[i]], fill);
            }
            back.polyline(right.concat(left.reverse(), [right[0]]), weight, outline);
        }
        for (const side of [-1, 1]) {
            const mirror = [[0.91, 0.357], [1.12, 0.374], [1.14, 0.388], [0.93, 0.382]];
            back.quad(mirror.map((p) => point(side, p)), t.tick);
        }
        surface(shell, t.panelTop, edge, 2);
        surface(windscreen, t.bg, t.tick, 1.5);
        surface(rearGlass, t.bg, t.panelEdge, 1.5);
        for (const side of [-1, 1]) {
            const detail = (points, weight, color) => back.polyline(points.map((p) => point(side, p)), weight, color);
            detail([[0.72, 0.081], [0.62, 0.12], [0.50, 0.24], [0.46, 0.283]], 1.5, t.panelEdge);
            detail([[0.36, 0.064], [0.63, 0.072], [0.85, 0.091]], 2, edge);
            detail([[0.84, 0.38], [0.75, 0.461], [0.74, 0.594], [0.80, 0.695]], 1.5, t.tick);
            detail([[0.32, 0.945], [0.68, 0.937], [0.88, 0.915]], 2, edge);
        }
    }, cv.textScale);
    cv.blit(body, cx - width / 2, nose);
}

module.exports = { drawCoupe };
