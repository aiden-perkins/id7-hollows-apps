'use strict';

// Offline review, 2026-12-12. Positions, masks and factoryValues come from
// the stock E-Sys reader on these exact CAFs. Factory assignments are
// unshifted and conditional. They do not describe a particular vehicle.
// Names in these CAFs were trimmed. We checked OpenCAFDMap's earlier BMW
// and transferred labels (CC0) against neighboring fields and reports.
// The linked recipes are references only. No source files or vehicle data
// are needed here and there were no accessory NCDs to verify a current value.
const names = 'https://github.com/shamair28/OpenCAFDMap/blob/76550928254328f60bf3a98bf2a80eb68fe26751/' +
    'definitions/untrimmed/';
const sheets = 'https://github.com/packetpilot/bmw-f/blob/7db51ef8d1fe982a6b911da9f97ed555dd299056/cheats/';
const aliases = sheets + 'Bundang_Thunder.xml';
const guide = 'https://manualsfile.com/product/yvjpkrmxk.html'; // 8 Series Coupé, pp. 101–106 and 117–118
const carly = 'https://www.mycarly.com/blog/carly/carly-coding-for-bmw-8-series/';
const g15 = 'https://bimmercode.app/vehicles/g15/#';
const g05 = 'https://g05.bimmerpost.com/forums/attachment.php?attachmentid=2775656&d=1640789206';
const g07 = 'https://g07.bimmerpost.com/forums/showthread/2117720/g07-coding-journey?p=31298634';
const toggle = { 0: 'Off', 1: 'On' };

function field(id, name, group, address, mask, values, basis, limit, evidence, availableWhen, factoryValues) {
    return { id, name, group, address, mask, values, basis, limit, evidence, availableWhen,
        factoryValues: factoryValues || Object.keys(values).map(Number) };
}

function gate(address, mask, values, reason) {
    return { address, mask, values, reason };
}

function map(module, cafd, fields) {
    const reference = names + 'transferred/' + cafd.split('_')[1] + '.tsv.gz';
    return { schema: 1, module, cafd, fields: fields.map(f => Object.assign({}, f, {
        evidence: [reference].concat(f.evidence)
    })) };
}

// Each stage uses its own direct Celsius list on both 300D layouts.
// These are the distinct conditional assignments. An intermediate value
// missing on this revision is never inferred from the neighboring numbers.
const seatTargets = [
    ['KI', 1, 0x05, [25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38]],
    ['KI', 2, 0x06, [31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43]],
    ['KI', 3, 0x07, [35, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51]],
    ['LE', 1, 0x10, [30, 32, 33, 34, 35, 36, 37, 38, 39, 40]],
    ['LE', 2, 0x11, [36, 37, 38, 39, 40, 42, 43, 44, 45]],
    ['LE', 3, 0x12, [41, 43, 45, 46, 47, 49, 50, 51, 52, 53]]
];
const heaterName = (area, step) => 'SHZ_TEMP_SOLL_ST' + step + '_' + area;
const seatReport = 'https://minkara.carview.co.jp/userid/2705749/blog/48105857/';

// Both SM2 revisions have layouts 8969f285656b6e95 (3000) and
// 1f469f856cbec7e5 (3011). Require VERBAUORT as well as the front-seat
// CAFD/address pairing. A passenger, rear or unassigned seat can never
// satisfy the driver's gate. G015 conditions reference SA 4HB in the
// heating expression and SA 453 directly for the ventilation bit.
function seat(cafd, position, reference) {
    const location = gate(0x300000, 0xff, [position], 'Front seat position could not be confirmed');
    return map('SM2', cafd, [
        field('SA_MEMORY_ZEIT', 'SA_MEMORY_ZEIT', '3011 · SONDERAUSSTATTUNG', 0x301100, 0x18,
            { 0: 'Do not save', 1: '15 minutes', 2: '24 hours', 3: 'Unlimited' },
            'Both seat layouts place the four named durations after the heating and ventilation flags.',
            'Each front seat has its own timer. The body controller can also have an independent heating timer.',
            [aliases + reference, 'https://f10.bimmerpost.com/forums/attachment.php?attachmentid=3873410#page=4',
                g15 + 'SA_MEMORY_ZEIT', carly, guide], [
                location,
                gate(0x301100, 0x03, [1, 2, 3], 'Seat heating or ventilation required')
            ]),
        ...seatTargets.map(([area, step, at, degrees]) => {
            const name = heaterName(area, step);
            const labels = {};
            for (const n of degrees) labels[n] = n + ' °C';
            return field(name, name, '300D · SHZ', 0x300d00 + at, 0xff, labels,
                'Both seat controllers use the same 300D layout and direct Celsius scale. KI is the cushion and LE is the backrest.',
                'Only the identified seat is affected. These are control targets. Actual surface temperature can differ.',
                [guide, seatReport, 'https://www.motor-talk.de/forum/selbst-codieren-leicht-gemacht-t3949598.html?page=673'],
                [location, gate(0x301100, 0x01, [1], 'Seat heating required'),
                    gate(0x300d00, 0x03, area === 'LE' ? [2] : [1, 2],
                        area === 'LE' ? 'Separate backrest heating circuit required' : 'Seat heater type unconfirmed')]);
        })
    ]);
}

const driver = seat('CAFD_00002259_022_001_016', 0xaa, '#L667');
const passenger = seat('CAFD_0000225A_022_001_017', 0x99, '#L609');

// 1D92 3002 layout 7aaf43bb9652ecd8 retains the first 32 fields of
// 1cd1456c070a858e. The first difference is at byte 7. For the two
// later flags absent from the realigned table, 1D92 recipes independently
// identify the byte, mask and polarity (unlock at 5 and OBD at 6).
// The G015 conditions reference SA 302 in the alarm equipment gate.
const alarmPresent = gate(0x300200, 0x01, [1], 'Alarm system required');
const dwa = '3002 · DWA';
const chirps = [aliases + '#L86-L91', guide, g15 + 'ACOUSTICAL_LOCK_CONFIRMATION'];
const lockModes = { 0: 'Off', 1: 'Only when fully closed', 2: 'Even with a lid open' };
const lockLimit = 'A confirmation can be allowed with an open lid. Always check that the vehicle is secure.';
const levels = { 2: 'Level 2', 3: 'Level 3', 4: 'Level 4', 5: 'Level 5', 6: 'Level 6',
    7: 'Level 7', 8: 'Level 8', 9: 'Level 9', 10: 'Level 10' };
const volumeBasis = 'All 40 positions match the siren layout. The two volume bytes each have nine numbered levels.';
const volumeLimit = 'The four published volume names have no confirmed conversion. Selection of the quieter or louder chirp depends on the siren.';
const volumeSources = [sheets + 'Botho.xml#L493-L583', carly, g15 + 'BUZZER_LEVEL_LOW'];
// The common siren part and matching 3001 layout support relative custom
// presets. Only 8F and 0A occur in the G15 definition. Older sources
// disagree about physical units, so do not promise a time or frequency.
const sirenSources = [
    'https://www.bmwstore.pl/pl/katalog/produkt/9493759-syrena-z-zasil-awar-z-czujn-nachyl/i60774/sN',
    'https://www.motor-talk.de/forum/signalton-beim-auf-zuschliessen-t7099341.html',
    'https://minkara.carview.co.jp/userid/985269/car/1868021/3075083/note.aspx',
    names + '00000A07.tsv.gz', names + '00001D92.tsv.gz'
];
const sirenLimit = 'Custom presets use related BMW sirens. The response on the G15 and the vendor’s exact codes are unverified.';
const alarm = map('FZD2', 'CAFD_00001D92_005_028_010', [
    Object.assign(field('ALARM_TYPE', 'Alarm type', '3001 · LIN - SINe', 0x300111, 0xff, {},
        'This location has four conditional entries with two distinct numbers. The regional names are missing.',
        'An alarm pattern is different from a lock confirmation sound. The country labels cannot be assigned reliably.',
        [names + 'transferred/raw/byindex/00001D92.tsv.gz', g15 + 'ALARM_TYPE', carly,
            'https://www.bmw-syndikat.de/bmwsyndikatforum/bmw_codieren_datenbank.asp?goto=142'],
        alarmPresent, [8, 10]), { inspectOnly: true }),
    field('INTERIOR_MOTION_DETECTION', 'Innenraumschutz', dwa, 0x300200, 0x10, toggle,
        'The cabin monitoring flag sits between panic mode and the separate tilt sensor on both DWA layouts.',
        'The cabin sensor must be fitted. Temporary cancellation for one locking cycle is separate.',
        [guide, g15 + 'INTERIOR_MOTION_DETECTION'], alarmPresent),
    field('OBD_ALARM', 'OBD Alarm', dwa, 0x300206, 0x08, toggle,
        'The 1D92 G20 recipe confirms byte 6, bit 3 and zero for Off. Both values occur in this CAF.',
        'This alert concerns diagnostic communication while the alarm is armed.',
        [sheets + 'jokinawa.xml#L344-L350', guide, g15 + 'OBD_ALARM'], alarmPresent),
    field('FZD_LOCK_CHIRP', 'Akkustische Quittierung Schaerfen', dwa, 0x300205, 0x30, lockModes,
        'The G-series 1D92 recipe selects mode 1. The three named modes distinguish whether open lids are checked.',
        lockLimit, chirps, alarmPresent),
    field('FZD_UNLOCK_CHIRP', 'Akkustische Quittierung Entschaerfen', dwa, 0x300205, 0x40, toggle,
        'The 1D92 recipe identifies the single unlock flag beside the two-bit lock mode.',
        'The driver profile can also turn confirmation sounds off in iDrive.', chirps, alarmPresent),
    field('FZD_LOCK_FLASH', 'Optische Quittierung Schaerfen', dwa, 0x300205, 0x03, lockModes,
        'The three optical modes correspond to the adjacent acoustic modes, including the open-lid check.',
        lockLimit, [guide, carly], alarmPresent),
    field('FZD_UNLOCK_FLASH', 'Optische Quittierung Entschaerfen', dwa, 0x300205, 0x04, toggle,
        'The separate optical unlock flag follows the two-bit lock mode on both DWA layouts.',
        'The driver profile can also turn confirmation flashes off in iDrive.', [guide, carly], alarmPresent),
    field('FZD_CHIRP_LEVEL_LOW', 'Buzzer level low', '3001 · LIN - SINe', 0x300121, 0xff, levels,
        volumeBasis, volumeLimit, volumeSources, alarmPresent),
    field('FZD_CHIRP_LEVEL_HIGH', 'Buzzer level high', '3001 · LIN - SINe', 0x300122, 0xff, levels,
        volumeBasis, volumeLimit, volumeSources, alarmPresent),
    field('BUZZER_DURATION', 'Buzzer duration', '3001 · LIN - SINe', 0x300124, 0xff,
        { 5: 'Short', 10: 'Normal', 15: 'Long', 20: 'Very long' },
        'The G15 definition lists only 0A. The older 0A07 layout agrees through this byte. A four-step recipe and a 0A to 05 report support relative lengths.',
        sirenLimit, sirenSources.concat(g15 + 'BUZZER_DURATION', sheets + 'Botho.xml#L599-L618'),
        [alarmPresent, gate(0x300124, 0xff, [5, 10, 15, 20], 'Unrecognized siren duration')], [10]),
    field('BUZZER_FREQUENCY', 'Buzzer frequency', '3001 · LIN - SINe', 0x300123, 0xff,
        { 0x7d: 'Low', 0x8f: 'Normal', 0xaf: 'High' },
        'The G15 definition lists only 8F. Low and High use the two endpoints documented for the same siren family.',
        sirenLimit, sirenSources.concat(g15 + 'BUZZER_FREQUENCY', 'https://www.qhyxc.com/archives/512',
            'https://club.autohome.com.cn/bbs/thread/a6062fc877af2051/29709595-1.html'),
        [alarmPresent, gate(0x300123, 0xff, [0x7d, 0x8f, 0xaf], 'Unrecognized siren pitch')], [0x8f])
]);

// 1D93 moved the roof group from 3008 to 3009. The first 33 positions
// and masks agree with both earlier SHD layouts (5226a5bf3b809f21 and
// b2e4374d991990a4). In addd6fb11ab71979 only the position bit has
// choices ordered 00,01 rather than 01,00. Stop before the first changed
// field at +17. Exclude no roof, shade only, and the unnamed 0A variant.
const roof = map('FZD2', 'CAFD_00001D93_007_000_000', [
    field('SUNROOF_RAIN_CLOSING_1_OF_2', 'Regenposition', '3009 · SHD', 0x300910, 0x80,
        { 0: 'Tilted', 1: 'Closed' },
        'A G22 report confirms 1D93 group 3009 and both positions. The roof layout retains the bit beside Regenaktiv.',
        'Requires a moving glass roof, rain closing and the iDrive part. Further rain settings vary by software.',
        ['https://minkara.carview.co.jp/userid/2582458/car/3219918/7561053/note.aspx',
            'https://g05.bimmerpost.com/forums/showthread/2221367/g05-x5-my-experience-enabling-hidden-features',
            'https://www.press.bmwgroup.com/united-kingdom/article/detail/T0297274EN_GB/the-all-new-bmw-8-series-gran-coup%C3%A9',
            g15 + 'SUNROOF_RAIN_CLOSING_1_OF_2'], [
            gate(0x300903, 0xff, [1, 2, 3, 4, 5, 6, 8, 9], 'Power glass roof could not be confirmed'),
            gate(0x300910, 0x40, [1], 'Rain closing must be enabled')
        ])
]);

// HKFM2 570E has its own assignments. All eight functions in each
// six-byte input group have layout 00aefadbc4742d31.
// POS1 is the push stroke, POS2 is the pull stroke. The owner's short
// press choice has the reverse polarity to LONGPRESS_CLOSE. Delay timers
// are separate two-byte values. Only the key delay has a dedicated choice.
const rocker = 'https://x3.xbimmers.com/forums/showthread/1477248/bimmercode-coding-on-g01-share-you-coding-changes/page/127';
const inputs = sheets + 'Almaretto.xml#L2190-L2219';
const tones = 'https://minkara.carview.co.jp/userid/266865/car/2956794/6434655/note.aspx';
const toneTest = 'https://minkara.carview.co.jp/userid/2705749/blog/48242436/';
const key = 'HKL_REMOTECONTROLLIFTGATEBUTTON';
const down = 'HKL_ROCKERSWITCHPOS1';
const up = 'HKL_ROCKERSWITCHPOS2';
const active = gate(0x300000, 0x01, [1], 'Power trunk lid required');
const closingSound = [active, gate(0x300100, 0x01, [1], 'Trunk closing warnings must be enabled')];
const quick = { 0: 'On', 1: 'Off' };
const holdLimit = 'A separate initial delay can still apply. Keep the lid in sight and its path clear.';
const soundLimit = 'The warning depends on the closing sound setting and a fitted beeper. Opening warnings are separate.';
const inputType = { 0: 'Off', 2: 'Open', 5: 'Open and close' };
const buttonGroups = { 0x3008: down, 0x3009: up, 0x300b: key };

function button(address, suffix, mask, values, basis, limit, links, factoryValues) {
    const input = buttonGroups[address >>> 8];
    const id = input + '_' + suffix;
    const group = (address >>> 8).toString(16).toUpperCase() + ' · USER_LOG_' + input;
    return field(id, id, group, address, mask, values, basis, limit, links,
        suffix === 'BEEPER_ACTIVE' ? closingSound : active, factoryValues);
}

const trunk = map('HKFM2', 'CAFD_0000570E_003_002_011', [
    field('HKL_LIFTGATEBUTTONLOCK_BEEPER_ACTIVE', 'HKL_LIFTGATEBUTTONLOCK_BEEPER_ACTIVE',
        '3007 · USER_LOG_HKL_LIFTGATEBUTTONLOCK', 0x300700, 0x01, toggle,
        'G21 and G22 reports identify the separate lid lock button. The G21 report identifies 3007 and code 1.',
        'The factory assignment is Off. On is a related-model custom value. Check that the second button is present.',
        [guide, tones, 'https://minkara.carview.co.jp/userid/2582458/car/3219918/8207592/note.aspx'],
        closingSound.concat(gate(0x300701, 0xff, [1], 'Lid lock button function required')), [0]),
    button(0x300b01, 'BUTTON_TYPE', 0xff, { 2: 'Open', 5: 'Open and close' },
        'Both assignments occur in 570E. Its key recipe selects 05 for closing and the G05 comparison also identifies 02 as open only.',
        'The separate hold and delay settings determine the press needed to close.', [inputs, g05, rocker]),
    button(0x300b00, 'LONGPRESS_CLOSE', 0x08, quick,
        'The 570E recipe assigns 01 to holding the key and 00 to closing after release. Both occur in this CAF.',
        holdLimit, [inputs, g15 + key + '_LONGPRESS_CLOSE']),
    Object.assign(button(0x300b02, 'DELAY_CLOSE', 0xffff, { 500: 'Shorter', 1300: 'Longer' },
        'Both two-byte waits occur on this revision. G21 and G22 reports identify 01F4 as the shorter wait.',
        'Wait before movement only. The hold requirement is independent. Exact timing on the G15 is unmeasured.',
        ['https://minkara.carview.co.jp/userid/266865/car/2956794/6355431/note.aspx',
            'https://minkara.carview.co.jp/userid/2582458/car/3219918/8207592/note.aspx']), { width: 2 }),
    button(0x300b00, 'BEEPER_ACTIVE', 0x01, toggle,
        'Both assignments occur in the key group. G05 and G07 reports identify 01 as the audible warning.',
        soundLimit, [g05, g07, guide]),
    button(0x300801, 'BUTTON_TYPE', 0xff, inputType,
        'The 570E recipe selects 05 to add closing. The HKFM2 type list identifies 00 as disabled and 02 as open only.',
        'Only 02 is a factory assignment here. Code 03 reverses direction and is not equivalent to 05.',
        [inputs, rocker, g07, g15 + down + '_BUTTON_TYPE'], [2]),
    button(0x300800, 'LONGPRESS_CLOSE', 0x08, quick,
        'The 570E recipe identifies both polarities for the push stroke. Only 00 is a factory assignment.',
        holdLimit, [inputs, rocker, g15 + down + '_LONGPRESS_CLOSE'], [0]),
    button(0x300800, 'BEEPER_ACTIVE', 0x01, toggle,
        'The push group has factory code 00. G05 and G21 observations identify 01 as the custom warning value.',
        soundLimit, [g05, tones, g15 + down + '_BEEPER_ACTIVE'], [0]),
    button(0x300901, 'BUTTON_TYPE', 0xff, { 0: 'Off', 1: 'Close' },
        'The pull stroke has factory code 01. The HKFM2 type list assigns 00 to disabled and 01 to closing.',
        'Off uses the shared switch type list. Keep a working way to close the lid.',
        [rocker, guide, g15 + up + '_BUTTON_TYPE'], [1]),
    button(0x300900, 'LONGPRESS_CLOSE', 0x08, quick,
        'A G01 pull-and-release test and a G07 report identify custom code 00. The factory assignment is 01 for hold.',
        holdLimit, [rocker, g07, guide], [1]),
    button(0x300900, 'BEEPER_ACTIVE', 0x01, toggle,
        'Both values occur in the pull group. A G21 report identifies the pull warning independently of the push setting.',
        soundLimit, [guide, tones, toneTest]),
    field('HKL_BEEPER_CTRLSWITCH_TONE_COUNT', 'HKL_BEEPER_CTRLSWITCH_TONE_COUNT', '3001 · USER_LOG_HKL_BEEPER',
        0x300102, 0xff, { 2: '2 beeps', 3: '3 beeps', 4: '4 beeps' },
        'The warning count has three factory assignments. The neighboring delay and pitch fields are separate.',
        'Only controls configured to sound a warning use this count. The siren and obstruction alerts are separate.',
        [toneTest, tones, guide], closingSound),
    Object.assign(field('HKL_BEEPER_NOTE_TONE_FREQUENCY', 'HKL_BEEPER_NOTE_TONE_FREQUENCY',
        '3001 · USER_LOG_HKL_BEEPER', 0x300107, 0xffff, { 650: 'Lower', 800: 'Higher' },
        'The two-byte note frequency has two assignments. A related-model owner suggests 0320 means 800 Hz. The pitch is unmeasured.',
        'Only the regular warning note changes. Obstruction and alarm tones are separate.',
        [toneTest, tones], closingSound), { width: 2 })
]);

// ACSM5 has six separate CAFs here. Only 1B2D contains this parking
// group. Its first 68 positions/masks match both BMW-named PKM layouts
// (3654c906c4f763bd, 649457c18fa07647). The G015 conditions reference
// SA 5DN in the PDC gate. The camera pair at +8/+10 has conflicting
// scale reports, so expose its raw numbers for inspection only. The four unconditional
// factory codes are 23/0E/32/0A. Earlier layouts have 0F at +8 instead.
const pdc = gate(0x330006, 0x20, [1], 'Parking sensors required');
const rearCamera = gate(0x330006, 0x04, [1], 'Reversing camera configuration required');
const parkingSource = [
    names + 'bmw/00001B2D.tsv.gz',
    sheets + 'stanleyy.xml#L4-L21',
    'https://minkara.carview.co.jp/userid/266865/car/2956794/6418190/note.aspx',
    'https://minkara.carview.co.jp/userid/266865/blog/45194689/',
    'https://f92.bimmerpost.com/forums/attachment.php?attachmentid=1948431&d=1543869051#page=21',
    'https://g30.bimmerpost.com/forums/attachment.php?attachmentid=1590700#page=57',
    'https://g30.bimmerpost.com/forums/attachment.php?attachmentid=1590700#page=78',
    'https://f48.bimmerpost.com/forums/attachment.php?attachmentid=1287023&d=1443221546#page=30',
    'https://f30.bimmerpost.com/forums/attachment.php?attachmentid=875321&d=1371060638#page=2',
    'https://f30.bimmerpost.com/forums/attachment.php?attachmentid=709393#page=3',
    'https://www.carmanualsonline.info/bmw-535i-2011-f10-owner-s-manual/12',
    'https://g05.bimmerpost.com/forums/showthread/2221367/g05-x5-my-experience-enabling-hidden-features/page/1?p=32616232',
    guide
];
const parkingLimit = 'Other published steps use the same scale. Top View needs cameras. Actual cutoffs vary by equipment and market.';
const parking = map('ACSM5', 'CAFD_00001B2D_002_011_168', [
    Object.assign(field('D_SCHWELLE_2', 'd_schwelle_2_kmh', '3300 · PKM', 0x33000a, 0xff, {},
        'The camera distance follows the parking distance. Earlier cars use meters and this definition lists 0x0A.',
        'A G21 without Parking Assistant Plus changed both distances and the camera speed together. This cannot isolate the distance scale.',
        parkingSource.concat(g15 + 'D_SCHWELLE_2'), rearCamera, [10]), { inspectOnly: true }),
    Object.assign(field('V_SCHWELLE_2', 'v_schwelle_2_kmh', '3300 · PKM', 0x330008, 0xff, {},
        'This camera speed field lists 0x0E. Two earlier layouts list 0x0F at the same position.',
        'The documented Panorama View cutoff is for a different view. There is no confirmed conversion for this reversing camera.',
        parkingSource.concat(g15 + 'V_SCHWELLE_2'), rearCamera, [14]), { inspectOnly: true }),
    field('D_SCHWELLE_1_G', 'd_schwelle_1_kmh', '3300 · PKM', 0x330009, 0xff,
        { 10: '10 m', 20: '20 m', 30: '30 m', 40: '40 m', 50: '50 m', 100: '100 m',
            150: '150 m', 200: '200 m', 250: '250 m' },
        'Despite its suffix, this is distance. The G21 1B2D report uses one meter per count. Factory code 0x32 means 50 m.',
        parkingLimit, parkingSource.concat(g15 + 'D_SCHWELLE_1_G'), pdc, [50]),
    field('V_SCHWELLE_1_G', 'v_schwelle_1_kmh', '3300 · PKM', 0x330007, 0xff,
        { 5: '5 km/h', 10: '10 km/h', 15: '15 km/h', 20: '20 km/h', 30: '30 km/h',
            35: '35 km/h', 40: '40 km/h', 50: '50 km/h' },
        'The G21 1B2D report uses one km/h per count for the parking view. Factory code 0x23 means 35 km/h.',
        parkingLimit, parkingSource.concat(g15 + 'V_SCHWELLE_1_G'), pdc, [35])
]);

function extra(mapping, id, category, title, effect, condition, details) {
    const f = mapping.fields.find(entry => entry.id === id);
    const module = mapping === alarm ? 'FZD__35' : mapping.module;
    return Object.assign({ id, category, title, effect, condition, modules: [module],
        choices: Object.values(f.values), sources: [], aliases: [f.name], references: f.evidence }, details);
}

module.exports = [driver, passenger, alarm, roof, trunk, parking];
module.exports.extras = [
    ...seatTargets.map(([area, step]) => {
        const part = area === 'LE' ? 'backrest' : 'seat cushion';
        const title = part + ' heat · level ' + step;
        return extra(driver, heaterName(area, step), 'seats', 'Front ' + title,
            'Sets the temperature target for this ' + part + ' at level ' + step + '.',
            'The seat controller manages this heater. Actual warmth depends on the trim and heating balance.', {
                instances: [{ id: 'driver', title: 'Driver ' + title, module: 'CFAS_S15' },
                    { id: 'passenger', title: 'Passenger ' + title, module: 'CBFS_S15' }],
                modules: ['CFAS_S15', 'CBFS_S15'],
                references: driver.fields[1].evidence.concat(passenger.fields[1].evidence[0])
            });
    }),
    extra(alarm, 'FZD_LOCK_CHIRP', 'alarm', 'Chirp when locking',
        'Choose whether the alarm checks for an open lid before sounding the lock chirp.',
        'Enable lock sounds in iDrive. Always check that the car is secure.'),
    extra(alarm, 'FZD_UNLOCK_CHIRP', 'alarm', 'Chirp when unlocking',
        'The alarm chirps when you unlock the car.', 'Enable lock sounds in iDrive.'),
    extra(alarm, 'FZD_CHIRP_LEVEL_LOW', 'alarm', 'Quieter lock sound level',
        'Sets the lower volume used for lock and unlock sounds.',
        'Keep this at or below the louder level. The alarm decides which level to use.'),
    extra(alarm, 'FZD_CHIRP_LEVEL_HIGH', 'alarm', 'Louder lock sound level',
        'Sets the upper volume used for lock and unlock sounds.',
        'Keep this at or above the quieter level. The alarm decides which level to use.'),
    extra(alarm, 'FZD_LOCK_FLASH', 'alarm', 'Flash lights when locking',
        'Choose whether the alarm checks for an open lid before flashing the lights once.',
        'Enable confirmation flashes in iDrive. Always check that the car is secure.'),
    extra(alarm, 'FZD_UNLOCK_FLASH', 'alarm', 'Flash lights when unlocking',
        'The lights flash twice when you unlock the car.', 'Enable confirmation flashes in iDrive.'),
    extra(trunk, up + '_LONGPRESS_CLOSE', 'trunk', 'Close with a short pull up',
        'The power lid keeps closing after you release the switch in the driver’s door.',
        'Keep the key inside the car and the path of the lid clear.',
        { requires: up + '_BUTTON_TYPE', requiresChoice: 'Close', choices: ['Off', 'On'] }),
    extra(trunk, up + '_BEEPER_ACTIVE', 'trunk', 'Warn when pulling the switch up',
        'Sounds a warning before the lid closes when you pull up on the door switch.',
        'Keep people clear of the lid.', { requires: up + '_BUTTON_TYPE', requiresChoice: 'Close' }),
    extra(trunk, key + '_DELAY_CLOSE', 'trunk', 'Wait before closing with the key',
        'Changes the initial delay before the power lid starts to close.',
        'The hold setting is separate. Keep the lid in sight and its path clear.',
        { requires: key + '_BUTTON_TYPE', requiresChoice: 'Open and close' }),
    extra(trunk, 'HKL_LIFTGATEBUTTONLOCK_BEEPER_ACTIVE', 'trunk', 'Warn when using the lid lock button',
        'Sounds a warning before the separate close-and-lock button on the trunk lid moves it.',
        'With Comfort Access, close the driver’s door and keep the key outside near the lid. Keep people clear.'),
    extra(trunk, 'HKL_BEEPER_NOTE_TONE_FREQUENCY', 'trunk', 'Trunk warning beep pitch',
        'Changes the pitch of the regular closing sound.',
        'Only controls with the closing sound enabled use this note. Obstruction alerts are separate.'),
    extra(trunk, 'HKL_BEEPER_CTRLSWITCH_TONE_COUNT', 'trunk', 'Trunk warning beep count',
        'Choose how many beeps sound when a button starts moving the trunk lid.',
        'Applies to buttons with the warning sound enabled.')
];
