'use strict';

// Unshifted values at S2 addresses. Each coordinate and factory assignment
// was compared with the exact revision using the stock E-Sys CAF reader.
// BMW's trimmed data supplies the layout. Public names and observed effects
// have separate provenance. No build or runtime request contacts these sites.
const names = 'https://github.com/shamair28/OpenCAFDMap/blob/' +
    '76550928254328f60bf3a98bf2a80eb68fe26751/definitions/README.md';
const recipe = 'https://github.com/packetpilot/bmw-f/blob/' +
    '7db51ef8d1fe982a6b911da9f97ed555dd299056/cheats/jokinawa.xml';
const published = 'https://bimmercode.app/vehicles/g15/#';
const g20 = 'https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2580132#page=2';
const g05 = 'https://g05.bimmerpost.com/forums/attachment.php?attachmentid=2775656&d=1640789206#page=2';
const notices = g05.replace('#page=2', '#page=1');
const m850 = 'https://f92.bimmerpost.com/forums/showthread/1762210/esys-coding-m850-saunders-consolidated-coding-thread';
const comfort = 'https://g20.bimmerpost.com/forums/showthread/1737351/coding-comfort-plus-on-m340i';
const comfortReport = 'https://f92.bimmerpost.com/forums/showthread/2154021/coding-comfort-plus-on-m850i?p=31719362';
const sport = 'https://www.bmwfaq.org/threads/programacion-x3-x4-g01-g02-con-bimmercode.1002415/page-9';
const displayCoding = 'https://www.bimmerguide.de/g2x-coding-m-display-alpna-display/';
const usb = 'https://www.g20-forum.de/forum/thread/3118-navi-display-8-8-gegen-10-25-austauschen/?pageNo=5';
const x5 = 'https://www.scribd.com/document/836548592/X5CodingSpreadSheet-version-1';
const menuReport = 'https://minkara.carview.co.jp/userid/458038/car/3130194/6473733/note.aspx';
const recirculation = 'https://f80.bimmerpost.com/forums/attachment.php?attachmentid=2041684&d=1556445301#page=5';
const climateReport = 'https://www.bmwclub.ru/threads/kodirovanie-g05-delimsja-opytom.1325229/page-115';
const manual = 'https://manualsfile.com/product/yvjpkrmxk.html';
const huNames = names.replace('README.md', 'untrimmed/transferred/00003E52.tsv.gz');
const lightingGuide = 'https://faq.bmwusa.com/s/article/FAQ-How-do-I-turn-on-and-adjust-the-ambient-lighting-in-my-BMW-0iLTV?language=en_US';
const ambientControls = [huNames, lightingGuide, manual,
    'https://www.motor-talk.de/forum/ambientebeleuchtung-nachruesten-codieren-t6980371.html?page=1'];
const touchGuide = 'https://faq.bmwusa.com/s/article/BMW-iDrive-Operating-elements-BMW-Controller-Touchpad-V5SR7?language=en_US';
const speakerReport = 'https://www.motor-talk.de/forum/b-w-ambiente-beleuchtung-t7603764.html';
const g22 = 'https://bimmercode.app/vehicles/g22/#';
const toggle = { 0: 'Off', 1: 'On' };
const relief = { 0: 'Off', 1: 'On', 2: 'Ventilation', 3: 'Heat and ventilation' };
const layout = 'Matching group layout and named values on this software family';
const identity = 'Position and neighboring masks agree across related layouts. Name transferred from another revision.';
const secondary = 'Both saved head-unit reads agree with this field. The driver-visible effect still needs checking.';
const groups = { 0x3000: 'HMI', 0x3002: 'Audio', 0x3007: 'Entertainment', 0x3008: 'Driving modes',
    0x300a: 'Assistance displays', 0x300b: 'Camera', 0x3010: 'M displays' };

function field(id, name, address, mask, values, references, options) {
    const did = address >>> 8;
    const source = id ? [published + id] : [];
    return Object.assign({
        id, name, group: did.toString(16).toUpperCase() + ' · ' + groups[did], address, mask, values,
        basis: layout, factoryValues: Object.keys(values).map(Number), evidence: [names].concat(source, references)
    }, options);
}
const guard = (address, mask, values, reason) => ({ address, mask, values, reason });
const withRoof = guard(0x300006, 0x02, [1], 'A panoramic roof needs to be present in iDrive');
const frontHeat = guard(0x300023, 0x02, [1], 'Front heating must be configured in iDrive');
const rearHeat = guard(0x300023, 0x04, [1], 'Rear heating must be configured in iDrive');
const rdc = [
    guard(0x300014, 0x04, [1], 'Tire pressure monitoring with sensors required'),
    guard(0x300014, 0xc0, [2], 'Direct pressure monitoring must be configured')
];
const hu = [
    field('5_FACH_TIPPBLINKEN', '5_FACH_TIPPBLINKEN', 0x300000, 0x04, toggle, [recipe + '#L249-L254']),
    field('DOOR_LOCK_AFTER_DRIVING_AWAY', 'DOOR_LOCK_AFTER_DRIVING_AWAY', 0x300002, 0x10, toggle, [],
        { limit: 'A separate driver profile preference controls the lock action.' }),
    field('LEGAL_DISCLAIMER', 'LEGAL_DISCLAIMER_TIME', 0x300003, 0xff,
        { 0: 'Off', 10: 'Timed notice', 255: 'Permanent notice' }, [recipe + '#L228-L231', notices]),
    field('STARTUP_EMBLEM', 'STARTUP_EMBLEM', 0x30000b, 0x1e,
        { 0: 'BMW', 1: 'M variant 1', 2: 'BMW i', 3: 'ALPINA', 4: 'Rolls-Royce' }, [g20],
        { factoryValues: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
            limit: 'No separate Default code established. Restore the original to undo.' }),
    field('RDC_DRUCK_TEMP', 'RDC_DRUCK_TEMP', 0x300014, 0x03,
        { 0: 'Off', 1: 'Pressure only', 2: 'Pressure and temperature' }, [g20, g05], { availableWhen: rdc }),
    field('ACOUSTICAL_LOCK_CONFIRM_CHECKBOX', 'ACOUSTICAL_LOCK_CONFIRM', 0x30001c, 0x10, toggle, [],
        { basis: identity, limit: 'Seven layouts agree. SA302 selects the neighboring alarm flag and contributes here.',
            availableWhen: guard(0x30001c, 0x08, [1], 'An alarm system needs to be present in iDrive') }),
    field('DAYDRIVING_LIGHT_CHECKBOX', 'DAYDRIVING_LIGHT', 0x30001f, 0x30,
        { 0: 'Fixed off', 1: 'Fixed on', 2: 'On' }, [menuReport],
        { limit: 'Only the standard menu is offered. Hiding the checkbox can force a lighting state.' }),
    field('XVIEW', 'X_VIEW', 0x300020, 0x20, toggle, [menuReport],
        { basis: identity, limit: 'Seven related layouts agree. Available information varies with the drivetrain.' }),
    field('AUTO_HEATED_STEERING_WHEEL_1_2', 'AKT_AUTO_LENKRADHEIZUNG', 0x30002f, 0x04, toggle, [g05]),
    field('AUTO_SEAT_HEATING_REAR_1_2', 'AKT_AUTO_SITZE_FOND', 0x30002f, 0x38, relief, [g05],
        { preserveMask: 2, choiceAvailableWhen: { On: rearHeat, 'Heat and ventilation': rearHeat },
            limit: 'Preserve ventilation. Require a separate rear heating equipment indication.' }),
    field('AUTO_SEAT_HEATING_FRONT_1_2', 'AKT_AUTO_SITZE_FRONT', 0x300031, 0x07, relief, [g05],
        { preserveMask: 2, choiceAvailableWhen: { On: frontHeat, 'Heat and ventilation': frontHeat },
            limit: 'Preserve the independent ventilation setting.' }),
    field('SUNROOF_RAIN_CLOSING_2_OF_2', 'REGEN_SCHLIESSEN', 0x300033, 0x80, toggle, [x5],
        { basis: identity, availableWhen: withRoof,
            limit: 'Three related layouts agree. Also requires the roof controller, rain detection and a sliding roof.' }),
    field('B_AND_W_MENU', 'AUDIO_SYSTEM', 0x300200, 0x0f, { 2: 'Harman Kardon', 3: 'On' }, [m850],
        { basis: identity, factoryValues: [0, 1, 2, 3, 4, 5, 6],
            availableWhen: guard(0x300200, 0x0f, [2, 3], 'Harman Kardon audio configuration required'),
            limit: 'Two layouts agree. SA6F1 selects code 3. A menu cannot identify the fitted speakers.' }),
    field('VOLUME_POPUP_DISPLAY', 'VOLUME_POPUP_DISPLAY', 0x300200, 0x80, toggle, [g20, recipe + '#L306-L310']),
    field('VOL_MAX_ON', 'VOL_MAX_ON', 0x300201, 0xff,
        { 10: '10%', 20: '20%', 25: '25%', 30: '30%', 40: '40%', 50: '50%' }, [recipe + '#L311-L315'],
        { basis: 'BMW assigns 25. A G-series example uses 0x32 for 50%. Other published steps use the same percentage scale.',
            factoryValues: [25], limit: 'The additional percentages are custom values.' }),
    field('COVER_SUPPORT', 'ENT_COVER_SUPPORT', 0x300701, 0x10, toggle, [], { limit: secondary }),
    field('API_USB_VIDEO', 'ENT_USB_VIDEO_SUPPORT', 0x300702, 0x04, toggle, [usb],
        { availableWhen: [guard(0x300701, 0x40, [1], 'Media video support required'),
            guard(0x300702, 0x03, [1, 2, 3], 'An enabled USB input is required')],
            limit: 'USB media support only. View video while parked.' }),
    field('SPORT_DISPLAYS_LAYOUT', 'SPORT_DISPLAYS', 0x300805, 0x03,
        { 0: 'Off', 1: 'Power and torque', 2: 'All five gauges' }, [sport],
        { factoryValues: [0, 1, 2, 3], limit: 'Code 3 has no confirmed gauge layout.' }),
    field('G_METER_MAX_VALUE', 'G_METER_MAX_VAL', 0x300805, 0x1c,
        { 0: '0.8 g', 1: '0.9 g', 2: '1.0 g', 3: '1.2 g', 4: '1.5 g', 5: '1.8 g', 6: '2.0 g' },
        [displayCoding, 'https://g20.bimmerpost.com/forums/showthread/1710156/m-logo-coding-in-default-instrument-cluster-tutorial?p=26038580']),
    field('SPURWECHSELASSISTENT_2_OF_3', 'SPURWECHSELASSISTENT', 0x300a0b, 0x01, toggle, [g20],
        { limit: 'Menu only. The published three-part recipe requires SAS2.' }),
    field('LEGAL_DISCLAIMER_CAM', 'MACRO_CAM_LEGALDISCLAIMER', 0x300b01, 0xff,
        { 0: 'Off', 6: 'Timed notice', 255: 'Permanent notice' }, [recipe + '#L217-L221', notices]),
    field('LEGAL_DISCLAIMER_NIGHTVISION', 'MACRO_NIVICAM_LDISCLAIMER', 0x300a0c, 0xff,
        { 0: 'Off', 6: 'Timed notice', 255: 'Permanent notice' },
        [notices, 'https://static.nhtsa.gov/odi/tsbs/2019/MC-10159149-9999.pdf#page=1'], {
            basis: 'Eleven layouts agree with this notice field and its three codes.',
            limit: 'Both camera flags are indirect evidence. Confirm the Night Vision option separately.',
            availableWhen: [guard(0x300a0b, 0x08, [1], 'Night Vision camera configuration required'),
                guard(0x300a01, 0x03, [1], 'Night pedestrian detection configuration required')]
        }),
    // RUEKO is inverted. Do not change the neighboring full M display flag.
    field('TIRE_WIDGET', 'M_VEHICLE_SP2018_RUEKO', 0x301004, 0x40, { 0: 'On', 1: 'Off' },
        ['https://g05.bimmerpost.com/forums/showthread/2084983/what-do-you-code-in-out-of-your-bmw?p=30932363'],
        { availableWhen: rdc,
            limit: 'Requires compatible cluster software and wheel sensors.' }),
    field('ENGINE_SOUND', 'DISPLAY_MENU_CONFIGURATION_ENGINE_SOUND', 0x300009, 0x04, toggle,
        ['https://minkara.carview.co.jp/userid/2799618/car/2906275/5985945/note.aspx'], {
            availableWhen: guard(0x30000e, 0x60, [1, 2], 'A configurable engine sound profile is required'),
            limit: 'Shows the menu only when configuration is already available. Leaves cabin sound generation unchanged.'
        })
];

const extras = [];
function extra(map, module, name, group, address, mask, values, category, title, effect, condition, references, options) {
    const item = field(null, name, address, mask, values, references, Object.assign({ id: name, group }, options));
    map.push(item);
    extras.push({ id: name, modules: [module], category, title, effect, condition, sources: [],
        choices: Object.values(values), references: item.evidence });
}

const fes = '3008 · Driving modes';
const fesNotes = { basis: 'This setting differs in the two archived head-unit reads and agrees with a G-series recipe.',
    limit: 'Several options changed together in those reads. Chassis response depends on vehicle equipment.' };
extra(hu, 'HU_MGU', 'FES_COMFORT_PLUS', fes, 0x300800, 0x20, toggle, 'engine',
    'Offer COMFORT PLUS', 'Offers COMFORT PLUS in the selector and iDrive. Leaves the ECO PRO options alone.',
    'Requires compatible chassis software. The menu alone cannot change the dampers.',
    [comfortReport, comfort, recipe + '#L322-L326'], fesNotes);
extras[0].modules = ['BDC_BODY3', 'HU_MGU'];
extras[0].aliases = ['COMFORT+', 'Comfort Plus mode'];
extra(hu, 'HU_MGU', 'ECO_CONF_ATTENUATION_COMFPLUS', fes, 0x300803, 0x20, toggle, 'engine',
    'COMFORT PLUS damping in ECO PRO', 'Offers the softer damping choice when setting up ECO PRO Individual.',
    'Requires compatible adaptive dampers.', [comfortReport, comfort, recipe + '#L322-L326'], fesNotes);
extra(hu, 'HU_MGU', 'ECO_CONF_STEERING_COMFPLUS', fes, 0x300803, 0x40, toggle, 'engine',
    'COMFORT PLUS steering in ECO PRO', 'Offers the lighter steering choice when setting up ECO PRO Individual.',
    'Available steering options depend on the chassis software.', [comfortReport, comfort, recipe + '#L322-L326'], fesNotes);

const ecoMenu = [
    guard(0x300800, 1, [1], 'Driving mode menu required'),
    guard(0x300800, 0x40, [1], 'ECO PRO required'),
    guard(0x300801, 1, [1], 'ECO PRO Individual required')
];
const ecoSources = [huNames, manual,
    'https://faq.bmwusa.com/s/article/Driving-experience-BMW-EfficientDynamics-ECO-PRO-mode-EfficientDynamics-functions-Ui6wu?language=en_US',
    'https://x3.xbimmers.com/forums/showthread/1477248/bimmercode-coding-on-g01-share-you-coding-changes/page/125?p=26905127'];
const ecoEvidence = { basis: 'Four driving-mode layouts agree. Both saved head units include this ECO PRO menu entry.',
    limit: 'The menu and the choice saved in the driver profile are independent.' };
extra(hu, 'HU_MGU', 'ECO_CONF_CLIMATE', fes, 0x300802, 0x10, toggle, 'climate',
    'Show ECO PRO climate setting', 'Adds an ECO PRO Individual choice to reduce energy use for cabin heating and cooling.',
    'Select it under Driving mode in iDrive. The cabin may warm or cool more slowly and vary from the set temperature.',
    ecoSources, Object.assign({ availableWhen: ecoMenu }, ecoEvidence));
extra(hu, 'HU_MGU', 'ECO_CONF_SEATHEATING', fes, 0x300802, 0x08, toggle, 'seats',
    'Show ECO PRO seat climate setting', 'Adds an ECO PRO Individual choice to reduce seat heating and fitted seat ventilation.',
    'Choose it under Driving mode in iDrive. The driver profile stores the preference separately.',
    ecoSources, Object.assign({ availableWhen: ecoMenu.concat(frontHeat) }, ecoEvidence));
extra(hu, 'HU_MGU', 'ECO_CONF_LIGHT_SIGHT', fes, 0x300802, 0x60, toggle, 'climate',
    'Show ECO PRO mirror and rear window heating',
    'Adds the Light and sight option to ECO PRO Individual. Selecting it reduces mirror and rear defroster heating power.',
    'The driver chooses whether to use it. Allow extra time to clear the glass.',
    ecoSources.concat('https://www.carmanualsonline.info/bmw-8-series-coupe-2020-owners-manual/29',
        'https://www.manualslib.com/manual/3929429/Bmw-840i-2022.html?page=308', huNames),
    { availableWhen: ecoMenu.concat(guard(0x300802, 0x60, [0, 1], 'Keep the existing visibility menu configuration')),
        factoryValues: [0, 1, 2], basis: 'Four 3008 layouts agree on this two-bit field. Both archived menus use 01.',
        limit: 'The sight-only variant is excluded from automatic selection on G015. Headlamp settings stay unchanged.' });
extras[extras.length - 1].aliases = ['ECO PRO light and sight', 'Defogger', 'Heated mirrors', 'Rear window defroster'];

const bluetooth = [
    guard(0x300103, 0x10, [1], 'Bluetooth module required'),
    // The charging tray menu can be disabled independently. The two-mic
    // assignment has its own 6NW condition and survives that preference.
    guard(0x30021e, 0x38, [7], 'Enhanced two-microphone phone configuration required')
];
const phoneSources = [huNames, 'https://f92.bimmerpost.com/forums/attachment.php?attachmentid=1948432&d=1543869051#page=18',
    'https://faq.bmwusa.com/s/article/Connectivity-Bluetooth-Pair-multiple-devices-5e29Q',
    'https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2171317#page=88',
    'https://www.g20-forum.de/forum/thread/1425-2-handys-gleichzeitig/?postID=36705'];
const btDetails = { factoryValues: [1, 2, 3, 4, 5],
    basis: 'The two connection counts share one byte. Both saved files have two for each. The G015 branch excludes counts above two.',
    limit: 'The microphone configuration is an equipment clue. Hardware and phone software can limit simultaneous connections.' };
extra(hu, 'HU_MGU', 'MAX_NUMBER_OF_CONNECTED_HFP_DEVICES', '3003 · Telephone', 0x30030d, 0x07,
    { 1: 'One phone', 2: 'Two phones' }, 'idrive', 'Phones connected for calls',
    'Sets how many Bluetooth phones can stay connected for calling.',
    'Two connections let you receive calls on either phone. Calls stay separate. Saved pairings are unchanged.',
    phoneSources, Object.assign({ availableWhen: bluetooth.concat(
        guard(0x30030d, 7, [1, 2], 'Unrecognized hands-free limit')) }, btDetails));
extra(hu, 'HU_MGU', 'MAX_NUMBER_OF_CONNECTED_BTAS_DEVICES', '3003 · Telephone', 0x30030d, 0x38,
    { 1: 'One device', 2: 'Two devices' }, 'audio', 'Bluetooth audio connections',
    'Sets how many Bluetooth audio sources can stay connected for playback.',
    'Choose one source to listen to at a time. The number of phones available for calls stays the same.',
    phoneSources, Object.assign({ availableWhen: bluetooth.concat(
        guard(0x300701, 2, [1], 'Bluetooth audio control required'),
        guard(0x30030d, 0x38, [1, 2], 'Unrecognized audio connection limit')) }, btDetails));

const hmi = '3000 · HMI';
const startup = [displayCoding,
    'https://g20.bimmerpost.com/forums/showthread/1789488/bimmercode-expert-mode-cheat-sheet/page/35?p=32650428'];
extra(hu, 'HU_MGU', 'STARTUP_TYPE', hmi, 0x30000c, 0x03,
    { 0: 'Black screen', 1: 'Splash screen', 2: 'Animation', 3: 'Welcome screen' },
    'idrive', 'iDrive startup screen', 'Choose an animation or the standard welcome screen for a full iDrive start.',
    'Waking from sleep can skip the animation. The logo is a separate setting.',
    [huNames, ...startup],
    { basis: 'The HMI layout and names agree at byte 12. Both saved reads use 02, while the G015 reference selects 03.',
        limit: 'The related G-series guide identifies 02 and 03. Black and Splash are Expert choices with unverified results.' });
extras[extras.length - 1].choices = ['Animation', 'Welcome screen'];

// This is a system quick-resume limit. Keep it in the Expert tree. The
// 13-code sequence at byte 30 matches cead695697e687ef and both neighbors.
// The transferred by-index candidate at byte 22 is an unrelated single bit.
const cycleLimit = 'INSTANT_ON_MAX_LIFECYCLES';
const cycleValues = [16, 32, 48, 64, 80, 96, 128, 160, 192, 224, 253];
const cycles = {};
for (const n of cycleValues) cycles[n] = n + ' cycles';
hu.push(field(null, cycleLimit, 0x30041e, 0xff, cycles,
    [huNames.replace('transferred/', 'transferred/raw/'), ...startup], {
        id: cycleLimit, group: '3004 · System configuration', factoryValues: [0, ...cycleValues, 254],
        observed: { 0: 'Special suspend mode', 254: 'Test mode' },
        basis: 'The code sequence and adjacent fields agree with an earlier system layout. Both archived values are 80 cycles.',
        limit: 'Limits quick-resume cycles. A lower count may lead to more full starts. It cannot guarantee animation playback.'
    }));

// Match the two full bytes for the illustration and trim after the six
// preceding masks. The raw name index of 293 is 320 on this layout.
const paints = {
    0x01: ['Alpine White', '300', '#F2F4F4'], 0x03: ['Carbon Black', '416', '#23324A'],
    0x04: ['Black Sapphire', '475', '#25282D'], 0x0a: ['Mineral White', 'A96', '#E7E4DB'],
    0x17: ['Sonic Speed Blue', 'C1A', '#1464A1'], 0x1f: ['Sunset Orange', 'C1X', '#CD552E'],
    0x2c: ['Dravit Grey', 'C36', '#77746C'], 0x2e: ['Barcelona Blue', 'C38', '#51758B'],
    0x50: ['Tanzanite Blue II', 'C3Z', '#1B335D']
};
const paintValues = {}, paintNotes = {}, paintSamples = {};
for (const [n, [label, code, sample]] of Object.entries(paints)) {
    paintValues[n] = label;
    paintNotes[label] = 'BMW paint ' + code + ' · Approximate swatch. Other screens may use a standard car illustration.';
    paintSamples[label] = sample;
}
extra(hu, 'HU_MGU', 'VEHICLE_COLOUR', hmi, 0x30003c, 0xff, paintValues, 'idrive', 'Car color in iDrive',
    'Requests a different paint color for the car illustration in iDrive. Vehicle order and trim stay unchanged.',
    'Colors are approximate. Parking and cluster views can use their own graphics.',
    [huNames.replace('transferred/', 'transferred/raw/'), huNames.replace('transferred/', 'transferred/raw/byindex/'),
        'https://f92.bimmerpost.com/forums/attachment.php?attachmentid=2064953&d=1559075210&stc=1#page=7',
        'https://g05.bimmerpost.com/forums/showthread/2079518/how-to-change-vehicle-color-in-combine-and-head-unit',
        'https://g30.bimmerpost.com/forums/showthread/1800045/coding-m-logo-m-font-and-changing-car-color-and-trim-line?p=27680109',
        'https://www.g20-forum.de/forum/thread/393-codierungen-was-ist-im-g2x-einstellbar-mit-den-richtigen-f%C3%A4higkeiten-codierern/?pageNo=168'],
    { basis: 'Two related layouts agree on the full byte before TRIM_LINE. Both G15 files select 04. Names match the M850i paint list.',
        availableWhen: [guard(0x300004, 0x1f, [3], 'Coupé illustration required'),
            guard(0x300005, 0xf0, [2], 'iDrive 7 illustration required'),
            guard(0x30003d, 0xff, [1], 'Matching M Sport illustration required'),
            guard(0x30003c, 0xff, Object.keys(paintValues).map(Number), 'Unconfirmed illustration color')],
        limit: 'Illustration support varies with the installed graphics. The swatches are visual guides.' });
Object.assign(extras[extras.length - 1], { choiceConditions: paintNotes, swatches: paintSamples,
    excludedVariants: ['G14', 'G16', 'F91', 'F92', 'F93'] });

extra(hu, 'HU_MGU', 'SVS_CONTROL_LENKRADHEIZUNG', hmi, 0x30002d, 0x80, toggle, 'climate',
    'Steering wheel heating by voice', 'Tells BMW voice control that it can offer a steering wheel heating command.',
    'Requires a heated steering wheel. Some voice software still rejects the command. Automatic heating stays separate.',
    [huNames, 'https://www.bmw.ie/en/digital-services/bmw-intelligent-personal-assistant.html',
        'https://www.g30-forum.de/forum/thread/482-lenkradheizung-nachr%C3%BCsten/?pageNo=15',
        'https://www.g20-forum.de/forum/thread/1095-lenkradheizung-nachr%C3%BCsten/?pageNo=26'],
    { availableWhen: [guard(0x300029, 0xc0, [3], 'BMW voice control required'),
        guard(0x30002e, 3, [2], 'Climate voice control required')],
    basis: 'The G015 assignment references 4HB, as does the heated wheel equipment flag. Both saved readings have voice control enabled.',
    limit: 'This is the head-unit permission. The physical button, automatic heating rules and voice service have separate requirements.' });
extras[extras.length - 1].equipment = { cafd: 'CAFD_00007083_029_060_008', id: 'LRE_LHZ_VERBAUT',
    test: guard(0x314202, 0x80, [1], 'Heated steering wheel required') };

const am = 'TUNER_AM_AVAILABILITY';
const amSources = [huNames,
    'https://github.com/shamair28/OpenCAFDMap/blob/76550928254328f60bf3a98bf2a80eb68fe26751/definitions/untrimmed/transferred/raw/00004224.tsv.gz',
    'https://www.g20-forum.de/forum/thread/393-codierungen-was-ist-im-g2x-einstellbar-mit-den-richtigen-f%C3%A4higkeiten-codierern/?pageNo=220',
    'https://g20.bimmerpost.com/forums/showthread/1789488/bimmercode-expert-mode-cheat-sheet/page/29?p=32068818',
    'https://g80.bimmerpost.com/forums/attachment.php?attachmentid=2647844&d=1626134707#page=36'];
// The MGU label really does omit the I. Both fields have the same G015
// assignment order and conditions. Keep the other two tuner modes intact.
const amEvidence = { id: am, factoryValues: [0, 1, 2, 3], observed: { 2: 'TRF only', 3: 'AM and TRF' },
    limit: 'AM reception requires a compatible tuner. Region and traffic radio are left alone.' };
const americanTuner = 'Requires the Americas radio configuration';
const noTraffic = 'This configuration also controls traffic radio';
hu.push(field(null, 'TUNER_AM_AVAILABILTY', 0x30021f, 3, toggle, amSources, Object.assign({}, amEvidence, {
    availableWhen: [guard(0x30021e, 0xc0, [2], americanTuner), guard(0x30021f, 3, [0, 1], noTraffic)],
    basis: 'A G20 NCD comparison identifies Off and AM only. Both G15 snapshots have AM enabled in both units.'
})));
const radio = field(null, am, 0x300204, 0xf0, toggle, amSources, Object.assign({}, amEvidence, {
    group: '3002 · Broadcast',
    availableWhen: [guard(0x300204, 0x0f, [2], americanTuner), guard(0x300204, 0xf0, [0, 1], noTraffic)],
    basis: 'All 21 original broadcast fields align four bytes later. The region, AM and satellite radio conditions confirm the shift.'
}));
extras.push({ id: am, modules: ['HU_MGU', 'RAM'], sources: [], category: 'audio', choices: ['Off', 'On'],
    title: 'AM radio source', effect: 'Shows AM in the media sources and enables the tuner for AM stations.',
    condition: 'Requires an AM tuner. The FM band, HD Radio and radio region stay the same.',
    aliases: ['TUNER_AM_AVAILABILTY'], references: radio.evidence });
const rds = 'TUNER_FM_RDS_SWITCH';
const rdsSources = amSources.concat('https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2171278#page=41',
    'https://g20.bimmerpost.com/forums/showthread/1789488/bimmercode-expert-mode-cheat-sheet/page/30?p=32242672');
const rdsEvidence = { id: rds, factoryValues: [0, 1, 2, 3],
    basis: 'Both G015 branches agree on the two fixed modes and exclude the two menu variants. Both G15 files show fixed On.',
    limit: 'FM metadata depends on the station. HD Radio can supply independent information.' };
hu.push(field(null, rds, 0x30021f, 0x0c, toggle, rdsSources, Object.assign({}, rdsEvidence, {
    availableWhen: [guard(0x30021e, 0xc0, [2], americanTuner), guard(0x30021f, 0x0c, [0, 1], 'Fixed RDS mode required'),
        guard(0x30021f, 0x30, [0], noTraffic)]
})));
const ramRds = field(null, rds, 0x300205, 0x3c, toggle, rdsSources, Object.assign({}, rdsEvidence, {
    group: '3002 · Broadcast',
    availableWhen: [guard(0x300204, 0x0f, [2], americanTuner), guard(0x300205, 0x3c, [0, 1], 'Fixed RDS mode required'),
        guard(0x300205, 3, [0], 'Automatic frequency following is active'), guard(0x300206, 0x0f, [0], noTraffic)]
}));
extras.push({ id: rds, modules: ['HU_MGU', 'RAM'], sources: [], category: 'audio', choices: ['Off', 'On'],
    title: 'FM station information (RDS)', effect: 'Requests FM station names and other information sent over RDS.',
    condition: 'The station must broadcast RDS. HD Radio can still supply information. Frequency following stays unchanged.',
    references: ramRds.evidence });
const access = guard(0x300000, 0x01, [1], 'Comfort Access configuration required');
const accessLinks = [manual,
    'https://g20.bimmerpost.com/forums/showthread/1791723/coding-comfort-access-contactless-entering-lock-when-walking-away'];
const accessEvidence = { availableWhen: access, basis: 'Fifteen layouts agree. A G20 owner reported the menu with both flags enabled.',
    limit: 'These two iDrive controls cannot add the key detection hardware or change the driver profile.' };
const touchless = 'CKT_DOOR_LOCK_UNLOCK', keyPreference = 'KEY_CONF_UNLOCK_VEHICLE';
extra(hu, 'HU_MGU', touchless, hmi, 0x30000c, 0x04, toggle, 'doors', 'Show touchless access in iDrive',
    'Shows key and Comfort Access preferences for unlocking on approach and locking on departure.',
    'Requires touchless Comfort Access. The menu can appear on cars without the required key hardware.',
    accessLinks, accessEvidence);
hu.push(field(null, keyPreference, 0x300035, 0x80, toggle, accessLinks,
    Object.assign({ id: keyPreference }, accessEvidence)));
extras[extras.length - 1].parts = [touchless, keyPreference].map(id => ({ id, module: 'HU_MGU' }));
extra(hu, 'HU_MGU', 'WELCOME_LIGHT', hmi, 0x30001f, 0x40, toggle, 'exterior',
    'Show welcome light setting in iDrive', 'Adds a welcome lighting choice to Exterior lighting.',
    'The unlock pattern, light sensor and driver preference still determine when the lamps illuminate.',
    [manual], { basis: 'Seven related layouts agree. The G015 reference and both archived reads have the flag enabled.' });
extra(hu, 'HU_MGU', 'SETTINGS_AUTOMATIC_EXT_MIRROR_FOLDING', hmi, 0x300021, 0x03, toggle, 'doors',
    'Show automatic mirror folding in iDrive', 'Adds a checkbox for folding the mirrors each time you lock the car.',
    'Requires power-folding mirrors. Holding Lock to fold is a separate action.',
    [manual, 'https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2171317#page=108'],
    { basis: 'Seven related layouts agree. Both archived reads have the checkbox enabled.' });
extra(hu, 'HU_MGU', 'LAUTSPRECHERBELEUCHTUNG_WEISS_ODER_FARBE', '3002 · Audio', 0x300222, 0x80,
    toggle, 'interior', 'Show speaker light color setting',
    'Adds a choice between white and the ambient color in the Bowers & Wilkins lighting menu.',
    'Needs color-capable Bowers & Wilkins speakers. Muting the audio turns their lights off.',
    [manual, speakerReport], {
        availableWhen: [guard(0x300007, 0x60, [3], 'Bowers & Wilkins lighting configuration required'),
            guard(0x300200, 0x0f, [3], 'Bowers & Wilkins audio configuration required')],
        basis: 'This field and the two equipment flags have matching 6F1 conditions on G015.',
        limit: 'A white-only speaker stays white. The menu does not edit the speaker color table.'
    });
const ambientMenu = guard(0x300008, 0x0f, [3], 'Requires the 11-preset lighting menu');
const ambientBasis = 'Matching HMI layout. Both archived files and the G015 reference have the menu enabled.';
extra(hu, 'HU_MGU', 'DEAKTIVIERUNGSMOEGLICHKEIT_AMBILIGHT', hmi, 0x300007, 0x18, toggle, 'interior',
    'Show ambient lighting switch', 'Adds a switch under Interior lighting so you can turn the ambient lights on or off.',
    'This adds the menu control. The lamps and the saved preference are separate.',
    ambientControls,
    { availableWhen: [ambientMenu, guard(0x300007, 0x18, [0, 1], 'Requires the BMW menu version')],
        basis: ambientBasis, factoryValues: [0, 1, 2], observed: { 2: 'MINI menu' },
        limit: 'The MINI switch is a different assignment. Fitted lighting hardware is still required.' });
extra(hu, 'HU_MGU', 'HELLIGKEIT_AMBILIGHT', hmi, 0x30002e, 0x80, toggle, 'interior',
    'Show ambient light brightness in iDrive', 'Shows the brightness control under Interior lighting.',
    'Changes the menu. Turn on ambient lighting and use the brightness slider in iDrive.',
    ambientControls,
    { availableWhen: ambientMenu,
        basis: 'The menu field is enabled in both saved reads and in the G015 reference.',
        limit: 'The related-model reports changed several lighting fields together.' });
extra(hu, 'HU_MGU', 'REDUZIERT_BEI_FAHRT', hmi, 0x300006, 0x40, toggle, 'interior',
    'Show night dimming setting', 'Adds an option to dim selected interior lights while driving in the dark.',
    'Select Dimmed for night driving under Interior lighting. Other lights can keep their usual brightness.',
    [huNames, lightingGuide, manual,
        'https://g30.bimmerpost.com/forums/showthread/1799419/ambient-lighting-not-set-up-right-need-advice?p=30368654'],
    { availableWhen: ambientMenu, basis: ambientBasis, limit: 'This controls the menu. It does not set the dimming level.' });
const touchpad = guard(0x300004, 0x20, [1], 'The vehicle must be configured for a touchpad controller');
const touchEvidence = { availableWhen: touchpad,
    basis: 'Both stored reads have the touchpad and this function enabled. The HMI layout and active codes agree.',
    limit: 'Requires a touch-sensitive controller. The center display touchscreen is independent.' };
extra(hu, 'HU_MGU', 'ZBE_TOUCH_SPELLER', hmi, 0x300000, 0x80, toggle, 'idrive',
    'Handwriting on the iDrive controller', 'Lets you draw letters and numbers on top of the controller.',
    'Enable Character input under General settings → Touchpad. Recognition depends on the input language.',
    [huNames, manual, touchGuide], touchEvidence);
extra(hu, 'HU_MGU', 'ZBE_TOUCH_INTERACTIVE_MAP', hmi, 0x300000, 0x40, toggle, 'idrive',
    'Map gestures on the iDrive controller', 'Lets you swipe to move the navigation map and use two fingers to zoom.',
    'Needs navigation. Enable Map under General settings → Touchpad.',
    [huNames, manual, touchGuide], touchEvidence);
extra(hu, 'HU_MGU', 'RINGTONE_AVAILABLE_FOR_CUSTOMER_SELECTION', '3003 · Telephone', 0x30030c, 1, toggle, 'audio',
    'Show phone ringtone setting', 'Adds the option to use your phone’s own ringtone for incoming calls.',
    'Choose a compatible phone under Mobile devices, then select Use device ringtone.',
    [huNames, 'https://g80.bimmerpost.com/forums/attachment.php?attachmentid=2647844&d=1626134707#page=65',
        'https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2171278#page=71',
        'https://minkara.carview.co.jp/userid/1148173/car/1434729/5156667/note.aspx'],
    { availableWhen: guard(0x30030a, 0x10, [1], 'Requires ringtone audio from the paired phone'),
        basis: 'Both related telephone layouts agree. The G015 reference and both archived reads enable both flags.',
        limit: 'Bluetooth support varies by phone. This does not change the warning chimes.' });
extra(hu, 'HU_MGU', 'ARMREST_FRONT_CONTROL', hmi, 0x300032, 0x20, toggle, 'seats',
    'Show heated armrest setting', 'Adds the option to warm the armrests together with the front seats.',
    'Requires heated armrests. Set the preference separately for each front seat in iDrive.',
    [manual], { availableWhen: frontHeat, basis: 'Fifteen layouts agree. The G015 condition names option 4HB.' });
extra(hu, 'HU_MGU', 'HVAC_SEATHEAT_DISTR_FRONT', hmi, 0x300045, 0x03, toggle, 'seats',
    'Show seat heating balance', 'Shows the control for shifting warmth between the front seat cushion and backrest.',
    'Requires compatible heated seats. ECO PRO can reduce heating.',
    [manual, 'https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2360502&d=1594433895#page=2'],
    { availableWhen: frontHeat, basis: 'Six layouts agree with the G-series menu reference. The G015 rule includes 4FM and 4HB.' });
extra(hu, 'HU_MGU', 'DISPLAYTIME_LIST_HUD_KOMBI', hmi, 0x300018, 0x0f,
    { 0: '0.25 seconds', 1: '1 second', 2: '1.75 seconds', 3: '2.5 seconds', 4: '3.25 seconds', 5: '4 seconds' },
    'cluster', 'Media list display time', 'Sets how long a media selection list stays in the cluster or head-up display.',
    'Use the steering wheel controls to open the list.',
    [manual, recipe.replace('jokinawa.xml', 'Botho.xml') + '#L950-L954'],
    { basis: 'Fifteen related layouts agree on the six times. Both saved reads use four seconds.' });
extra(hu, 'HU_MGU', 'HUD_ENTERTAINMENTLIST', hmi, 0x300005, 0x04, toggle, 'cluster',
    'Show media list setting in iDrive', 'Offers the media selection list in the head-up display settings.',
    'The head-up display must be on. Available content depends on the selected display layout.',
    [manual, 'https://f30.bimmerpost.com/forums/attachment.php?attachmentid=1395477&d=1459873701#page=11'],
    { availableWhen: guard(0x300017, 0x40, [1], 'Head-up display configuration required'),
        limit: 'Both flags have a 6U3 condition on G015. The display itself must be fitted.' });

const climate = [];
const coolingSources = [recipe + '#L5-L17', g20.replace('#page=2', '#page=1'),
    names.replace('README.md', 'untrimmed/transferred/000051C9.tsv.gz'),
    'https://g05.bimmerpost.com/forums/showthread/2221367/g05-x5-my-experience-enabling-hidden-features/page/1?p=32616232',
    'https://www.bmw-sg.com/forums/threads/g30-owners-please-fall-in.77564/page-130',
    'https://faq.bmwusa.com/s/article/FAQ-How-do-I-adjust-the-temperature-with-the-automatic-climate-control-in-my-BMW-with-BMW-Operating-System-7-yGQrP?language=en_US'];
extra(climate, 'IHKA4', 'LAENDERVARIANTE', '3000 · Climate configuration', 0x30000b, 0x07,
    { 0: 'Europe', 1: 'United States', 2: 'Rest of world' }, 'climate', 'Climate control region',
    'Selects the regional climate calibration. The temperature offset and the upper vent adjustment are separate.',
    'Use the program for the fitted system. Extra cooling on the 8 Series is unconfirmed.', coolingSources,
    { basis: 'Five related climate layouts agree. On this 51C9 revision the regional code shares a byte with the model range.',
        limit: 'Some owners report a difference after changing both region and offset. No isolated G15 test.',
        availableWhen: [guard(0x300000, 7, [3, 5, 7], 'Climate controller variant unconfirmed'),
            guard(0x30000b, 0x78, [4], 'Climate controller configuration unconfirmed'),
            guard(0x30000b, 7, [0, 1, 2], 'Unrecognized climate region')] });
extra(climate, 'IHKA4', 'LAST_FCT_AUTO_MAN', '3003 · Air conditioning', 0x300303, 0x02, toggle,
    'climate', 'Keep AUTO settings in manual mode',
    'Start with the automatic climate settings when you leave AUTO and adjust the air manually.',
    'Applies when switching modes. Restart memory is separate.',
    [manual, g22 + 'LAST_FCT_AUTO_MAN', 'https://bimmercode.app/vehicles/g30/#LAST_FCT_AUTO_MAN'],
    { basis: 'The 51C9 layout and the Android option share this name. Both states occur in the exact definition.',
        limit: 'The published behavior is from a related control unit. Confirm the transition on this climate panel.' });
extra(climate, 'IHKA4', 'MEMORY_UMLUFT', '3003 · Air conditioning', 0x300300, 0x01, toggle, 'climate',
    'Remember air recirculation', 'Recalls the last air recirculation selection when climate control restarts.',
    'Automatic defogging or other climate rules may still admit fresh air.', [recirculation, climateReport],
    { limit: 'Named in this layout. The observed behavior comes from a related model.' });
extra(climate, 'IHKA4', 'UMLUFT_AUTO_AUS', '3003 · Air conditioning', 0x300300, 0x80, toggle,
    'climate', 'End manual recirculation automatically',
    'Lets the climate system return to outside air after a period of manual recirculation.',
    'Continuous recirculation can fog windows and reduce air quality. Use fresh air if visibility drops.',
    [manual, g22 + 'UMLUFT_AUTO_AUS', climateReport],
    { limit: 'This timeout is separate from the sensor that detects polluted outside air.' });
extra(climate, 'IHKA4', 'AC_AN_MIT_UL', '3003 · Air conditioning', 0x300302, 0x10, toggle,
    'climate', 'Start A/C with recirculation',
    'Requests cooling and dehumidification when you select air recirculation.',
    'Off leaves an already running A/C on. Use fresh air and defogging if windows mist up.',
    [manual, g22 + 'AC_AN_MIT_UL', climateReport],
    { limit: 'On and Off are defined on this revision. The reported effect comes from related cars.' });
extra(climate, 'IHKA4', 'TEMPERATUR_OFFSET', '3003 · Air conditioning', 0x300301, 0x0f,
    { 0: 'No offset', 1: '+1 °C', 2: '+2 °C', 3: '+3 °C', 4: '−1 °C', 5: '−2 °C', 6: '−3 °C' },
    'climate', 'Climate temperature offset', 'Shifts the climate controller’s temperature target relative to the displayed setting.',
    'The actual cabin temperature varies. The regional climate program stays unchanged.',
    coolingSources.concat('https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2360502&d=1594433895#page=1'),
    { basis: 'The exact 51C9 mask is 0F. Code 06 is a minus three degree offset. The upper nibble stays unchanged.',
        limit: 'A recipe pairs this with LAENDERVARIANTE (30000B/07) set to RoW (02). Its G15 cooling effect is unverified.' });
extras[extras.length - 1].choices = ['−3 °C', '−2 °C', '−1 °C', 'No offset', '+1 °C', '+2 °C', '+3 °C'];
extras.push({ id: 'IHKA_COOLING_PRESET', modules: ['IHKA4'], category: 'climate', sources: [],
    title: 'Warm-climate preset', choices: ['Rest of world · −3 °C'], combined: ['LAENDERVARIANTE', 'TEMPERATUR_OFFSET'],
    effect: 'Combines the Rest of world climate program with a temperature offset three degrees below the display.',
    condition: 'Reported on other BMWs. Cooling gain on the 8 Series is unconfirmed. Undo restores both original settings.',
    references: coolingSources });

const camera = [];
extra(camera, 'KAFAS4', 'COUNTRY_CODING_DISPLAY', '3003 · Traffic signs', 0x300304, 0xff,
    { 0: 'Country specific', 1: 'European sign', 2: 'US sign', 3: 'Default' }, 'assist',
    'Speed limit sign style', 'Changes the appearance of the speed limit sign in the driver display.',
    'Requires Speed Limit Info. Sign recognition and speed units stay separate.',
    [m850 + '?p=26757356', m850 + '?p=26763595'],
    { limit: 'An M850i owner identified this field for European signs. Check regional settings.' });

module.exports = [
    { schema: 1, cafd: 'CAFD_00003E52_008_010_064', module: 'HU_MGU', fields: hu },
    { schema: 1, cafd: 'CAFD_00004224_018_002_161', module: 'RAM', fields: [radio, ramRds] },
    { schema: 1, cafd: 'CAFD_000051C9_004_017_008', module: 'IHKA4', fields: climate },
    { schema: 1, cafd: 'CAFD_000040F8_013_002_007', module: 'KAFAS4', fields: camera }
];
module.exports.extras = extras;
