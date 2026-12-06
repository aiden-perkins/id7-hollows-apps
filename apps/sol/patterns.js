'use strict';

const FUNCTIONS = [
    ['high', 'High beams'], ['fog', 'Front fog lamps'], ['cornL', 'Left cornering'], ['cornR', 'Right cornering'],
    ['indL', 'Left indicator'], ['indR', 'Right indicator'], ['parkL', 'Left parking'], ['parkR', 'Right parking'],
    ['brake', 'Brake lamps'], ['reverse', 'Reverse lamps'], ['rearFog', 'Rear fog lamp'],
];
const LABELS = new Map(FUNCTIONS);
const POSITIONS = [[1, 'Front left'], [2, 'Front right'], [4, 'Rear left'], [8, 'Rear right']];
const FRONT = 3, REAR = 12, LEFT = 5, RIGHT = 10;
const SIDE_LAMPS = ['indL', 'indR', 'cornL', 'cornR', 'parkL', 'parkR'];
const NAMES = { strobe: 'Strobe', show: 'Light show', cop: 'Cop mode' };
const BEATS = 16;
const DURATIONS = [200, 250, 300, 400, 500, 750, 1000];
const milliseconds = (values) => values.map((n) => [n, n + ' ms']);
const OPTIONS = {
    lamp: { label: 'Strobe lamps', options: [['high', 'High-beam pair'], ['fog', 'Front-fog pair']] },
    width: { label: 'Pulse width', options: milliseconds([80, 50, 100, 150]) },
    interval: { label: 'Flashes per second', options: [[0, 'Max'], [250, '4'], [333, '3'], [500, '2'], [1000, '1']] },
    burst: { label: 'Burst', options: [[1, 'Single'], [2, 'Double'], [3, 'Triple']] },
    accent: { label: 'High-beam accent', options: [[true, 'On'], [false, 'Off']] },
    scene: { label: 'Light show scene', options: [['auto', 'Automatic'], ['sweep', 'Front sweep'], ['wave', 'Front-to-rear wave'], ['custom', 'Custom sequence']] },
    nativeRate: { label: 'Headlight strobe speed', options: [['normal', 'Normal'], ['fast', 'Fast'], ['slow', 'Slow']] },
    nativeShowRate: { label: 'Light show speed', options: [['normal', 'Normal'], ['fast', 'Fast']] },
};

function preferences(saved) {
    const out = {};
    Object.keys(OPTIONS).forEach((key) => {
        const choices = OPTIONS[key].options, value = saved && saved[key];
        out[key] = choices.some(([v]) => v === value) ? value : choices[0][0];
    });
    return out;
}

function sequence(saved) {
    return Array.from({ length: BEATS }, (_, i) => {
        const beat = Array.isArray(saved) && saved[i];
        return {
            lamp: beat && LABELS.has(beat.lamp) ? beat.lamp : '',
            ms: beat && DURATIONS.includes(beat.ms) ? beat.ms : 250,
        };
    });
}

function observations(saved) {
    const out = {};
    FUNCTIONS.forEach(([id]) => {
        const mask = saved && saved[id];
        if (Number.isInteger(mask) && mask >= 0 && mask <= 15) out[id] = mask;
    });
    return out;
}

function positionLabel(mask) {
    if (mask === undefined) return 'Unchecked';
    if (!mask) return 'No visible light';
    return POSITIONS.filter(([bit]) => mask & bit).map(([, name]) => name).join(' + ');
}

const frontPair = (mask) => (mask & FRONT) === FRONT;
const beat = (lamp, ms = 100, pulse = 80) => ({ lamp, ms, pulse });

// Match where the light was actually seen. A left indicator can light both left
// corners, whereas a function that lights both sides cannot make a left-only beat.
function sides(map, side, frontOnly) {
    return SIDE_LAMPS.filter((id) => {
        const mask = map[id];
        return mask && !(mask & ~side) && (!frontOnly || (mask & FRONT));
    });
}

function first(lamps, preferred) {
    return preferred.find((id) => lamps.includes(id)) || lamps[0];
}

function copPlan(map, accent) {
    const left = sides(map, LEFT), right = sides(map, RIGHT);
    if (!left.length || !right.length) return null;
    const leftFirst = first(left, ['indL', 'cornL', 'parkL']), rightFirst = first(right, ['indR', 'cornR', 'parkR']);
    const leftNext = first(left.filter((id) => id !== leftFirst), ['cornL', 'parkL']) || leftFirst;
    const rightNext = first(right.filter((id) => id !== rightFirst), ['cornR', 'parkR']) || rightFirst;
    const beats = [leftFirst, leftNext, rightFirst, rightNext, leftFirst, rightFirst].map((id) => beat(id));
    if (accent && frontPair(map.high)) beats.push(beat('high'));
    return { title: NAMES.cop, detail: 'Left burst · right burst · left / right', beats, parked: true };
}

function showPlan(map, scene, custom) {
    const detail = OPTIONS.scene.options.find(([id]) => id === scene)[1];
    const plan = { title: NAMES.show, detail, parked: true };
    if (scene === 'auto' && !Object.keys(map).length) {
        return { title: NAMES.show, native: 'show', detail: 'Controller lamp cycle · check lamps for a front sweep' };
    }
    if (scene === 'custom') {
        const missing = custom.find((b) => b.lamp && !map[b.lamp]);
        if (missing) return Object.assign(plan, { reason: 'Check ' + LABELS.get(missing.lamp) + ' or edit its beat' });
        if (!custom.some((b) => b.lamp)) return Object.assign(plan, { reason: 'Choose a lamp in the 16-beat editor' });
        plan.beats = custom.map((b) => beat(b.lamp, b.ms, 150));
    } else if (scene === 'wave') {
        const inArea = (area) => FUNCTIONS.map(([id]) => id).filter((id) => map[id] && !(map[id] & ~area));
        const front = inArea(FRONT), rear = inArea(REAR);
        if (!front.length || !rear.length) return Object.assign(plan, { reason: 'Check a front-only and a rear-only lamp' });
        const beats = [];
        for (let i = 0; i < Math.max(front.length, rear.length); i++) {
            beats.push(beat(front[i % front.length], 250, 80), beat(rear[i % rear.length], 400, 150));
        }
        plan.beats = beats;
    } else {
        const left = sides(map, LEFT, true), right = sides(map, RIGHT, true);
        if (!left.length || !right.length) {
            const visible = FUNCTIONS.filter(([id]) => map[id]);
            if (scene !== 'auto' || !visible.length) return Object.assign(plan, { reason: 'Check a front lamp on each side' });
            return Object.assign(plan, { detail: visible.length === 1 ? visible[0][1] + ' only' : 'Cycling through checked lamps',
                beats: visible.map(([id]) => beat(id, 250, 120)) });
        }
        plan.detail = 'Front sweep';
        const outerL = first(left, ['parkL', 'indL']), outerR = first(right, ['parkR', 'indR']);
        const lamps = [outerL, first(left.filter((id) => id !== outerL), ['cornL']),
            frontPair(map.fog) && 'fog', first(right.filter((id) => id !== outerR), ['cornR']), outerR];
        plan.beats = lamps.filter(Boolean).map((id) => beat(id, 250, 120));
    }
    return plan;
}

function pattern(id, controller, map, opts, custom) {
    const plan = { title: NAMES[id], detail: '' };
    if (!controller.kind) return Object.assign(plan, { reason: 'Detect lamps to begin' });
    if (controller.kind !== 'fn') {
        if (id === 'show') return Object.assign(plan, { native: 'show', detail: controller.head ? 'Headlight sweep' : 'Body controller light show' });
        if (controller.head && !controller.high) return Object.assign(plan, { reason: 'Learn the high beams first' });
        const single = controller.head && controller.sides.length === 1;
        if (id === 'cop' && single) plan.title = 'High-beam pulses';
        return Object.assign(plan, { native: id === 'cop' ? 'police' : 'both',
            detail: single ? 'One headlight detected' : id === 'cop' ? 'Alternating high beams' : 'Both high beams' });
    }
    if (id === 'show') return showPlan(map, opts.scene, custom);
    if (id === 'cop') {
        const sidePlan = copPlan(map, opts.accent);
        if (sidePlan) return sidePlan;
        if (map.high !== undefined && !frontPair(map.high)) return Object.assign(plan, { reason: 'Check a lamp on each side' });
        if (controller.mask) return Object.assign(plan, { native: 'police', detail: 'Headlight bursts · independent sides' });
        return { title: 'High-beam bursts', detail: 'Check both sides to unlock Cop mode',
            beats: [beat('high'), beat('high'), beat('high'), beat('high'), beat('', 400)] };
    }
    if (opts.lamp === 'fog' && !frontPair(map.fog)) return Object.assign(plan, { reason: 'Check the front-fog pair or select high beams' });
    if (opts.lamp === 'high' && map.high !== undefined && !frontPair(map.high)) {
        return Object.assign(plan, { reason: 'Check the high-beam pair or select confirmed fogs' });
    }
    const beats = Array.from({ length: opts.burst }, () => beat(opts.lamp, opts.interval, opts.width));
    if (opts.burst > 1) beats.push(beat('', Math.max(300, opts.interval)));
    const rate = opts.interval ? Math.round(1000 / opts.interval) + '/s' : 'Max';
    return { title: NAMES.strobe, detail: LABELS.get(opts.lamp) + ' · ' + opts.width + ' ms · ' + rate + ' · ' +
        OPTIONS.burst.options.find(([n]) => n === opts.burst)[1], beats };
}

module.exports = { FUNCTIONS, LABELS, POSITIONS, NAMES, OPTIONS, DURATIONS, preferences, sequence, observations, positionLabel, frontPair, pattern };
