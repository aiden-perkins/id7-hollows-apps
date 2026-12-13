'use strict';

// Positions and unshifted choices from the exact E-Sys layouts. Names and
// meanings come from matching fields in related layouts and BMW's manuals.
const body = { schema: 1, cafd: 'CAFD_00007083_029_060_008', module: 'BDC_BODY3', fields: [] };
const head = { schema: 1, cafd: 'CAFD_00003E52_008_010_064', module: 'HU_MGU', fields: [] };
const windows = { schema: 1, cafd: 'CAFD_000044ED_008_034_216', module: 'BDC_BODY3', fields: [] };
const raw = 'https://github.com/shamair28/OpenCAFDMap/blob/' +
    '76550928254328f60bf3a98bf2a80eb68fe26751/definitions/untrimmed/transferred/raw/';
const manual = 'https://manualsfile.com/product/yvjpkrmxk.html';
const welcome = 'https://faq.bmwusa.com/s/article/Vehicle-Light-and-visibility-Welcome-light-Activation-u3Zgz?language=en_US';
const bdc = 'https://www.scribd.com/document/787374530/BDC-BODY';
const access = 'https://bmwtechinfo.bmwgroup.com/tech_training_manual/ST1856%20General%20Vehicle%20Electronics%202018.pdf#page=42';
const approach = 'https://www.bmwclub.ru/threads/kodirovanie-bmw-g30.1301462/page-51';
const groups = {
    0x3000: '3000 · HMI', 0x3030: '3030 · Comfort Access',
    0x3070: '3070 · LceConfiguration', 0x3075: '3075 · LceMaster', 0x3510: '3510 · PwFunction'
};
const toggle = { 0: 'Off', 1: 'On' };
const guard = (address, mask, values, reason) => ({ address, mask, values, reason });
const lamps = guard(0x300000, 0x20, [1], 'Welcome lighting equipment required');
const unlock = [lamps, guard(0x30750c, 0x01, [1], 'Welcome lighting must be enabled')];
const proximity = unlock.concat(guard(0x303022, 0x01, [1], 'Comfort Access required'),
    guard(0x303022, 0x1e, [2, 14, 15], 'Approach lighting must be configured for this key system'));
const extras = [];

function add(map, id, address, mask, details) {
    const { title, effect, condition, aliases, basis, limit, availableWhen, values = toggle,
        factoryValues = Object.keys(values).map(Number), category = 'exterior', requires, links } = details;
    const references = [raw + map.cafd.slice(5, 13) + '.tsv.gz'].concat(links);
    map.fields.push({ id, name: id, group: groups[address >>> 8], address, mask, values, factoryValues,
        availableWhen, projectedWhen: details.projectedWhen, basis, limit, evidence: references });
    extras.push({ id, modules: [map.module], sources: [], category, title, effect, condition, aliases,
        choices: Object.values(values), requires, references });
}

add(body, 'PIA_DEFAULT_WL', 0x30700a, 0x02, {
    title: 'Welcome lights for new profiles',
    effect: 'Sets whether welcome lighting starts out switched on when a driver sets up a new profile.',
    condition: 'Existing profiles keep their saved choice under Exterior lighting.',
    aliases: ['Default welcome lights', 'Welcome and goodbye', 'Driver profile'],
    availableWhen: unlock,
    basis: 'Both layouts put this default between one-touch signaling and daytime lights. Both saved reads have it on.',
    limit: 'The driver preference, the iDrive menu and the light sensor each have a separate setting.',
    links: [bdc, manual, welcome]
});

// Only the fixed daytime sequence and the light-sensor mode have known
// behavior. 03 is a separate factory assignment for modes 3–5. Preserve it.
add(body, 'WL_CKT_KONFIG', 0x307512, 0x38, {
    title: 'Welcome lights as you approach',
    effect: 'Choose whether the car waits for darkness or uses the daytime pattern whenever it detects your key.',
    condition: 'Requires Comfort Access. The lights triggered by unlocking have a separate pattern.',
    aliases: ['Approach lights', 'Walk up lights', 'Comfort Key Tracking', 'Proximity lighting', '322'],
    availableWhen: proximity.concat(guard(0x307512, 0x38, [0, 1], 'Keep the existing approach lighting pattern')),
    values: { 0: 'Only after dark', 1: 'Always · day pattern' }, factoryValues: [0, 1, 3],
    basis: 'Four layouts agree on the three assignments next to the unlock pattern. Both saved reads use the sensor.',
    limit: 'The third assignment selects modes 3–5. Their appearance on this headlight is unknown.',
    links: [bdc, welcome, access, approach]
});

// The low nibble controls how long the parked car looks for the key for
// lighting. The high nibble belongs to unlocking. Earlier software encoded
// the time in whole days, so matching the full set of 16 values matters.
const days = { 1: '10 minutes', 2: '20 minutes', 3: '30 minutes', 4: '1 day' };
for (let day = 2; day <= 12; day++) days[day + 3] = day + ' days';
add(body, 'CKT_TIME_LIGHT_POLLING', 0x303024, 0x0f, {
    title: 'Approach lights while parked',
    effect: 'Sets how long after parking the car checks for your key to start the welcome lights.',
    condition: 'Longer periods can use more battery power. This leaves keyless unlocking and lamp duration unchanged.',
    aliases: ['Welcome light timeout', 'Key detection', 'Comfort Access', 'Parked time', 'Approach light timer'],
    availableWhen: proximity.concat(guard(0x303024, 0x0f, Object.keys(days).map(Number), 'Key detection time is unknown')),
    values: days, factoryValues: [0].concat(Object.keys(days).map(Number)),
    basis: 'A related layout supplies the 16 timer labels. Both saved reads select 06, consistent with BMW’s three-day example.',
    limit: 'Zero is unconfirmed. Timing is unmeasured on this car. Battery management can end detection sooner.',
    links: [raw + 'byindex/00007083.tsv.gz', access, welcome]
});

// The 10-second value belongs to goodbye lighting. Pathway lighting has
// its own adjustable courtesy delay in iDrive. Leave this byte untouched.
add(body, 'GBL_AKTIV', 0x307512, 0x40, {
    title: 'Goodbye lights',
    effect: 'Lets the car light the area around you when you leave. This setting keeps the 10-second duration.',
    condition: 'For the separate low-beam delay, go to CAR → Settings → Exterior lighting → Pathway lighting.',
    aliases: ['Farewell lights', 'Leaving lights', 'Exit lighting', 'Pathway lighting', 'Headlight courtesy delay'],
    availableWhen: [lamps, guard(0x307513, 0x1f, [10], 'Unrecognized goodbye light duration')],
    basis: 'Both saved reads enable goodbye lighting. Three matching timer layouts label the only listed duration 10 seconds.',
    limit: 'The driver’s Welcome and goodbye preference and the fitted lamps can affect what lights up.',
    links: [bdc, manual, welcome]
});

// The menu and daylight preference depend on the lighting function itself.
// The existing owner-draft dependency check also considers pending changes.
const handles = 'OVT_AKTIV';
add(body, handles, 0x30750a, 0x10, {
    title: 'Door and ground lighting',
    effect: 'Allows the lights at the door handles and on the ground beside the doors to come on when you return.',
    condition: 'The fitted lamps and the Door handle lights preference in iDrive determine what you see.',
    aliases: ['Puddle lights', 'Courtesy lights', 'Entry lights', 'Door handle illumination', 'Vorfeldbeleuchtung'],
    availableWhen: lamps,
    basis: 'Four layouts place this switch immediately before its light-sensor setting. Both saved reads enable it.',
    limit: 'The body controller can group multiple lamps together. This cannot add light projectors.',
    links: [bdc, manual, welcome]
});
add(body, 'OVT_ABHAENGIG_VOM_RLS', 0x30750a, 0x20, {
    title: 'Door lights only after dark',
    effect: 'Limits door lighting to low light. Turn this off to allow the lights to come on in daylight too.',
    condition: 'Requires Door and ground lighting. Welcome headlights have their own light-sensor setting.',
    aliases: ['Door handles in daylight', 'Puddle lights after dark', 'Entry light sensor'],
    availableWhen: lamps, requires: handles,
    projectedWhen: guard(0x30750a, 0x10, [1], 'Door and ground lighting required'),
    basis: 'The four layouts agree on 01 for light-sensor control and 00 for operation independent of brightness.',
    limit: 'The iDrive preference can still keep these lights off.',
    links: [bdc, welcome, manual]
});
add(head, 'DOOR_HANDLE_LIGHTS', 0x30001e, 0x80, {
    title: 'Show door handle lights in iDrive',
    effect: 'Adds the Door handle lights switch under Exterior lighting so you can choose whether to light the doors.',
    condition: 'Requires Comfort Access and Door and ground lighting. Showing the switch keeps your saved preference.',
    aliases: ['Puddle light menu', 'Entry lights', 'Door handles', '322'],
    availableWhen: guard(0x300000, 0x01, [1], 'Comfort Access must be configured in iDrive'), requires: handles,
    basis: 'The matching HMI field refers to Comfort Access in its G015 condition. Both saved reads have the menu enabled.',
    limit: 'The menu cannot add lighting hardware or switch off the light sensor.',
    links: [manual, welcome, 'https://betriebsanleitung365.de/marke/bmw/8er/2022/betriebsanleitung/seite-187']
});

// The door-open interruption setting depends on this front-window switch.
// Keep rear windows, remote operation and the frameless glass drop separate.
add(windows, 'FH_MAUT_ZU_VORNE', 0x351000, 0x10, {
    category: 'doors', title: 'One-touch front window closing',
    effect: 'With the door closed, pull a front window switch past the first stop and release it to close the window fully.',
    condition: 'With this off, hold the switch to close the window. Opening and remote closing have separate settings.',
    aliases: ['Auto up', 'Automatic front windows', 'One touch close', 'Express up', 'Mautschließen'],
    availableWhen: guard(0x351013, 0x04, [1], 'Power front windows required'),
    basis: 'Three window layouts agree on separate front and rear switches. Both saved reads enable one-touch closing in front.',
    limit: 'Keep the opening clear. Opening the door can interrupt closing depending on the door setting.',
    links: [manual, 'https://betriebsanleitung365.de/marke/bmw/8er/2022/betriebsanleitung/seite-122']
});

// SEAT_VENTILATION_FRONT is a separate equipment flag. Only expose the
// climate control request when the head unit already expects seat fans.
add(head, 'HVAC_SEATVENTILATION_FRONT', 0x300037, 0x02, {
    category: 'seats', title: 'Show front seat ventilation in climate settings',
    effect: 'Requests climate controls for the fans in the front seats. Fan speed and automatic climate rules stay unchanged.',
    condition: 'Requires ventilated seats and a compatible climate controller. Check the Climate menu in iDrive.',
    aliases: ['Cooled seats', 'Seat cooling', 'Seat fans', 'Active seat ventilation', '453', '4FM'],
    availableWhen: guard(0x300022, 0x80, [1], 'Front seat ventilation must be configured in iDrive'),
    basis: 'A comparison on this HU revision identifies both ventilation flags. The G015 climate setting references 453 and 4FM.',
    limit: 'Both saved reads have the two flags on. The available controls depend on the climate software and seat equipment.',
    links: [manual, 'https://www.g20-forum.de/forum/thread/6015-welche-arten-von-bmw-g20-sitzen-gibt-es/?pageNo=3']
});

module.exports = [body, head, windows];
module.exports.extras = extras;
