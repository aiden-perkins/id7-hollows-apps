'use strict';

const crypto = require('crypto');
const N = require('./ncd');
const Fields = require('./fields');
const Ambient = require('./ambient');
const Body = require('./body-map');
const Equipment = require('./equipment-map');
const Cluster = require('./cluster-map');
const Accessories = require('./accessories-map');
const PowerAudio = require('./power-audio-map');
const Driving = require('./driving-map');
const Retrofit = require('./retrofit-map');
const Headlights = require('./headlight-map');
const Infotainment = require('./infotainment-map');
const Comfort = require('./comfort-map');
const { profileForCafd, moduleFor } = require('./coding-profiles');
const { identityBytes } = require('./coding-read');

const catalogs = [Body, Equipment, Cluster, Accessories, PowerAudio, Driving, Retrofit, Headlights, Infotainment, Comfort];
const builtins = [].concat(...catalogs);
const revisions = new Set([Ambient.BDC, Ambient.RAM].concat(builtins.map(m => m.cafd)));

// The filename, S0 record and the bytes within the coding data must agree.
// A nearby software version, similar group name or common ECU address cannot
// establish a storage location. Check group widths independently as well.
function identified(image) {
    if (!image || image.format !== 'srecord' || !image.cafd || image.headerCafd !== image.cafd) return false;
    const profile = profileForCafd(image.cafd);
    if (!profile) return true; // Only explicitly supplied maps can describe other revisions.
    const span = image.spans.find(s => s.start === profile.identityDid * 256 && s.bytes.length === 8);
    if (!span) return false;
    const bytes = span.bytes;
    return bytes[0] === 5 && identityBytes(profile).every((b, i) => b === bytes[i + 1]);
}

function guardValue(image, { address, mask, width = 1 }) {
    const profile = profileForCafd(image.cafd);
    const start = Math.floor(address / 256) * 256;
    const block = profile && profile.blocks.find(([did]) => did * 256 === start);
    if (!block || !image.spans.some(s => s.start === start && s.bytes.length === block[1])) return null;
    const bytes = N.read(image, address, width);
    if (address + width > start + block[1] || bytes.includes(null)) return null;
    const raw = bytes.reduce((n, b) => n * 256 + b, 0);
    return (raw & mask) / (mask & -mask);
}

function guardIssue(image, tests, planned) {
    if (!tests) return '';
    for (const test of [].concat(tests)) {
        const { address, mask, values, reason, width = 1, speakerLayout, selector } = test;
        const original = guardValue(image, test);
        if (original === null) return 'Incomplete equipment reading';
        const companion = selector && planned && planned.find(p => (p.feature === selector || p.selector === selector) &&
            p.field.at === address && p.field.mask === mask && p.field.width === width);
        const value = companion ? companion.number : original;
        if (!values.includes(value))
            return reason || 'Equipment could not be confirmed';
        if (speakerLayout) {
            const table = Ambient.speakers(image);
            if (!table || !table.known) return reason;
        }
    }
    return '';
}

function builtInMap(image, ownerOnly) {
    if (!identified(image)) return null;
    const profile = profileForCafd(image.cafd);
    if (!profile) return null;
    const valid = new Set(profile.blocks.filter(([did, size]) =>
        image.spans.some(s => s.start === did * 256 && s.bytes.length === size)).map(b => b[0]));
    const fields = [], tables = [];
    for (const map of builtins) {
        if (image.cafd !== map.cafd || moduleFor(map.cafd) !== map.module) continue;
        for (const f of map.fields) {
            if (f.profileOnly && !ownerOnly) continue;
            const did = Math.floor(Number(f.address) / 256);
            if (!valid.has(did)) continue;
            const field = Object.assign({ module: map.module, evidence: map.evidence }, f);
            if (f.table) tables.push(Fields.profileTable(field));
            else fields.push(field);
        }
    }
    const ambient = Ambient.mapFor(image);
    if (ambient) {
        const owners = new Map(Ambient.featuresFor(image).map(f => [f.field, f]));
        for (const field of ambient.fields) {
            const owner = owners.get(field.name);
            if (owner) Object.assign(field, { id: owner.id, module: 'BDC_BODY3', evidence: owner.references,
                basis: 'Preset index and color library in this read' });
            fields.push(field);
        }
    }
    let vectors = [], layout = [], namesWarning;
    if (!ownerOnly) {
        try {
            const community = require('./function-index').lookup(image, fields);
            fields.push(...community.fields);
            vectors = community.vectors;
            layout = community.layout || [];
        } catch (error) { namesWarning = 'Community name pack unavailable.'; }
    }
    if (!fields.length && !vectors.length && !layout.length && !tables.length) return null;
    const raw = JSON.stringify({ schema: 1, cafd: image.cafd, fields, tables: tables.length ? tables : undefined });
    const map = fields.length ? Fields.parseMap(raw) : { cafd: image.cafd, fields: [] };
    map.vectors = vectors;
    if (ambient && ambient.tables) map.tables = ambient.tables;
    map.layout = layout;
    map.namesWarning = namesWarning;
    map.fields.forEach((f, i) => {
        const source = fields[i];
        if (source.id) f.owner = source;
        if (source.community) f.community = source.community;
    });
    map.fields.push(...tables);
    map.sha256 = crypto.createHash('sha256').update(raw).digest('hex');
    map.builtin = true;
    return map;
}

// Retain old file drafts against their exact imported definitions. Customize
// can additionally use explicit owner associations in a supplied map.
function forOwner(image, supplied) {
    if (!identified(image)) return [];
    const extra = supplied && supplied.fields.filter(f => f.owner) || [];
    const standard = builtInMap(image, true);
    // A raw location without value labels provides no built-in choices.
    // Keep an explicit local owner mapping usable in that case.
    const fields = standard ? standard.fields.filter(f => f.owner && !(f.owner.inspectOnly &&
        extra.some(e => e.owner.id === f.owner.id))) : [];
    return fields.concat(extra.filter(e => !fields.some(f => f.owner.id === e.owner.id)));
}

module.exports = { identified, builtInMap, forOwner, guardIssue, guardValue, revisions, builtins,
    extras: [].concat(...catalogs.map(m => m.extras || [])) };
