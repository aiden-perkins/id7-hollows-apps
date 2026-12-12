'use strict';
const N = require('./ncd');
const Fields = require('./fields');
const { row, menu } = require('./menu');
const { count } = require('./inspection');
const { profileForCafd } = require('./coding-profiles');
const Functions = require('./function-index');
const Fdl = require('./fdl');

function folder() { return { children: new Map(), fields: [] }; }

function groupFields(fields) {
    const root = folder(), masks = new Map();
    for (const field of fields) {
        let node = root;
        for (const part of field.path) {
            if (!node.children.has(part)) node.children.set(part, folder());
            node = node.children.get(part);
        }
        node.fields.push(field);
        for (let i = 0; i < field.width; i++) {
            const shift = field.order === 'little' ? i : field.width - i - 1;
            const mask = Math.floor(field.mask / Math.pow(256, shift)) & 255;
            masks.set(field.at + i, (masks.get(field.at + i) || 0) | mask);
        }
    }
    return { root, fullyMapped: Array.from(masks.keys()).filter(at => masks.get(at) === 255).sort((a, b) => a - b) };
}

// Preserve sparse offsets. A partly mapped byte remains available with its
// original bits. Only completely mapped bytes disappear from the raw view.
function rawGroups(image, fullyMapped, profile) {
    const groups = new Map();
    const known = new Set(profile ? profile.blocks.map(block => block[0]) : []);
    let index = 0;
    for (const span of image.spans) {
        let start = span.start;
        const end = start + span.bytes.length;
        while (start < end) {
            while (index < fullyMapped.length && fullyMapped[index] < start) index++;
            if (fullyMapped[index] === start) { start++; index++; continue; }
            const did = Math.floor(start / 256), isBlock = known.has(did);
            const stop = Math.min(end, fullyMapped[index] === undefined ? end : fullyMapped[index],
                profile ? (did + 1) * 256 : end);
            const title = isBlock ? 'Coding block ' + N.hex(did, 4) : N.address(start) + ' – ' + N.address(stop - 1);
            if (!groups.has(title)) groups.set(title, { title, bytes: 0, spans: [] });
            const group = groups.get(title);
            group.spans.push({ start, bytes: span.bytes.slice(start - span.start, stop - span.start) });
            group.bytes += stop - start;
            start = stop;
        }
    }
    return Array.from(groups.values());
}

function openTree(nav, inspect, image, map, source, warning) {
    const { root, fullyMapped } = groupFields(map ? map.fields : []);
    const profile = image.format === 'srecord' && image.headerCafd === image.cafd ? profileForCafd(image.cafd) : null;
    const raw = rawGroups(image, fullyMapped, profile);
    const rawRow = group => row(group.title, count(group.bytes, 'byte'), () => {
        if (group.spans.length === 1) { inspect.range(image, group.spans[0]); return; }
        nav.push(() => ({ title: group.title, info: 'Unmapped bytes', count: group.spans.length, at: i => {
            const span = group.spans[i];
            return row(N.address(span.start), count(span.bytes.length, 'byte'), () => inspect.range(image, span));
        } }));
    });
    const openRaw = (title, info) => nav.push(() => ({ title, info, count: raw.length, at: i => rawRow(raw[i]) }));
    const info = [image.cafd || image.info.name, source,
        warning || (map ? map.namesWarning : 'No field definitions for this read.')].filter(Boolean).join('\n');
    if (!map) { openRaw('Coding data', info); return; }
    function openFolder(node, title) {
        const rows = [];
        if (node === root) {
            const names = map.fields.length + (map.vectors || []).length;
            if (names || Fdl.count(map)) rows.push(row('Find function', Fdl.count(map) ? 'Name or address' : count(names, 'name'),
                () => Functions.directory(nav, inspect, image, map)));
            if (Fdl.count(map)) rows.push(row('All FDL fields', count(Fdl.count(map), 'location'),
                () => Fdl.open(inspect, image, map)));
        }
        for (const [name, child] of node.children)
            rows.push(row(name, '', () => openFolder(child, name)));
        for (const field of node.fields)
            rows.push(row(field.name, Fields.value(image, field).text, () => inspect.fieldDetails(field, image, map)));
        if (node === root && raw.length) {
            rows.push(row('Unmapped data', count(raw.length, 'range'),
                () => openRaw('Unmapped data', 'Includes bytes with unmapped bits.')));
        }
        if (node === root) rows.push(row('All data ranges', count(image.size, 'byte'), () => inspect.contents(image)));
        nav.push(() => menu(title, node === root ? info : node.fields.some(f => f.community) ? Functions.notice : image.cafd, rows));
    }
    openFolder(root, 'Coding data');
}

module.exports = { openTree };
