'use strict';

// Readout symbols fit in a 36 px square centered on (x, y).
function offsetPoints(x, y, points) {
    return points.map(([dx, dy]) => [x + dx, y + dy]);
}
function path(cv, x, y, points, color, width = 3) {
    cv.polyline(offsetPoints(x, y, points), width, color);
}
function mirrorPoint([dx, dy]) {
    return [-dx, dy];
}

function oil(cv, x, y, color) {
    const stroke = 2;
    path(cv, x, y, [[-10.8, 2.4], [-16.7, -0.6], [-15.1, -4.9], [-10.8, -3.1], [-10.8, -1.8]], color, stroke);
    cv.fillRect(x - 6.2, y - 4.2, 2.3, 2.7, color);
    cv.roundRect(x - 7.8, y - 7.1, 5.5, 3.5, 0.85, color);
    path(cv, x, y, [
        [-10.8, -1.8], [-1.3, -1.8], [1.2, 0], [13.7, -4.9], [15.6, -2.4],
        [13.5, -3.2], [3.2, 6.1], [-10.8, 6.1], [-10.8, -1.8],
    ], color, stroke);
    const dropX = x + 16;
    cv.quad(offsetPoints(dropX, y, [[0, 0], [1.5, 2.9], [0, 4.1], [-1.5, 2.9]]), color);
    cv.circle(dropX, y + 3.7, 1.7, color);
}

function thermometer(cv, x, y, scale, color) {
    const bulbY = y + 6.2 * scale;
    cv.line(x, y - 7.8 * scale, x, bulbY, 2.3 * scale, color);
    for (const mark of [-4.7, -1.1, 2.5]) {
        const tickY = y + mark * scale;
        cv.line(x, tickY, x + 4.6 * scale, tickY, 1.8 * scale, color);
    }
    cv.circle(x, bulbY, 2.7 * scale, color);
}

function waterline(left, right, baseline, cycles) {
    const steps = 8 * cycles;
    return Array.from({ length: steps + 1 }, (_, index) => {
        const t = index / steps;
        return [left + (right - left) * t, baseline - 0.72 * Math.sin(2 * Math.PI * cycles * t)];
    });
}
const upperWaterline = waterline(-15.8, -7, 8.3, 1);
const coolantWaves = [upperWaterline, upperWaterline.map(mirrorPoint), waterline(-14.4, 14.4, 13.8, 3.5)];
function coolant(cv, x, y, color) {
    const bulbY = y + 7.2;
    cv.line(x, y - 13.7, x, bulbY, 4.1, color);
    for (const top of [-11.5, -6, -0.5]) cv.fillRect(x, y + top, 8.9, 2.1, color);
    cv.circle(x, bulbY, 3.5, color);
    for (const points of coolantWaves) {
        path(cv, x, y, points, color, 2.7);
        // Give the water bands flat ends.
        for (const [dx, dy] of [points[0], points[points.length - 1]]) {
            cv.fillRect(x + dx - 1.35, y + dy - 1.35, 2.7, 2.7, color);
        }
    }
}

const gearTeeth = Array.from({ length: 12 }, (_, index) => {
    const angle = index * Math.PI / 6, cos = Math.cos(angle), sin = Math.sin(angle);
    return [[13, -1.5], [17.5, -1.5], [17.5, 1.5], [13, 1.5]].map(([radius, side]) =>
        [radius * cos - side * sin, radius * sin + side * cos]);
});
function transmission(cv, x, y, color) {
    for (const tooth of gearTeeth) cv.quad(offsetPoints(x, y, tooth), color);
    cv.arc(x, y, 11.3, 13.9, 0, 360, color);
    thermometer(cv, x - 1.1, y, 1, color);
}

function battery(cv, x, y, color) {
    cv.strokeRoundRect(x - 16, y - 8, 32, 21, 3, 3, color);
    cv.fillRect(x - 11, y - 12, 6, 4, color);
    cv.fillRect(x + 5, y - 12, 6, 4, color);
    cv.line(x - 10, y + 2, x - 4, y + 2, 2.5, color);
    cv.line(x + 4, y + 2, x + 10, y + 2, 2.5, color);
    cv.line(x + 7, y - 1, x + 7, y + 5, 2.5, color);
}

function fuel(cv, x, y, color) {
    cv.strokeRoundRect(x - 14, y - 15, 19, 29, 3, 3, color);
    cv.strokeRoundRect(x - 10, y - 11, 11, 8, 1, 2, color);
    cv.line(x - 16, y + 14, x + 7, y + 14, 3, color);
    path(cv, x, y, [[5, 0], [8, 2], [8, 8], [10, 10], [13, 10], [15, 8], [15, -5], [9, -12]], color);
}

function symmetricContour(leftHalf) {
    return leftHalf.concat(leftHalf.slice(0, -1).reverse().map(mirrorPoint));
}
const cornCob = symmetricContour([
    [-6.6, -4.4], [-6.2, -7.1], [-5.6, -9.6], [-4.9, -11.6], [-3.9, -13.5],
    [-2.7, -15.1], [-1.4, -16.2], [-0.65, -16.5], [0, -16.6],
]);
const cornHusk = symmetricContour([
    [-12.1, -8.5], [-11.2, -6.4], [-10.6, -3.9], [-10.35, -1.2], [-10.2, 2.6],
    [-10, 5.1], [-9.45, 7.4], [-8.4, 9.3], [-7, 10.75], [-5.2, 11.8],
    [-3.1, 12.3], [-1.5, 12.5], [0, 12.5],
]);
const huskFold = [
    [12.1, -8.5], [9.2, -6.6], [6.6, -4.4], [5.2, -2.8], [3.8, -0.7],
    [2.5, 1.8], [1.3, 4.5], [0.5, 6.6], [0, 7.9],
];
const cornContours = [cornCob, cornHusk, huskFold.map(mirrorPoint), huskFold.concat([[-0.6, 10.3], [-1.1, 12.5]])];
// Each crossbar ends at the cob outline or the fold in the husk.
const cornRows = [[-11.6, 4.9], [-7.1, 6.2], [-2.8, 5.2], [1.8, 2.5]];
function ethanol(cv, x, y, color) {
    cv.line(x, y - 16.6, x, y + 1.8, 1.65, color);
    for (const [dy, halfWidth] of cornRows) cv.line(x - halfWidth, y + dy, x + halfWidth, y + dy, 1.65, color);
    path(cv, x, y, [[-2.5, 12.3], [-2.5, 16.1], [-2.2, 16.6], [2.2, 16.6], [2.5, 16.1], [2.5, 12.3]], color, 1.75);
    for (const contour of cornContours) path(cv, x, y, contour, color, 1.85);
}

function exhaustValve(cv, x, y, ink, background, open) {
    if (!open) cv.circle(x, y, 15, ink);
    cv.fillRect(x - 4, y - 17, 8, 34, ink);
    cv.fillRect(x - 2, y - 17, 4, 34, background);
    for (const dy of [-6, 6]) cv.circle(x, y + dy, 1.25, ink);
    cv.arc(x, y, 16.5, 19, 0, 360, ink);
}

module.exports = { oil, coolant, transmission, battery, fuel, ethanol, exhaustValve };
