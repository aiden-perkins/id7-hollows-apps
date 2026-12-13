'use strict';

// Family-wide coverage, reviewed 2026-12-12 against the G14/G15/G16 and
// F91/F92/F93 listing and BimmerCode Android 5.2.0 resources. This is a
// vocabulary for owner choices. A row, alias, fitted ECU or matching title
// alone is never evidence of a field location, encoding or current value.
const published = 'https://bimmercode.app/vehicles/g15/#';
const adapters = 'https://bimmercode.app/adapters/?series=g';
const body = 'BDC_BODY3', head = 'HU_MGU', cluster = 'DKOMBI4', roof = 'FZD__35';
const trunk = 'HKFM2', safety = 'ACSM_5', audio = 'RAM', engine = 'DME';
const toggle = ['Off', 'On'];

// Keep the original section and each part's own alternatives. In particular
// an enable-only preset has no documented Off choice. Restoring the original
// value is a separate draft operation, applicable even to a custom original.
function part(id, module, section, choices = toggle, condition) {
    const source = { id, module, section, choices, url: published + id,
        resource: id === '5_FACH_TIPPBLINKEN' ? '_' + id : id };
    if (condition) source.condition = condition;
    if (module === body || module === safety) source.adapter = adapters;
    return source;
}

function feature(category, definition, title, effect, details) {
    const parts = Array.isArray(definition) ? definition : [definition];
    const modules = details.instances ? details.instances.map(instance => instance.module) :
        Array.from(new Set(parts.map(p => p.module)));
    return Object.assign({ id: parts[0].id, sources: parts.map(p => p.id), modules, parts,
        category, title, effect, choices: parts[0].choices }, details);
}

// References distinguish BMW's description of an observable behavior from
// vehicle-specific reports and related-model leads. No requests are made.
const faq = 'https://faq.bmwusa.com/s/article/';
const guide = 'https://manualsfile.com/product/yvjpkrmxk.html'; // 8 Series Coupé, 01 40 2 628 387
const equipment = 'https://www.bmw.it/content/dam/bmw/marketIT/bmw_it/Topics/Business/2025/gennaio/' +
    'BMW_Serie_8_Cabrio_G14_Coupe_G15_Gran_Coupe_G16_valid_da_29.01.2025_prod_01.03.25.pdf.coredownload.pdf#page=13';
const carly = 'https://www.mycarly.com/blog/carly/carly-coding-for-bmw-8-series/';
const coupeForum = 'https://f92.bimmerpost.com/forums/showthread/';
const m850 = coupeForum + '1762210/esys-coding-m850-saunders-consolidated-coding-thread';
const m850Sheet = 'https://docs.google.com/spreadsheets/d/1myu4goyhYOlEnT3tcb25ksbY4WKNKuNRBbW5aSH7c-E/edit?usp=sharing';
const g05 = 'https://g05.bimmerpost.com/forums/attachment.php?attachmentid=2775656&d=1640789206';
const g20 = 'https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2580132#page=2';
const g20Thread = 'https://g20.bimmerpost.com/forums/showthread/1789488/bimmercode-expert-mode-cheat-sheet';
const g21HeadUnit = 'https://minkara.carview.co.jp/userid/458038/car/3130194/6473733/note.aspx';
const otherCatalog = 'https://bimmercode.app/vehicles/g20/';
const codingList = 'https://bimerpro.de/blogs/bmw-diagnose-software-blog-ista-inpa-esys/e-sys-codierliste-f-g-modelle';
const fdl = 'https://github.com/packetpilot/bmw-f/blob/7db51ef8d1fe982a6b911da9f97ed555dd299056/cheats/jokinawa.xml';
const curb = faq + 'Driver-assistance-systems-Intelligent-parking-Automatic-Curb-Monitor-Benefits-82HMM?language=en_US';
const key = faq + 'FAQ-OpeningClosing-Windows-with-vehicle-key-BMW-USA-cUtBW?language=en_US';
const brakeLights = 'https://betriebsanleitung365.de/marke/bmw/8er/2023/betriebsanleitung/seite-235';
const media = 'https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2171278#page=54';
const tires = faq + 'Vehicle-Wheels-and-tires-Tire-Pressure-Monitor-BMW-explanation-zBehB?language=en_US';
const sound = faq + 'BMW-ConnectedDrive-Upgrades-BMW-IconicSounds-Sport-Availability-UzXZE';
const clusterForum = 'https://g05.bimmerpost.com/forums/showthread/1800042/coding-m-logo-m-font-and-car-color-trim-line/page/3';
const seatRule = 'https://www.youtube.com/watch?v=0W_afjWGRPU';
const battery = coupeForum + '2220244/39-battery-health';
const g05Forum = 'https://g05.bimmerpost.com/forums/showthread/2084983/what-do-you-code-in-out-of-your-bmw';
const rocker = 'https://x3.xbimmers.com/forums/showthread/1477248/bimmercode-coding-on-g01-share-you-coding-changes/page/127';
const roofEquipment = 'https://www.press.bmwgroup.com/united-kingdom/article/detail/T0297274EN_GB/the-all-new-bmw-8-series-gran-coup%C3%A9';
const fogLights = 'https://minkara.carview.co.jp/userid/266865/car/2956794/6206041/note.aspx';
// Cross-version labels in these community tables (CC0) are search hints only.
const headNames = 'https://github.com/shamair28/OpenCAFDMap/blob/76550928254328f60bf3a98bf2a80eb68fe26751/' +
    'definitions/untrimmed/transferred/00003E52.tsv.gz';

const doors = [
    feature('doors', part('ASP_BEIKLAPPEN_BEI_KOMFORTSCHLIESSEN', body, 'mirrors'),
        'Fold mirrors when locking', 'Hold Lock on the key to fold the mirrors with the windows.',
        { condition: 'Hold Lock to fold with convenience closing. Requires power-folding mirrors. Excludes convertibles.',
            excludedVariants: ['G14', 'F91'], references: [key, carly] }),
    feature('doors', part('ASP_AUSKLAPPEN_NACH_KOMFORTSCHLIESSEN', body, 'mirrors'),
        'Unfold mirrors when unlocking', 'Opens the mirrors again after you folded them with convenience closing.',
        { condition: 'Applies to power-folding mirrors folded with the key.', references: [guide, carly] }),
    feature('doors', part('ASP_BORDSTEINAUTOMATIK', body, 'mirrors'),
        'Tilt passenger mirror in reverse', 'The passenger mirror dips toward the curb when you shift into reverse.',
        { condition: "Requires power-folding mirrors with memory. Select the driver's side. Towing can prevent tilt.",
            references: [curb, carly] }),
    feature('doors', part('ASP_BORDSTEINAUTOMATIK_DELTA', body, 'mirrors',
        ['10%', '20%', '30%', '40%', '50%', '59%', '60%', '63%', '70%', '71%', '72%', '80%', '90%', '91%', '93%', '100%']),
        'Reverse mirror tilt amount', 'A smaller percentage leaves more of the view behind you in the mirror.',
        { requires: 'ASP_BORDSTEINAUTOMATIK', condition: "Set the mirror selector to the driver's side.",
            references: [curb, g05, fdl + '#L67-L86'] }),
    feature('doors', part('DOOR_LOCK_AFTER_DRIVING_AWAY', head, 'doors-windows'),
        'Show drive-away locking in iDrive', 'Adds a switch to lock the doors automatically as you drive off.',
        { condition: 'Choose the behavior in Doors and vehicle access.', references: [guide] }),
    feature('doors', part('CLM_TIME_PIA_LOCK_AT_TIMEOUT', body, 'doors-windows',
        ['10 seconds', '30 seconds', '1 minute', '2 minutes', '5 minutes', '10 minutes']),
        'Relock after unlocking by mistake', 'Sets how long the car waits to relock if no one opens a door.',
        { condition: 'Automatic locking must be on in iDrive.', references: [guide] }),
    feature('doors', part('CLM_HORN_AT_SECURE', body, 'doors-windows'),
        'Honk if locked with the engine running', 'The horn warns you if you lock the car while it is still ready to drive.',
        { condition: 'This warning is separate from the normal lock chirp.', references: [guide] }),
    feature('doors', part('FH_TUERAUF_STOP_MAUT', body, 'doors-windows'),
        'Stop a closing window when a door opens', 'Interrupts one-touch closing when you open the door.',
        { requires: 'FH_MAUT_ZU_VORNE', condition: 'Requires one-touch front window closing. Keep the opening clear as you exit.',
            references: [guide, carly, g05] }),
    feature('doors', [
        part('SUNROOF_RAIN_CLOSING_1_OF_2', roof, 'doors-windows', ['Closed', 'Tilted'], 'Sets the position of the glass roof.'),
        part('SUNROOF_RAIN_CLOSING_2_OF_2', head, 'doors-windows', ['On'], 'Adds automatic roof closing to iDrive.')
    ], 'Sunroof position after rain or 6 hours', 'Moves an open glass roof to this position if it rains or six hours pass after locking.',
    { condition: 'Requires a Gran Coupé with a power glass roof. Enable automatic roof closing in iDrive.',
        aliases: ['Regenposition', 'REGEN_SCHLIESSEN'],
        excludedVariants: ['G14', 'G15', 'F91', 'F92'],
        choiceConditions: { Closed: 'Closes the glass completely.', Tilted: 'Leaves the rear edge raised for ventilation.' },
        references: [roofEquipment, 'https://www.youtube.com/watch?v=n1TxWx9lfcs',
            'https://g30.bimmerpost.com/forums/showthread/2085488/info-coding-sunroof-to-auto-close-when-it-rains'] })
];

const exterior = [
    feature('exterior', part('WL_ABHAENGIG_VON_DUNKELHEIT', body, 'welcome-light'),
        'Welcome lights only after dark', 'Limits the unlock lighting to times when the light sensor detects darkness.',
        { condition: 'Welcome lights must already be on in iDrive.', references: [guide, carly] }),
    feature('exterior', part('5_FACH_TIPPBLINKEN', head, 'tippblinken'),
        'Show five-flash turn signal option', 'Adds a choice for five flashes when you tap the turn signal stalk.',
        { condition: 'Select five flashes under Exterior lighting in iDrive.',
            references: [guide, g05, coupeForum + '2193716/lci-kidney-grille-conversion'] }),
    feature('exterior', part('DAYDRIVING_LIGHT_CHECKBOX', head, 'daytime-running-lights'),
        'Show daytime running lights in iDrive', 'Adds a switch for daytime running lights to Exterior lighting.',
        { condition: 'The switch may be unavailable in markets that require daytime lights.',
            aliases: ['DAYDRIVING_LIGHT'], references: [guide, g21HeadUnit, g20Thread + '/page/33'] }),
    feature('exterior', part('FLC_AKTIV', body, 'lighting', ['A only', 'A and 0']),
        'Automatic headlight switch positions', 'Choose whether the low beams also respond to darkness in position 0.',
        { condition: 'Applies to light controls with A and 0 positions.', references: [guide, otherCatalog] }),
    feature('exterior', part('RAIN_LIGHT_SENSOR_SENSITIVITY', body, 'lighting',
        ['Insensitive', 'Normal', 'Sensitive', 'Very sensitive']),
        'Rain and light sensor sensitivity', 'Changes how readily the automatic headlights respond to fading light.',
        { condition: 'Requires the rain and light sensor. An effect on wiper timing is unconfirmed.',
            aliases: ['RLS_DEF_FLC_SCHWELLWERT_SATZ'], references: [guide, carly, g05] }),
    feature('exterior', part('OFF_IN_PWF_FAHREN_ERLAUBT', body, 'lighting'),
        'Allow lights off with engine running', 'Lets the light switch turn off exterior lighting while the engine runs.',
        { condition: 'Switch behavior depends on local lighting rules and vehicle software.', references: [guide, otherCatalog] }),
    feature('exterior', part('NSW_AUS_BEI_FL', body, 'lighting'),
        'Turn off fog lights with high beams', 'Switches off the front fog lights when the high beams come on.',
        { condition: 'Requires front fog lights. Check local lighting rules.', references: [g05, fogLights] }),
    feature('exterior', part('NSW_EIN_AUF_LDS_STL', body, 'lighting'),
        'Allow fog lights with parking lights', 'Lets you select the front fog lights with just the parking lights on.',
        { condition: 'Requires front fog lights. Check local lighting rules.', references: [g05, fogLights, carly] }),
    feature('exterior', part('ESS_ON_VERZ', body, 'brake-force-display', ['5 m/s²', '7 m/s²', '8 m/s²']),
        'Brake light alert threshold', 'Sets how sharply the car must slow before the brake lights warn following drivers.',
        { requires: 'GEFAHRENBREMSLICHT_TYP', condition: 'Higher values require harder braking. The lamps used vary by market.',
            references: [brakeLights, carly] }),
    feature('exterior', part('EMERGENCY_STOP_SIGNAL_SPEED', body, 'brake-force-display',
        ['5 km/h', '10 km/h', '20 km/h', '30 km/h', '40 km/h', '50 km/h']),
        'Minimum speed for brake light alert', 'Sets the lowest speed at which hard braking can trigger the extra light signal.',
        { requires: 'GEFAHRENBREMSLICHT_TYP', condition: 'Requires Brake Force Display. Lighting rules vary by market.',
            references: [brakeLights, carly] }),
    feature('exterior', part('WB_GB_ENABLE', body, 'lighting'),
        'Flash hazards during an emergency stop', 'Turns on the hazard lights as the car comes to a stop after hard braking.',
        { condition: 'Emergency stop signaling varies by market.', references: [brakeLights] })
];

const infotainment = [
    feature('idrive', part('STARTUP_EMBLEM', head, 'display',
        ['Default', 'BMW', 'M variant 1', 'ALPINA', 'BMW i', 'Rolls-Royce']),
        'iDrive startup animation', 'Choose the logo for the animation on the center display.',
        { condition: 'Select Animation as the startup screen. Waking from sleep can skip playback.', references: [g20, g05] }),
    feature('idrive', part('VOLUME_POPUP_DISPLAY', head, 'display'),
        'Show volume pop-up', 'Shows a level bar on the center display as you adjust the volume.',
        { references: [g20, fdl + '#L306-L310'] }),
    // COVER_SUPPORT has a title and choices but no explanatory text in
    // either source. Distinguish native USB playback from phone projection.
    feature('idrive', part('COVER_SUPPORT', head, 'display'),
        'Show album artwork', 'Shows the album cover alongside the track information in iDrive.',
        { condition: 'The media source must supply artwork. CarPlay can handle covers separately.', aliases: ['ENT_COVER_SUPPORT'],
            references: [headNames, 'https://www.press.bmwgroup.com/middle-east/article/attachment/T0096380EN/143467#page=45',
                'https://g05.bimmerpost.com/forums/showthread/1920618/2022-x5-media-center?p=28873588',
                'https://g20.bimmerpost.com/forums/showthread/2142335/idrive-7-carplay-song-information-not-displaying-properly-sometimes?p=31574614'] }),
    feature('idrive', part('RDC_DRUCK_TEMP', head, 'display', ['Off', 'Pressure only', 'Pressure and temperature']),
        'Tire readings in iDrive', 'Choose which readings appear for each tire in Vehicle status.',
        { condition: 'Requires sensors in the wheels. Readings can take a short drive to appear.',
            references: [tires, guide, g20] }),
    feature('idrive', part('XVIEW', head, 'display'),
        'Show xDrive information', 'Adds xView with vehicle roll, incline and drive power distribution.',
        { condition: 'Available readings depend on xDrive hardware and software.', aliases: ['X_VIEW'],
            references: [g21HeadUnit, otherCatalog, headNames] }),
    feature('idrive', part('SPORT_DISPLAYS_LAYOUT', head, 'sport-display', ['Off', 'Power and torque', 'All five gauges']),
        'Sport display gauges', 'The full layout adds a G-meter, oil temperature and boost pressure to power and torque.',
        { condition: 'A gauge needs a matching signal from the car to show a reading.',
            choiceConditions: { 'All five gauges': 'G-meter, power, torque, oil temperature and boost pressure.' },
            aliases: ['SPORT_DISPLAYS'], references: [guide, headNames] }),
    feature('idrive', part('G_METER_MAX_VALUE', head, 'sport-display',
        ['0.8 g', '0.9 g', '1.0 g', '1.2 g', '1.5 g', '1.8 g', '2.0 g']),
        'G-meter scale', 'A higher maximum fits stronger acceleration on the same dial.',
        { condition: 'Choose the sport display layout that includes the G-meter.',
            aliases: ['G_METER_MAX_VAL'], references: [guide, headNames] }),
    feature('idrive', part('API_USB_VIDEO', head, 'video'),
        'Play videos from USB', 'Adds compatible video files from a USB drive to the media browser.',
        { condition: 'Use a data-capable USB port. Watch video only while parked.',
            aliases: ['ENT_USB_VIDEO_SUPPORT'], references: [media, headNames] }),
    feature('idrive', part('SPEEDLOCK_FREISCHALTMENU', head, 'video'),
        'Video playback restriction menu', 'Controls a menu for the speed restriction on the center display. The menu alone does not enable playback.',
        { condition: 'Menu availability varies by software. Watch video only while parked.',
            references: [media, g20, g05 + '#page=2'] }),
    feature('idrive', part('LEGAL_DISCLAIMER', head, 'legal-disclaimers', ['Off']),
        'iDrive startup notice', 'Off hides the introductory safety notice when iDrive starts.',
        { condition: 'Only the hide option is listed. Keep the original setting to restore it.',
            aliases: ['LEGAL_DISCLAIMER_TIME'], references: [g05, g05Forum] }),
    feature('idrive', part('LEGAL_DISCLAIMER_CAM', head, 'legal-disclaimers', ['Off']),
        'Camera notice', 'Off hides the on-screen reminder to check the area around the car when opening a camera view.',
        { condition: 'Always check the surroundings directly. A camera can miss obstacles.',
            aliases: ['MACRO_CAM_LEGALDISCLAIMER'], references: [guide, g05] }),
    feature('idrive', part('LEGAL_DISCLAIMER_NIGHTVISION', head, 'legal-disclaimers', ['Off']),
        'Night Vision notice', 'Off hides the introductory notice for the Night Vision camera.',
        { condition: 'Requires Night Vision. This setting concerns the opening message only.',
            aliases: ['MACRO_NIVICAM_LDISCLAIMER'], references: [guide, g05] })
];

const sounds = [
    feature('audio', part('ASD_INSIDE', audio, 'active-sound-design'),
        'Active Sound Design', 'Adds engine sound through the cabin speakers as you drive.',
        { condition: 'Requires factory Active Sound Design. A separate activation code can affect the result.',
            references: [sound, 'https://g80.bimmerpost.com/forums/showthread.php?t=2057052'] }),
    feature('audio', part('ENGINE_SOUND', head, 'display'),
        'Show engine sound menu', 'Adds an iDrive menu for adjusting how the engine sounds inside the car.',
        { condition: 'The menu needs a compatible sound system to change what you hear.',
            aliases: ['DISPLAY_MENU_CONFIGURATION_ENGINE_SOUND', 'DISPLAY_CONFIGURABILITY_ENGINE_SOUND'],
            references: [sound, headNames, 'https://minkara.carview.co.jp/userid/2799618/car/2906275/5985945/note.aspx'] }),
    feature('audio', part('B_AND_W_MENU', head, 'audio', ['On']),
        'Show Bowers & Wilkins sound presets', 'Adds listening profiles to the Sound menu for a Harman Kardon system.',
        { condition: 'Requires Harman Kardon. You may need to select the preset again after parking.',
            aliases: ['AUDIO_SYSTEM'], references: [m850, m850Sheet, equipment.replace('#page=13', '#page=14'),
                'https://cartechnology.co.uk/archive/index.php/thread-101210.html',
                'https://www.bimmerguide.de/dsp-fxx-und-gxx-codieren-auf-bangolufsen-bowerswilkins/'] }),
    feature('audio', part('VOL_MAX_ON', head, 'audio', ['10%', '20%', '25%', '30%', '40%', '50%']),
        'Maximum volume at startup', 'Caps the volume restored on the next start. Quieter settings stay quiet.',
        { condition: 'You can still turn the volume up after startup.', references: [headNames, fdl + '#L311-L315'] }),
    feature('audio', part('SOUND_SET', audio, 'audio', ['BMW', 'BMW 2021', 'MINI', 'Rolls-Royce']),
        'Chime and indicator sounds', 'Changes a group of sounds including turn signals, parking tones, alerts and the ringtone.',
        { condition: 'Software determines which sounds play. Older versions can go silent with an unsupported preset.',
            choiceConditions: { 'BMW 2021': 'Two G-series reports identify this sound set. Earlier software may play a different sound.' },
            references: [m850 + '/page/3', 'https://g20.bimmerpost.com/forums/showthread.php?p=32716520',
                'https://minkara.carview.co.jp/userid/266865/blog/46053514/?cm=true'] }),
    feature('audio', part('FBS_ENABLE', body, 'audio'),
        'Play a drive-ready sound', 'Plays a short tone when the car is ready to drive.',
        { condition: 'Requires a compatible sound set. Some versions also play a shutdown sound.',
            aliases: ['TCM_FBS_VFS_ENABLE'], references: [otherCatalog,
                'https://minkara.carview.co.jp/userid/3736018/car/3754665/8496661/note.aspx'] }),
    feature('audio', part('FBS_TYPE', audio, 'audio', ['Default', 'Alternative']),
        'Drive-ready sound style', 'Selects which tone plays when the car becomes ready to drive.',
        { condition: 'Turn on the drive-ready sound to hear it. Support can change with software updates.',
            aliases: ['FBS_VFS_TYPE'], references: [otherCatalog,
                'https://www.g20-forum.de/forum/thread/393-codierungen-was-ist-im-g2x-einstellbar-mit-den-richtigen-f%C3%A4higkeiten-codierern/?pageNo=398',
                'https://www.g20-forum.de/forum/thread/393-codierungen-was-ist-im-g2x-einstellbar-mit-den-richtigen-f%C3%A4higkeiten-codierern/?pageNo=385'] }),
    feature('audio', part('VSG_DEACTIVATION_P', audio, 'vehicle-sound-generator'),
        'Pedestrian warning sound in Park', 'Controls the exterior pedestrian sound while the selector is in Park.',
        { condition: 'Requires an external sound generator. Keep required pedestrian alerts active.',
            references: ['https://g60.bimmerpost.com/forums/showthread/2181564/ram-fdl-coding?p=32155291',
                'https://www.bmw3g20.com/vehicle_sound_generator_vsg_-3347.html'] })
];

const logos = [
    'No logo', 'ALPINA', 'eDrive', 'i', 'M', 'M Sport', 'M2', 'M2 Competition', 'M3', 'M3 Competition', 'M3 CS',
    'M4', 'M4 Competition', 'M4 CS', 'M4 CSL', 'M5', 'M5 Competition', 'M5 CS', 'M8', 'M8 Competition', 'M35i',
    'M40d', 'M40i', 'M50d', 'M50i', 'M135i', 'M140i', 'M235i', 'M240i', 'M340d', 'M340i', 'M440d', 'M440i',
    'M550d', 'M550i', 'M650d', 'M650i', 'M760i', 'M760Li', 'M850d', 'M850i', 'M860i', 'V12', 'X1 M35i', 'X1 M40i',
    'X2 M35i', 'X2 M40i', 'X3 M', 'X3 M Competition', 'X3 M40d', 'X3 M40i', 'X4 M', 'X4 M Competition', 'X4 M40d',
    'X4 M40i', 'X5 M', 'X5 M Competition', 'X5 M50d', 'X5 M50i', 'X6 M', 'X6 M Competition', 'X6 M50d', 'X6 M50i',
    'X7 M50d', 'X7 M50i', 'X7 M60i', 'Z4 M40i'
];
const normalDial = 'Standard, M Sport or M Performance layout only.';
const mDial = 'M layout only.';
const instruments = [
    feature('cluster', part('LAYOUT', cluster, 'board-computer',
        ['Standard', 'M Sport', 'M Performance up to 160 mph', 'M Performance up to 200 mph', 'M', 'M with shift lights', 'ALPINA']),
        'Instrument cluster layout', 'Changes the dial design, markings and speedometer scale behind the steering wheel.',
        { condition: 'Check the redline and scale. Some layouts omit hybrid information.',
            aliases: ['GLOBAL_LAYOUT_VARIANTE'], references: [clusterForum, g05, g20Thread + '/page/34'] }),
    feature('cluster', part('DZM_VARIANTE', cluster, 'board-computer',
        ['5,000 RPM', '6,000 RPM', '6,500 RPM', '7,200 RPM', '7,500 RPM']),
        'Tachometer redline preset', 'Chooses engine-specific dial graphics. The actual rev limit stays the same.',
        { condition: 'Match the preset to your engine and layout. The visible band also depends on the warning threshold.',
            choiceConditions: { '5,000 RPM': 'Diesel. ' + normalDial, '6,000 RPM': 'Gasoline, excluding B58. ' + normalDial,
                '6,500 RPM': 'B58. ' + normalDial, '7,200 RPM': 'S63T4. ' + mDial,
                '7,500 RPM': 'S58 graphics. ' + mDial + ' The displayed band can differ from the preset name.' },
            references: [guide, g20Thread + '/page/34', 'https://minkara.carview.co.jp/userid/266865/car/2956794/6191220/note.aspx',
                'https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2360500&d=1594433704#page=10'] }),
    feature('cluster', part('LOGO_SCHRIFTZUG', cluster, 'board-computer', logos),
        'Badge above the gauges', 'Choose the badge in the middle of the instrument cluster or leave that space blank.',
        { condition: 'Some layouts show only a subset of the badges.', references: [clusterForum, g05] }),
    feature('cluster', part('DIESEL_SCHRIFTZUG_ENABLE', cluster, 'board-computer'),
        'Show Diesel label', 'Displays a Diesel label in the instrument cluster.',
        { condition: 'Use only on a diesel model with a matching cluster layout.', references: [otherCatalog] }),
    feature('cluster', part('DIGITAL_SPEED_REFRESH_RATE', cluster, 'board-computer', ['2 Hz', '5 Hz', '10 Hz']),
        'Digital speed update rate', 'Choose how many times per second the speed number refreshes.',
        { condition: 'A higher rate follows acceleration more closely.', references: [otherCatalog] }),
    feature('cluster', part('DIG_KVA_BEREICH', cluster, 'board-computer', ['15 L/100 km', '20 L/100 km', '30 L/100 km']),
        'Fuel consumption gauge scale', 'Sets the upper end of the current fuel consumption gauge.',
        { condition: 'Applies to the liters per 100 km scale.', references: [guide, otherCatalog] }),
    feature('cluster', part('TIRE_WIDGET', head, 'board-computer'),
        'Show tire readings in the cluster', 'Shows tire pressures and, where available, temperatures behind the steering wheel.',
        { condition: 'Requires wheel sensors. Tachometer and head-up display choices may change.',
            aliases: ['M_VEHICLE_SP2018_RUEKO'], references: [tires, g05Forum + '?p=30932363',
                'https://www.g20-forum.de/forum/thread/393-codierungen-was-ist-im-g2x-einstellbar-mit-den-richtigen-f%C3%A4higkeiten-codierern/?postID=245650'] }),
    feature('cluster', part('CC_RW_WARNUNG_2', cluster, 'fuel',
        ['Off', '50 km', '60 km', '70 km', '80 km', '90 km', '40 miles', '50 miles']),
        'Brief low-fuel alert', 'Sets the estimated range at which a temporary fuel reminder appears.',
        { condition: 'Choose a range above the persistent alert. The 50-mile preset stores 80 km.',
            choiceAliases: { '80 km': '50 miles' },
            choiceConditions: { '50 km': 'Custom distance based on an earlier BMW cluster.',
                '70 km': 'Custom distance based on an earlier BMW cluster.',
                '40 miles': 'Custom distance estimated at 64 km.', '50 miles': 'Stored as 80 km.' },
            references: [guide, carly] }),
    feature('cluster', part('CC_RW_WARNUNG', cluster, 'fuel',
        ['Off', '10 km', '20 km', '30 km', '40 km', '50 km', '10 miles', '20 miles', '30 miles']),
        'Persistent low-fuel alert', 'Sets the remaining range at which the low-fuel message stays visible.',
        { condition: 'Choose a range that leaves time to refuel. Keep it below the brief alert when enabled.',
            choiceConditions: { '10 km': 'Custom distance based on the cluster scale.',
                '20 km': 'Custom distance based on the cluster scale.', '30 km': 'Custom distance from an earlier BMW cluster.',
                '10 miles': 'Custom distance estimated at 16 km.', '20 miles': 'Custom distance estimated at 32 km.',
                '30 miles': 'Stored as 48 km.' }, references: [guide, carly] })
];

const memory = ['Do not save', '15 minutes', '24 hours', 'Unlimited'];

// Each heating stage has its own published presets. In particular the front
// and rear cushions have different endpoints even at the same level.
function heater(id, row, area, level, degrees) {
    const title = row + ' ' + area + ' heat · level ' + level;
    const effect = 'Sets the heat target for the ' + row.toLowerCase() + ' ' + area + 's at level ' + level + '.';
    return feature('seats', part(id, body, 'seat-heating', degrees.map(n => n + ' °C')), title, effect,
        { condition: 'Requires heated ' + row.toLowerCase() + ' seats managed by the body controller. Surface temperature can differ.',
            references: [guide, equipment, codingList, carly] });
}

const seating = [
    feature('seats', part('SA_MEMORY_ZEIT', 'CFAS_S15', 'seat-heating', memory,
        'The driver and passenger seat modules can be present independently.'),
    'Seat heating and ventilation memory', 'Choose how long the seat remembers its last heating or ventilation level after a stop.',
    { instances: [
        { id: 'driver', module: 'CFAS_S15', title: 'Driver seat heating and ventilation memory' },
        { id: 'passenger', module: 'CBFS_S15', title: 'Passenger seat heating and ventilation memory' }
    ], condition: 'Applies to the climate functions fitted to this seat.', references: [guide, carly,
        'https://minkara.carview.co.jp/userid/403534/car/3607213/8098269/note.aspx',
        'https://www.motor-talk.de/forum/aktion/Attachment.html?attachmentId=723524#page=3'] }),
    feature('seats', [
        part('AUTO_SEAT_HEATING_2_2', body, 'seat-heating', ['Off', 'Driver only', 'Front seats', 'All seats'],
            'Selects which seats can follow automatic heating rules.'),
        part('AUTO_SEAT_HEATING_FRONT_1_2', head, 'seat-heating', toggle,
            'Adds front-seat rules to iDrive. Requires BDC_BODY2 or BDC_BODY3.'),
        part('AUTO_SEAT_HEATING_REAR_1_2', head, 'seat-heating', toggle,
            'Adds rear-seat rules to iDrive if rear seat heaters are fitted.')
    ], 'Automatic seat heating', 'Choose which seats can warm up automatically below an outside temperature you set in iDrive.',
    { condition: 'Set a climate rule in iDrive for each heated seat you want to use.',
        choiceConditions: { 'Driver only': 'Requires a heated driver seat and front climate rules.',
            'Front seats': 'Requires front seat heaters and front climate rules.',
            'All seats': 'Requires heated front and rear seats and both sets of climate rules.' },
        aliases: ['IKF_ENABLE', 'AKT_AUTO_SITZE_FRONT', 'AKT_AUTO_SITZE_FOND'], references: [seatRule, equipment, g05] }),
    heater('TEMP_SITZ_STUFE_1_FRONT', 'Front', 'seat cushion', 1, [30, 31, 32, 33, 34, 35]),
    heater('TEMP_SITZ_STUFE_2_FRONT', 'Front', 'seat cushion', 2, [35, 36, 37, 38, 39, 40]),
    heater('TEMP_SITZ_STUFE_3_FRONT', 'Front', 'seat cushion', 3, [41, 42, 43, 44, 45, 46, 47, 48, 49, 50]),
    heater('TEMP_LEHNE_STUFE_1_FRONT', 'Front', 'backrest', 1, [30, 31, 32, 33, 34, 35]),
    heater('TEMP_LEHNE_STUFE_2_FRONT', 'Front', 'backrest', 2, [36, 37, 38, 39, 40, 41]),
    heater('TEMP_LEHNE_STUFE_3_FRONT', 'Front', 'backrest', 3, [42, 43, 44, 45, 46, 47]),
    heater('TEMP_SITZ_STUFE_1_FOND', 'Rear', 'seat cushion', 1, [30, 31, 32, 33, 34, 35, 36]),
    heater('TEMP_SITZ_STUFE_2_FOND', 'Rear', 'seat cushion', 2, [35, 36, 37, 38, 39, 40]),
    heater('TEMP_SITZ_STUFE_3_FOND', 'Rear', 'seat cushion', 3, [40, 41, 42, 43, 44, 45, 46, 47, 48, 49]),
    heater('TEMP_LEHNE_STUFE_1_FOND', 'Rear', 'backrest', 1, [30, 31, 32, 33, 34, 35]),
    heater('TEMP_LEHNE_STUFE_2_FOND', 'Rear', 'backrest', 2, [36, 37, 38, 39, 40, 41]),
    heater('TEMP_LEHNE_STUFE_3_FOND', 'Rear', 'backrest', 3, [42, 43, 44, 45, 46, 47])
];

const climate = [
    feature('climate', [
        part('AUTO_HEATED_STEERING_WHEEL_1_2', head, 'seat-heating', toggle, 'Adds the steering wheel rule in iDrive.'),
        // The published page places the second part under Mirrors.
        part('AUTO_HEATED_STEERING_WHEEL_2_2', body, 'mirrors', toggle, 'Shows a cluster message when a climate rule heats the wheel.')
    ], 'Automatic steering-wheel heating', 'Heats the steering wheel below an outside temperature you choose in iDrive.',
    { condition: 'Requires a heated wheel and climate rules. Set the temperature in iDrive.',
        aliases: ['AKT_AUTO_LENKRADHEIZUNG', 'LHZ_CCM_IKF'], references: [seatRule, g20Thread + '/page/33', g20] }),
    feature('climate', part('NACHLAUFZEIT_LENKRADHEIZUNG', body, 'steering-wheel-heating', memory),
        'Steering-wheel heating memory', 'Restores the heat on restart if it was on when you stopped and the time has not expired.',
        { condition: 'This timer works separately from the outside temperature rule.',
            references: [guide, faq + 'Steering-wheel-heating-auto-activate-based-on-outside-temperature-BMW-USA-wkQQE'] })
];

const alarm = [
    feature('alarm', part('ACOUSTICAL_LOCK_CONFIRMATION', roof, 'acoustical-confirmation'),
        'Chirp on lock and unlock', 'The alarm chirps once on locking and twice on unlocking. The pattern can vary by market.',
        { condition: 'Enable sound in Doors and vehicle access. Locking only triggers a chirp if all lids are closed.',
            combined: ['FZD_LOCK_CHIRP', 'FZD_UNLOCK_CHIRP'],
            choiceConditions: { On: 'Chirp only when fully closed on locking, and on every unlock.',
                Off: 'Silence both confirmations. The alarm and confirmation flashes stay unchanged.' },
            aliases: ['Akkustische Quittierung Schaerfen', 'Akkustische Quittierung Entschaerfen'], references: [guide, carly,
                'https://cartechnology.co.uk/printthread.php?tid=91774',
                'https://www.g30-forum.de/forum/thread/1208-kurze-frage-kurze-antwort/?postID=47466',
                'https://www.motor-talk.de/forum/aktion/Attachment.html?attachmentId=796859#page=9',
                'https://github.com/packetpilot/bmw-f/blob/7db51ef8d1fe982a6b911da9f97ed555dd299056/cheats/Bundang_Thunder.xml#L86-L92'] }),
    feature('alarm', part('ACOUSTICAL_LOCK_CONFIRM_CHECKBOX', head, 'acoustical-confirmation'),
        'Show lock sound setting in iDrive', 'Adds a switch for lock and unlock sounds to Doors and vehicle access.',
        { condition: 'The switch can be grayed out if the alarm or lock sound is unavailable.',
            aliases: ['ACOUSTICAL_LOCK_CONFIRM'], references: [guide, headNames] }),
    feature('alarm', part('BUZZER_DURATION', roof, 'acoustical-confirmation', ['Short', 'Normal', 'Long', 'Very long']),
        'Confirmation sound duration', 'Choose how long each lock and unlock chirp lasts.',
        { condition: 'Requires lock sounds. Only Normal is listed for this siren. Other lengths come from related BMWs.',
            references: [guide, otherCatalog, carly, fdl.replace('jokinawa.xml', 'Botho.xml#L599-L618')] }),
    feature('alarm', part('BUZZER_FREQUENCY', roof, 'acoustical-confirmation', ['Low', 'Normal', 'High']),
        'Confirmation sound pitch', 'Choose a lower or higher note for the lock and unlock chirp.',
        { condition: 'Requires lock sounds. Low and High are custom limits from related sirens. G15 response is untested.',
            references: [guide, otherCatalog, carly, 'https://www.qhyxc.com/archives/512'] }),
    feature('alarm', part('BUZZER_LEVEL_LOW', roof, 'acoustical-confirmation', ['Low', 'Normal', 'High', 'Very high']),
        'Confirmation sound volume', 'Sets the loudness of the lock and unlock chirp independently of the music volume.',
        { condition: 'Requires an alarm with lock sounds enabled.', references: [guide, otherCatalog, carly] }),
    feature('alarm', part('ALARM_TYPE', roof, 'alarm-system', ['Europe', 'Great Britain', 'USA']),
        'Alarm siren pattern', 'Choose the sound pattern the siren uses when the alarm goes off.',
        { condition: 'Requires an alarm. Available siren patterns depend on market and hardware.', references: [guide, otherCatalog, carly] }),
    feature('alarm', part('INTERIOR_MOTION_DETECTION', roof, 'alarm-system'),
        'Monitor movement inside the car', 'The alarm responds to movement in the cabin after you lock the car.',
        { condition: 'Requires the interior motion sensor. Close the windows for reliable detection.', references: [guide] }),
    feature('alarm', part('OBD_ALARM', roof, 'alarm-system'),
        'Alarm for diagnostic port activity', 'The alarm responds to communication through the diagnostic socket while the car is locked.',
        { condition: 'Requires the alarm system. A connected adapter can trigger this alert.', references: [guide, g20] })
];

const tailgate = [
    feature('trunk', part('HKL_REMOTECONTROLLIFTGATEBUTTON_BUTTON_TYPE', trunk, 'tailgate', ['Open', 'Open and close']),
        'Trunk button on the key', 'Choose whether the key can also close an open trunk.',
        { condition: 'Requires a power lid. Keep the lid in sight and its path clear.', references: [guide, g20, g05] }),
    feature('trunk', part('RC_TIME_DELAY_BOOTLID', body, 'tailgate',
        ['No delay', '0.5 seconds', '0.7 seconds', '1 second', '2 seconds', '3 seconds', '4 seconds', '5 seconds', '10 seconds']),
        'Extra hold time for the trunk key', 'Adds a delay to the normal press time for opening the trunk with the key.',
        { condition: 'A longer hold helps prevent accidental opening. No delay keeps the normal press time.', references: [guide, otherCatalog] }),
    feature('trunk', part('DISABLE_OPEN_LID_AT_NOT_UNLOCKED', body, 'tailgate'),
        'Require unlocking before opening trunk', 'Prevents the key from opening the trunk until you unlock the car first.',
        { condition: 'Select Tailgate for the trunk button in iDrive key settings.', references: [guide] }),
    feature('trunk', part('HKL_REMOTECONTROLLIFTGATEBUTTON_LONGPRESS_CLOSE', trunk, 'tailgate'),
        'Close with a short key press', 'Starts closing the power lid without holding the trunk button down.',
        { requires: 'HKL_REMOTECONTROLLIFTGATEBUTTON_BUTTON_TYPE', requiresChoice: 'Open and close',
            condition: 'The key must support closing. Keep the lid in sight and its path clear.',
            references: [guide, g05Forum, 'https://g05.bimmerpost.com/forums/showthread/2221367/g05-x5-my-experience-enabling-hidden-features/page/1'] }),
    feature('trunk', part('HKL_REMOTECONTROLLIFTGATEBUTTON_BEEPER_ACTIVE', trunk, 'tailgate'),
        'Warn when closing with the key', 'Sounds a warning when the key starts closing the power lid.',
        { requires: 'HKL_REMOTECONTROLLIFTGATEBUTTON_BUTTON_TYPE', requiresChoice: 'Open and close',
            condition: 'Requires remote closing. Keep people clear of the lid.', references: [guide, g05, g05Forum] }),
    feature('trunk', part('HKL_ROCKERSWITCHPOS1_BUTTON_TYPE', trunk, 'tailgate', ['Off', 'Open', 'Open and close']),
        'Push the door switch down', 'Choose what happens when you press down on the trunk switch in the driver’s door.',
        { condition: 'Closing requires a power lid. The pull action is separate.', references: [guide, g05, rocker] }),
    feature('trunk', part('HKL_ROCKERSWITCHPOS1_LONGPRESS_CLOSE', trunk, 'tailgate'),
        'Close with a short push down', 'Starts closing the power lid when you briefly push down on the driver’s door switch.',
        { requires: 'HKL_ROCKERSWITCHPOS1_BUTTON_TYPE', requiresChoice: 'Open and close',
            condition: 'Requires closing on the down stroke. Keep the path of the lid clear.', references: [guide, g05Forum, rocker] }),
    feature('trunk', part('HKL_ROCKERSWITCHPOS1_BEEPER_ACTIVE', trunk, 'tailgate'),
        'Warn when pushing the switch down', 'Sounds a warning when pushing down on the door switch starts closing the power lid.',
        { requires: 'HKL_ROCKERSWITCHPOS1_BUTTON_TYPE', requiresChoice: 'Open and close',
            condition: 'The warning for pulling the switch up is separate.', references: [guide, g05, rocker] }),
    feature('trunk', part('HKL_ROCKERSWITCHPOS2_BUTTON_TYPE', trunk, 'tailgate', ['Off', 'Close']),
        'Pull the door switch up', 'Choose whether pulling the trunk switch up closes the lid.',
        { condition: 'Requires a power lid. Keep the key inside the car.', references: [guide, otherCatalog, rocker] })
];

const startStop = faq + 'FAQ-Driving-experience-Auto-StartStop-function-Deactivation-OS7-Jv9NB';
const electric = 'Requires the corresponding electric drive mode.';
const hybrid = 'Requires a compatible hybrid drivetrain.';
const powertrain = [
    feature('engine', part('FES_DEFAULT_MODE', body, 'fes', [
        'ADAPTIVE', 'COMFORT', 'COMFORT INDIVIDUAL', 'COMFORT+', 'ECO PRO', 'ECO PRO INDIVIDUAL', 'ECO PRO+',
        'ELECTRIC', 'ELECTRIC INDIVIDUAL', 'HYBRID', 'HYBRID ECO', 'SPORT', 'SPORT (Hybrid)',
        'SPORT INDIVIDUAL', 'SPORT INDIVIDUAL (Hybrid)'
    ]), 'Driving mode at startup', 'Choose the default mode for starting the car. A mode saved in the driver profile can take priority.',
    { condition: 'Choose a mode this car supports. A remembered drive mode can take priority.',
        choiceConditions: { ELECTRIC: electric, 'ELECTRIC INDIVIDUAL': electric, HYBRID: hybrid,
            'HYBRID ECO': hybrid, 'SPORT (Hybrid)': hybrid, 'SPORT INDIVIDUAL (Hybrid)': hybrid },
        aliases: ['FesPiaDefaultLastUserMode'], references: [guide, g05, m850 + '/page/3',
            'https://minkara.carview.co.jp/userid/266865/blog/44203885/'] }),
    feature('engine', part('MSA', engine, 'start-stop-function'),
        'Auto Start Stop', 'Lets the engine switch off at a stop and restart when you move away.',
        { condition: 'Gasoline models on software 23-03 or newer ignore requests to turn this off.',
            references: [startStop, otherCatalog] }),
    feature('engine', part('TCM_MSA_MEMORY', engine, 'start-stop-function'),
        'Remember Auto Start Stop', 'Uses the last Auto Start Stop selection on the next trip. ECO PRO can turn it on again.',
        { condition: 'On gasoline models with 23-03 or newer software, the engine may ignore Off.',
            references: [startStop, m850, m850Sheet] }),
    feature('engine', part('BATTERY_TYPE_DME', engine, 'battery', ['AGM', 'EFB', 'Lead acid', 'Lithium-ion']),
        '12 V battery type', 'Sets the battery technology used by the car’s charging system.',
        { condition: 'Match the approved replacement battery. Register the replacement separately.',
            references: [battery, 'https://bimmerlink.app/', 'https://static.nhtsa.gov/odi/tsbs/2020/MC-10178991-9999.pdf#page=3'] }),
    feature('engine', part('BATTERY_CAPACITY', engine, 'battery',
        ['20 Ah', '50 Ah', '60 Ah', '69 Ah', '70 Ah', '80 Ah', '90 Ah', '105 Ah']),
        '12 V battery capacity class', 'Sets the main battery class for energy management. The label on a replacement can differ.',
        { condition: 'Use the specified class for the approved replacement. Register the replacement separately.',
            references: [battery, 'https://bimmerlink.app/'] })
];

const parkingDistance = ['10 m', '20 m', '30 m', '40 m', '50 m', '100 m', '150 m', '200 m', '250 m'];
const parkingRule = 'The view closes when you reach either the speed or distance limit.';
const parkingEvidence = [guide, carly, 'https://minkara.carview.co.jp/userid/266865/car/2956794/6418190/note.aspx',
    'https://g30.bimmerpost.com/forums/attachment.php?attachmentid=1590700'];
const belts = 'Keep safety reminders active and always wear a seat belt.';
const assistance = [
    feature('assist', part('ASSISTED_DRIVING_VIEW', cluster, 'driving-assistance', ['On']),
        'Assisted Driving View', 'Shows detected traffic and active assistance systems in the instrument cluster.',
        { condition: 'Requires Active Cruise Control. Select the view in the instrument cluster display settings.',
            aliases: ['Assisted driving visualization', 'Traffic around the car', 'Driving view', 'ADV'],
            references: [guide, g05, m850 + '/page/3', g20Thread + '?p=27100011'] }),
    feature('assist', [
        part('SPURWECHSELASSISTENT_1_OF_3', body, 'driving-assistance', toggle, 'Accepts the turn signal request.'),
        part('SPURWECHSELASSISTENT_2_OF_3', head, 'driving-assistance', toggle, 'Makes the option available in iDrive.'),
        part('SPURWECHSELASSISTENT_3_OF_3', 'SAS2', 'driving-assistance', toggle, 'Requires compatible driving assistance software.')
    ], 'Lane Change Assistant', 'Provides steering support for a lane change you request with the turn signal.',
    { condition: 'This coding covers cars with Driving Assistant Professional and vehicle order entry 8TR. Check local rules.',
        references: [guide, g20,
            'https://g05.bimmerpost.com/forums/showthread/1828210/how-to-vo-code-auto-lane-change-assistant-swa-simple-walkthrough/page/2?p=27832640'] }),
    feature('assist', part('SPEEDLIMIT_WARNUNG', body, 'driving-assistance'),
        'Speed limit warning', 'Flashes the detected speed limit when you exceed it. Some versions also sound a tone.',
        { condition: 'Local rules can require this warning. Always follow posted limits.', references: [guide, otherCatalog] }),
    feature('assist', part('D_SCHWELLE_1_G', safety, 'pdc', parkingDistance),
        'Parking view switch-off distance', 'Sets how far you can drive forward before parking alerts and Top View, if fitted, stop.',
        { condition: parkingRule, aliases: ['d_schwelle_1_kmh'], references: parkingEvidence }),
    feature('assist', part('V_SCHWELLE_1_G', safety, 'pdc',
        ['5 km/h', '10 km/h', '15 km/h', '20 km/h', '30 km/h', '35 km/h', '40 km/h', '50 km/h']),
        'Parking view switch-off speed', 'Sets the forward speed at which parking alerts and Top View, if fitted, stop.',
        { condition: parkingRule, aliases: ['v_schwelle_1_kmh'], references: parkingEvidence }),
    feature('assist', part('D_SCHWELLE_2', safety, 'rear-view-camera', parkingDistance),
        'Rear camera switch-off distance', 'Sets how far the car moves forward before the reversing camera view closes.',
        { condition: parkingRule, aliases: ['d_schwelle_2_kmh'], references: parkingEvidence }),
    feature('assist', part('V_SCHWELLE_2', safety, 'rear-view-camera',
        ['5 km/h', '10 km/h', '14 km/h', '15 km/h', '20 km/h', '30 km/h', '36 km/h', '40 km/h', '50 km/h']),
        'Rear camera switch-off speed', 'Sets the forward speed at which the reversing camera view closes.',
        { condition: parkingRule, aliases: ['v_schwelle_2_kmh'], references: parkingEvidence }),
    feature('assist', part('INITIAL_WARNING', safety, 'seat-belt-reminder'),
        'Seat belt chime at startup', 'Sounds the initial buckle-up reminder when the car starts.',
        { condition: belts, references: [guide, g05] }),
    feature('assist', part('BELT_INDICATOR_DRIVER', safety, 'seat-belt-reminder'),
        'Driver seat belt indicator', 'Shows the driver’s belt status in the instrument cluster.',
        { condition: belts, references: [guide, g05] }),
    feature('assist', part('SEAT_BELT_REMINDER_DRIVER', safety, 'seat-belt-reminder'),
        'Driver seat belt reminder', 'Warns the driver with a tone and a visual reminder if their belt is unfastened.',
        { condition: belts, references: [guide, g05] }),
    feature('assist', part('BELT_INDICATOR_PASSENGER', safety, 'seat-belt-reminder'),
        'Passenger seat belt indicator', 'Shows the front passenger’s belt status in the instrument cluster.',
        { condition: belts, references: [guide, g05] }),
    feature('assist', part('SEAT_BELT_REMINDER_PASSENGER', safety, 'seat-belt-reminder'),
        'Passenger seat belt reminder', 'Warns with a tone and a visual reminder when the occupied front passenger seat is unbuckled.',
        { condition: 'Objects on the seat can trigger the reminder. Keep safety alerts active.', references: [guide, g05] })
];

module.exports = doors.concat(exterior, infotainment, sounds, instruments, seating, climate, alarm, tailgate,
    powertrain, assistance);
