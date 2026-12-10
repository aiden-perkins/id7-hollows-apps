'use strict';

const { hex, NRC, replyTo } = require('./kit/diag');

function bytes(data) {
    return Array.from(data, (byte) => hex(byte)).join(' ');
}

// One transaction on Sol's existing serialized transport. Keep the raw evidence even when
// a subsequent release or default-session request succeeds.
async function exchange(exterior, ecu, sid, data, label, logSuccess = true) {
    const request = bytes([sid].concat(data));
    const prefix = 'Sol ' + label + ' ECU=0x' + hex(ecu) + ' request=' + request;
    const matches = replyTo(sid, data);
    let reply, issue, nrc, otherAck;
    let pending = false;
    try {
        reply = await exterior.request(ecu, sid, data, 1500, (frame) => {
            if (matches(frame)) return true;
            // A delayed release can echo the same DID as a new adjustment.
            if (sid === 0x2f && frame[0] === 0x6f && frame[1] === data[0] && frame[2] === data[1]) otherAck = frame;
            return false;
        }, () => {
            if (!pending) exterior.log.info(prefix + ' · NRC 0x78 (response pending)');
            pending = true;
        });
        if (reply === undefined) issue = 'request skipped';
        else if (reply === null) {
            if (pending) issue = 'timeout after NRC 0x78 (response pending)';
            else issue = otherAck ? 'timeout waiting for matching acknowledgment' : 'timeout waiting for reply';
        }
        else if (reply[0] === 0x7f) {
            nrc = reply[2];
            issue = nrc === undefined ? 'incomplete negative reply' :
                'NRC 0x' + hex(nrc) + ' (' + (NRC[nrc] || 'request refused') + ')';
        }
    } catch (error) {
        issue = 'transport error';
        exterior.log.warn(prefix + ' error=' + String(error && error.message || error));
        return { issue };
    }
    if (otherAck) exterior.log.warn(prefix + ' ignored echo=' + bytes(otherAck));
    if (issue) exterior.log.warn(prefix + ' final reply=' + (reply ? bytes(reply) : 'none') + ' · ' + issue);
    else if (logSuccess || pending) exterior.log.info(prefix + ' reply=' + bytes(reply));
    if (nrc === 0x13) issue += ' · ' + request + ' → ' + bytes(reply);
    return { reply, issue, nrc, skipped: reply === undefined };
}

const CHANNEL_STATUS = [0xd6, 0xdb];

// FLM_KANAL_ERGEBNISSE contains 15 five-byte records. Current is big-endian mA.
function headlightChannels(reply) {
    if (reply.length < 3 + 15 * 5) return null;
    const channels = [];
    for (let i = 0; i < 15; i++) {
        const offset = 3 + i * 5;
        const pwm = reply[offset], current = reply[offset + 1] * 256 + reply[offset + 2];
        channels.push(pwm <= 100 && current !== 0xffff ? { pwm, current } : null);
    }
    return channels;
}

function headlightReadout(reply, previous) {
    const readings = headlightChannels(reply);
    if (!readings) return { summary: 'short reply (' + reply.length + ' bytes)' };
    const channels = readings.map((v) => v && (v.pwm + '%/' + v.current + 'mA'));
    const active = [], changed = [];
    let comparable = 0;
    channels.forEach((value, i) => {
        if (value !== null && readings[i].pwm > 0 && readings[i].current > 0) active.push(i + 1);
        if (previous && value !== null && previous[i] !== null) {
            comparable++;
            if (previous[i] !== value) changed.push(i + 1);
        }
    });
    const valid = channels.filter((value) => value !== null).length;
    if (!valid) return { summary: 'no valid channels' };
    const count = comparable || valid;
    const ids = comparable ? changed : active;
    const list = ids.length > 5 ? ids.length + ' channels' : ids.join(',') || 'none';
    return { channels, summary: (comparable ? 'changed ' : 'active ') + list + (count < 15 ? ' (' + count + '/15)' : '') };
}

module.exports = { bytes, exchange, CHANNEL_STATUS, headlightChannels, headlightReadout };
