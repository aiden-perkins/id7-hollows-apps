'use strict';

function pageBox(vm) {
    return { x: vm.contentLeft + 16, y: vm.contentTop + 3,
        w: vm.contentRight - vm.contentLeft - 32, h: vm.contentBottom - vm.contentTop - 6 };
}

// Divide the usable span proportionally. Shared boundaries stay on logical pixels.
function split(box, weights, gap, vertical) {
    const start = vertical ? box.y : box.x, span = vertical ? box.h : box.w;
    const room = span - gap * (weights.length - 1), total = weights.reduce((sum, weight) => sum + weight, 0);
    let used = 0;
    return weights.map((weight, index) => {
        const offset = Math.round(room * used / total);
        used += weight;
        const end = Math.round(room * used / total), pos = start + offset + index * gap;
        return vertical ? { x: box.x, y: pos, w: box.w, h: end - offset } :
            { x: pos, y: box.y, w: end - offset, h: box.h };
    });
}

function columns(box, weights, gap = 12) { return split(box, weights, gap, false); }
function rows(box, weights, gap = 8) { return split(box, weights, gap, true); }
function inset(box, dx, dy = dx) { return { x: box.x + dx, y: box.y + dy, w: box.w - 2 * dx, h: box.h - 2 * dy }; }

module.exports = { pageBox, columns, rows, inset };
