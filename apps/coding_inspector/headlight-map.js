'use strict';

// Coordinates, widths and numeric assignments are from the exact BMW
// revisions. Names and effects come from the linked community layouts,
// handbooks and reports. No downloaded CAFs or vehicle files are needed.
const body = 'BDC_BODY3', camera = 'KAFAS4', lamp = 'FLM2';
const layouts = 'https://github.com/shamair28/OpenCAFDMap/blob/76550928254328f60bf3a98bf2a80eb68fe26751/' +
    'definitions/untrimmed/transferred/';
const handbook = 'https://betriebsanleitung365.de/marke/bmw/8er/2022/betriebsanleitung/seite-';
const beam = 'https://f92.bimmerpost.com/forums/showthread/2088815/enabling-anti-dazzle-with-bimmercode-easy?p=30978628';
const followup = 'https://f92.bimmerpost.com/forums/showthread.php?page=2&t=2088815';
const corner = 'https://g07.bimmerpost.com/forums/showthread/2117720/g07-coding-journey?p=31298734';
const g05 = 'https://g05.bimmerpost.com/forums/attachment.php?attachmentid=2775656&d=1640789206';
const beamSources = [beam, followup, g05, handbook + '189', handbook + '190',
    'https://www.nhtsa.gov/press-releases/nhtsa-allow-adaptive-driving-beam-headlights-new-vehicles-improving-safety-drivers'];
const markerSources = [
    'https://seventuning.nl/functies/bmw/8-serie-g1x?lang=en', 'https://codemybimmer.ca/g-chassis-coding/',
    'https://x3.xbimmers.com/forums/showthread/1477248/bimmercode-coding-on-g01-share-you-coding-changes/page/192?p=31925160',
    'https://www.supramkv.com/threads/disable-us-amber-side-marker-using-bimmercode.38664/',
    'https://g30.bimmerpost.com/forums/showthread/2165810/g30-lci-gfhb-and-vld-coding-attempts?p=31889958',
    'https://www.law.cornell.edu/cfr/text/49/571.108', layouts + 'raw/000043AF.tsv.gz', layouts + '000043AF.tsv.gz'
];
const toggle = { 0: 'Off', 1: 'On' };
const guard = (address, mask, values, reason, width) => ({ address, mask, values, reason, width });
const bdc = [], assist = [], lights = [], controls = [], extras = [];
const map = (cafd, module, fields) => ({ schema: 1, cafd: 'CAFD_' + cafd, module, fields });
const lamps = map('000043AF_015_192_000', lamp, lights);
const controller = map('00001DF8_016_067_022', body, bdc);
const kafas = map('000040F9_013_005_023', camera, assist);
const preferences = map('00007083_029_060_008', body, controls);

// Keep the lamp type, channel assignment, current classes and electrical
// limits separate from the five duty-cycle values. A matching file has no
// left/right identity unless the actual read supplied a controller address.
const duties = [0xc8, 0xbc, 0xb2, 0xac, 0xa6];
const markerCheck = 'Different headlamp or side marker layout';
const markers = [
    guard(0x300001, 0x01, [1], markerCheck), guard(0x300001, 0x0e, [6], markerCheck),
    guard(0x300e6a, 15, [8], 'Channel 3 assignment differs'),
    ...duties.map((n, i) => guard(0x300e16 + i * 2, 0xffff, [0x015e], markerCheck, 2))
];
const supply = 'The LED count or voltage limits differ. Brightness alone cannot restore the light.';
const restoreChecks = [guard(0x30100c, 255, [1], supply), guard(0x300f23, 255, [8], supply),
    guard(0x300f24, 255, [30], supply)];
for (const [i, n] of duties.entries()) {
    const name = 'LM03_DUTY_CYCLE_BINNING_CLASS' + i;
    lights.push({ id: name, name, address: 0x300f19 + i, mask: 255, group: '300F · LED brightness',
        values: { 0: 'Off', [n]: 'US levels' }, factoryValues: [0, n], profileOnly: true,
        availableWhen: markers.concat(guard(0x300f19 + i, 255, [0, n], 'Different side marker calibration')),
        choiceAvailableWhen: { 'US levels': restoreChecks },
        basis: 'The saved left lamp output agrees with the ISTA FLM02 side marker position. Both files use the same channel and current classes.',
        limit: 'The physical output remains equipment dependent. Voltage limits and LED count are never edited.',
        evidence: markerSources });
}
extras.push({
    id: 'AMBER_SIDE_MARKERS', title: 'Amber front side markers', category: 'exterior', modules: [lamp], sources: [],
    aliases: ['Amber sidemarker delete', 'Side marker lights', 'Orange side pieces', 'US marker', 'LM03', 'FLML', 'FLMR'],
    effect: 'Controls the steady amber lights at the outer edges of the headlights. The reflectors stay in place.',
    condition: 'US road rules require amber side markers. This draft changes only the five brightness levels per lamp.',
    references: markerSources, pairedLamps: true, exactOnly: true, choices: ['US levels', 'Off'],
    choiceConditions: { 'US levels': 'Uses the five different levels observed on this lamp type. Other lighting stays unchanged.',
        Off: 'Sets only the five brightness levels to zero. Keep required lights enabled on the road.' },
    bindTo: lights.map(f => ({ id: f.id, module: lamp })),
    profile: { target: 'Off', caption: 'Brightness at zero', supply: restoreChecks, notes: [
        ['Lamp assignment', 'Channel 3', 'ISTA identifies the marker output. The saved left lamp maps it to channel 3. Check both sides on the car.'],
        ['Electrical settings', 'Unchanged', 'LED count, current and voltage limits stay as read. Their values are separate from brightness.'],
        ['Road use', 'Check local rules', 'US passenger cars require two amber front side marker lights in addition to the reflectors.']
    ] }
});

// These are reference profiles, not an FA calculation. Keep unrelated
// camera regions and lamp calibrations out. No general-purpose encoder
// can be inferred from a single assignment index or a partial table.
const us = 'US reference', selective = 'F92 reference';
const lightCheck = guard(0x353000, 1, [1], 'Headlamp range control must be present');
const bendCheck = guard(0x3530e3, 1, [1], 'Adaptive bend lighting required');
const turnCheck = guard(0x3532ba, 1, [1], 'Cornering lights required');
const hbaCheck = guard(0x3532d6, 1, [1], 'High-beam assistance required');
const cameraCheck = guard(0x310201, 255, [1], 'Camera high-beam detection required');
const table = entries => {
    const data = Buffer.alloc(31);
    for (const i of Object.keys(entries)) data[i] = entries[i];
    return data.toString('hex').toUpperCase();
};
const realigned = new Set(['C_AFS_ENA', 'C_AFS_ECO_LEVEL_3_ENA', 'C_FLA_CC_MESSAGE_3',
    'C_FLA_COUNTRY_WITH_MULTIPLE_REFLECTORS', 'C_FLA_US_SENSITIVITY_MODE', 'C_FLA_BS_ENTER_THRESH', 'C_FLA_BS_EXIT_THRESH']);
const parts = [];
function reference(file, name, title, address, mask, before, after, values, extra) {
    const number = file.cafd.slice(5, 13);
    const layout = layouts + (realigned.has(name) ? '' : 'raw/') + number + '.tsv.gz';
    const field = Object.assign({ id: name, name, title, address, mask, values, group: (address >>> 8).toString(16).toUpperCase() +
        (file === kafas ? ' · Light detection' : ' · Headlights'), profileOnly: true,
        profileLabels: { [us]: values[before], [selective]: values[after] },
        factoryValues: Object.keys(values).map(v => typeof before === 'string' ? v : Number(v)),
        basis: (realigned.has(name) ? 'Realigned community name.' : 'Inferred community name.') +
            ' Exact layout and complete values checked against both saved files.',
        limit: 'Changing several settings together cannot establish how any one setting affects the beam.',
        evidence: [layout].concat(beamSources) }, extra);
    file.fields.push(field);
    parts.push({ id: name, module: file.module });
    return field;
}
reference(controller, 'C_FLC_ENA', 'Headlamp range control', 0x353000, 1, 1, 1, toggle, { availableWhen: lightCheck });
reference(controller, 'C_HBA_ENA', 'High-beam assistance', 0x3532d6, 1, 1, 1, toggle, { availableWhen: hbaCheck });
reference(controller, 'C_HBA_GFHB_ENA', 'Mask detected traffic', 0x3532d6, 2, 0, 1, toggle);
reference(controller, 'C_HBA_DIM_ENA', 'High-beam dimming', 0x3532d6, 4, 0, 1, toggle);
const speed = reference(controller, 'C_HBA_GFHBA_ENA_V_HI', 'Selective beam entry speed', 0x3532d9, 255, 55, 60,
    { 49: '49 km/h', 55: '55 km/h', 60: '60 km/h' }, { availableWhen: hbaCheck });
reference(controller, 'C_AFS_ENA', 'Adaptive light distribution', 0x3531be, 1, 0, 1, toggle);
reference(controller, 'C_AFS_ECO_LEVEL_3_ENA', 'Energy-saving aim compensation', 0x3531be, 4, 0, 1, toggle);
reference(controller, 'LUT_FLC_FORWARDLIGHTING_Y', 'Forward beam calibration', 0x35302c, 0xffffff, 20, 0,
    { 20: 'Fixed', 0: 'Adaptive' }, { width: 3 });
const driver = [table({ 14: 235, 15: 235, 19: 235, 20: 235 }), table({ 3: 51 })];
const passenger = [table({ 14: 21, 15: 21, 19: 21, 20: 21 }), table({})];
reference(controller, 'LUT_AFS_DRV_HOR', 'Driver-side horizontal aim', 0x35323e, 255, driver[0], driver[1],
    { [driver[0]]: 'US Laser', [driver[1]]: 'G15 Laser group' }, { width: 31, table: true });
reference(controller, 'LUT_AFS_CODRV_HOR', 'Passenger-side horizontal aim', 0x35325d, 255, passenger[0], passenger[1],
    { [passenger[0]]: 'US Laser', [passenger[1]]: 'Standard' }, { width: 31, table: true });
const bends = reference(controller, 'C_BLC_PRE_ENA', 'Predictive bend lighting', 0x3530f5, 1, 0, 1, toggle,
    { availableWhen: bendCheck });
const circle = reference(controller, 'C_CLC_EXT_ENA', 'Roundabout lighting', 0x3532ba, 0x30, 0, 1, toggle,
    { availableWhen: turnCheck });
reference(controller, 'C_CLC_CURV_V2', 'Cornering light return threshold', 0x3532c0, 255, 0x3c, 0x23,
    { 0x3c: 'US', 0x23: 'European' }, { factoryValues: [0x23, 0x41, 0x3c] });
reference(controller, 'C_CLC_CURV_V3', 'Cornering light cutoff threshold', 0x3532c1, 255, 0x46, 0x28,
    { 0x46: 'US', 0x28: 'European' });
reference(kafas, 'COUNTRY_VARIATION', 'Camera region', 0x310005, 255, 3, 1, { 3: 'USA', 1: 'Europe' },
    { availableWhen: cameraCheck, limit: 'Camera region may also affect other driver assistance functions.' });
reference(kafas, 'C_FLA_CC_MESSAGE_3', 'Assistance message 3', 0x310204, 255, 1, 0, toggle,
    { limit: 'The F92 example suppresses this Check Control message. Its exact text is unconfirmed.' });
reference(kafas, 'C_FLA_COUNTRY_WITH_MULTIPLE_REFLECTORS', 'Road reflector profile', 0x310206, 255, 0, 1, toggle,
    { limit: 'The G15 factory conditions do not select On. The forum reference is a custom combination.' });
reference(kafas, 'C_FLA_US_SENSITIVITY_MODE', 'Light detection sensitivity', 0x310207, 255, 1, 0,
    { 1: 'US', 0: 'Normal' });
reference(kafas, 'C_FLA_BS_ENTER_THRESH', 'Detection entry threshold', 0x31020e, 255, 10, 3,
    { 10: 'US', 3: 'Rest of world' });
reference(kafas, 'C_FLA_BS_EXIT_THRESH', 'Detection exit threshold', 0x31020f, 255, 5, 2,
    { 5: 'US', 2: 'Rest of world' });
extras.push({
    id: 'ANTI_DAZZLE', title: 'Anti-dazzle high beams', category: 'exterior', sources: [], modules: [body, camera],
    aliases: ['Antidazzle', 'Glare-free high beam', 'GFHB', 'Selective Beam', 'No-dazzle', '5AP', '5AC', '5AZ',
        'Variable light distribution', 'VLD', 'Matrix headlights', 'Laserlight', 'ADB'],
    effect: 'Requests a dark area around detected traffic while keeping high beams elsewhere.',
    condition: 'Compares 14 body settings and 6 camera settings. A match cannot confirm beam behavior or road approval.',
    choices: [us, selective], choiceConditions: {
        [selective]: 'Requests masking, selects Europe for the camera, suppresses message 3 and changes two aiming tables.',
        [us]: 'Uses the observed US Laser settings with masking off. A comparison cannot recover your original coding.'
    },
    references: beamSources, bindTo: parts, exactOnly: true, shares: [bends.id, circle.id, speed.id],
    profile: { target: selective, caption: 'F92 reference', labels: {
        [selective]: 'Selective beams · F92 reference', [us]: 'Standard beams · US reference'
    }, notes: [
        ['Hardware', 'Check before use', 'Requires compatible headlights, high-beam assistance and camera software. A blue indicator alone cannot confirm masking.'],
        ['Vehicle order', 'Check 5AP', 'Option 5AP excludes automatic selection of glare-free high beams on G015. This draft leaves the vehicle order alone.'],
        ['G015 camera', 'Custom value', 'The F92 reference requests the reflector setting. BMW lists this code but excludes it from automatic selection on G015.'],
        ['Camera region', 'Several functions', 'The F92 reference selects Europe and suppresses Check Control message 3. Other assistance functions may change.'],
        ['What a match means', 'Coding only', 'This owner report includes aiming tables. A file match cannot confirm masking, a safe beam or road approval.']
    ] }
});

// Keep independently useful preferences accessible without changing a
// camera region, an aiming table or the driver's basic assistance switch.
function option(f, title, effect, condition, references, aliases) {
    f.profileOnly = false;
    f.evidence = f.evidence.concat(references);
    extras.push({ id: f.id, modules: [body], sources: [], title, aliases, category: 'exterior',
        effect, condition, choices: Object.values(f.values), references: f.evidence });
}
option(bends, 'Predictive bend lighting', 'Uses route information to aim into a curve before you steer.',
    'Requires adaptive bend lighting and suitable navigation data.', [g05, handbook + '189'], ['Predictive cornering']);
option(circle, 'Cornering lights at roundabouts', 'Requests light on both sides when approaching a mapped roundabout.',
    'Requires cornering lights and suitable navigation data.', [corner, handbook + '189'], ['Traffic circle']);
option(speed, 'Anti-dazzle entry speed', 'Sets the nominal entry speed for selective high beams.',
    'Requires selective beams. Visibility, traffic and the separate cutoff margin still matter.',
    ['https://g07.bimmerpost.com/forums/showthread/2117720/g07-coding-journey?p=31331455'], ['GFHB threshold']);
function setting(file, id, address, mask, availableWhen, title, effect, condition, references, aliases) {
    const base = file === controller ? 'raw/00001DF8.tsv.gz' : '00007083.tsv.gz';
    const f = { id, name: id, address, mask, values: toggle, availableWhen, factoryValues: [0, 1],
        group: (address >>> 8).toString(16).toUpperCase() + ' · Lighting', evidence: [layouts + base],
        basis: 'Matching community layout and both archived readings. The flag has two listed codes.',
        limit: condition };
    file.fields.push(f);
    option(f, title, effect, condition, references, aliases);
}
setting(controller, 'C_CLC_BLINK_ENA', 0x3532ba, 2, turnCheck, 'Cornering lights with turn signal',
    'Requests extra light on the side of a turn when the indicator is held on.',
    'Requires cornering lights. Steering angle and speed can still affect operation.',
    [corner, handbook + '189'], ['Indicator lighting']);
setting(controller, 'C_CLC_REV_ENA', 0x3532ba, 8, turnCheck, 'Cornering lights in reverse',
    'Lights the areas to either side when reversing at low speed.',
    'Requires cornering lights. The reversing lamps are independent.',
    [corner, handbook + '189'], ['Reverse lighting']);
setting(preferences, 'FLA_LAST_FUNCTION_ENA', 0x307504, 0x20,
    guard(0x307504, 0x18, [1], 'High-beam assistance in Auto required'), 'Remember high-beam assist',
    'Recalls the last high-beam assist setting after a stop.',
    'Use the Auto light position. Software can limit how long the setting is remembered.',
    [handbook + '190', 'https://github.com/rweijnen/BMW-G31-coding'], ['HBA memory', 'Automatic high beams']);
module.exports = [controller, kafas, lamps, preferences];
module.exports.extras = extras;
