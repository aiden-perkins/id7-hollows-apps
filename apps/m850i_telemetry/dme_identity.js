'use strict';

// N63T3 calibration recorded in the M850i BM3 logs. The owner's SVT contains
// the same SWFL and SWFK records on both engine computers.
const M850I_CALIBRATION = 'V4C9J7N6B';

// BMW SVK_STANDARD (F101): status, count, programming date / optional fields,
// then exactly count eight-byte process-class/ID/version records.
function matchesSoftware(bytes) {
    if (bytes.length < 7) return false;
    const count = bytes[2] * 256 + bytes[3], start = bytes.length - 8 * count;
    if (!count || start < 7) return false;
    const records = new Set();
    for (let pos = start; pos < bytes.length; pos += 8) {
        records.add(Buffer.from(bytes.slice(pos, pos + 8)).toString('hex'));
    }
    return records.has('0800004963465006') && records.has('0d00007945465098');
}

function calibrationIds(reply) {
    const count = reply[2];
    if (reply[0] !== 0x49 || reply[1] !== 0x04 || !count || reply.length !== 3 + count * 16) return [];
    const ids = [];
    for (let pos = 3; pos < reply.length; pos += 16) {
        ids.push(Buffer.from(reply.slice(pos, pos + 16)).toString('latin1').replace(/[\x00 ]+$/, ''));
    }
    return ids;
}

module.exports = { M850I_CALIBRATION, matchesSoftware, calibrationIds };
