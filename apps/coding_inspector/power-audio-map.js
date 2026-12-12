'use strict';

// Stock E-Sys/ISTA CAFs reviewed offline on 2026-12-12. Their field names
// are trimmed. Corroborate the community labels against the exact layout,
// including surrounding fields, the saved examples and independent reports.
// Codes are unshifted. The conditional factory assignments below are not
// predictions of a particular vehicle's current coding. No custom values.
const names = 'https://github.com/shamair28/OpenCAFDMap/blob/' +
    '76550928254328f60bf3a98bf2a80eb68fe26751/definitions/untrimmed/transferred/';
const recipes = 'https://github.com/packetpilot/bmw-f/blob/' +
    '7db51ef8d1fe982a6b911da9f97ed555dd299056/cheats/';
// OpenCAFDMap's transferred labels are CC0. The GPL-3.0 sheets are linked
// as supporting observations only. No third-party tables or recipes load.
const g15 = 'https://bimmercode.app/vehicles/g15/#';
const g07 = 'https://g07.bimmerpost.com/forums/showthread/2117720/g07-coding-journey/page/5?p=33024675';
const bmw = 'https://faq.bmwusa.com/s/article/FAQ-Driving-experience-Auto-StartStop-function-Deactivation-OS7-Jv9NB';
const eSys = 'https://esysx.com/wp-content/uploads/2020/11/esysx_manual_1_0.pdf#page=29';
const routing = 'https://www.bmwfaq.org/threads/solucionado-apagar-sonidos-del-sistema-despues-de-amplificar.1054295/';
const g60 = 'https://g60.bimmerpost.com/forums/showthread/2181564/ram-fdl-coding';
const g15Audio = 'https://static.nhtsa.gov/odi/tsbs/2023/MC-10235203-9999.pdf#page=1';
const dme = '3020 · BSU_BEREICH', ram = '3001 · Audio und ASD';
const toggle = { 0: 'Off', 1: 'On' };

function field(name, group, address, mask, values, basis, limit, evidence, details) {
    return Object.assign({ name, id: name, group, address, mask, values, basis, limit, evidence,
        factoryValues: Object.keys(values).map(Number) }, details);
}

// Layout fe05d9532cf5f7b8. The two saved files differ at both stop/start
// fields. This supports the positions but cannot isolate the effect of one
// setting. The shared revision must never stand in for two separate reads.
const dmeNames = names + '00002742.tsv.gz';
// Code 2 is an observed configuration, not proof of a chemistry label.
// A capacity used on another vehicle or on the auxiliary battery is still
// inspectable. It cannot authorize a change to the main battery class.
const mainBattery = [
    { address: 0x30200f, mask: 255, values: [90, 105], reason: 'A known main battery class is required' },
    { address: 0x302010, mask: 255, values: [2], reason: 'The installed battery configuration is unconfirmed' }
];
const engine = [
    field('fEPM_Basisbordnetz_Batterietyp', dme, 0x302010, 0xff, {},
        'Six type numbers follow the main battery capacity. Neither the number nor the capacity proves the chemistry.',
        'Compare both engine controllers separately. Battery registration is a separate service operation.',
        [dmeNames, g15 + 'BATTERY_TYPE_DME', 'https://bimmerlink.app/'],
        { id: 'BATTERY_TYPE_DME', inspectOnly: true, factoryValues: [0, 1, 2, 3, 4, 5] }),
    field('MSA', dme, 0x302003, 0xff, toggle,
        'The operating flag uses a full byte. DME_BAC2 reports identify 0 as Off. The saved pair differs at both start/stop fields.',
        'Gasoline cars on software 23-03 and later can store Off while ignoring it.',
        [dmeNames, g15 + 'MSA', bmw, g07, 'https://www.cartechnology.co.uk/printthread.php?page=2&tid=77243']),
    field('TCM_MSA_MEMORY', dme, 0x302013, 0x02, toggle,
        'The S18A recipe identifies byte 19, mask 02 and code 1 for memory. This bit is independent of the operating flag.',
        'ECO PRO can restore Auto Start Stop. Newer gasoline software may ignore the remembered Off setting.',
        [dmeNames, g15 + 'TCM_MSA_MEMORY', recipes + 'jokinawa.xml#L141-L148', g07]),
    field('fEPM_Basisbordnetz_Batterienennkapazitaet', dme, 0x30200f, 0xff, {
        90: '90 Ah', 105: '105 Ah'
    }, 'The byte stores amp-hours. G15 training section 4.2.3 lists 90 and 105 Ah main batteries. The M850i specification and both saved examples show 105 Ah.',
    'Match the approved main battery. The 60 Ah auxiliary battery is separate. Changing capacity does not register a battery or set its chemistry.',
    [dmeNames, g15 + 'BATTERY_CAPACITY', 'https://bimmerlink.app/',
        'https://www.manualslib.com/manual/1802309/Bmw-G15.html?page=46#manual',
        'https://www.realoem.com/bmw/enUS/showparts?diagId=61_7783&id=BC41-EUR-02-2025-G15-BMW-M850iX',
        'https://www.bimmerpost.com/goodiesforyou/8/g15/pressrelease/8-series-specs.pdf#page=1',
        'https://cartechnology.co.uk/archive/index.php/thread-116327-2.html'], {
        id: 'BATTERY_CAPACITY', factoryValues: [0, 20, 50, 60, 69, 70, 80, 90, 105],
        choiceAvailableWhen: { '90 Ah': mainBattery, '105 Ah': mainBattery },
        observed: { 0: 'Unspecified', 20: '20 Ah', 50: '50 Ah', 60: '60 Ah', 69: '69 Ah', 70: '70 Ah', 80: '80 Ah' }
    })
    // Byte 16 contains battery technology. The six numeric assignments have
    // no confirmed chemistry labels on this revision. Do not infer from Ah.
];

// Group 3001 changed between layouts 285c… and 5504839ab25cbd45. The four
// starting fields were replaced. The following 46 spans and masks all recur
// eight bytes later, including the timing constants and the ASD sequence.
// The old ASD byte 19 now contains routing. A lookup by index or an old
// offset would mutate an unrelated field. G015's literal condition entries
// for the four routing/indicator slots and interior sound match the reads.
const ramNames = names + '00004224.tsv.gz';
const audioNames = [ramNames, names + 'raw/00004224.tsv.gz', eSys, g15Audio];
const speakers = { 0: 'Standard', 1: 'Front', 2: 'Rear', 3: 'Front and rear' };
const routes = audioNames.concat([routing, g60]);
const readySound = 'https://www.g20-forum.de/forum/thread/' +
    '393-codierungen-was-ist-im-g2x-einstellbar-mit-den-richtigen-f%C3%A4higkeiten-codierern/?postID=';
const audio = [
    field('FBS_VFS_TYPE · Candidate', '3000 · System und Logistik', 0x300000, 0x80, {},
        'One owner identifies group 3000. This is its only two-choice field without a clear role. An earlier table marks it unused.',
        'Both saved reads select 01. The G015 reference selects 00. Neither the name nor which value means Alternative is proven.',
        [ramNames, g15 + 'FBS_TYPE', readySound + '262745', readySound + '271667'],
        { id: 'FBS_TYPE', inspectOnly: true, factoryValues: [0, 1] }),
    field('VSG_DEACTIVATION_P · Candidate', ram, 0x30011c, 0x04, {},
        'Candidate only. In an earlier 4224 editor view the Park flag sits between the outside channel and the generator switch.',
        'The direction of the flag is unverified. The G015 reference has no enabled generator or exterior audio channel.',
        [ramNames, eSys.replace('page=29', 'page=30'), g15 + 'VSG_DEACTIVATION_P', g60 + '?p=32155291',
            'https://www.bmw3g20.com/vehicle_sound_generator_vsg_-3347.html'],
        { id: 'VSG_DEACTIVATION_P', inspectOnly: true, factoryValues: [0, 1], availableWhen: [
            { address: 0x30011c, mask: 8, values: [1], reason: 'External sound generator unconfirmed' },
            { address: 0x30011f, mask: 3, values: [1, 2, 3], reason: 'Exterior speaker channel unconfirmed' }
        ] }),
    field('BRAND', '3000 · System und Logistik', 0x300000, 0x70,
        { 0: 'BMW', 1: 'MINI', 2: 'Rolls-Royce', 3: 'BMW 2021' },
        'Two G-series reports identify 03 as BMW 2021. The archived value is 02. This field leaves the adjacent high bit alone.',
        'An earlier table calls 03 BMW i. Sound availability varies by software. Labels for 04 disagree.',
        [ramNames, eSys, g15Audio, g60, g15 + 'SOUND_SET',
            'https://g20.bimmerpost.com/forums/showthread.php?p=32716520',
            'https://minkara.carview.co.jp/userid/266865/blog/46053514/?cm=true'],
        { id: 'SOUND_SET', factoryValues: [0, 1, 2, 3, 4], observed: { 4: 'Unknown preset 04' } }),
    field('ASD_INSIDE', ram, 0x30011b, 0x01, toggle,
        'The 46-field alignment places interior sound at byte 27. The G015 condition and saved reads agree on code 1. Earlier RAM comparisons confirm polarity.',
        'Requires compatible factory sound processing. A separate activation status can affect the result.',
        audioNames.concat([g15 + 'ASD_INSIDE', recipes + 'siegester.xml#L128-L135',
            'https://minkara.carview.co.jp/userid/2676286/car/3310491/7051021/note.aspx'])),
    field('PDC_ROUTING', ram, 0x300113, 0x03, speakers,
        'The first two bits in the shifted speaker selection byte route parking tones. G42 and G60 owners distinguish them from warning chimes.',
        'A fixed speaker location can make it harder to tell which end of the car detected an obstacle.', routes),
    field('GONG_ROUTING', ram, 0x300113, 0x0c, speakers,
        'The next two bits independently route chimes. A G42 owner reports moving warning tones to the rear speakers.',
        'The result depends on the installed speakers and amplifier. Keep warnings audible from the driver seat.', routes),
    field('FBS_ROUTING', ram, 0x300113, 0x70, {
        0: 'Front center', 1: 'Rear center', 2: 'Front left', 3: 'Front right',
        4: 'Front, slightly left', 5: 'Front, slightly right', 6: 'Cabin center'
    }, 'The seven named routing presets occupy the three bits between the chime and indicator controls. The saved setting is front center.',
    'This selects where the sound plays. Its style and availability are separate settings.', audioNames.concat([g60])),
    field('INDICATOR_ACTIVATION', ram, 0x300113, 0x80, { 0: 'On', 1: 'Off' },
        'The high bit has inverted polarity. A G42 owner confirms 1 silences the cabin click. The G015 branch specifies 0.',
        'The audible cue helps confirm a signal is still flashing. Lighting hardware is separate.', audioNames.concat([routing])),
    field('REVERSE_GONG', ram, 0x30011a, 0x01, toggle,
        'The aligned field lies between the chime timer and interior engine sound. Its named codes are 0 for Off and 1 for On.',
        'Sound sets and local versions can differ. Owners report that an exterior reversing sound can remain audible with this off.',
        audioNames.concat([g60])),
    field('ALEV4_REDUCED_ON_DRIVE', '3003 · Speaker lighting', 0x300300, 1, { 0: 'On', 1: 'Off' },
        'The ddf40e8c264bd3ed layout uses inverted values. G015 and both archived reads select 00.',
        'Requires the seven-node G15 lighting layout. The brightness response of each speaker is unconfirmed.',
        [ramNames, names + 'raw/00004224.tsv.gz', 'https://www.realoem.com/bmw/en/options?code=S6F1A&series=G15',
            'https://betriebsanleitung365.de/marke/bmw/8er-gran-coupe/2020/betriebsanleitung/seite-184',
            'https://g05.bimmerpost.com/forums/showthread/1705900/bowers-and-wilkins-and-ambient-lighting'],
        { availableWhen: [
            { address: 0x300315, mask: 1, values: [1], reason: 'The speaker light controller is unconfirmed' },
            { address: 0x300003, mask: 15, values: [2], reason: 'Requires the matching Bowers & Wilkins amplifier' },
            { address: 0x300383, mask: 255, values: [7], speakerLayout: true,
                reason: 'Requires the seven-node G15 speaker lighting configuration' }
        ] })
];

function sound(id, title, effect, condition, requires) {
    const f = audio.find(item => item.id === id);
    return { id, title, effect, condition, requires, sources: [], modules: ['RAM'], category: 'audio',
        choices: id === 'INDICATOR_ACTIVATION' ? ['Off', 'On'] : Object.values(f.values), references: f.evidence };
}

module.exports = [
    { schema: 1, cafd: 'CAFD_00002742_000_185_095', module: 'DME_BAC2', fields: engine, evidence: [dmeNames] },
    { schema: 1, cafd: 'CAFD_00004224_018_002_161', module: 'RAM', fields: audio, evidence: audioNames }
];
module.exports.extras = [
    Object.assign(sound('ALEV4_REDUCED_ON_DRIVE', 'Dim speaker lights while driving',
        'Requests lower brightness from the speaker lights while the car is moving.',
        'Applies to compatible Bowers & Wilkins speaker lights. The amount of dimming is unconfirmed.'),
    { category: 'interior', choices: ['Off', 'On'], excludedVariants: ['G14', 'G16', 'F91', 'F92', 'F93'] }),
    sound('PDC_ROUTING', 'Parking tone speakers',
        'Choose where parking sensor tones play in the cabin.',
        'Standard keeps the usual direction cues. Fixed routing can make obstacles harder to locate.'),
    sound('GONG_ROUTING', 'Warning chime speakers',
        'Choose which speakers play the vehicle’s warning chimes.',
        'Keep the chimes audible from the driver seat. Parking tones have a separate setting.'),
    sound('FBS_ROUTING', 'Drive-ready sound position',
        'Choose where you hear the sound when the car becomes ready to drive.',
        'Requires a compatible drive-ready sound and speaker system.', 'FBS_ENABLE'),
    sound('INDICATOR_ACTIVATION', 'Turn signal click',
        'Controls the click you hear when the turn signals or hazard lights flash.',
        'The outside lights still flash. Keep the click on for audible confirmation.'),
    sound('REVERSE_GONG', 'Reverse gear chime',
        'Requests a cabin chime when you select Reverse.',
        'Availability varies by market. Parking sensor tones and exterior pedestrian alerts are separate.')
];
