'use strict';
const { variants, profiles } = require('./revisions');

// Historical address/SGBD pairs narrow the search only. The reader matches
// the eight-byte identity before and after reading exact-width data groups.
const byRevision = new Map(profiles.map(profile => [profile.cafd, profile]));

function variantFor(unit) {
    const entry = variants[unit.addr];
    return entry && entry[0] === unit.sgbd ? entry[1] : null;
}

function profilesFor(unit) {
    return variantFor(unit) ? profiles.filter(p => p.addresses.includes(unit.addr)) : [];
}

function profileForCafd(cafd) { return byRevision.get(cafd) || null; }

function moduleFor(cafd) {
    const p = byRevision.get(cafd);
    return p ? variants[p.addresses[0]][1] : null;
}

module.exports = { variantFor, profilesFor, profileForCafd, moduleFor };
