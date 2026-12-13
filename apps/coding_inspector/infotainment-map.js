'use strict';

// Values are unshifted. The exact E-Sys layout supplies masks and numeric
// choices. Transferred names and BMW's descriptions have separate sources.
const fields = [], extras = [];
const mapping = 'https://github.com/shamair28/OpenCAFDMap/blob/' +
    '76550928254328f60bf3a98bf2a80eb68fe26751/definitions/untrimmed/transferred/00003E52.tsv.gz';
const g15 = 'https://f92.bimmerpost.com/forums/attachment.php?attachmentid=1948432&d=1543869051#page=';
const handbook = 'https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2171278#page=';
const g20 = 'https://g20.bimmerpost.com/forums/showthread/1789488/bimmercode-expert-mode-cheat-sheet/page/30?p=32242672';
const toggle = { 0: 'Off', 1: 'On' };
const groups = { 0x3000: '3000 · HMI', 0x3001: '3001 · Connectivity', 0x3003: '3003 · Telephone',
    0x3006: '3006 · Navigation', 0x3007: '3007 · Entertainment' };
const guard = (address, mask, value, reason) => ({ address, mask, values: [].concat(value), reason });
const bluetooth = guard(0x300103, 0x10, 1, 'Bluetooth module required');
const navigation = guard(0x300015, 0x80, 1, 'Navigation must be configured in iDrive');

function option(id, address, mask, values, availableWhen, title, effect, condition, aliases, basis, limit, links,
    factoryValues = Object.keys(values).map(Number)) {
    const references = [mapping].concat(links);
    fields.push({ id, name: id, group: groups[address >>> 8], address, mask, values, availableWhen,
        factoryValues, basis, limit, evidence: references });
    extras.push({ id, modules: ['HU_MGU'], category: 'idrive', exactOnly: true, title, effect, condition, aliases,
        choices: Object.values(values), sources: [], references });
}

option('PHONE_CONFERENCE_CALL', 0x300103, 0x20, toggle, bluetooth,
    'Merge calls in iDrive', 'Offers a conference call when you have two calls on the same phone.',
    'The phone and carrier must support merging calls. Calls on two different phones stay separate.',
    ['Conference call', 'Three-way calling', 'Bluetooth calls'],
    'The connectivity layout places this switch next to Bluetooth. Both saved reads have it on.',
    'The number of connected phones stays unchanged.', [g15 + '18', handbook + '72']);

option('PHONEBOOK_NAME_DISPL_ORD', 0x30030a, 0x20, { 0: 'Last name first', 1: 'First name first' },
    [bluetooth, guard(0x30030b, 0x20, 1, 'Contact display order must be supported')],
    'Contact name order', 'Sets the default order of first and last names in the iDrive phone book.',
    'Check COM → Contacts → Options → Display order. Sorting is separate. A saved preference can override the default.',
    ['Phonebook', 'Address book', 'Surname', 'First name', 'Last name', 'Contacts'],
    'The telephone layout names both orders. Both saved reads use first name first.',
    'Names stored as a single entry on the phone may look the same in either order.', [handbook + '73', g20]);

option('ENT_MIRACAST_SUPPORT', 0x300701, 0x01, toggle,
    [guard(0x300104, 0xc0, 2, 'Wi-Fi Direct support required'),
        guard(0x300106, 0x60, 0, 'Single-device Miracast configuration required')],
    'Screen mirroring while parked', 'Offers a compatible phone’s screen and audio on iDrive via Wi-Fi Direct.',
    'Requires a Miracast phone. CarPlay and Android Auto are separate. The driving restriction stays in place.',
    ['Miracast', 'Screen sharing', 'Smart View', 'Wi-Fi Direct'],
    'The entertainment layout and both reads show mirroring with one Wi-Fi Direct device.',
    'Phone and head unit software can limit compatibility. This setting does not add AirPlay.',
    [g15 + '18', g15 + '22', 'https://www.g20-forum.de/forum/thread/' +
        '393-codierungen-was-ist-im-g2x-einstellbar-mit-den-richtigen-f%C3%A4higkeiten-codierern/?pageNo=220']);

const navBasis = 'The navigation layout names this switch. Both saved head-unit reads have it on.';
const nativeMaps = 'Applies to BMW navigation. Phone navigation apps keep their own settings.';
option('NAVI_FREE_TEXT_SEARCH', 0x300600, 0x40, toggle, navigation,
    'Quick destination search', 'Offers one search box for a street, town or point of interest in BMW navigation.',
    'Search results depend on installed maps and available online services.',
    ['Quick search', 'Free text', 'Address search', 'POI'], navBasis, nativeMaps,
    [handbook + '11']);

option('NAVI_GEO_COORDINATE_INPUT', 0x300600, 0x80, toggle, navigation,
    'Enter GPS coordinates', 'Adds a destination by latitude and longitude in BMW navigation.',
    'Choose GPS coordinates, then enter decimal degrees or degrees, minutes and seconds.',
    ['GPS destination', 'Longitude', 'Latitude', 'Navigation coordinates'], navBasis, nativeMaps,
    [handbook + '16', g20]);

option('NAVI_FUELSTOP_PROPOSAL', 0x300601, 0x20, toggle,
    [navigation, guard(0x300601, 0xc0, 1, 'Fuel station search must be configured for gasoline or diesel')],
    'Suggest fuel stops', 'Offers gas stations along an active BMW navigation route.',
    'Check the route preview. Map coverage and your parking and refueling preferences can affect suggestions.',
    ['Refueling', 'Refuelling', 'Gas stations', 'Petrol stations', 'Fuel stop'], navBasis,
    'A suggested stop is optional. The fuel gauge and low-fuel warning stay unchanged.',
    [handbook + '23', handbook + '26', g20]);

// On G015 the online source references 6AE. The navigation clock (02)
// has a literal false() condition. Preserve existing alternate configurations.
option('SETTINGS_TIME_AUTOMATIC', 0x300000, 0x30, toggle,
    [guard(0x300303, 0x40, 1, 'Telematics configuration required for online time'),
        guard(0x300000, 0x30, [0, 1], 'Different clock source configured')],
    'Show automatic time setting', 'Lets iDrive offer online updates for the clock and date.',
    'Select Automatic time setting under General settings → Date and time. Service availability can vary.',
    ['Automatic clock', 'Time sync', 'Date and time', 'Online time'],
    'The online setting and the separate telematics check both reference 6AE. Both saved reads select online time.',
    'The driver still chooses automatic or manual time. The navigation clock source is excluded for this configuration.',
    ['https://www.manualslib.com/manual/1598354/Bmw-8-Coupe-Series.html?page=67',
        'https://minkara.carview.co.jp/userid/458038/car/3130194/6541953/note.aspx'], [0, 1, 2]);

option('RDC_FORTSCHRITTSANZEIGE', 0x300014, 0x20, toggle,
    [guard(0x300014, 0x04, 1, 'Tire pressure sensors required'),
        guard(0x300014, 0xc0, 2, 'Direct tire pressure monitoring required')],
    'Tire pressure reset progress', 'Shows progress in Vehicle status while the tire pressure monitor completes a reset.',
    'Only appears during a reset. Pressure, temperature and warning settings stay unchanged.',
    ['TPMS', 'TPM', 'RDC', 'Tyre pressure', 'Reset progress bar'],
    'The progress flag and both direct monitoring indicators reference 2VB. Both saved reads have the display on.',
    'This setting does not start a reset. The appearance of the progress display varies by software.',
    ['https://www.manualslib.com/manual/3929429/Bmw-840i-2022.html?page=331',
        'https://www.bimmerguide.de/coding-liste-bmw-2er-f22-und-f23/',
        'https://www.reddit.com/r/BMWX3/comments/1u7ck16/g01_tpms_retrofit/']);

module.exports = [{ schema: 1, cafd: 'CAFD_00003E52_008_010_064', module: 'HU_MGU', fields }];
module.exports.extras = extras;
