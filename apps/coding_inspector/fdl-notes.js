'use strict';

// Interpretation only. These notes never supply masks, labels, alternatives
// or eligibility to either draft planner. Use only on exact stock positions.
// A simultaneous difference across controllers cannot isolate an effect.
const crypto = require('crypto');
const Ambient = require('./ambient');
const camera = 'CAFD_000040F9_013_005_023';
const lamps = 'CAFD_000043AF_015_192_000';
const body = 'CAFD_00001DF8_016_067_022';
const publicNames = 'https://github.com/shamair28/OpenCAFDMap/blob/76550928254328f60bf3a98bf2a80eb68fe26751/' +
    'definitions/untrimmed/transferred/';
const manual = 'https://betriebsanleitung365.de/marke/bmw/8er/2022/betriebsanleitung/seite-';
const g20 = 'https://g20.bimmerpost.com/forums/showthread/';
const r = new Map();
const key = (cafd, at, width, mask) => cafd + '/' + at + '/' + width + '/' + mask;
function note(cafd, at, width, mask, name, title, meaning, limit, references, labels) {
    r.set(key(cafd, at, width, mask), { name, title, meaning, limit, references, labels,
        origin: 'Related layouts and reports' });
}

const f92 = 'https://f92.bimmerpost.com/forums/showthread/2088815/enabling-anti-dazzle-with-bimmercode-easy?p=30978628';
const pattern = [publicNames + 'raw/00001DF8.tsv.gz', f92,
    'https://github.com/packetpilot/bmw-f/blob/7db51ef8d1fe982a6b911da9f97ed555dd299056/cheats/siegester.xml#L26-L46',
    g20 + '1610992/anti-dazzle-coding-on-laser/page/15?p=28897692', manual + '188', manual + '189'];
const earlier = 'https://gizliozellikacma.com/en/bmw-g-series-bdc_body2-codes-and-descriptions-cafd-details';
const onOff = { '00': 'Off', '01': 'On' };
const region = { '23': 'ECE profile', '3C': 'US profile', '41': 'G11 / G30 US profile' };
const beams = 'Operation depends on the camera, lighting modules and local requirements.';
const corner = 'These are separate from the normal steering and roundabout thresholds. The units are unverified.';
const offsets = 'The table has 31 entries. Matching one entry cannot identify a profile.';
note(body, 0x353000, 1, 1, 'C_FLC_ENA', 'Headlamp range control',
    'Enables the range-control function shared by both lighting references.',
    'Both saved files have this set. Selective high beams and automatic light switching are separate.',
    pattern.concat(earlier), onOff);
note(body, 0x3532d6, 1, 1, 'C_HBA_ENA', 'High-beam assistance',
    'Enables basic high-beam assistance in the body controller.',
    'Both saved files have this set. Selective masking uses a different bit at the same address.', pattern, onOff);
note(body, 0x35302c, 3, 255, 'LUT_FLC_FORWARDLIGHTING_Y', 'Forward beam profile',
    'A three-byte calibration table for aiming the forward beam.',
    'The paired speed table and the switch for adaptive light distribution are separate.', pattern.concat(earlier),
    { '000014': 'Without adaptive distribution', '000000': 'Adaptive distribution' });
note(body, 0x3530f5, 1, 0x01, 'C_BLC_PRE_ENA', 'Predictive bend lighting',
    'Requests light into a bend before you turn the steering wheel.',
    'Basic bend lighting has a separate switch. Prediction depends on the available route information.',
    pattern.concat('https://g29.bimmerpost.com/forums/showthread/2181355/definitive-guide-to-remove-5ap-and-enable-anti-dazzle-euro-lighting-behavior-coding?p=32052973'), onOff);
note(body, 0x3531be, 1, 0x01, 'C_AFS_ENA', 'Adaptive light distribution',
    'Requests a beam pattern that varies with the driving situation.', beams, pattern, onOff);
note(body, 0x3531be, 1, 0x04, 'C_AFS_ECO_LEVEL_3_ENA', 'Level 3 beam compensation',
    'Allows a separate aiming offset at lighting energy level 3.',
    'Zero offsets may have no visible effect. The ECO PRO driving mode is a separate setting.', pattern.concat(earlier), onOff);
// Public table fingerprints, compared to full original bytes in file order.
note(body, 0x35323e, 31, 255, 'LUT_AFS_DRV_HOR', 'Driver-side horizontal aim',
    'Horizontal aiming offsets for adaptive light distribution on the driver side.', offsets, pattern.concat(earlier), {
        d496f2b17db0e7af84f648faf47fbdc0d285d2b7ee216ff6faeb88c7647f927e: 'US Laser',
        '173f4b0e1b8762167a87e0ae5c01872df098c264ef14ee4a392e52fa86002885': 'Shared profile incl. G15 Laser'
    });
note(body, 0x35325d, 31, 255, 'LUT_AFS_CODRV_HOR', 'Passenger-side horizontal aim',
    'Horizontal aiming offsets for adaptive light distribution on the passenger side.', offsets, pattern.concat(earlier), {
        '76242bf26489fe6baea89d0838d2d340edf71420925f77a83abd92249e189295': 'US Laser / G07 US',
        d99ca2cb9021700e8ed422a2213ab95b244096eeaad307dead863da2b6e88246: 'Standard'
    });
note(body, 0x3532ba, 1, 0x30, 'C_CLC_EXT_ENA', 'Cornering lights at roundabouts',
    'Uses navigation information to request cornering lights at a roundabout.',
    'The ordinary cornering-light switch is separate.', pattern.concat(earlier), { '00': 'Off', '01': 'Roundabouts' });
note(body, 0x3532c0, 1, 255, 'C_CLC_CURV_V2', 'Extra cornering light · Return threshold',
    'Lower speed threshold for restoring extra cornering light in bends.', corner, pattern.concat(earlier), region);
note(body, 0x3532c1, 1, 255, 'C_CLC_CURV_V3', 'Extra cornering light · Cutoff threshold',
    'Upper speed threshold for ending extra cornering light in bends.', corner, pattern.concat(earlier),
    { '28': 'ECE profile', '46': 'US profile' });
const hba = pattern.concat('https://minkara.carview.co.jp/userid/266865/car/2956794/6173539/note.aspx',
    'https://g30.bimmerpost.com/forums/showthread/2165810/g30-lci-gfhb-and-vld-coding-attempts?p=31874265');
note(body, 0x3532d6, 1, 0x02, 'C_HBA_GFHB_ENA', 'Selective high beams',
    'Requests a darker area around detected traffic while retaining high beams elsewhere.', beams, hba, onOff);
note(body, 0x3532d6, 1, 0x04, 'C_HBA_DIM_ENA', 'High-beam dimming request',
    'Requests dimming separately from basic high-beam assistance and selective masking.', beams, hba, onOff);
note(body, 0x3532d9, 1, 255, 'C_HBA_GFHBA_ENA_V_HI', 'Selective high beams · Entry speed',
    'Nominal speed above which selective high beams may become available.',
    'The lower cutoff and ordinary high-beam assist speeds are separate. Actual engagement also depends on conditions.',
    hba, { '31': '49 km/h', '37': '55 km/h', '3C': 'Standard · nominal 60 km/h' });

const detection = [publicNames + '000040F9.tsv.gz', f92,
    'https://g05.bimmerpost.com/forums/attachment.php?attachmentid=2775656&d=1640789206#page=2',
    g20 + '1789488/bimmercode-expert-mode-cheat-sheet/page/30?p=32203654', manual + '189',
    'https://static.nhtsa.gov/odi/tsbs/2023/MC-10236236-9999.pdf#page=3'];
note(camera, 0x310005, 1, 255, 'COUNTRY_VARIATION', 'Camera region',
    'Regional profile used by the camera controller.',
    'The traffic sign artwork has its own setting in another definition. Other vehicle systems have their own regions.',
    detection.concat(publicNames + 'raw/000040F9.tsv.gz'), {
        '00': 'Invalid region', '01': 'Europe', '02': 'Gulf region', '03': 'USA', '04': 'Canada', '05': 'Japan',
        '06': 'China', '07': 'South Africa', '08': 'Korea', '09': 'Australia', '0A': 'United Kingdom'
    });
note(camera, 0x310204, 1, 255, 'C_FLA_CC_MESSAGE_3', 'High-beam assist · Check Control message 3',
    'Requests one specific Check Control message from the light detection system.',
    'The exact warning text is unconfirmed. The main assistance switch is separate.',
    detection, { '00': 'Message off', '01': 'Message on' });
note(camera, 0x310206, 1, 255, 'C_FLA_COUNTRY_WITH_MULTIPLE_REFLECTORS', 'Camera reflector profile',
    'Marks the region as one where the camera can encounter many road reflectors.',
    'The effect on the distance at which other lights are detected is unverified.', detection, onOff);
note(camera, 0x310207, 1, 255, 'C_FLA_US_SENSITIVITY_MODE', 'Camera light sensitivity profile',
    'Selects a light detection profile for high-beam assistance.',
    'This setting does not predict a specific switching distance or change the automatic low-beam light sensor.',
    detection, { '00': 'Normal', '01': 'US' });
const threshold = 'The units and precise switching condition are unconfirmed. These are camera values, separate from vehicle speed.';
note(camera, 0x31020e, 1, 255, 'C_FLA_BS_ENTER_THRESH', 'Light detection · Entry threshold',
    'One of a pair of regional thresholds for camera-based light detection.', threshold, detection,
    { '03': 'Rest of world', '0A': 'US' });
note(camera, 0x31020f, 1, 255, 'C_FLA_BS_EXIT_THRESH', 'Light detection · Exit threshold',
    'The companion threshold for leaving the camera detection state.', threshold, detection,
    { '02': 'Rest of world', '05': 'US' });

const led = [publicNames + 'raw/000043AF.tsv.gz', publicNames + '000043AF.tsv.gz',
    'https://x3.xbimmers.com/forums/showthread/1477248/bimmercode-coding-on-g01-share-you-coding-changes/page/192?p=31925160',
    'https://www.supramkv.com/threads/disable-us-amber-side-marker-using-bimmercode.38664/',
    'https://www.bmwpartsdeal.com/parts-list/2020-bmw-m850i_xdrive-coupe_g15/lighting/single_parts_headlight.html',
    'https://f92.bimmerpost.com/forums/attachment.php?attachmentid=2848315&d=1648723054#page=4'];
const channel = 'The saved left FLM02 output and sensor assignments link LM03 to the ISTA side marker position. ' +
    'FLM02X and FLM2_1 use a different layout.';
for (let i = 0; i < 5; i++) note(lamps, 0x300f19 + i, 1, 255, 'LM03_DUTY_CYCLE_BINNING_CLASS' + i,
    'LED channel 3 · Calibration class ' + i,
    'Duty-cycle calibration for one LED brightness class. The amber side marker draft checks all five classes together.',
    'The stored number is not a brightness percentage. ' + channel, led);
note(lamps, 0x300f23, 1, 255, 'LM03_LED_UNDER_VOLTAGE_VALUE', 'LED channel 3 · Lower voltage limit',
    'Lower electrical threshold for the LED channel. The raw code has no verified conversion to volts.', channel, led);
note(lamps, 0x300f24, 1, 255, 'LM03_LED_OVER_VOLTAGE_VALUE', 'LED channel 3 · Upper voltage limit',
    'Upper electrical threshold for the LED channel. The raw code has no verified conversion to volts.', channel, led);
note(lamps, 0x30100c, 1, 255, 'LM03_LED_COUNT', 'LED channel 3 · Configured count',
    'The LED count is part of the configuration for the third lamp channel.',
    'Both headlamp modules can use this definition. A zero cannot establish which exterior lamp is fitted.', led);

const masterSources = [publicNames.replace('transferred/', '00007083.tsv.gz'),
    'https://f92.bimmerpost.com/forums/attachment.php?attachmentid=1948428&d=1543869051#page=21',
    earlier, 'https://g30.bimmerpost.com/forums/showthread/1945866/ambient-lights-changing-by-itself?p=31762979'];
const lightingMode = { '01': 'Single color', '02': 'Two fixed colors', '03': 'Two dynamic colors',
    '04': 'Three dynamic colors', '05': 'Layered RGB', '06': 'RGB with toggle' };
const eventLimit = 'Each channel lists only 00 on this revision. Cabin presets use the separate 51DD library and zone tables.';
function masterNote(f) {
    if (f.width !== 1 || f.group !== '3073' || f.hash !== '9bc5bc91f9ac98b2' || !f.label) return;
    const name = f.label.name;
    const explain = (title, meaning, limit, labels) =>
        ({ title, name, meaning, limit, labels, references: masterSources, origin: 'Lighting layout and related controller' });
    if (f.at === 0x307301 && name === 'AMBIENTE_MODUS')
        return explain('Interior lighting mode', 'Selects the way the body controller manages ambient light.',
            'Match the installed lamps. The RGB toggle label does not establish an automatic color cycle on a G15.', lightingMode);
    if (f.at >= 0x307302 && f.at <= 0x307331 && /^(AMBIENTE|GROUP_0)_FARBE_FES_/.test(name)) {
        const offset = f.at - 0x307302;
        const part = offset % 6 < 3 ? 'Ambient' : 'Group 0';
        const channel = ['Red', 'Green', 'Blue'][offset % 3];
        return explain('Drive mode indication · ' + part + ' · ' + channel,
            'A related controller uses these fields for a temporary indication when a driving mode is selected.', eventLimit);
    }
    if (f.at === 0x307332 && f.mask === 1 && name === 'AMBIENTE_RGB_LAUFLICHT_BEI_TUEROEFFNEN')
        return explain('Door-opening color sweep', 'Requests a color sequence when a door opens on a related controller.',
            'The G15 reference leaves it off. The effect with these lamps is unconfirmed. This is separate from the stored colors.', onOff);
    if (f.at === 0x307333 && name === 'AMBIENTE_FES_LAYER')
        return explain('Drive mode lighting layer', 'A bit mask selects the lighting layer used for a temporary driving mode indication.',
            'No selected layer means the file requests no such indication. The available modes depend on the vehicle.',
            { '00': 'None', '01': 'Layer 1', '02': 'Layer 2', '04': 'Layer 3', '08': 'Layer 4',
                '10': 'Layer 5', '20': 'Layer 6', '40': 'Layer 7', '80': 'Layer 8' });
    if (f.at === 0x307336 && name === 'MAX_OFFSET_HELLIGKEIT')
        return explain('Lighting brightness control', 'A related controller distinguishes an instrument dimmer from the iDrive slider.',
            'The maximum offset depends on the minimum brightness and lamp hardware. The raw number is not a brightness percentage.',
            { '01': 'Dimmer wheel', '5A': 'iDrive slider' });
}

let settings;
function setting(owner) {
    if (!settings) {
        settings = new Map();
        for (const d of require('./options').definitions) {
            settings.set(d.id, d);
            for (const p of d.bindTo || d.parts || []) if (!settings.has(p.id)) settings.set(p.id, d);
        }
    }
    return settings.get(owner.id);
}

function forField(cafd, f) {
    const fixed = r.get(key(cafd, f.at, f.width, f.mask));
    if (fixed) return fixed;
    const label = f.label;
    if (!label) return null;
    if (cafd === Ambient.MASTER) {
        const lighting = masterNote(f);
        if (lighting) return lighting;
    }
    if (label.owner) {
        const d = setting(label.owner);
        if (!d) return null;
        const references = [].concat(label.owner.evidence || [], d.references || [],
            (d.parts || []).map(p => p.url).filter(Boolean));
        return { title: d.title, name: label.name, meaning: d.effect,
            limit: [d.condition, label.owner.limit].filter(Boolean).join(' '),
            origin: label.owner.inspectOnly ? 'Inspection only' : 'Option guide',
            references: Array.from(new Set(references)) };
    }
    if (cafd === Ambient.BDC && label.cabin) {
        return { title: label.name, name: label.name, origin: 'Decoded table',
            meaning: label.cabin === 'slots' ? 'Stored lighting slots and individual RGB lamp records.' :
                'Lower and upper cabin zones select color slots by index.',
            limit: 'Check the library in the same file. A slot can supply several zones.', references: Ambient.cabinReferences };
    }
    if (cafd === Ambient.RAM && f.width === 2 && label.path && label.path.length === 3 &&
        /^AMBIENTE_FARBE_ENSEMBLE_/.test(label.name)) {
        const color = { R: 'Red', G: 'Green', B: 'Blue' }[label.name.slice(-1)];
        return { title: label.path[1] + ' · ' + label.path[2] + ' · ' + color, name: label.name,
            meaning: 'One component of a speaker-light color. The first byte is a tag and the second is the intensity.',
            limit: 'A stored layer may have no assigned speaker. Speaker lighting lists the routes and complete colors.',
            origin: 'Decoded table', references: Ambient.speakerReferences };
    }
    return null;
}

function describe(note, hex) {
    if (!note || !note.labels) return undefined;
    const id = hex.length > 16 ? crypto.createHash('sha256').update(hex).digest('hex') : hex;
    return note.labels[id];
}

module.exports = { forField, describe, lightingMode };
