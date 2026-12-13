'use strict';

// Offline evidence, 2026-12-12. Each address, mask and conditional assignment
// set was checked against the indicated BMW CAF with the stock PSdZ reader.
// The names in these CAFs were trimmed. OpenCAFDMap's transferred names are
// research leads, checked against neighboring fields and independent reports.
// No source tables, vehicle files or coding rules are loaded by this module.
// The OpenCAFDMap definition data is CC0. The GPL-3.0 Packetpilot sheets
// are cited for comparison only. No XML or executable recipes are embedded.
// factoryValues are unshifted conditional assignments across configurations.
// They neither identify a car's defaults nor exhaust its custom FDL values.
const mapBase = 'https://github.com/shamair28/OpenCAFDMap/blob/' +
    '76550928254328f60bf3a98bf2a80eb68fe26751/definitions/';
const mapNotes = mapBase + 'README.md';
const sheets = 'https://github.com/packetpilot/bmw-f/blob/' +
    '7db51ef8d1fe982a6b911da9f97ed555dd299056/cheats/jokinawa.xml';
const prior = 'https://gizliozellikacma.com/en/bmw-g-series-bdc_body2-codes-and-descriptions-cafd-details';
const bimmer = 'https://bimmercode.app/vehicles/g15/#';
const faq = 'https://faq.bmwusa.com/s/article/';
const key = faq + 'FAQ-OpeningClosing-Windows-with-vehicle-key-BMW-USA-cUtBW';
const curb = faq + 'Driver-assistance-systems-Intelligent-parking-Automatic-Curb-Monitor-Benefits-82HMM?language=en_US';
const g20 = 'https://g20.bimmerpost.com/forums/showthread/';
const g05 = 'https://g05.bimmerpost.com/forums/attachment.php?attachmentid=2775656&d=1640789206';
const g21 = 'https://minkara.carview.co.jp/userid/266865/car/2956794/';
const g07 = 'https://g07.bimmerpost.com/forums/showthread/2117720/g07-coding-journey/page/4';
const drive = g20 + '1742089/g20-default-driving-mode';
const heating = 'https://bimerpro.de/en/blogs/bmw-diagnose-software-blog-ista-inpa-esys/e-sys-codierliste-f-g-modelle';
const seatGuide = 'https://betriebsanleitung365.de/marke/bmw/8er/2022/betriebsanleitung/seite-133';
const climate = 'https://github.com/siegester03/bmw-g-series-coding';
const windows = g20 + '1844380/how-to-close-my-windows-and-sunroof-with-keyfob';
const manual = 'https://manualsfile.com/product/yvjpkrmxk.html'; // 2020 8 Series Coupé
const entry = 'https://betriebsanleitung365.de/marke/bmw/8er/2023/betriebsanleitung/seite-';
const accessReport = g20 + '1791723/coding-comfort-access-contactless-entering-lock-when-walking-away';
const earlierSheet = sheets.replace('jokinawa.xml', 'Almaretto.xml');
const packageGuide = 'https://f92.bimmerpost.com/forums/attachment.php?attachmentid=1948428&d=1543869051#page=26';
const approach = 'https://www.bmwclub.ru/threads/kodirovanie-bmw-g30.1301462/page-51';
const groups = {
    0x3020: '3020 · TcMaster', 0x3030: '3030 · Comfort Access',
    0x3040: '3040 · VaMaster', 0x3041: '3041 · ClIntegration',
    0x3070: '3070 · LceConfiguration', 0x3073: '3073 · Ambient lighting',
    0x3075: '3075 · LceMaster', 0x3080: '3080 · WipeWashMaster',
    0x3090: '3090 · HcSeatHeating', 0x3091: '3091 · HcArmrestHeating', 0x30d0: '30D0 · RemoteControlMaster',
    0x3110: '3110 · PfExternalMirrorMaster', 0x3130: '3130 · PfRainLightSensor',
    0x3142: '3142 · PfLinLRE', 0x3221: '3221 · PfFesMaster', 0x3420: '3420 · PfSarahMaster',
    0x3450: '3450 · Others_1', 0x3501: '3501 · LceFuSiConfiguration', 0x3510: '3510 · PwFunction'
};
const toggle = { 0: 'Off', 1: 'On' };
const memory = { 0: 'Do not save', 1: '15 minutes', 2: '24 hours', 3: 'Unlimited' };

function field(name, address, mask, values, basis, evidence, details) {
    return Object.assign({
        name, id: name, group: groups[address >>> 8], address, mask, values, basis,
        evidence: [mapNotes].concat(evidence), factoryValues: Object.keys(values).map(Number)
    }, details);
}

function gate(address, mask, values, reason) {
    return { address, mask, values, reason };
}

const powerFold = gate(0x311000, 0x04, [1], 'Power-folding mirrors required');
const reverse = [powerFold, gate(0x311005, 0x01, [1], 'Mirror position memory required')];
const touchless = [gate(0x303022, 0x01, [1], 'Touchless access must be configured'),
    gate(0x303022, 0x1e, [15], 'Requires Comfort Access with approach and walk-away support')];
const welcome = gate(0x30750c, 0x01, [1], 'Welcome lighting must be enabled');
const fog = gate(0x30750a, 0x08, [1], 'Front fog lights required');
const wheel = gate(0x314202, 0x80, [1], 'Heated steering wheel required');
const rear = gate(0x309002, 0xe0, [1, 2, 5, 6], 'Rear seat heating required');

const mirrors = [
    field('ASP_BORDSTEINAUTOMATIK', 0x311000, 0x10, toggle,
        'Both mirror layouts retain this flag immediately before the travel byte. BMW describes passenger-side curb monitoring.',
        [curb, prior, bimmer + 'ASP_BORDSTEINAUTOMATIK'], { availableWhen: reverse }),
    field('ASP_BORDSTEINAUTOMATIK_DELTA', 0x311001, 0xff, {
        10: '10%', 20: '20%', 30: '30%', 40: '40%', 50: '50%', 59: '59%', 60: '60%', 63: '63%',
        70: '70%', 71: '71%', 72: '72%', 80: '80%', 90: '90%', 91: '91%', 93: '93%', 100: '100%'
    }, 'One travel unit per displayed percent. G20 and G05 examples agree on 59, 70, 80 and 90. The saved value is 90.',
    [bimmer + 'ASP_BORDSTEINAUTOMATIK_DELTA', sheets + '#L66-L86', g05,
        'https://g05.bimmerpost.com/forums/showthread/2221367/g05-x5-my-experience-enabling-hidden-features'],
    { availableWhen: reverse, factoryValues: [59, 60, 63, 65, 70, 71, 72, 80, 90, 91, 93, 103],
        observed: { 65: '65%' },
        limit: '10 through 50 and 100 use the published discrete choices and direct scale. Actual mirror travel depends on calibration.' }),
    field('ASP_BEIKLAPPEN_BEI_KOMFORTSCHLIESSEN', 0x311000, 0x08, toggle,
        'The comfort-close flag follows the power-fold equipment flag in both 3110 layouts.',
        [key, prior, earlierSheet + '#L2106-L2111', bimmer + 'ASP_BEIKLAPPEN_BEI_KOMFORTSCHLIESSEN'], { availableWhen: [
            powerFold, gate(0x321000, 0xff, [0x55, 0x57, 0x6a, 0x6b], 'A fixed-roof 8 Series is required')],
            limit: 'Excludes convertibles. Hazard warning lights or the driver profile can affect folding.' }),
    field('ASP_AUSKLAPPEN_NACH_KOMFORTSCHLIESSEN', 0x311000, 0x02, toggle,
        'The unlock flag precedes the equipment flag in both 3110 layouts. It applies after comfort closing.',
        [key, prior, earlierSheet + '#L2106-L2111', bimmer + 'ASP_AUSKLAPPEN_NACH_KOMFORTSCHLIESSEN'], { availableWhen: powerFold }),
    field('ASP_EINKLAPPEN_BEI_SICHERN', 0x311002, 0x04, toggle,
        'Both mirror layouts agree on the single-lock function. It is separate from convenience closing.',
        [manual, prior, 'https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2171317#page=108'],
        { availableWhen: powerFold, limit: 'Check the automatic folding preference for the active driver profile.' }),
    field('ASP_PIA_DEFAULT_EINKLAPPEN_BEI_SICHERN', 0x311002, 0x08, toggle,
        'The neighboring flag sets the initial driver-profile preference. The G015 reference keeps this default off.',
        [manual, prior], { availableWhen: powerFold, limit: 'Existing profiles keep their saved preference.' })
];

// The 029.060 layout inserts three bytes before the earlier 3040 layout.
// All 60 legacy spans and masks recur at +3. The horn report for 029.060.006
// and the 12-unit relock timer independently anchor the two ends of this run.
// Do not use the earlier byte 1 or apply this displacement to newer CAFs.
const horn = g20 + '2003774/disable-horn-when-lock-while-engine-running?p=31153985';
const locks = [
    field('CKT_DEFAULT_UNLOCK', 0x303025, 0x04, toggle,
        'The G015 access gate has a 322 equipment condition. Three related layouts agree on the profile default.',
        [manual, prior, accessReport, approach], { availableWhen: touchless, limit: 'Existing profiles can override this initial setting.' }),
    field('CKT_DEFAULT_SECURE', 0x303025, 0x08, toggle,
        'The profile lock default follows the approach unlock flag. Both are off in the G015 reference.',
        [manual, prior, accessReport, approach], { availableWhen: touchless, limit: 'This choice cannot add missing key or antenna hardware.' }),
    field('VAM_HORN_AT_SECURE', 0x304004, 0x02, toggle,
        'The 029.060 reports identify VaMaster_4_4_2 after the three-byte insertion. The neighboring neutral warning is separate.',
        [horn, 'https://minkara.carview.co.jp/userid/266865/car/3373236/7191698/note.aspx', prior],
        { id: 'CLM_HORN_AT_SECURE', limit: 'Later VaMaster versions move this flag again.' }),
    field('VAM_DISABLE_OPEN_LID_AT_NOT_UNLOCKED', 0x304007, 0x20, toggle,
        'Retains the unlock requirement in the remote lid controls after the 3040 insertion. G05 reports confirm the key behavior.',
        [horn, prior, 'https://github.com/shams-in/bmw-g05-coding'], { id: 'DISABLE_OPEN_LID_AT_NOT_UNLOCKED',
            limit: 'Applies to remote opening. Touchless tailgate operation is separate.' }),
    field('VAM_TIME_PIA_LOCK_AT_TIMEOUT', 0x30400d, 0xff, {
        1: '10 seconds', 3: '30 seconds', 6: '1 minute', 12: '2 minutes', 30: '5 minutes', 60: '10 minutes'
    }, 'The 7083 timer uses ten seconds per count. The only factory assignment and saved reading are 12 counts. G21 documents 6 for a minute.',
    [g21 + '6196491/note.aspx', prior, bimmer + 'CLM_TIME_PIA_LOCK_AT_TIMEOUT'],
    { id: 'CLM_TIME_PIA_LOCK_AT_TIMEOUT', factoryValues: [12],
        limit: 'Other published times use the documented multiplier. Relocking must be enabled in iDrive.' }),
    // A split button assignment in byte 3 displaced the names by index.
    // Preserve the full timing byte between button actions and the panic timer.
    field('RCM_TIME_DELAY_BOOTLID', 0x30d006, 0xff, {
        0: 'No delay', 5: '0.5 seconds', 7: '0.7 seconds', 10: '1 second', 20: '2 seconds',
        30: '3 seconds', 40: '4 seconds', 50: '5 seconds', 100: '10 seconds'
    }, 'The saved full byte changed from 5 to 0. G21 documents 0.1 seconds per count on 7083, including 50 for five seconds.',
    [g21 + '6489584/note.aspx', bimmer + 'RC_TIME_DELAY_BOOTLID', prior],
    { id: 'RC_TIME_DELAY_BOOTLID', factoryValues: [0, 5],
        limit: 'Longer delays are published choices. The actual hold time depends on the button assignment and a separate lid timer.' })
];

const lights = [
    field('KOPPLUNG_LESELICHT_AN_INNENLICHTTASTER', 0x30733b, 0x01, toggle,
        'The 3073 lighting layout matches at this button flag. Both saved reads select 01, also identified as linked on an earlier controller.',
        [mapBase + 'untrimmed/00007083.tsv.gz', manual, prior + '#:~:text=KOPPLUNG_LESELICHT_AN_INNENLICHTTASTER'],
        { limit: 'The exact reading lamps that follow the switch need confirmation. Door-triggered lighting is separate.' }),
    field('AMBIENTE_REDUZIERT_LAYER', 0x307340, 0xff, toggle,
        'Both archived 3073 groups select layer 1. A related body controller describes this layer as dashboard and door contours.',
        [prior, manual,
            'https://faq.bmwusa.com/s/article/Vehicle-Interior-equipment-Interior-lighting-OS7-Dashboard-brightness-Dimmed-for-driving-at-night-yLIPi',
            'https://gizliozellikacma.com/en/bmw-g-series-bdc_body2-codes-and-descriptions-cafd-details#:~:text=FAKTOR_REDUZIERT_LAYER',
            'https://g30.bimmerpost.com/forums/showthread/1799419/ambient-lighting-not-set-up-right-need-advice?p=30368654'],
        { availableWhen: [gate(0x307301, 0xff, [5], 'Layered RGB lighting required'),
            gate(0x30733f, 0xff, [3], 'The dimming factor must be enabled'),
            gate(0x307340, 0xff, [0, 1], 'Unknown dimming layer')],
        limit: 'Off selects no layer, outside the G015 reference configuration. Exact lamp positions require an in-car check.' }),
    field('NSW_AUS_BEI_FL', 0x30750a, 0x02, toggle,
        'G21 and G05 identify the front fog cutout flag alongside the parking-light permission and equipment bit.',
        [g21 + '6206041/note.aspx', g05, prior], { availableWhen: fog }),
    field('NSW_EIN_AUF_LDS_STL', 0x30750a, 0x04, toggle,
        'All four LceMaster layouts put parking-light permission immediately before front fog equipment.',
        [prior, g05, bimmer + 'NSW_EIN_AUF_LDS_STL'], { availableWhen: fog }),
    field('WL_ABHAENGIG_VON_DUNKELHEIT', 0x30750b, 0x80, toggle,
        'The light-sensor condition precedes the main welcome-light switch. The light-switch position has its own control.',
        [prior, bimmer + 'WL_ABHAENGIG_VON_DUNKELHEIT'],
        { availableWhen: welcome, limit: 'The unlock and approach lighting patterns also have light-sensor conditions.' }),
    field('WL_BASIS_KONFIG', 0x307512, 0x07, { 0: 'Only after dark', 1: 'Always · day pattern', 2: 'Always · night pattern' },
        'Four related layouts agree on the ordinary unlock pattern. The saved choice follows the light sensor.',
        [manual, prior, approach],
        { availableWhen: welcome, limit: 'Lamp selection depends on the light modules. The approach pattern is independent.' }),
    field('RLS_DEF_FLC_SCHWELLWERT_SATZ', 0x313003, 0x0e,
        { 0: 'Normal', 1: 'Sensitive', 2: 'Very sensitive', 3: 'Insensitive' },
        'The four sensitivity settings match G21 observations and the low-beam threshold function.',
        [prior, g21 + '6191243/note.aspx'], { id: 'RAIN_LIGHT_SENSOR_SENSITIVITY',
            factoryValues: [0, 1, 2, 3, 4, 5], observed: { 4: 'Standard', 5: 'Daytime running lights' },
            limit: 'Wiper response is unconfirmed. The two other factory profiles remain read-only.' }),
    field('GEFAHRENBREMSLICHT_TYP', 0x307501, 0x60, { 0: 'Off', 1: 'Larger lit area', 2: 'Flashing' },
        'G20 documents all three patterns on the same two bits. G07 identifies flashing as code 2.',
        [sheets + '#L43-L60', g07, prior], { limit: 'Lamp outputs, market coding and local rules can restrict the supported pattern.' }),
    field('ESS_AKTIVIERUNG_GESCHW', 0x307505, 0x7f,
        { 5: '5 km/h', 10: '10 km/h', 20: '20 km/h', 30: '30 km/h', 40: '40 km/h', 50: '50 km/h' },
        'One km/h per count. G07 and G21 document 20 and 50 for this 7083 threshold.',
        [g07, g21 + '6420739/note.aspx', prior, bimmer + 'EMERGENCY_STOP_SIGNAL_SPEED'],
        { id: 'EMERGENCY_STOP_SIGNAL_SPEED', factoryValues: [5, 50],
            limit: 'Intermediate published speeds use the documented scale. Actual activation also depends on braking and market coding.' }),
    field('ESS_AKTIVIERUNG_REALE_VERZ', 0x307506, 0x1f, { 10: '5 m/s²', 14: '7 m/s²', 16: '8 m/s²' },
        'All three assignments match the BMW scale of 0.5 m/s² per count and the G07 example.',
        [g07, prior, bimmer + 'ESS_ON_VERZ'], { id: 'ESS_ON_VERZ' }),
    field('WB_GB_ENABLE', 0x30750f, 0x40, toggle,
        'The hazard switch follows the emergency braking parameters. G07 identifies the separate hazard activation threshold.',
        [g07, prior, g20 + '1662914/rear-lights/page/3?p=26016483'],
        { limit: 'Brake lamp behavior, hazard thresholds and market configuration remain separate.' })
];

const preferences = [
    field('WW_STANDRUECKSCHALTUNG', 0x30801d, 0x40, toggle,
        'Two wiper layouts agree. The German 8 Series manual describes fast changing to normal and normal to intermittent at a stop.',
        [prior, 'https://betriebsanleitung365.de/marke/bmw/8er/2022/betriebsanleitung/seite-153'],
        { limit: 'Behavior varies by market and software. The rain sensor has separate controls.' }),
    field('WW_ANZAHL_NACHWISCHZ_FRONT', 0x308000, 0x07,
        { 1: '1 wipe', 2: '2 wipes', 3: '3 wipes', 4: '4 wipes' },
        'All four assignments agree with the front wash cycle count in both 3080 layouts. BMW counts full wipes after the current stroke.',
        [manual, prior, 'https://f30.bimmerpost.com/forums/attachment.php?attachmentid=1236258&d=1435767715#page=12']),
    field('PIA_DEFAULT_TIPPBLINKEN_AB_2018', 0x30700e, 0x03,
        { 0: '1 flash', 1: '3 flashes', 2: '5 flashes' },
        'Both 3070 layouts have the same three 2018-onward profile defaults. An S18A report distinguishes the separate iDrive menu.',
        [manual, prior, 'https://minkara.carview.co.jp/userid/266865/blog/47420684/'],
        { limit: 'An existing profile can override the default. The iDrive choice list is separate.' }),
    field('CLI_DEFAULT_UNLOCK_AFTER_END_OF_DRIVING', 0x30411f, 0x0c,
        { 0: 'Off', 1: 'Whenever locked', 2: 'After drive-away locking only' },
        'Three 3041 layouts agree on all three codes. Earlier BMW sheets distinguish automatic locks from manually locked doors.',
        [manual, prior, earlierSheet + '#L2112-L2121'],
        { limit: 'An existing profile can override the default. Selecting Park is a separate trigger on some versions.' })
];

// Seat bytes are temperature targets. Preserve exact target labels outside
// the public selection range (including all three saved front cushion levels).
function temperature(name, offset, first, last, factoryDegrees) {
    const values = {}, observed = {};
    const encode = c => (c + 40) * 2;
    for (let c = first; c <= last; c++) values[encode(c)] = c + ' °C';
    for (const c of factoryDegrees) {
        if (c < first || c > last) observed[encode(c)] = c + ' °C';
    }
    const details = { factoryValues: factoryDegrees.map(encode), observed,
        limit: 'Additional published setpoints use the same scale. Seat controllers can govern actual heating.' };
    details.availableWhen = name.endsWith('_FOND') ? rear :
        gate(0x309001, 0x03, [1, 2], 'The front heater needs body-controller LIN operation');
    return field(name, 0x309000 + offset, 0xff, values,
        'All 39 field positions match the 3090 layout. Named temperatures confirm two counts per degree with a 40 °C offset.',
        [bimmer + name, prior, heating, seatGuide, 'https://minkara.carview.co.jp/userid/2705749/blog/48105857/'], details);
}

const seats = [
    temperature('TEMP_LEHNE_STUFE_1_FOND',  3, 30, 35, [30, 32, 34]),
    temperature('TEMP_LEHNE_STUFE_2_FOND',  4, 36, 41, [37, 41, 42]),
    temperature('TEMP_LEHNE_STUFE_3_FOND',  5, 42, 47, [45, 47, 53]),
    temperature('TEMP_SITZ_STUFE_1_FOND',   6, 30, 36, [29, 30, 31, 32, 34, 35, 36]),
    temperature('TEMP_SITZ_STUFE_2_FOND',   7, 35, 40, [35, 36, 37, 38, 39, 40]),
    temperature('TEMP_SITZ_STUFE_3_FOND',   8, 40, 49, [40, 41, 43, 44, 45, 46, 47, 48, 49]),
    temperature('TEMP_LEHNE_STUFE_1_FRONT', 10, 30, 35, [32, 35, 37, 40]),
    temperature('TEMP_LEHNE_STUFE_2_FRONT', 11, 36, 41, [37, 41, 42, 45]),
    temperature('TEMP_LEHNE_STUFE_3_FRONT', 12, 42, 47, [45, 47, 50]),
    temperature('TEMP_SITZ_STUFE_1_FRONT', 13, 30, 35, [25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 38]),
    temperature('TEMP_SITZ_STUFE_2_FRONT', 14, 35, 40, [31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43]),
    temperature('TEMP_SITZ_STUFE_3_FRONT', 15, 41, 50, [35, 37, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51]),
    field('NACHLAUFZEIT_SITZHEIZUNG_FRONT', 0x309001, 0x0c, memory,
        'The BDC front heater timer has four choices. Its adjacent LIN setting distinguishes seats managed by this controller.',
        [prior, heating, seatGuide], {
            availableWhen: gate(0x309001, 0x03, [1, 2], 'BDC-controlled front heating required'),
            limit: 'A seat with its own module can have a separate heating and ventilation timer.' }),
    field('NACHLAUFZEIT_SITZHEIZUNG_FOND', 0x309002, 0x0c, memory,
        'The rear timer has the same four choices as the front timer. Its byte also identifies the fitted rear heating configuration.',
        [prior, heating], { availableWhen: rear }),
    field('NACHLAUFZEIT_LENKRADHEIZUNG', 0x314202, 0x03, memory,
        'Both 3142 layouts agree on the four retention times. The saved reading is 15 minutes.',
        [prior, heating, bimmer + 'NACHLAUFZEIT_LENKRADHEIZUNG'], { availableWhen: wheel }),
    field('IKF_ENABLE', 0x345000, 0x06, { 0: 'Off', 1: 'Driver only', 2: 'Front seats', 3: 'All seats' },
        'All four 3450 codes match the transferred seat groups. Front and rear menus are separate iDrive settings.',
        [g05, climate, prior, bimmer + 'AUTO_SEAT_HEATING_2_2'], {
            id: 'AUTO_SEAT_HEATING_2_2', choiceAvailableWhen: { 'All seats': rear },
            limit: 'Automatic rules require heated seats and compatible iDrive menus.' }),
    field('LHZ_CCM_IKF', 0x314202, 0x20, toggle,
        'BMW describes a Check Control message on automatic heating. G-series reports pair it with iDrive and shared climate rules.',
        [climate, prior, 'https://obdthink.com/en/blog/bmw-auto-steering-wheel-heating-coding'], {
            id: 'AUTO_HEATED_STEERING_WHEEL_2_2', availableWhen: wheel, needsClimateRules: true,
            limit: 'This flag controls notification. Heating also needs the iDrive rule and an enabled IKF seat group.' }),
    field('IKF_MONITORING_TIME', 0x345001, 0xff, { 30: '30 seconds', 120: '2 minutes', 255: 'No time limit' },
        'The climate rules monitor outside temperature for the specified seconds. BMW reserves 255 for continuous monitoring.',
        [prior, climate], { limit: 'This is the temperature check period. It does not determine how long a heater runs.' })
];

// The front package heats two kinds of armrest. Each has three independent
// targets. A factory target is a controller setting, not a surface reading.
// No additional values are interpolated between the named 3091 assignments.
const heatedFront = gate(0x309100, 0x03, [1], 'Front armrest heating required');
function armrest(name, offset, degrees) {
    const values = {};
    for (const c of degrees) values[(c + 40) * 2] = c + ' °C';
    return field(name, 0x309100 + offset, 0xff, values,
        'All 25 positions match the 3091 layout. Each offered target has a matching named temperature and factory assignment.',
        [manual, packageGuide, prior, 'https://static.nhtsa.gov/odi/tsbs/2024/MC-10250372-0001.pdf#page=1'],
        { availableWhen: heatedFront,
            limit: 'Targets span different trims. Heating behavior and the surface temperature on this upholstery are unverified.' });
}

const armrests = [
    armrest('TEMP_ARMLEHNE_STUFE_1_FRONT', 9, [32, 35, 36, 37, 38, 40]),
    armrest('TEMP_ARMLEHNE_STUFE_2_FRONT', 10, [37, 40, 41, 42, 44, 46, 47]),
    armrest('TEMP_ARMLEHNE_STUFE_3_FRONT', 11, [43, 45, 47, 50, 52, 55]),
    armrest('TEMP_TVKL_STUFE_1_FRONT', 12, [25, 30, 34, 35, 36, 38, 40, 42]),
    armrest('TEMP_TVKL_STUFE_2_FRONT', 13, [32, 35, 37, 39, 40, 43, 46, 48]),
    armrest('TEMP_TVKL_STUFE_3_FRONT', 14, [38, 41, 43, 46, 52, 54, 55])
];

// The default selected at startup and the list of supported modes are
// independent. Never offer a mode based on its numeric range alone.
const modes = {
    1: 'SPORT', 3: 'SPORT INDIVIDUAL', 4: 'COMFORT', 5: 'COMFORT+', 6: 'COMFORT INDIVIDUAL',
    7: 'ECO PRO', 8: 'ECO PRO+', 9: 'ECO PRO INDIVIDUAL', 10: 'ADAPTIVE'
};
const modeRequirements = {};
for (const value of Object.keys(modes).map(Number)) {
    const label = modes[value];
    modeRequirements[label] = gate(0x322107 + value, 0xff, [value], label + ' must be configured');
}
// The paired iDrive + body decision can supply this selector in the
// same draft. No equipment check can be supplied by a proposed choice.
modeRequirements['COMFORT+'].selector = 'FES_COMFORT_PLUS';
const driving = [
    field('FesPiaDefaultLastUserMode', 0x322107, 0xff, modes,
        'G20 documents the startup codes. Each matching drive mode must also be present in the adjacent 3221 mode list.',
        [drive, sheets + '#L87-L116', bimmer + 'FES_DEFAULT_MODE'], {
            id: 'FES_DEFAULT_MODE', factoryValues: [4, 7, 17, 21],
            choiceAvailableWhen: modeRequirements, observed: { 17: 'HYBRID' },
            limit: 'Additional startup choices are documented custom codes. Hybrid and electric configurations are unverified here.' }),
    field('FesComfortWorldMode1', 0x32210c, 0xff, { 0: 'Off', 5: 'On' },
        'S18A pairs BDC code 5 with the iDrive COMFORT+ menu. Both changed together in the saved files among other edits.',
        [sheets + '#L122-L126', g20 + '1737351/coding-comfort-plus-on-m340i',
            'https://f92.bimmerpost.com/forums/showthread/1762210/esys-coding-m850-saunders-consolidated-coding-thread/page/3'],
        { id: 'FES_COMFORT_PLUS', factoryValues: [0, 5, 18],
            availableWhen: [gate(0x32210b, 0xff, [4], 'Conventional COMFORT mode required'),
                gate(0x32210c, 0xff, [0, 5], 'This slot is assigned to another driving mode')],
            limit: 'The menu does not establish a distinct suspension response. Hybrid mode code 18 is excluded.' }),
    field('TCM_FBS_VFS_ENABLE', 0x302000, 0x10, toggle,
        'The 3020 sound flag occupies the split field between the drive-ready and remote-start controls. Only this bit changed in the saved group.',
        [bimmer + 'FBS_ENABLE', 'https://www.g20-forum.de/forum/thread/' +
            '393-codierungen-was-ist-im-g2x-einstellbar-mit-den-richtigen-f%C3%A4higkeiten-codierern/?pageNo=385'],
        { id: 'FBS_ENABLE', limit: 'Other groups changed too. A compatible RAM sound set and software are required to hear the tone.' }),
    field('SPEEDLIMIT_WARNUNG', 0x342005, 0x0c, toggle,
        'All five 3420 layouts agree on the warning flag between speed-limit recognition and its presentation.',
        [bimmer + 'SPEEDLIMIT_WARNUNG', 'https://betriebsanleitung365.de/marke/bmw/8er/2022/betriebsanleitung/seite-179'],
        { availableWhen: gate(0x342005, 0x03, [1, 2], 'Speed Limit Info required'),
            limit: 'The audible warning and permitted changes vary by market and driver assistance software.' }),
    field('SPURWECHSEL_ASSISTENT', 0x34200a, 0x03, toggle,
        'The G20 three-part recipe identifies bits 0 and 1. This is separate from lane departure and blind spot warnings.',
        [sheets + '#L127-L131', bimmer + 'SPURWECHSELASSISTENT_1_OF_3',
            'https://www.motor-talk.de/forum/codiermoeglichkeiten-g05-t6751974.html?page=15'],
        { id: 'SPURWECHSELASSISTENT_1_OF_3',
            limit: 'BDC only. The iDrive and assistance controller parts, equipment, vehicle order and regional eligibility are also required.' })
];

const windowDrop = [gate(0x351000, 0x02, [1], 'Frameless window lowering required'),
    gate(0x351013, 0x04, [1], 'Power front windows required'),
    Object.assign(gate(0x351007, 0xffff, [0x023a], 'Front long-drop calibration required'), { width: 2 })];
const windowFields = [
    field('FH_EINSTIEGSHILFE_AKTIV', 0x351013, 0x60, { 0: 'Off', 1: 'Vehicle key' },
        'Three window layouts agree. G015 has a vehicle key setting. The door handle variant is unconfirmed.',
        [entry + '119', entry + '120', 'https://www.mycarly.com/blog/carly/carly-coding-for-bmw-8-series/'],
        { availableWhen: windowDrop, factoryValues: [0, 1, 2], limit: 'Set the button assignment in iDrive. Existing profiles may override it.' }),
    field('FH_EINSTIEGSHILFE_PIA_DEFAULT', 0x351013, 0x02, toggle,
        'The default entry preference is distinct from key support in all three related layouts.',
        [entry + '119', entry + '120', prior], { availableWhen: windowDrop, limit: 'This initial preference cannot change an existing profile.' }),
    field('FH_TUERAUF_STOP_MAUT', 0x351000, 0x01, toggle,
        'G20 identifies this one-touch closing bit at the start of 3510. The frameless door glass drop uses separate controls.',
        [sheets + '#L19-L31', prior, g05], {
            availableWhen: gate(0x351013, 0x04, [1], 'Power windows required'),
            projectedWhen: gate(0x351000, 0x10, [1], 'One-touch front window closing required') }),
    field('FH_KOMFORTSCHLIESSUNG_FB', 0x35100b, 0x20, toggle,
        'G20 identifies the remote flag between the panic and door-handle controls. All three window layouts agree.',
        [key, windows, 'https://betriebsanleitung365.de/marke/bmw/8er/2022/betriebsanleitung/seite-94', sheets + '#L19-L25'],
        { limit: 'Comfort Access and local restrictions apply. Roof and door-handle operation can differ.' }),
    field('FH_KOMFORTSCHLIESSUNG_TAGE', 0x35100b, 0x40, toggle,
        'The door-handle flag is next to the remote control flag. Its G015 condition references Comfort Access.',
        [manual, prior, 'https://betriebsanleitung365.de/marke/bmw/8er/2022/betriebsanleitung/seite-110'],
        { availableWhen: gate(0x351013, 0x04, [1], 'Power front windows required'),
            limit: 'Requires Comfort Access door handles and compatible local settings.' })
];
const switches = [
    field('FLC_AKTIV', 0x350101, 0x30, { 1: 'A only', 2: 'A and 0' },
        'The two automatic switch settings follow the light-off permission. The fitted control type is recorded in byte 3.',
        [prior, bimmer + 'FLC_AKTIV', 'https://g30.bimmerpost.com/forums/showthread/1396715/coding-bdc-body2'],
        { factoryValues: [0, 1, 2], observed: { 0: 'Disabled' },
            availableWhen: gate(0x350103, 0x20, [0], 'Rotary lighting controls with A and 0 required') }),
    field('OFF_IN_PWF_FAHREN_ERLAUBT', 0x350101, 0x08, toggle,
        'A G20 comparison on this exact 17BD revision identifies codes 0 and 1 for light-off permission.',
        [prior, g20 + '2170402/yes-ok-to-coding-features-on-idrive-8-5-with-secure-coding?p=31921764'],
        { limit: 'Other lighting controls, including daytime running lights, remain subject to their own settings and market rules.' })
];

function body(cafd, fields) {
    const names = mapBase + 'untrimmed/transferred/' + cafd.slice(5, 13) + '.tsv.gz';
    for (const item of fields) item.evidence.unshift(names);
    return { schema: 1, cafd, module: 'BDC_BODY3', fields, evidence: [names, mapNotes] };
}

function extra(fields, id, category, title, effect, condition, requires) {
    const item = fields.find(f => f.id === id);
    return { id, category, title, effect, condition, requires, modules: ['BDC_BODY3'],
        sources: [], choices: Object.values(item.values), references: item.evidence };
}

module.exports = [
    body('CAFD_00007083_029_060_008', mirrors.concat(locks, lights, preferences, seats, armrests, driving)),
    body('CAFD_000044ED_008_034_216', windowFields),
    body('CAFD_000017BD_203_068_172', switches)
];
module.exports.extras = [
    extra(mirrors, 'ASP_EINKLAPPEN_BEI_SICHERN', 'doors', 'Fold with one press of Lock',
        'Allows the mirrors to fold when the car locks without holding the key button.',
        'Enable automatic folding in the current iDrive profile. Convenience closing is a separate setting.'),
    extra(mirrors, 'ASP_PIA_DEFAULT_EINKLAPPEN_BEI_SICHERN', 'doors', 'Fold on lock for new profiles',
        'Starts new driver profiles with automatic mirror folding selected.',
        'Existing profiles keep their own setting.', 'ASP_EINKLAPPEN_BEI_SICHERN'),
    extra(windowFields, 'FH_KOMFORTSCHLIESSUNG_FB', 'doors', 'Close windows with the key',
        'Hold Lock after locking the car to close the windows. Release the button to stop.',
        'Requires Comfort Access where supported. Keep the windows in sight and clear.'),
    extra(windowFields, 'FH_KOMFORTSCHLIESSUNG_TAGE', 'doors', 'Close windows at the door handle',
        'Touch and hold the locking surface on the outside handle to close the windows.',
        'Requires Comfort Access. Keep the windows in sight and clear. Release the handle to stop.'),
    extra(windowFields, 'FH_EINSTIEGSHILFE_AKTIV', 'doors', 'Lower glass farther for easy entry',
        'Lowers the frameless window farther when you open the door after pressing Unlock twice.',
        'Select Comfort entry for the key in iDrive. Press Unlock twice in quick succession and open the door.'),
    extra(windowFields, 'FH_EINSTIEGSHILFE_PIA_DEFAULT', 'doors', 'Easy entry for new profiles',
        'Starts new driver profiles with the extra window drop selected.',
        'The key assignment and the current driver profile can override this preference.', 'FH_EINSTIEGSHILFE_AKTIV'),
    extra(locks, 'CKT_DEFAULT_UNLOCK', 'doors', 'Unlock on approach for new profiles',
        'Starts new profiles with hands-free unlocking selected when a recognized key approaches.',
        'Requires touchless Comfort Access. Check the current preference in iDrive.'),
    extra(locks, 'CKT_DEFAULT_SECURE', 'doors', 'Lock on departure for new profiles',
        'Starts new profiles with locking selected when you walk away carrying the key.',
        'Requires touchless Comfort Access. Check that the vehicle has locked.'),
    extra(preferences, 'WW_STANDRUECKSCHALTUNG', 'doors', 'Slow wipers when stopped',
        'Requests one slower wiping speed at a stop when using a manual wiper speed.',
        'Some newer software ignores this request. The rain sensor has separate controls.'),
    extra(preferences, 'WW_ANZAHL_NACHWISCHZ_FRONT', 'doors', 'Wipes after washing the windshield',
        'Choose how many more times the wipers sweep after you stop spraying washer fluid.',
        'The wipers finish the current sweep before counting the extra wipes.'),
    extra(preferences, 'CLI_DEFAULT_UNLOCK_AFTER_END_OF_DRIVING', 'doors', 'Unlock at shutdown by default',
        'Choose whether the doors unlock when you switch the car off, including when you locked them manually.',
        'A saved Unlock at end of trip setting in iDrive can override this default.'),
    extra(preferences, 'PIA_DEFAULT_TIPPBLINKEN_AB_2018', 'exterior', 'Default one-touch turn signal',
        'Choose how many flashes a light tap of the stalk requests by default.',
        'An existing profile can override this. The five-flash menu option is separate.'),
    extra(lights, 'AMBIENTE_REDUZIERT_LAYER', 'interior', 'Include contour lights in night dimming',
        'Requests dimming for the contour layer while driving in the dark. Speaker lighting and preset colors stay separate.',
        'Enable night dimming in iDrive. The exact lights on the 8 Series still need an in-car check.'),
    extra(lights, 'KOPPLUNG_LESELICHT_AN_INNENLICHTTASTER', 'interior', 'Link reading lights to the cabin light button',
        'Requests that the main overhead light button also switch the reading lights.',
        'Try the main button with the doors closed. Which lamps follow it still needs confirmation.'),
    extra(lights, 'WL_BASIS_KONFIG', 'exterior', 'Welcome light pattern when unlocking',
        'Selects the light sensor or a fixed day or night pattern when you unlock.',
        'The darkness-only switch can still restrict activation. Approaching with the key uses a separate pattern.'),
    extra(lights, 'GEFAHRENBREMSLICHT_TYP', 'exterior', 'Emergency brake light pattern',
        'During hard braking, the brake lights can flash or light a larger area to alert drivers behind you.',
        'Requires compatible rear lights. Check local lighting rules before changing the pattern.'),
    extra(seats, 'NACHLAUFZEIT_SITZHEIZUNG_FRONT', 'seats', 'Front seat heating memory',
        'Choose how long the body controller remembers the front heating level after you turn the car off.',
        'Applies to front heaters controlled by the body controller. Seats with their own module can use a separate timer.'),
    extra(seats, 'NACHLAUFZEIT_SITZHEIZUNG_FOND', 'seats', 'Rear seat heating memory',
        'Choose how long the previous rear seat heating level is remembered between trips.',
        'Requires heated rear seats. The seats do not keep heating while the car is off.'),
    extra(seats, 'IKF_MONITORING_TIME', 'climate', 'Automatic heating temperature check',
        'Choose how long automatic heating rules check the outside temperature after startup.',
        'The heating level and temperature threshold are set separately in iDrive.', 'AUTO_SEAT_HEATING_2_2')
].concat(armrests.map((f, index) => {
    const level = (index % 3) + 1;
    const location = index < 3 ? 'Front center armrest' : 'Front door armrests';
    return extra(armrests, f.id, 'seats', location + ' · Level ' + level,
        'Sets the heating target for the ' + location.toLowerCase() + ' at seat heating level ' + level + '.',
        'Enable armrest heating with the seats in iDrive. Actual warmth varies with the trim.');
}));
