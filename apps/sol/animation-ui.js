'use strict';

const G = require('./kit/gauges');
const { listSheet, cardSheet } = require('./kit/sheet');
const { FUNCTIONS, LABELS, POSITIONS, NAMES, OPTIONS, DURATIONS, positionLabel, frontPair } = require('./patterns');

function choices(title, schema, get, set) {
    const display = (key) => {
        const row = schema.find((s) => s.key === key);
        const selected = row.options.find(([value]) => value === get(key));
        return selected ? selected[1] : 'Unavailable';
    };
    return listSheet({ schema, get, set, display }, title);
}

function optionKeys(exterior, id) {
    if (exterior.strobe.kind !== 'fn') return id === 'show' ? ['nativeShowRate'] : ['nativeRate'];
    if (id === 'cop') return ['accent'];
    if (id === 'show') return ['scene'];
    return ['lamp', 'width', 'interval', 'burst'];
}

function modeSheet(exterior, id) {
    const schema = optionKeys(exterior, id).map((key) => {
        const row = Object.assign({ key, type: 'choice' }, OPTIONS[key]);
        if (key === 'lamp' && !frontPair(exterior.observed.fog)) row.options = row.options.filter(([value]) => value !== 'fog');
        return row;
    });
    return choices(NAMES[id] + ' settings', schema, (key) => exterior.options[key], (key, value) => exterior.setOption(key, value));
}

function beatSheet(exterior, index) {
    const lamps = [['', 'Pause']].concat(FUNCTIONS.filter(([id]) => exterior.observed[id]));
    const schema = [
        { key: 'lamp', type: 'choice', label: 'Lamp', options: lamps },
        { key: 'ms', type: 'choice', label: 'Beat duration', options: DURATIONS.map((ms) => [ms, ms + ' ms']) },
    ];
    return choices('Beat ' + (index + 1), schema, (key) => exterior.sequence[index][key],
        (key, value) => exterior.setBeat(index, key, value));
}

function lampCheckSheet(ctx, exterior) {
    const root = listSheet({ schema: [] }, 'Check lamps', { extra: () => FUNCTIONS.map(([id, label]) => ({
        label, value: () => positionLabel(exterior.observed[id]), open: () => observe(id, label),
    })) });

    function observe(id, label) {
        const controller = exterior.observationKey();
        let pending = false, ready = false, mask = 0, message = '';
        const current = () => ctx.display.sheet === root && root.child === card && ctx.display.canSheet() && ctx.ui.isVisible('MAIN') &&
            (!ctx.ui.hasFocus || ctx.ui.hasFocus('MAIN')) && controller === exterior.observationKey();
        const flash = async () => {
            if (pending || !current() || exterior.checkReason()) return;
            pending = true;
            ready = false;
            mask = 0;
            try {
                ready = await exterior.checkLamp(id, current);
                message = ready ? '' : exterior.note || 'The lamp check did not finish';
            } finally { pending = false; }
        };
        const save = () => {
            if (!ready || !current()) return;
            if (exterior.recordLamp(id, mask)) return 'close';
        };
        const card = cardSheet({
            title: 'Check lamps', heading: label, subtitle: () => 'Saved · ' + positionLabel(exterior.observed[id]),
            note: () => pending ? 'Watch the exterior lamps' : ready ? 'Select every corner that lit, then save.' :
                [message, exterior.checkReason()].filter(Boolean).join(' · ') || 'Watch this function from outside the parked car.',
            actions: () => {
                if (pending) return [];
                if (!ready) return exterior.checkReason() ? [] : [{ label: 'Flash once', run: flash }];
                const corners = POSITIONS.map(([bit, name]) => ({
                    label: (mask & bit ? '[x] ' : '') + name, primary: !!(mask & bit), run: () => { mask ^= bit; },
                }));
                return corners.concat([{ label: mask ? 'Save' : 'Save no light', run: save }]);
            },
        });
        return card;
    }
    root.onClose = () => {
        if (exterior.job && exterior.job.kind === 'lampCheck') exterior.stop('Lamp check closed');
    };
    return root;
}

function editor(cv, theme, data, button) {
    const { exterior } = data;
    const locked = exterior.active || exterior.busy;
    cv.text('Custom sequence', 32, 95, 33, theme.text, { font: 'bold' });
    button(1100, 55, 190, 50, 'Back', () => data.sequencePage(false), 'sequence-back');
    button(1300, 55, 270, 50, 'Use custom', () => {
        exterior.setOption('scene', 'custom');
        data.sequencePage(false);
    }, 'sequence-use', false, locked);
    exterior.sequence.forEach((beat, i) => {
        const x = 30 + i % 4 * 388, y = 127 + Math.floor(i / 4) * 68;
        const label = (i + 1) + ' · ' + (LABELS.get(beat.lamp) || 'Pause') + ' · ' + beat.ms + ' ms';
        button(x, y, 376, 48, label, () => data.openSheet(beatSheet(exterior, i)), 'sequence-beat-' + i, !!beat.lamp, locked);
    });
    const available = FUNCTIONS.some(([id]) => exterior.observed[id]);
    cv.text(available ? 'Select a beat to change its lamp or duration.' : 'Check lamps to add a visible function to a beat.',
        32, 429, 23, theme.dim);
}

function exteriorAnimations(cv, theme, data, lampButton) {
    const { exterior, act } = data;
    const button = (x, y, w, h, label, run, key, selected, disabled) =>
        lampButton(cv, theme, x, y, w, h, label, disabled ? null : act(run), key, selected);
    if (data.state.sequencePage) return editor(cv, theme, data, button);
    const locked = exterior.active || exterior.busy, timed = exterior.scanned && exterior.strobe.kind === 'fn';
    Object.keys(NAMES).forEach((id, i) => {
        const x = 30 + i * 518, active = exterior.pattern === id, plan = exterior.plan(id);
        G.panel(cv, theme, x, 54, 504, 298, plan.title);
        const reason = plan.reason || exterior.blocked(exterior.jobKind(plan));
        const caption = reason || plan.detail;
        const lines = [''];
        for (const word of caption.split(' ')) {
            const last = lines.length - 1, line = lines[last] ? lines[last] + ' ' + word : word;
            if (cv.textWidth(line, 21) > 448 && lines[last]) lines.push(word);
            else lines[last] = line;
        }
        lines.forEach((line, n) => cv.text(line, x + 24, 146 + n * 25, 21, theme.dim));
        button(x + 24, 205, 456, 50, 'Settings', () => data.openSheet(modeSheet(exterior, id)),
            'pattern-options-' + id, false, locked || !exterior.scanned || !exterior.strobe.kind);
        const label = active ? exterior.patternState() : 'Start';
        button(x + 24, 274, 456, 52, label, () => exterior.setPattern(id, !active),
            'pattern-' + id, active, !active && (locked || !!reason || !exterior.scanned));
    });
    button(30, 380, 332, 52, 'Detect lamps', () => exterior.detect(), 'detect-effects', false, locked || !!exterior.blocked('scan'));
    if (timed) {
        button(380, 380, 332, 52, 'Check lamps', data.openLampCheck, 'check-effects', false, locked);
        button(730, 380, 370, 52, 'Edit 16 beats', () => data.sequencePage(true), 'edit-sequence', false, locked);
    } else if (exterior.strobe.head && !exterior.strobe.high) {
        button(380, 380, 350, 52, 'Learn high beams', () => exterior.learn(), 'learn-high', false, locked || !!exterior.blocked('learn'));
    }
}

module.exports = { exteriorAnimations, lampCheckSheet };
