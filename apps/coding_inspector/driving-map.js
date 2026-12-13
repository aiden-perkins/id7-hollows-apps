'use strict';

// 3221 stores several distinct things. A mode slot advertises a capability,
// the default within each group selects a preference, and byte 07 belongs
// to the separate startup preference. Never use a hybrid slot as SPORT+.
const sheet = 'https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2618356';
const checklist = 'https://g20.bimmerpost.com/forums/showthread/1789488/bimmercode-expert-mode-cheat-sheet?p=27099788';
const m850 = 'https://f92.bimmerpost.com/forums/showthread/2154021/coding-comfort-plus-on-m850i?p=31719362';
const names = 'https://github.com/shamair28/OpenCAFDMap/blob/76550928254328f60bf3a98bf2a80eb68fe26751/' +
    'definitions/untrimmed/transferred/raw/';
const recipe = 'https://github.com/packetpilot/bmw-f/blob/7db51ef8d1fe982a6b911da9f97ed555dd299056/cheats/jokinawa.xml';
const dynamics = 'https://faq.bmwusa.com/s/article/Driving-dynamics-Suspension-M-Sport-suspension-adaptive-M-suspension-Differences-wnJlb?language=en_US';
const sport = [checklist, sheet, recipe + '#L116-L126', recipe + '#L316-L326', dynamics];
const mode = 'FES_SPORT_EXPERT';
const guard = (address, values, reason, selector) => ({ address, mask: 255, values, reason, selector });
const bdc = 'BDC_BODY3', head = 'HU_MGU';
const group = '3221 · Driving modes';
const bdcFields = [{
    id: mode, name: 'FesSportWorldMode1', address: 0x322109, mask: 255, group,
    values: { 0: 'Off', 2: 'On' }, factoryValues: [0, 2, 0x82, 0x17],
    availableWhen: [guard(0x322108, [1], 'Conventional SPORT mode required'),
        guard(0x322109, [0, 2], 'This slot is assigned to another driving mode')],
    basis: 'The two-part SPORT+ recipe matches the second SPORT slot. Both saved body reads contain 02.',
    limit: 'Alternative slot layouts and hybrid assignments are excluded.',
    evidence: [names + '00007083.tsv.gz'].concat(sport)
}];
const huFields = [{
    id: mode, name: mode, address: 0x300800, mask: 4, group: '3008 · Driving modes',
    values: { 0: 'Off', 1: 'On' }, factoryValues: [0, 1],
    availableWhen: [{ address: 0x300800, mask: 3, values: [3], reason: 'Driving mode menu and SPORT required' }],
    basis: 'The SPORT Expert flag sits between SPORT and SPORT Individual. Both saved iDrive reads contain 01.',
    limit: 'A displayed mode cannot confirm how the drivetrain responds.',
    evidence: [names + '00003E52.tsv.gz'].concat(sport)
}];
const comfort = 'FES_COMFORT_PLUS', dampers = 'ECO_CONF_ATTENUATION_COMFPLUS', steering = 'ECO_CONF_STEERING_COMFPLUS';
const extras = [
    { id: mode, title: 'Offer SPORT PLUS', category: 'engine', modules: [bdc, head], sources: [],
        aliases: ['SPORT+', 'Sport Expert', 'Sport Plus mode'], choices: ['Off', 'On'], references: sport,
        effect: 'Adds SPORT PLUS to the driving mode selector and the iDrive menu.',
        condition: 'Chassis and drivetrain response depend on the car. This leaves the startup mode alone.' },
    { id: 'COMFORT_PLUS_PACKAGE', title: 'COMFORT PLUS with ECO PRO options', category: 'engine',
        modules: [bdc, head], sources: [], references: [m850, checklist, recipe + '#L322-L326'],
        aliases: ['COMFORT+', 'M850i Comfort Plus', 'Comfort Plus preset'], choices: ['Off', 'On'],
        combined: [comfort, dampers, steering],
        bindTo: [{ id: comfort, module: bdc }, { id: comfort, module: head },
            { id: dampers, module: head }, { id: steering, module: head }],
        effect: 'Offers COMFORT PLUS and adds its damping and steering choices to ECO PRO Individual.',
        condition: 'Four settings together. The menu can appear even if the ride feels unchanged.',
        choiceConditions: { On: 'Adds the mode and both ECO PRO choices. Requires compatible chassis software.',
            Off: 'Removes the mode and both ECO PRO choices. Keeps the individual tuning values.' },
        details: ['Mode selector', 'iDrive mode menu', 'ECO PRO damping', 'ECO PRO steering'] }
];

// Each preference can only choose an entry in its own group, even if
// another car has a factory value for that code. The two PLUS selectors
// may also be supplied by a complete local decision for that mode.
const selectors = { 2: mode, 5: comfort };
function preference(name, suffix, offset, values, factoryValues) {
    const id = 'FES_' + suffix + '_PREFERENCE', address = 0x322100 + offset;
    const codes = Object.keys(values).map(Number), choices = Object.values(values);
    const references = [names + '00007083.tsv.gz', sheet + '#page=1',
        'https://www.bimmerscene.com/showthread.php?pid=125791&tid=6656',
        'https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2360500&d=1594433704#page=14'];
    const choiceAvailableWhen = {};
    for (const code of codes)
        choiceAvailableWhen[values[code]] = guard(0x322107 + code, [code],
            values[code] + ' must be configured', selectors[code]);
    bdcFields.push({ id, name: 'FesPiaDefault' + name + 'WorldMode', group, address, mask: 255,
        values, factoryValues, availableWhen: [guard(address, codes, 'Different driving mode family'),
            guard(0x322107 + codes[0], [codes[0]], choices[0] + ' required')], choiceAvailableWhen,
        basis: 'Named mode-group default matched to its own 3221 slots and the exact conditional assignments.',
        limit: 'A saved driver preference can override the coded default. Button behavior is unconfirmed.',
        evidence: references });
    extras.push({ id, modules: [bdc], sources: [], references, category: 'engine', choices,
        aliases: [choices[0] + ' button default'], title: choices[0] + ' group preference',
        effect: 'Requests the first selection when you press the ' + choices[0] + ' button. Startup has a separate setting.',
        condition: 'The active driver profile may remember a different choice.' });
}
preference('Sport', 'SPORT', 3, { 1: 'SPORT', 2: 'SPORT+', 3: 'SPORT INDIVIDUAL' }, [15, 1, 2, 3]);
preference('Comfort', 'COMFORT', 4, { 4: 'COMFORT', 5: 'COMFORT+', 6: 'COMFORT INDIVIDUAL' }, [4, 6, 5, 17]);
preference('Eco', 'ECO', 5, { 7: 'ECO PRO', 8: 'ECO PRO+', 9: 'ECO PRO INDIVIDUAL' }, [7, 9, 8, 20]);

// The interval is an explicit request that some G15 software ignores.
// Never implement it by overwriting FesPiaDefaultLastUserMode at 322107.
const memory = 'FesLastFunctionInterval';
const periods = { 0: 'Off', 15: '15 minutes', 255: 'Always' };
const recall = [names + '00007083.tsv.gz',
    'https://g05.bimmerpost.com/forums/attachment.php?attachmentid=2775656&d=1640789206#page=1',
    'https://www.cartechnology.co.uk/showthread.php?pid=678495&tid=90185',
    'https://github.com/butterflywaltz/BMW_Coding/blob/main/Part2_ESYS.md'];
bdcFields.push({ id: memory, name: memory, address: 0x322101, mask: 255, group, values: periods,
    factoryValues: [0, 15, 255], availableWhen: guard(0x322101, [0, 15, 255], 'Unknown memory interval'),
    basis: 'Both saved reads select Off. The 3221 layouts identify the interval. All three values occur in this definition.',
    limit: 'G015 automatic selection excludes both memory requests. A G15 owner reported no recall with Always on 24-03-525.',
    evidence: recall });
extras.push({ id: memory, modules: [bdc], sources: [], references: recall, category: 'engine',
    title: 'Remember last driving mode', aliases: ['Drive mode memory', 'FES last function', 'Last mode at startup'],
    effect: 'Requests the previous driving mode after a stop. It leaves the startup preference unchanged.',
    condition: 'Software may ignore this request. A G15 on 24-03-525 did not recall the mode with Always.',
    choices: Object.values(periods), choiceConditions: {
        Off: 'Leaves the normal startup behavior in control.',
        '15 minutes': 'Requests recall only after a short stop. The time limit comes from a related layout.',
        Always: 'Requests recall regardless of stop length. A G15 owner reported no effect.'
    } });

module.exports = [
    { schema: 1, cafd: 'CAFD_00007083_029_060_008', module: bdc, fields: bdcFields },
    { schema: 1, cafd: 'CAFD_00003E52_008_010_064', module: head, fields: huFields }
];
module.exports.extras = extras;
module.exports.rules = [
    { offers: [comfort, 'COMFORT_PLUS_PACKAGE'], defaults: ['FES_DEFAULT_MODE', 'FES_COMFORT_PREFERENCE'],
        value: 'COMFORT+', code: 5, label: 'COMFORT PLUS' },
    { offers: [mode], defaults: ['FES_SPORT_PREFERENCE'], value: 'SPORT+', code: 2, label: 'SPORT PLUS' }
];
