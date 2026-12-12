'use strict';

// Generated in memory. No vehicle captures, VINs or BMW file payloads.
const path = require('node:path');
const { root } = require('./test-ui.cjs');
const { profiles, variants } = require(path.join(root, 'revisions'));
const { readNcd, identityBytes } = require(path.join(root, 'coding-read'));
const N = require(path.join(root, 'ncd'));

function mockRead(family, overrides, addr) {
    const profile = profiles.find(p => p.cafd.slice(9, 13) === family.toUpperCase());
    const cafd = profile.cafd;
    const unit = { addr: addr || profile.addresses[0], sgbd: variants[addr || profile.addresses[0]][0] };
    const blocks = new Map(profile.blocks.map(([did, size]) => [did, Buffer.alloc(size)]));
    blocks.set(profile.identityDid, Buffer.concat([Buffer.from([5]), identityBytes(profile)]));
    const set = (at, n) => {
        const data = blocks.get(at >>> 8);
        if (!data || (at & 255) >= data.length) throw new Error('Test data outside ' + cafd);
        data[at & 255] = n;
    };
    for (const [a, n] of Object.entries(overrides || {})) set(Number(a), n);
    const answer = did => blocks.has(did) ? [0x62, did >>> 8, did & 255, ...blocks.get(did)] : [0x7f, 0x22, 0x31];
    const raw = () => readNcd({ read: async (addr, did) => answer(did) }, unit, profile, () => true);
    const image = () => ({ cafd, headerCafd: cafd, format: 'srecord', info: { cafd, name: cafd + '.ncd' },
        spans: Array.from(blocks, ([did, bytes]) => ({ start: did * 256, bytes })) });
    const read = fresh => ({ image: image(), addr: unit.addr, fresh: !!fresh });
    return { cafd, unit, profile, blocks, answer, set, raw, image, read };
}

const body = (amount = 80) => mockRead('7083', { 0x311000: 0x1e, 0x311001: amount, 0x311005: 1,
    0x311002: 4, 0x314202: 0x80, 0x321000: 0x57, 0x321001: 2, 0x322107: 4, 0x322108: 1,
    0x32210b: 4, 0x32210c: 5, 0x345000: 4 });
const hu = () => mockRead('3e52', { 0x300200: 0x82, 0x300201: 25, 0x300031: 3, 0x300805: 2, 0x300800: 0x20,
    0x300014: 0x86, 0x30001c: 0x18, 0x300023: 2, 0x300008: 3 });

function submit(data, reads, folder = 'Test') {
    const { Library } = require(path.join(root, 'library'));
    const { Garage } = require(path.join(root, 'garage'));
    const lib = new Library(data);
    const garage = new Garage(lib);
    return Promise.all(reads.map(async r => {
        const raw = await r.raw();
        const img = N.decode(raw);
        if (img.headerCafd !== r.cafd) throw new Error('Wrong test identity.');
        return lib.archive(r.cafd + '.ncd', raw, 'App inbox / ' + folder).info;
    })).then(files => garage.save(garage.fromFiles(files)));
}

module.exports = { mockRead, body, hu, submit };
