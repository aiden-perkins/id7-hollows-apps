'use strict';

// The saved SVT identifies DKOMBI4 at 0x60. The matching E-Sys and ISTA
// CAFs agree byte for byte. Neither a cluster NCD nor live behavior was
// available. factoryValues are conditional codes, not the owner's defaults.
// 3000 layout 5dc6271fdfafa148, 3001 5f1cb1229b3387f7, 3005 8ef50cb6ebac002f,
// 3007 43035fd2788ad08d.
// Raw name transfers shift here. Verify the neighboring fields and the
// complete value sets before using a name from a different layout.
const names = 'https://github.com/shamair28/OpenCAFDMap/blob/' +
    '76550928254328f60bf3a98bf2a80eb68fe26751/definitions/untrimmed/';
const aligned = names + '00004508.tsv.gz', raw = names + 'transferred/raw/00004508.tsv.gz';
const bimmer = 'https://bimmercode.app/vehicles/g15/#';
const manual = 'https://manualsfile.com/product/yvjpkrmxk.html';
const guide = 'https://www.bimmerguide.de/g2x-coding-m-display-alpna-display/';
const comparison = 'https://www.g20-forum.de/forum/thread/' +
    '393-codierungen-was-ist-im-g2x-einstellbar-mit-den-richtigen-f%C3%A4higkeiten-codierern/?pageNo=219';
const forum = 'https://www.bmwklubpolska.pl/forum/topic/228749-kodowanie-bmw-serii-g-przydatne-kodowania-x5-g05/';
const scale = 'https://g05.bimmerpost.com/forums/showthread/1800042/coding-m-logo-m-font-and-car-color-trim-line/page/3';
const sheet = 'https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2580132#page=1';
const offsets = 'https://github.com/packetpilot/bmw-f/blob/7db51ef8d1fe982a6b911da9f97ed555dd299056/cheats/jokinawa.xml';
const fuel = [names + 'transferred/00004508.tsv.gz', comparison, manual,
    offsets.replace('jokinawa.xml', 'Botho.xml#L1310-L1328'),
    'https://www.1erforum.de/threads/codiermoeglichkeiten-fuer-f2x-inkl-liste-freier-codierer.155452/page-186'];
const groups = { 0x3000: '3000 · Anzeige_Konfiguration', 0x3001: '3001 · KI_Parameter',
    0x3005: '3005 · FuBi_Parameter', 0x3007: '3007 · PIA_Einheiten' };
const toggle = { 0: 'Off', 1: 'On' };
const family = (code, name) => ({ address: 0x300035, mask: 0xF0, values: [code], reason: name + ' design family required' });
const bmw = family(0, 'BMW'), m = family(1, 'M');
const sportHud = { address: 0x30006a, mask: 0x20, values: [1], reason: 'Sport displays in the head-up display required' };
const sportReferences = [aligned, manual, comparison, 'https://static.nhtsa.gov/odi/tsbs/2021/MC-10202474-9999.pdf#page=1'];

// Only expose badges with a unique name in both the G15 list and this CAF.
// The gaps include unconfirmed CS/CSL graphics, duplicate GTS names and 6A.
const badges = {
    0x00: 'No logo', 0x01: 'eDrive', 0x02: 'M Sport', 0x03: 'M550i', 0x04: 'M550d',
    0x05: 'M40d', 0x06: 'M760i', 0x07: 'M760Li', 0x08: 'M40i', 0x09: 'M135i',
    0x0A: 'M240i', 0x0B: 'M340i', 0x0C: 'M340d', 0x0D: 'M440i', 0x0E: 'M440d', 0x0F: 'M650i',
    0x10: 'M650d', 0x11: 'M35i', 0x12: 'M50i', 0x13: 'M50d', 0x15: 'M', 0x16: 'M2',
    0x17: 'M3', 0x18: 'M4', 0x19: 'M5', 0x1B: 'M8', 0x1C: 'X3 M', 0x1D: 'X4 M',
    0x1E: 'X5 M', 0x1F: 'X6 M', 0x20: 'M2 Competition', 0x21: 'M3 Competition',
    0x22: 'M4 Competition', 0x23: 'M5 Competition', 0x25: 'M8 Competition',
    0x26: 'X3 M Competition', 0x27: 'X4 M Competition', 0x28: 'X5 M Competition', 0x29: 'X6 M Competition',
    0x30: 'X7 M50i', 0x31: 'X7 M50d', 0x32: 'X5 M50i', 0x33: 'X5 M50d', 0x34: 'X6 M50i',
    0x35: 'X6 M50d', 0x36: 'Z4 M40i', 0x37: 'X3 M40i', 0x38: 'X3 M40d', 0x39: 'X4 M40i',
    0x3A: 'X4 M40d', 0x3B: 'M235i', 0x3C: 'X2 M35i', 0x3D: 'V12', 0x3E: 'M850i',
    0x3F: 'M860i', 0x40: 'M850d', 0x41: 'X7 M60i', 0x42: 'X1 M35i', 0x43: 'X1 M40i',
    0x44: 'X2 M40i', 0x45: 'M140i', 0x52: 'M3 CS', 0x53: 'M4 CS', 0x54: 'M5 CS',
    0x5B: 'M4 CSL', 0x68: 'ALPINA', 0x69: 'i'
};
const otherBadges = [0x2A, 0x2B, 0x2C, 0x51, 0x57, 0x59, 0x5A, 0x5C, 0x5F, 0x61, 0x62, 0x63, 0x64, 0x67, 0x6A];

function field(name, address, mask, values, basis, limit, evidence, details) {
    return Object.assign({ name, id: name, address, mask, values, basis, limit, evidence,
        group: groups[address >>> 8], factoryValues: Object.keys(values).map(Number) }, details);
}

const fields = [
    field('DIESEL_SCHRIFTZUG_ENABLE', 0x300001, 0x04, toggle,
        'The Diesel label bit follows the trip computer range bit. Both codes match the 3000 layout.',
        'A label only. The M850i uses a gasoline engine.',
        [aligned, bimmer + 'DIESEL_SCHRIFTZUG_ENABLE']),
    field('HMI_DISPLAY_RANGE_ENABLE', 0x300005, 0x10, toggle,
        'The range flag is separate from both low-fuel thresholds. G05 owners identify the display below the speedometer.',
        'Placement depends on the selected instrument layout.', [aligned, forum, manual]),
    field('DIGIT_GESCHW_UPDATERATE', 0x300028, 0xFF, { 5: '2 Hz', 2: '5 Hz', 1: '10 Hz' },
        'The only 05/02 pair in 3000 follows the two speed warning flags. One count is 100 ms.',
        'The CAF lists 500 and 200 ms. The 100 ms setting is a documented custom value.',
        [raw, comparison, 'https://minkara.carview.co.jp/userid/266865/car/2956794/6181113/note.aspx',
            'https://www.bimmerguide.de/g-modell-geschwindigkeitsuebernahme-ampelassistent-id7-codieren/',
            bimmer + 'DIGITAL_SPEED_REFRESH_RATE'], { id: 'DIGITAL_SPEED_REFRESH_RATE', factoryValues: [2, 5] }),
    field('HUD_ENTERTAINMENT_ENABLE', 0x30002D, 0x08, toggle,
        'The entertainment bit follows the two background color bits. BMW shows the G15 playlist on the windshield.',
        'Requires a Head-Up Display. Your iDrive display settings also affect where the list appears.',
        [aligned, 'https://f92.bimmerpost.com/forums/attachment.php?attachmentid=1948433&d=1543869051#page=26',
            'https://f30.bimmerpost.com/forums/attachment.php?attachmentid=1136524&d=1419895916#page=10']),
    field('HUD_SPORTANZEIGE_GANG_ENABLE', 0x30006a, 0x40, toggle,
        'The gear flag directly follows the head-up Sport display flag in six matching layouts.',
        'The Sport view must already work on this software. Check the selected head-up display content.',
        [aligned, manual, 'https://www.press.bmwgroup.com/usa/article/attachment/T0301607EN_US/439714#page=6'],
        { availableWhen: sportHud }),
    field('HUD_SPORTANZEIGE_SHIFTLIGHTS_ENABLE', 0x30006a, 0x80, toggle,
        'The shift light flag follows the Sport view and gear flags. The G015 conditions reference 6U3.',
        'The underlying shift display must be supported. This does not add an M instrument cluster.',
        sportReferences, { availableWhen: sportHud }),
    field('GLOBAL_LAYOUT_VARIANTE', 0x300035, 0xF0, { 0: 'BMW', 1: 'M', 2: 'ALPINA' },
        'The 4508 layout mask and all three family codes match independent cluster guides.',
        'Selects graphics only. A full conversion can require matching scale, engine, badge and ALPINA settings.',
        [aligned, comparison, offsets + '#L166-L196', guide]),
    field('MPA_MSP_VIEW_ENABLE', 0x30003D, 0x80, { 0: 'Orange', 1: 'Gray and white' },
        'Both Sport colors match the top bit of byte 61. This switch is separate from the speedometer scale.',
        'Only visible on layouts that use the Sport color scheme.',
        [aligned, forum, 'https://minkara.carview.co.jp/userid/3433741/blog/45943771/']),
    field('DIGIT_GESCHW_ENABLE', 0x30003F, 0x0F,
        { 1: 'km/h', 2: 'mph', 3: 'Match the dial', 4: 'Opposite dial unit', 5: 'Follow driver profile' },
        'All ten codes match the low nibble. The independent consumption scale occupies the high nibble.',
        'This changes the numeric speed display. Regional modes remain available as original values.',
        [aligned, forum, 'https://club.autohome.com.cn/bbs/thread/eb21e35e9afe0966/79082857-6.html'],
        { factoryValues: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
            observed: { 0: 'Hidden', 6: 'Automatic', 7: 'Configurable', 8: 'US supplemental display', 9: 'ECE supplemental display' } }),
    field('HMI_KVA_SKALA', 0x30003F, 0xF0, { 0: '15 L/100 km', 1: '20 L/100 km', 2: '30 L/100 km' },
        'All three consumption scales match the upper nibble. A G-series guide confirms the 20 and 30 codes.',
        'Only affects the gauge scale in liters per 100 km.', [aligned, guide, forum, bimmer + 'DIG_KVA_BEREICH'],
        { id: 'DIG_KVA_BEREICH' }),
    field('HMI_WELCOME_GOODBYE_LAYOUT', 0x30006F, 0xC0, { 0: 'BMW', 2: 'M Sport', 3: 'M Competition' },
        'The 3000 codes agree with a cluster file comparison and the separate startup layout guide.',
        'The cluster can skip these screens on a quick restart. The center screen has its own animation.',
        [aligned, comparison, guide], { factoryValues: [0, 1, 2, 3], observed: { 1: 'Hybrid' } }),
    field('LOGO_SCHRIFTZUG', 0x300112, 0xFF, badges,
        'The 82-code badge field and its neighbors align. The G15 list identifies 67 distinct choices.',
        'Some layouts hide the center badge. Smaller Sport graphics can appear separately.',
        [raw, offsets + '#L166-L196', guide, scale, bimmer + 'LOGO_SCHRIFTZUG',
            'https://g20.bimmerpost.com/forums/showthread/1710156/m-logo-coding-in-default-instrument-cluster-tutorial/page/3'],
        { factoryValues: Object.keys(badges).map(Number).concat(otherBadges) }),
    field('DZM_VARIANTE', 0x300145, 0xFF,
        { 1: '5,000 RPM', 2: '6,000 RPM', 3: '6,500 RPM', 4: '7,500 RPM', 5: '7,200 RPM' },
        'Five engine-specific Android resource keys line up with a G21 owner’s five graphics codes. This CAF assigns all five.',
        'The S58 preset is absent from G015 factory conditions. Other cluster settings affect the actual marking.',
        [raw, comparison, bimmer + 'DZM_VARIANTE',
            'https://minkara.carview.co.jp/userid/266865/car/2956794/6191220/note.aspx',
            'https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2360500&d=1594433704#page=10'],
        { choiceAvailableWhen: {
            '5,000 RPM': bmw, '6,000 RPM': bmw, '6,500 RPM': bmw, '7,200 RPM': m, '7,500 RPM': m } }),
    field('DZM_VORWARNBEREICH_ANFANG', 0x300146, 0xFF,
        { 0x32: '5,000 RPM', 0x3C: '6,000 RPM', 0x41: '6,500 RPM', 0x48: '7,200 RPM' },
        'All four red-band starts match. The preceding DZM_VARIANTE byte selects engine graphics separately.',
        'The marking can depend on engine graphics. This revision lists no 7,500 RPM threshold.',
        [raw, comparison, bimmer + 'DZM_VARIANTE']),
    field('AG_MPA_MSP_VIEW', 0x3001F9, 0xF0,
        { 0: 'Standard', 1: 'M Sport', 2: 'M Performance up to 160 mph', 3: 'M Performance up to 200 mph' },
        'Four styles follow two small warning fields. G05 owners match the 260 and 330 km/h dials to 160 and 200 mph.',
        'Only applies to the BMW design family. M and ALPINA use the separate family selector.',
        [raw, comparison, scale, forum, bimmer + 'LAYOUT'], { id: 'LAYOUT', availableWhen: bmw }),
    // The stock CAF has exactly these two adjacent range code sets. The raw
    // transferred names in this group are six functions early. Both
    // thresholds store whole kilometers. Preserve zero's different meaning.
    field('CC_RW_WARNUNG', 0x300566, 0xFF,
        { 10: '10 km', 16: '10 miles', 20: '20 km', 30: '30 km', 32: '20 miles', 40: '40 km',
            48: '30 miles', 50: '50 km' },
        'The US preset stores 48 km. An earlier cluster recipe uses 30 for 30 km. Other short steps use the same scale.',
        'Shorter distances are custom. Zero means 0 km in this definition. Disabling the persistent alert is unconfirmed.',
        fuel.concat(bimmer + 'CC_RW_WARNUNG'), { factoryValues: [0, 40, 48, 50], observed: { 0: '0 km' } }),
    field('CC_RW_WARNUNG_2', 0x300567, 0xFF,
        { 0: 'Off', 50: '50 km', 60: '60 km', 64: '40 miles', 70: '70 km', 80: '50 miles', 90: '90 km' },
        'The brief alert uses 80 for 50 miles. Earlier cluster examples use 50 and 70 km. The 40-mile step uses 64 km.',
        'The 50-mile preset stores 80 km. Intermediate custom codes have no G15 vehicle test.',
        fuel.concat(bimmer + 'CC_RW_WARNUNG_2'), { factoryValues: [0, 60, 80, 90] })
];

// Jokinawa identifies these four 4508 coordinates directly. Raw reference
// indexes would instead hit unrelated HUD fields. Both 3000 control bits
// follow UTC_QUELLE and the two 3007 profile flags start at byte 29.
const assisted = [
    ['SICHT_ABSICHT_ENABLE', 0x300061, 0x20, 'Surroundings display flag following the eBoost scale field.'],
    ['CB_FZG_UMGEBUNG_FAS', 0x300070, 0x20, 'Controls availability of the surroundings view in the cluster menu.'],
    ['CB_PRESELECT_NAVI_ANSICHT_FZG_UMGEBUNG', 0x300070, 0x40, 'Adds the surroundings view to the center display choices in the cluster.'],
    ['PIA_FZG_UMGEBUNG_FAS', 0x30071D, 0x01, 'Driver profile flag. The adjacent profile transfer bit stays unchanged.']
].map(([name, at, mask, basis]) => field(name, at, mask, toggle, basis,
    'One of four display fields. Requires fitted Active Cruise Control and a compatible software level.',
    [aligned, names + 'transferred/00004508.tsv.gz', offsets + '#L198-L207', sheet,
        'https://f92.bimmerpost.com/forums/showthread/1762210/esys-coding-m850-saunders-consolidated-coding-thread/page/3',
        bimmer + 'ASSISTED_DRIVING_VIEW'],
    { availableWhen: { address: 0x300011, mask: 0x03, values: [2], reason: 'Active Cruise Control display mode required' } }));

function extra(id, title, effect, condition) {
    const item = fields.find(f => f.id === id);
    return { id, category: 'cluster', title, effect, condition, modules: ['DKOMBI4'], sources: [],
        choices: Object.values(item.values), references: item.evidence };
}

module.exports = [{ schema: 1, cafd: 'CAFD_00004508_007_000_010', module: 'DKOMBI4', fields: fields.concat(assisted) }];
module.exports.assistedParts = assisted.map(f => ({ id: f.id, module: 'DKOMBI4' }));
module.exports.extras = [
    extra('DZM_VORWARNBEREICH_ANFANG', 'Tachometer warning band start',
        'Sets the separate dial threshold in steps of 100 RPM. The tachometer preset controls which graphics are drawn.',
        'The marking may vary with the layout. This setting leaves the engine speed limiter unchanged.'),
    extra('GLOBAL_LAYOUT_VARIANTE', 'Cluster design family',
        'Select BMW to use the four dial styles under Instrument cluster layout. M and ALPINA use their own graphics.',
        'Check the scale and redline. This choice leaves engine graphics, gauge calibration and shift lights unchanged.'),
    extra('MPA_MSP_VIEW_ENABLE', 'Sport gauge colors',
        'Choose orange or gray and white accents on the instrument cluster in Sport mode.',
        'Requires a layout that uses the Sport color scheme.'),
    extra('HMI_WELCOME_GOODBYE_LAYOUT', 'Cluster welcome and goodbye screens',
        'Choose the design shown behind the steering wheel when the cluster wakes or shuts down.',
        'The center screen has its own startup animation.'),
    extra('DIGIT_GESCHW_ENABLE', 'Digital speed units',
        'Use a fixed unit for the speed number, follow the driver profile or show the other unit alongside the dial.',
        'The main dial and speed correction stay unchanged. Check the unit next to the number.'),
    extra('HMI_DISPLAY_RANGE_ENABLE', 'Show remaining range',
        'Show the estimated distance left on this tank below the speedometer.',
        'The low-fuel alerts keep their own thresholds.'),
    extra('HUD_SPORTANZEIGE_GANG_ENABLE', 'Gear in the Sport head-up display',
        'Shows the current gear in the Sport view on the windshield.',
        'Select Sport displays in the head-up display settings. The Sport view must already be supported.'),
    extra('HUD_SPORTANZEIGE_SHIFTLIGHTS_ENABLE', 'Shift lights in the Sport head-up display',
        'Shows the shift lights in an existing Sport view on the windshield.',
        'Requires shift light support, SPORT or SPORT PLUS and manual gear selection.'),
    extra('HUD_ENTERTAINMENT_ENABLE', 'Allow media lists on the windshield',
        'Show media choices on the windshield when you use the selection wheel on the steering wheel.',
        'Requires a Head-Up Display and a compatible display mode.')
];
