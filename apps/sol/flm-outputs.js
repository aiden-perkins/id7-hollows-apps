'use strict';

const { exchange, CHANNEL_STATUS, headlightChannels } = require('./output-diagnostics');

const ASSIGNMENTS = [0xd9, 0xfc];
const ROUTINE = [0xa5, 0x4b];
const HOLD_SECONDS = 5;
const HOLD_MS = HOLD_SECONDS * 1000;
const RENEW_MS = HOLD_MS / 2;
const nowMs = () => process.uptime() * 1000;

// FLM02_L/R RES_0xD9FC_D has three blocks of 23 assignments: LED outputs, binning inputs and NTC inputs.
// The LED block uses tenths of a channel. The ranges follow Sol's left/right output pairs.
const LED_RANGES = [[0, 4], [14, 18], [19, 20], [4, 14]];

function lampChannels(assignments, id) {
    const [start, end] = LED_RANGES[Math.floor((id - 1) / 2)];
    const channels = new Set(assignments.slice(start, end));
    channels.delete(0);
    if (!channels.size) return null;
    // A physical channel shared with any other function cannot be controlled individually.
    if (assignments.some((ch, i) => (i < start || i >= end) && channels.has(ch))) return null;
    return Array.from(channels);
}

class FlmOutputs {
    constructor(exterior, ecu, name) {
        this.exterior = exterior;
        this.ecu = ecu;
        this.name = name;
        this.open = false;
        this.held = new Map();
    }

    async read(did, label, logSuccess = true) {
        const result = await exchange(this.exterior, this.ecu, 0x22, did, this.name + ' ' + label, logSuccess);
        if (result.issue) throw new Error(this.name + ' ' + label + ' · ' + result.issue);
        return result.reply;
    }

    async readChannels(label, logSuccess) {
        const reply = await this.read(CHANNEL_STATUS, label, logSuccess);
        const channels = headlightChannels(reply);
        if (!channels) throw new Error(this.name + ' · incomplete channel readings');
        return channels;
    }

    async openSession(actions) {
        const label = this.name + ' open session for ' + actions;
        const result = await exchange(this.exterior, this.ecu, 0x10, [0x03], label);
        // A missing acknowledgment can still leave a session open.
        this.open = !result.skipped && result.nrc === undefined;
        if (result.issue) throw new Error(label + ' · ' + result.issue);
        const reply = await this.read(ASSIGNMENTS, 'LED assignments for ' + actions);
        if (reply.length !== 3 + 69) throw new Error(this.name + ' · incomplete or unfamiliar LED assignments');
        const assignments = Array.from(reply.slice(3, 3 + 23), (raw) => raw === 0xff ? 0 : raw / 10);
        if (assignments.some((ch) => !Number.isInteger(ch) || ch < 0 || ch > 15)) {
            throw new Error(this.name + ' · unrecognized LED channel assignment');
        }
        this.assignments = assignments;
    }

    remaining() {
        let expires = Infinity;
        for (const hold of this.held.values()) expires = Math.min(expires, hold.expires);
        return expires - nowMs();
    }

    holds(id, on) {
        const hold = this.held.get(id);
        return hold && hold.on === on && hold.expires > nowMs();
    }

    async release() {
        if (!this.open) return;
        if (this.held.size) {
            // A54B stop has no channel selector. It returns the whole side to the car.
            const stop = await exchange(this.exterior, this.ecu, 0x31, [0x02].concat(ROUTINE), this.name + ' release channels');
            if (!stop.issue) this.held.clear();
        }
        const end = await exchange(this.exterior, this.ecu, 0x10, [0x01], this.name + ' end output session');
        if (end.issue) return this.name + (this.held.size ? ' release unconfirmed' : ' session end unconfirmed') + ' · ' + end.issue;
        this.open = false;
        this.held.clear();
    }

    async apply(lamp, current) {
        const previous = this.held.get(lamp.id);
        const sent = nowMs();
        if (previous && previous.on === lamp.on && previous.expires - sent > RENEW_MS) return;
        const hold = { on: lamp.on, expires: sent + HOLD_MS };
        const deadline = Math.min(hold.expires, previous ? previous.expires : Infinity);
        // An interrupted multi-channel write needs cleanup or a full reapplication.
        const partial = { on: previous && previous.on === lamp.on ? lamp.on : undefined, expires: deadline };
        for (const channel of lamp.channels) {
            if (!current()) return;
            if (nowMs() >= deadline) throw new Error(this.name + ' · ' + lamp.action + ' hold expired');
            const data = [0x01].concat(ROUTINE, [channel, lamp.on ? 100 : 0, HOLD_SECONDS]);
            const result = await exchange(this.exterior, this.ecu, 0x31, data, this.name + ' ' + lamp.action + ' ch ' + channel,
                !previous || previous.on !== lamp.on);
            if (!result.skipped && result.nrc === undefined) this.held.set(lamp.id, partial);
            if (result.issue) throw new Error(this.name + ' ' + lamp.action + ' ch ' + channel + ' · ' + result.issue);
            if (nowMs() >= deadline) throw new Error(this.name + ' · ' + lamp.action + ' hold expired');
        }
        this.held.set(lamp.id, hold);
    }

    feedback(lamps, readings) {
        let mismatch;
        for (const lamp of lamps) {
            const states = lamp.channels.map((ch) => {
                const v = readings[ch - 1];
                if (v && v.pwm > 0 && v.current > 0) return 1;
                if (v && v.pwm === 0 && v.current === 0) return 0;
            });
            const state = states.every((s) => s === states[0]) ? states[0] : undefined;
            this.exterior.outputReadings.set(lamp.id, { source: 'FLM2', state });
            const i = states.findIndex((s) => s !== Number(lamp.on));
            if (i >= 0 && !mismatch) {
                const ch = lamp.channels[i], v = readings[ch - 1];
                mismatch = this.name + ' ' + lamp.action + ' · ch ' + ch + ' reported ' +
                    (v ? v.pwm + '% / ' + v.current + ' mA' : 'invalid PWM or current');
            }
        }
        return mismatch;
    }

    async sync(job, wanted, lamps) {
        const current = () => !job.cancelled && !this.exterior.blocked() && job.wanted === wanted;
        if (this.open && (!lamps.length || Array.from(this.held.keys()).some((id) => !wanted.has(id)))) {
            // Reconfirm siblings after the side-wide stop and reapplication.
            job.confirmed = new Map(job.confirmed);
            for (const id of this.held.keys()) job.confirmed.delete(id);
            this.exterior.changed();
            const issue = await this.release();
            if (issue) throw new Error(issue);
        }
        if (!lamps.length || !current()) return;
        const actions = lamps.map((lamp) => lamp.action).join(', ');
        if (!this.open) await this.openSession(actions);
        if (!current()) return;
        for (const lamp of lamps) {
            lamp.channels = lampChannels(this.assignments, lamp.id);
            if (!lamp.channels) throw new Error(this.name + ' · ' + lamp.action + ' has no individually assigned channel');
        }
        if (lamps.some((lamp) => !this.held.has(lamp.id))) {
            const readings = await this.readChannels('channel feedback before ' + actions);
            for (const lamp of lamps) {
                if (lamp.channels.some((ch) => !readings[ch - 1])) throw new Error(this.name + ' · ' + lamp.action + ' has incomplete feedback');
            }
        }
        for (const lamp of lamps) await this.apply(lamp, current);
        if (!current()) return;
        const label = 'readback ' + actions;
        let mismatch = this.feedback(lamps, await this.readChannels(label, job.confirmed !== wanted));
        if (mismatch && current()) {
            await this.exterior.wait(job, 150);
            if (current()) mismatch = this.feedback(lamps, await this.readChannels(label, true));
        }
        if (mismatch && current()) throw new Error(mismatch);
    }
}

module.exports = { FlmOutputs, RENEW_MS };
