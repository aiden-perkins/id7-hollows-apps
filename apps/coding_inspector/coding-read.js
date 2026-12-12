'use strict';
const N = require('./ncd');
const { profilesFor } = require('./coding-profiles');

function identityBytes(profile) {
    const parts = profile.cafd.split('_');
    return Buffer.concat([Buffer.from(parts[1], 'hex'), Buffer.from(parts.slice(2).map(Number))]);
}

async function readBlock(link, unit, did, active, allowAbsent) {
    const label = 'Block ' + N.hex(did, 4);
    if (!active()) throw new Error('Coding read interrupted.');
    const reply = await link.read(unit.addr, did, 2000);
    if (!active()) throw new Error('Coding read interrupted.');
    if (!reply) throw new Error(label + ' timed out.');
    if (reply.length === 3 && reply[0] === 0x7F && reply[1] === 0x22) {
        if (allowAbsent && reply[2] === 0x31) return null;
        throw new Error(label + ' refused by ECU (0x' + N.hex(reply[2]) + ').');
    }
    if (reply.length < 3 || reply[0] !== 0x62 || reply[1] !== (did >>> 8) || reply[2] !== (did & 255))
        throw new Error(label + ' returned an unexpected response.');
    return Buffer.from(reply.slice(3));
}

async function confirms(link, unit, profile, active) {
    const bytes = await readBlock(link, unit, profile.identityDid, active, true);
    if (bytes === null) return false;
    if (bytes.length !== 8 || bytes[0] !== 0x05) throw new Error('Unexpected CAFD identity record.');
    return bytes.slice(1).equals(identityBytes(profile));
}

async function readableProfiles(link, unit, active) {
    const matches = [], errors = [];
    for (const profile of profilesFor(unit)) {
        try {
            if (await confirms(link, unit, profile, active)) matches.push(profile);
        } catch (error) {
            if (!active()) throw error;
            errors.push(error.message);
            if (link.silent(unit.addr)) break;
        }
    }
    return { matches, errors };
}

// E-Sys NCD encoding observed in the saved reads: S0 CAFD identity, up to 32
// bytes per S2 within its own group, then S5 with the number of data records.
function record(type, address, width, data) {
    const bytes = Buffer.alloc(1 + width + data.length + 1);
    bytes[0] = bytes.length - 1;
    bytes.writeUIntBE(address, 1, width);
    data.copy(bytes, 1 + width);
    let sum = 0;
    for (const byte of bytes) sum += byte;
    bytes[bytes.length - 1] = (~sum) & 255;
    return 'S' + type + bytes.toString('hex').toUpperCase();
}

async function readNcd(link, unit, profile, active, discovery) {
    if (!profilesFor(unit).includes(profile)) throw new Error('Unknown coding layout for this ECU.');
    // Discovery may skip a profile that is absent at the first check.
    // Every subsequent mismatch means a read was interrupted.
    if (!await confirms(link, unit, profile, active)) {
        if (discovery) return null;
        throw new Error('CAFD revision changed. Refresh this ECU.');
    }
    const identity = identityBytes(profile);
    const lines = [record(0, 0, 2, identity)];
    for (const [did, length, optional] of profile.blocks) {
        const data = await readBlock(link, unit, did, active, optional === true);
        if (data === null) continue;
        if (data.length !== length)
            throw new Error('Block ' + N.hex(did, 4) + ' returned ' + data.length + ' of ' + length + ' expected bytes.');
        if (did === profile.identityDid && (data[0] !== 0x05 || !data.slice(1).equals(identity)))
            throw new Error('CAFD identity changed during the read.');
        for (let start = 0; start < data.length; start += 32)
            lines.push(record(2, did * 256 + start, 3, data.slice(start, start + 32)));
    }
    if (!await confirms(link, unit, profile, active)) throw new Error('CAFD revision changed. Refresh this ECU.');
    lines.push(record(5, lines.length - 1, 2, Buffer.alloc(0)));
    return Buffer.from(lines.join('\n') + '\n', 'ascii');
}

module.exports = { readableProfiles, readNcd, identityBytes, confirms };
