'use strict';

// S2 addresses and unshifted values checked against the matching E-Sys
// definitions. A G20 example is evidence of intent, never a revision match.
const hu = 'CAFD_00003E52_008_010_064';
const body = 'CAFD_00007083_029_060_008';
const license = 'CAFD_00005665_013_072_003';
const cluster = 'CAFD_00004508_007_000_010';
const maps = [
    { schema: 1, cafd: hu, module: 'HU_MGU', fields: [] },
    { schema: 1, cafd: body, module: 'BDC_BODY3', fields: [] },
    { schema: 1, cafd: license, module: 'BDC_BODY3', fields: [] },
    { schema: 1, cafd: cluster, module: 'DKOMBI4', fields: [] }
];
const names = 'https://github.com/shamair28/OpenCAFDMap/blob/' +
    '76550928254328f60bf3a98bf2a80eb68fe26751/definitions/untrimmed/';
const g20 = 'https://g20.bimmerpost.com/forums/';
const discussion = g20 + 'showthread/1789488/bimmercode-expert-mode-cheat-sheet?p=';
const june = g20 + 'attachment.php?attachmentid=2618356#page=';
const comparison = 'https://www.g20-forum.de/forum/thread/' +
    '393-codierungen-was-ist-im-g2x-einstellbar-mit-den-richtigen-f%C3%A4higkeiten-codierern/?pageNo=';
const manual = 'https://manualsfile.com/product/yvjpkrmxk.html';
const toggle = { 0: 'Off', 1: 'On' };
const hmi = '3000 · HMI';
const display = '3000 · Anzeige_Konfiguration';
const extras = [];
const guard = (address, mask, values, reason) => ({ address, mask, values, reason });

function field(cafd, group, id, address, mask, basis, limit, links, availableWhen, values = toggle) {
    const map = maps.find(m => m.cafd === cafd);
    const filename = cafd.slice(5, 13) + '.tsv.gz';
    const evidence = [names + filename, names + 'transferred/' + filename].concat(links);
    map.fields.push({ id, name: id, group, address, mask, values, factoryValues: Object.keys(values).map(Number),
        basis, limit, evidence, availableWhen });
    return { id, module: map.module, evidence, values };
}

function option(fields, category, title, effect, condition, aliases, equipment) {
    const parts = fields.map(({ id, module }) => ({ id, module }));
    const modules = Array.from(new Set(parts.map(p => p.module)));
    const references = new Set([].concat(...fields.map(f => f.evidence)));
    extras.push({ id: parts[0].id, parts, modules, category, title, effect, condition, aliases, equipment,
        choices: Object.values(fields[0].values), sources: [], references: Array.from(references) });
}

// The two settings have opposite polarities. Keep the FDL labels literal.
// partLabel maps the owner's On choice to Disabled for LIC_FEATURE_4.
// The first G20 post says to activate both. The June sheet, an 8TN
// comparison and the opposing G015 conditions agree on this pair. The
// front control reads 00 without 8TN and 02 with it. Preserve either.
const rear = [june + '1', june + '2',
    g20 + 'showthread/2170402/yes-ok-to-coding-features-on-idrive-8-5-with-secure-coding?p=31921764'];
option([
    field(hu, hmi, 'DAYDRIVING_LIGHT_REAR', 0x300020, 0x02,
        'The rear menu follows the main DRL control. Seven related layouts agree. The G015 condition for 01 excludes 8TN.',
        'Changes the available light settings. The driver profile can still leave the rear lights off.', rear,
        guard(0x30001f, 0x30, [0, 2], 'A supported daytime light menu configuration is required')),
    field(license, '3702 · LicFeatures', 'LIC_FEATURE_4', 0x370200, 0x10,
        'The 24-field layout identifies feature 4 at bit 4. G015 assigns 01 with 8TN. The rear menu uses 00 here.',
        'Disabled means the restriction is removed. This bit alone cannot establish the lamp state.', rear,
        undefined, { 0: 'Disabled', 1: 'Enabled' })
], 'exterior', 'Show rear daytime lights in iDrive',
    'Offers a separate rear daytime light switch under Exterior lighting.',
    'For the switch to control the lamps, set Rear daytime running lights to Follow iDrive. The front setting stays unchanged.',
    ['Rear DRL menu', 'Tail lights', 'Taillights', 'Rear LEDs', 'Feature_4', '8TN']);

// The two menu bits do not determine the actual rear lamp policy. In both
// saved 7083 files this selector is 00, a third case beyond the two settings
// illustrated in the 8TN comparison. Never force an always-on preference.
option([
    field(body, '3075 · LceMaster', 'STL_BEI_TFL', 0x307511, 0xc0,
        'The matching 3075 layout and two related layouts agree on all three codes. G015 references 8TN for 01 and 02.',
        'The 8TN comparison also changes other lamp settings. Lamp hardware and market software can limit operation.',
        rear.concat('https://www.g30-forum.de/forum/thread/1645-dab-nachr%C3%BCstung-bimmer-manufaktur/'),
        [guard(0x30750b, 0x30, [1, 2], 'Daytime running lights must be configured'),
            guard(0x307511, 0xc0, [0, 1, 2], 'Unknown rear daytime light configuration')],
        { 0: 'Off', 1: 'Always with front DRLs', 2: 'Follow iDrive' })
], 'exterior', 'Rear daytime running lights',
    'Choose whether the rear position lamps come on with the front daytime running lights.',
    'Follow iDrive uses the driver’s rear light preference. Show the rear daytime light switch in iDrive to change it.',
    ['Rear DRL', 'Tail lights', 'Taillights', 'Rear LEDs', 'Scandinavian DRL', 'Rear position lamps', '8TN']);

const camera = [discussion + '27099788', june + '2',
    'https://g05.bimmerpost.com/forums/attachment.php?attachmentid=2775656&d=1640789206#page=2',
    'https://manualsfile.com/product/q3feh8p32.html'];
option([
    field(hu, '300B · Camera', 'MACRO_TRAILER_COUPLING', 0x300b02, 0x80,
        'Three related parking layouts agree on the flag after the braking preferences. G015 links camera type 5 to 5DN.',
        'G015 defaults to 00. The trailer view is reported on other models. Camera software may omit it on this car.',
        camera, [guard(0x300b00, 0x1e, [5], 'Parking Assistant Plus camera configuration required'),
            guard(0x300b02, 0x01, [1], 'Rear camera view required'),
            guard(0x300b02, 0x02, [1], 'Camera view selector required')])
], 'assist', 'Rear camera zoom for a trailer hitch',
    'Requests a close-up view in the reversing camera to help align the hitch with a trailer.',
    'Requires a compatible camera and view selector. Some 8 Series cameras may ignore the request. Towing functions stay unchanged.',
    ['Towbar', 'Tow bar', 'Trailer coupling', 'Tow hitch', 'Rear view camera', '5DN']);

const phone = [discussion + '27099313', discussion + '27099721', names + '00007083.tsv.gz',
    'https://faq.bmwusa.com/s/article/Vehicle-Interior-Wireless-charging-tray-Reminder-function-24JUM?language=en_US',
    manual];
option([
    field(hu, hmi, 'WCA', 0x300037, 0x20,
        'The matching HMI layout places WCA beside NFC pairing. This flag and the body controller tray flag both reference 6NW.',
        'The iDrive tray menu and the reminder preference are separate. Charging power and NFC pairing stay unchanged.',
        phone, guard(0x300038, 0x03, [0, 1], 'A recognized wireless charging tray location is required'))
], 'idrive', 'Show wireless charging reminder setting',
    'Lets you choose whether iDrive reminds you when you leave a phone in the wireless charging tray.',
    'Select CAR → Settings → General settings → Wireless charging tray. The body controller must already recognize the tray.',
    ['Phone left behind', 'Forgotten phone', 'Mobile phone reminder', 'Wireless charger', 'WCA_ENABLE', '6NW'],
    { cafd: body, id: 'WCA_ENABLE', test: guard(0x30d300, 0x01, [1], 'Wireless charging tray must be enabled in the body controller') });

// The default lighting policy is present on cars with and without the
// hardware. Qualify the iDrive checkbox with the separate body switch.
const grille = [
    names + 'transferred/raw/00003E52.tsv.gz', names + 'transferred/00007083.tsv.gz',
    'https://cartechnology.co.uk/archive/index.php/thread-86595.html',
    'https://f92.bimmerpost.com/forums/showthread/2193716/lci-kidney-grille-conversion',
    'https://www.press.bmwgroup.com/usa/article/detail/T0365413EN_US/the-new-2023-8-series-coupe-convertible-and-gran-coupe'];
option([
    field(hu, hmi, 'BELEUCHTETE_NIERE', 0x30000e, 0x80,
        'Related HMI layouts identify this menu bit. Both saved head units have it off, as is the separate body lighting switch.',
        'The default lighting policy alone cannot confirm grille hardware. This leaves the radiator shutters alone.', grille)
], 'exterior', 'Show illuminated grille setting',
    'Adds the iDrive checkbox for lighting the kidney grille with the headlights.',
    'Requires an illuminated grille already configured in the body controller. The menu cannot power a retrofit.',
    ['Iconic Glow', 'Kidney grille lighting', 'Lit grille', 'BLN_AKTIV'],
    { cafd: body, id: 'BLN_AKTIV', test: guard(0x307504, 0x40, [1], 'Illuminated grille must be configured in the body controller') });

// G20 and G21 NCD comparisons show two independent pairs. Keep the
// head-unit request inspectable without a cluster file, and leave saved
// driver preferences (PIA) alone. Neither pair controls cruise or braking.
const gap = [manual, g20 + 'attachment.php?attachmentid=2580132#page=1',
    'https://github.com/packetpilot/bmw-f/blob/7db51ef8d1fe982a6b911da9f97ed555dd299056/cheats/jokinawa.xml#L223-L227',
    comparison + '219', comparison + '220'];
const hud = guard(0x300017, 0x40, [1], 'Head-up display required');
const hudEquipment = { cafd: hu, id: 'HUD_VERBAUT', test: hud };
const assist = [hud, guard(0x300a10, 0x01, [1], 'Driving Assistant Professional display configuration required')];
const distance = ['HUD distance', 'Following distance', 'Distance information', 'Gap to vehicle', 'Tailgating', '5AU'];
const hudLimit = 'The cluster must support the symbol. The driver still selects the display content in iDrive.';
option([
    field(hu, hmi, 'HUD_DISTANCE_INFO', 0x30001d, 0x01,
        'The G20 offset and mask agree with seven related layouts. The G015 condition references Live Cockpit Professional.',
        hudLimit, gap, assist),
    field(hu, hmi, 'HUD_CB_ABSTANDSINFO', 0x300019, 0x20,
        'Four related layouts agree on the menu bit. The G015 condition references both 5AU and 6U3.',
        hudLimit, gap, assist)
], 'cluster', 'Show following distance in HUD settings',
    'Offers the head-up display setting for the symbol that appears when the gap to the car ahead is too short.',
    'Requires a compatible cluster and Active Cruise Control equipment. The symbol can appear when cruise control is off.',
    distance);

const acc = guard(0x300011, 0x03, [2], 'Active Cruise Control display mode required');
const clusterLimit = 'A matching cluster read is required. Driver profiles retain their saved display preferences.';
option([
    field(cluster, display, 'CB_HUD_ABSTANDSINFO', 0x30006d, 0x10,
        'The cluster menu flag precedes the driver assistance checkbox. Its G015 conditions reference 5AU and 6U3.',
        clusterLimit, gap, acc),
    field(cluster, display, 'LDM_HUD_ABSTAND_ENABLE', 0x300001, 0x01,
        'The cluster distance flag and its menu entry share the same equipment references and both vary in the G20 comparison.',
        clusterLimit, gap, acc)
], 'cluster', 'Following distance symbol in the HUD',
    'Lets the cluster show the short-gap symbol on the windshield. It leaves the cruise following distance and braking unchanged.',
    'Select distance information in the head-up display settings. The 8 Series manual describes it above about 70 km/h with cruise off.',
    distance, hudEquipment);

// The exact 5dc6271fdfafa148 cluster layout identifies this permission.
// The six-field G20 recipe changes separate menu choices. The later
// report reverses each setting and three names are absent from this
// layout. Keep the driver's choice, gear and shift-light flags intact.
const sport = [manual, g20 + 'attachment.php?attachmentid=2580132#page=2',
    g20 + 'showthread/1789488/bimmercode-expert-mode-cheat-sheet/page/34?p=32417066',
    'https://minkara.carview.co.jp/userid/266865/car/2956794/6283861/note.aspx'];
option([
    field(cluster, display, 'HUD_SPORTANZEIGE_ENABLE', 0x30006a, 0x20,
        'Six layouts agree on the Sport display flag just before the gear and shift lights. G015 references 6U3.',
        'Two G20 reports give opposite values for six menu flags. Three have no confirmed match here. This changes only the display permission.',
        sport)
], 'cluster', 'Sport tachometer in the HUD',
    'Lets the cluster show engine speed on the windshield. The gear and shift lights have separate settings.',
    'Select Sport displays under CAR → Settings → Displays → Head-up display. Automatic switching depends on the installed software.',
    ['Sport displays', 'Head-up display', 'HUD tachometer', 'Rev counter', 'RPM', 'Sport mode'], hudEquipment);

// Offer only the extra entry in the three-choice menu. Retain both exit
// choices and leave the saved selection in the driver profile alone.
option([
    field(cluster, display, 'CB_HUD_LIST_SPORT_PERMANENT', 0x30006f, 0x04,
        'The cluster layout separates Always, Off and By driving mode. All three choices have a G015 condition referencing 6U3.',
        'A menu choice can appear even if this cluster layout cannot draw the tachometer.', sport,
        [guard(0x30006a, 0x20, [1], 'Sport displays in the head-up display required'),
            guard(0x30006e, 0x40, [1], 'The Sport display menu must already offer Off'),
            guard(0x30006e, 0x80, [1], 'The Sport display menu must already offer By driving mode')])
], 'cluster', 'Offer Always for Sport HUD',
    'Adds Always to the Sport displays menu so you can request the tachometer outside Sport mode.',
    'Choose Always in Head-up display settings. Off and By driving mode stay available.',
    ['Permanent sport display', 'Always show RPM', 'HUD rev counter', 'Sport tachometer'], hudEquipment);

const heat = [manual, june + '1', june + '2'];
const seatLimit = 'The G20 author reports that the setting may reset. Seat modules and upholstery can limit support.';
option([
    field(hu, hmi, 'HVAC_SEATHEAT_DISTR_FOND', 0x300037, 0x01,
        'The rear heat balance control sits next to front ventilation in the matching HMI layout.',
        seatLimit, heat, guard(0x300023, 0x04, [1], 'Rear heating must be configured in iDrive')),
    field(body, '3090 · HcSeatHeating', 'SITZHEIZUNG_FOND_SCHICHTUNG', 0x309002, 0x10,
        'The matching 3090 layout places rear heat distribution directly below the rear heater type.',
        seatLimit, heat, guard(0x309002, 0xe0, [1, 2, 5, 6], 'Rear seat heating required'))
], 'seats', 'Rear seat heating balance',
    'Offers an adjustment for how much warmth goes to the rear seat cushion and how much goes to the backrest.',
    'Requires compatible heated rear seats. Some cars show the control but forget the adjustment. Front seat settings stay separate.',
    ['Rear seat heat distribution', 'Rear cushion', 'Rear backrest', 'Fond']);

module.exports = maps;
module.exports.extras = extras;
