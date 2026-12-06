'use strict';

const { flashTicks } = require('./strobe');
const { LABELS } = require('./patterns');

// Same rolling window and rest ledger as the upstream headlight and controller shows.
const BUDGET_MS = 120000, WINDOW_MS = 600000;
function cooldownMs(strobe, duration) {
    const now = strobe.now(), from = now - WINDOW_MS;
    let resume = strobe.restUntil || 0;
    let excess = strobe._flashedLately() + duration + 4000 - BUDGET_MS;
    for (const [start, end] of strobe.runs || []) {
        if (excess <= 0) break;
        const first = Math.max(start, from);
        if (end <= first) continue;
        const expire = Math.min(excess, end - first);
        resume = Math.max(resume, first + expire + WINDOW_MS);
        excess -= expire;
    }
    return Math.max(0, resume - now);
}

async function playBeats(exterior, job, plan, duration, once) {
    const strobe = exterior.strobe, start = strobe.now(), deadline = start + duration;
    const used = new Set();
    const allowed = () => !job.cancelled && !exterior.blocked(job.kind);
    let count = 0, replyMs = 0, firstPulse = null, ok = false;
    try {
        if (!await strobe._sessions(0x03)) throw new Error('Body controller declined lamp control');
        let lastCommand = strobe.now(), heatChecked = null;
        while (allowed() && strobe.now() < deadline) {
            if (heatChecked === null || strobe.now() - heatChecked >= 10000) {
                const hot = await strobe._hottest();
                if (hot !== null && hot >= 90) throw new Error('Headlights are hot (' + hot + ' °C)');
                heatChecked = strobe.now();
            }
            const at = strobe.now(), index = plan.nextBeat || 0, beat = plan.beats[index];
            if (at >= deadline || !allowed()) break;
            let ms = beat.ms;
            if (beat.lamp) {
                // A lost acknowledgement can still have lit the lamp.
                used.add(beat.lamp);
                const reply = await strobe._fn(beat.lamp, flashTicks(beat.pulse));
                if (reply !== true) throw new Error(LABELS.get(beat.lamp) + ' pulse failed (' + reply + ')');
                count++;
                lastCommand = strobe.now();
                replyMs += lastCommand - at;
                if (firstPulse === null) firstPulse = lastCommand;
                else if (lastCommand > firstPulse) job.pulsesPerSecond = (count - 1) * 1000 / (lastCommand - firstPulse);
                // Leave a dark interval even on links faster than the requested pulse.
                ms = Math.max(ms, beat.pulse + 20);
            } else if (at - lastCommand >= 2000) {
                const keep = await strobe._ask(strobe.sides[0], 0x3e, [0]);
                if (!keep || keep[0] !== 0x7e) throw new Error('Lamp session keepalive failed');
                lastCommand = strobe.now();
            }
            // A long custom sequence can span several run windows.
            plan.nextBeat = (index + 1) % plan.beats.length;
            if (!job.started) { job.started = true; exterior.changed(); }
            await exterior.wait(job, Math.min(at + ms, deadline) - strobe.now());
            if (once) break;
        }
        ok = !!job.started && allowed();
    } catch (e) {
        if (!job.cancelled) exterior.note = e.message || String(e);
    } finally {
        job.finishing = true;
        exterior.changed();
        try {
            for (const lamp of used) {
                if (await strobe._fn(lamp, 0) === true) exterior.unconfirmedFunctions.delete(lamp);
                else {
                    exterior.unconfirmedFunctions.add(lamp);
                    exterior.note = LABELS.get(lamp) + ' release was not confirmed';
                    ok = false;
                }
            }
        } finally {
            if (!await exterior.closeSession()) { exterior.note = 'End of lamp control was not confirmed'; ok = false; }
            if (used.size || job.started) strobe._rest(start);
            const replyTime = count ? ', average reply ' + Math.round(replyMs / count) + ' ms' : '';
            exterior.log.info('Sol ' + job.label + ': ' + count + ' acknowledged pulses in ' + (strobe.now() - start) + ' ms' + replyTime);
        }
    }
    return ok && allowed();
}

module.exports = { cooldownMs, playBeats };
