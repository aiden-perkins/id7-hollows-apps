'use strict';
const path = require('node:path');
const root = process.env.CODING_INSPECTOR_JS || __dirname;
const N = require(path.join(root, 'ncd'));
const Fields = require(path.join(root, 'fields'));
const { digest } = require(path.join(root, 'library'));

// Invented data used only by the offline checks.
const cafd = 'CAFD_FFFFFFFE_000_000_001';
const sourceMap = {
    schema: 1, cafd,
    fields: [
        { group: 'Display', name: 'Palette', address: '0x012000', mask: '0x03', values: { 0: 'Slate', 1: 'Amber' } },
        { group: 'Display', name: 'Clock', address: '0x012000', mask: '0x08', values: { 0: '12-hour', 1: '24-hour' } },
        { group: 'Audio', name: 'Welcome volume', address: '0x012004', width: 2, order: 'big' }
    ]
};
const files = ["S20C012000081824F0003CAA01B7\r\nS206013000771041\r\n", "S20C012000091826F0004BAA01A5\r\nS206013001105562\r\n"];

const mapText = JSON.stringify(sourceMap, null, 2) + '\n';
function snapshots() {
    const map = Fields.parseMap(Buffer.from(mapText));
    map.sha256 = digest(mapText);
    const images = files.map((text, i) => {
        const bytes = Buffer.from(text);
        const info = { name: cafd + '.ncd', origin: 'App inbox / ' + (i ? 'After' : 'Before'),
            cafd, sha256: digest(bytes), bytes: bytes.length, format: 'srecord' };
        return Object.assign(N.decode(bytes), { cafd, info });
    });
    return { before: images[0], after: images[1], map };
}

module.exports = { snapshots, mapText, name: cafd + '.ncd', before: files[0], after: files[1] };
