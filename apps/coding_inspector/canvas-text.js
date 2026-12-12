'use strict';

// The label and bold atlases in this kit contain a placeholder for U+2192.
// Keep the change separator legible on both renderers, including right-aligned
// values. Use the same width for measurement and drawing.
function display(s) {
    return s.replace(/[‘’]/g, "'").replace(/−/g, '-').replace(/é/g, 'e');
}

function arrowText(canvas, s, x, y, size, color, style) {
    const left = Object.assign({}, style, { align: 'left', literal: true });
    const width = canvas.textWidth(s, size, left);
    let pen = style.align === 'right' ? x - width : style.align === 'center' ? x - width / 2 : x;
    const slot = canvas.textWidth('→', size, left), gap = left.spacing || 0;
    const runs = s.split('→');
    for (let i = 0; i < runs.length; i++) {
        if (runs[i]) pen += canvas.text(runs[i], pen, y, size, color, left) + gap;
        if (i === runs.length - 1) break;
        const cy = y - size * 0.34, stroke = Math.max(1.5, size * 0.085), tip = pen + slot - 1;
        canvas.line(pen, cy, tip, cy, stroke, color);
        for (const direction of [-1, 1])
            canvas.line(tip, cy, tip - slot * 0.37, cy + direction * slot * 0.34, stroke, color);
        pen += slot + gap;
    }
    return width;
}

module.exports = { display, arrowText };
