'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = process.env.CODING_INSPECTOR_JS || __dirname;
const catalog = require(path.join(root, 'catalog'));
const byId = new Map(catalog.map(item => [item.id, item]));

test('the published coverage report is reproducible from the shipped definitions', () => {
    const file = path.join(__dirname, 'CODING_INSPECTOR_COVERAGE.md');
    assert.ok(require('node:fs').readFileSync(file, 'utf8') === require('./coverage.cjs').generate(),
        'Regenerate the coverage guide after changing evidence or supported values.');
});

// Public G14/G15/G16 and F91/F92/F93 list, checked 2026-12-12. Keep this
// independent of the app's grouping, field maps and any local/online captures.
// Entries are grouped by original section and required ECU. The expected
// labels use the owner's units, including both of the separate fuel scales.
const toggle = ['Off', 'On'];
const unit = (suffix, ...values) => values.map(n => n + ' ' + suffix);
const percent = (...values) => values.map(n => n + '%');
const distance = unit('m', 10, 20, 30, 40, 50, 100, 150, 200, 250);
const duration = ['Do not save', '15 minutes', '24 hours', 'Unlimited'];
const temperatures = {};
for (const [row, levels] of [
    ['FRONT', [[30, 35], [35, 40], [41, 50]]],
    ['FOND', [[30, 36], [35, 40], [40, 49]]]
]) {
    for (const [level, [low, high]] of levels.entries()) {
        temperatures['TEMP_SITZ_STUFE_' + (level + 1) + '_' + row] =
            Array.from({ length: high - low + 1 }, (_, i) => (low + i) + ' °C');
        temperatures['TEMP_LEHNE_STUFE_' + (level + 1) + '_' + row] =
            Array.from({ length: 6 }, (_, i) => (30 + level * 6 + i) + ' °C');
    }
}
const badges = [
    'No logo', 'ALPINA', 'eDrive', 'i', 'M', 'M Sport', 'M2', 'M2 Competition', 'M3', 'M3 Competition',
    'M3 CS', 'M4', 'M4 Competition', 'M4 CS', 'M4 CSL', 'M5', 'M5 Competition', 'M5 CS', 'M8', 'M8 Competition',
    'M35i', 'M40d', 'M40i', 'M50d', 'M50i', 'M135i', 'M140i', 'M235i', 'M240i', 'M340d', 'M340i', 'M440d',
    'M440i', 'M550d', 'M550i', 'M650d', 'M650i', 'M760i', 'M760Li', 'M850d', 'M850i', 'M860i', 'V12',
    'X1 M35i', 'X1 M40i', 'X2 M35i', 'X2 M40i', 'X3 M', 'X3 M Competition', 'X3 M40d', 'X3 M40i',
    'X4 M', 'X4 M Competition', 'X4 M40d', 'X4 M40i', 'X5 M', 'X5 M Competition', 'X5 M50d', 'X5 M50i',
    'X6 M', 'X6 M Competition', 'X6 M50d', 'X6 M50i', 'X7 M50d', 'X7 M50i', 'X7 M60i', 'Z4 M40i'
];
const published = [
    ['vehicle-sound-generator', 'RAM', { VSG_DEACTIVATION_P: toggle }],
    ['acoustical-confirmation', 'FZD__35', {
        ACOUSTICAL_LOCK_CONFIRMATION: toggle, BUZZER_DURATION: ['Short', 'Normal', 'Long', 'Very long'],
        BUZZER_FREQUENCY: ['Low', 'Normal', 'High'], BUZZER_LEVEL_LOW: ['Low', 'Normal', 'High', 'Very high']
    }],
    ['acoustical-confirmation', 'HU_MGU', { ACOUSTICAL_LOCK_CONFIRM_CHECKBOX: toggle }],
    ['active-sound-design', 'RAM', { ASD_INSIDE: toggle }],
    ['alarm-system', 'FZD__35', {
        ALARM_TYPE: ['Europe', 'Great Britain', 'USA'], INTERIOR_MOTION_DETECTION: toggle, OBD_ALARM: toggle
    }],
    ['audio', 'HU_MGU', { B_AND_W_MENU: ['On'], VOL_MAX_ON: percent(10, 20, 25, 30, 40, 50) }],
    ['audio', 'BDC_BODY3', { FBS_ENABLE: toggle }],
    ['audio', 'RAM', { FBS_TYPE: ['Default', 'Alternative'], SOUND_SET: ['BMW', 'BMW 2021', 'MINI', 'Rolls-Royce'] }],
    ['start-stop-function', 'DME', { MSA: toggle, TCM_MSA_MEMORY: toggle }],
    ['battery', 'DME', {
        BATTERY_CAPACITY: unit('Ah', 20, 50, 60, 69, 70, 80, 90, 105),
        BATTERY_TYPE_DME: ['AGM', 'EFB', 'Lead acid', 'Lithium-ion']
    }],
    ['brake-force-display', 'BDC_BODY3', {
        ESS_ON_VERZ: unit('m/s²', 5, 7, 8), EMERGENCY_STOP_SIGNAL_SPEED: unit('km/h', 5, 10, 20, 30, 40, 50)
    }],
    ['daytime-running-lights', 'HU_MGU', { DAYDRIVING_LIGHT_CHECKBOX: toggle }],
    ['display', 'HU_MGU', {
        COVER_SUPPORT: toggle, ENGINE_SOUND: toggle, VOLUME_POPUP_DISPLAY: toggle, XVIEW: toggle,
        STARTUP_EMBLEM: ['Default', 'BMW', 'M variant 1', 'ALPINA', 'BMW i', 'Rolls-Royce'],
        RDC_DRUCK_TEMP: ['Off', 'Pressure only', 'Pressure and temperature']
    }],
    ['board-computer', 'DKOMBI4', {
        DIESEL_SCHRIFTZUG_ENABLE: toggle, DIG_KVA_BEREICH: unit('L/100 km', 15, 20, 30),
        DIGITAL_SPEED_REFRESH_RATE: unit('Hz', 2, 5, 10), LOGO_SCHRIFTZUG: badges,
        DZM_VARIANTE: unit('RPM', '5,000', '6,000', '6,500', '7,200', '7,500'),
        LAYOUT: ['Standard', 'M Sport', 'M Performance up to 160 mph', 'M Performance up to 200 mph',
            'M', 'M with shift lights', 'ALPINA']
    }],
    ['board-computer', 'HU_MGU', { TIRE_WIDGET: toggle }],
    ['doors-windows', 'FZD__35', { SUNROOF_RAIN_CLOSING_1_OF_2: ['Closed', 'Tilted'] }],
    ['doors-windows', 'HU_MGU', { SUNROOF_RAIN_CLOSING_2_OF_2: ['On'], DOOR_LOCK_AFTER_DRIVING_AWAY: toggle }],
    ['doors-windows', 'BDC_BODY3', {
        CLM_HORN_AT_SECURE: toggle, FH_TUERAUF_STOP_MAUT: toggle,
        CLM_TIME_PIA_LOCK_AT_TIMEOUT: ['10 seconds', '30 seconds', '1 minute', '2 minutes', '5 minutes', '10 minutes']
    }],
    ['driving-assistance', 'DKOMBI4', { ASSISTED_DRIVING_VIEW: ['On'] }],
    ['driving-assistance', 'BDC_BODY3', { SPURWECHSELASSISTENT_1_OF_3: toggle, SPEEDLIMIT_WARNUNG: toggle }],
    ['driving-assistance', 'HU_MGU', { SPURWECHSELASSISTENT_2_OF_3: toggle }],
    ['driving-assistance', 'SAS2', { SPURWECHSELASSISTENT_3_OF_3: toggle }],
    ['fes', 'BDC_BODY3', { FES_DEFAULT_MODE: [
        'ADAPTIVE', 'COMFORT', 'COMFORT INDIVIDUAL', 'COMFORT+', 'ECO PRO', 'ECO PRO INDIVIDUAL', 'ECO PRO+',
        'ELECTRIC', 'ELECTRIC INDIVIDUAL', 'HYBRID', 'HYBRID ECO', 'SPORT', 'SPORT (Hybrid)',
        'SPORT INDIVIDUAL', 'SPORT INDIVIDUAL (Hybrid)'
    ] }],
    ['fuel', 'DKOMBI4', {
        CC_RW_WARNUNG: ['Off', ...unit('km', 10, 20, 30, 40, 50), ...unit('miles', 10, 20, 30)],
        CC_RW_WARNUNG_2: ['Off', ...unit('km', 50, 60, 70, 80, 90), ...unit('miles', 40, 50)]
    }],
    ['lighting', 'BDC_BODY3', {
        FLC_AKTIV: ['A only', 'A and 0'], OFF_IN_PWF_FAHREN_ERLAUBT: toggle, NSW_AUS_BEI_FL: toggle,
        NSW_EIN_AUF_LDS_STL: toggle, WB_GB_ENABLE: toggle,
        RAIN_LIGHT_SENSOR_SENSITIVITY: ['Insensitive', 'Normal', 'Sensitive', 'Very sensitive']
    }],
    ['mirrors', 'BDC_BODY3', {
        ASP_BORDSTEINAUTOMATIK: toggle, ASP_BEIKLAPPEN_BEI_KOMFORTSCHLIESSEN: toggle,
        ASP_AUSKLAPPEN_NACH_KOMFORTSCHLIESSEN: toggle, AUTO_HEATED_STEERING_WHEEL_2_2: toggle,
        ASP_BORDSTEINAUTOMATIK_DELTA: percent(10, 20, 30, 40, 50, 59, 60, 63, 70, 71, 72, 80, 90, 91, 93, 100)
    }],
    ['tippblinken', 'HU_MGU', { '5_FACH_TIPPBLINKEN': toggle }],
    ['pdc', 'ACSM_5', { D_SCHWELLE_1_G: distance, V_SCHWELLE_1_G: unit('km/h', 5, 10, 15, 20, 30, 35, 40, 50) }],
    ['rear-view-camera', 'ACSM_5', {
        D_SCHWELLE_2: distance, V_SCHWELLE_2: unit('km/h', 5, 10, 14, 15, 20, 30, 36, 40, 50)
    }],
    ['seat-belt-reminder', 'ACSM_5', {
        INITIAL_WARNING: toggle, BELT_INDICATOR_DRIVER: toggle, BELT_INDICATOR_PASSENGER: toggle,
        SEAT_BELT_REMINDER_DRIVER: toggle, SEAT_BELT_REMINDER_PASSENGER: toggle
    }],
    ['seat-heating', 'BDC_BODY3', {
        ...temperatures, AUTO_SEAT_HEATING_2_2: ['Off', 'Driver only', 'Front seats', 'All seats']
    }],
    ['seat-heating', 'HU_MGU', {
        AUTO_SEAT_HEATING_FRONT_1_2: toggle, AUTO_SEAT_HEATING_REAR_1_2: toggle, AUTO_HEATED_STEERING_WHEEL_1_2: toggle
    }],
    ['seat-heating', 'CFAS_S15', { SA_MEMORY_ZEIT: duration }],
    ['sport-display', 'HU_MGU', {
        G_METER_MAX_VALUE: unit('g', '0.8', '0.9', '1.0', '1.2', '1.5', '1.8', '2.0'),
        SPORT_DISPLAYS_LAYOUT: ['Off', 'Power and torque', 'All five gauges']
    }],
    ['steering-wheel-heating', 'BDC_BODY3', { NACHLAUFZEIT_LENKRADHEIZUNG: duration }],
    ['tailgate', 'BDC_BODY3', {
        RC_TIME_DELAY_BOOTLID: ['No delay', '0.5 seconds', '0.7 seconds', '1 second', '2 seconds',
            '3 seconds', '4 seconds', '5 seconds', '10 seconds'],
        DISABLE_OPEN_LID_AT_NOT_UNLOCKED: toggle
    }],
    ['tailgate', 'HKFM2', {
        HKL_REMOTECONTROLLIFTGATEBUTTON_BUTTON_TYPE: ['Open', 'Open and close'],
        HKL_ROCKERSWITCHPOS1_BUTTON_TYPE: ['Off', 'Open', 'Open and close'], HKL_ROCKERSWITCHPOS2_BUTTON_TYPE: ['Off', 'Close'],
        HKL_REMOTECONTROLLIFTGATEBUTTON_LONGPRESS_CLOSE: toggle, HKL_ROCKERSWITCHPOS1_LONGPRESS_CLOSE: toggle,
        HKL_REMOTECONTROLLIFTGATEBUTTON_BEEPER_ACTIVE: toggle, HKL_ROCKERSWITCHPOS1_BEEPER_ACTIVE: toggle
    }],
    ['video', 'HU_MGU', { SPEEDLOCK_FREISCHALTMENU: toggle, API_USB_VIDEO: toggle }],
    ['legal-disclaimers', 'HU_MGU', {
        LEGAL_DISCLAIMER: ['Off'], LEGAL_DISCLAIMER_CAM: ['Off'], LEGAL_DISCLAIMER_NIGHTVISION: ['Off']
    }],
    ['welcome-light', 'BDC_BODY3', { WL_ABHAENGIG_VON_DUNKELHEIT: toggle }]
];

test('all 105 public IDs preserve their sections, ECU requirements, resource keys and 459 alternatives', () => {
    const parts = catalog.flatMap(item => item.parts);
    const remaining = new Map(parts.map(p => [p.id, p]));
    assert.equal(parts.length, 105);
    assert.equal(remaining.size, parts.length);
    assert.equal(new Set(parts.map(p => p.section)).size, 28);
    assert.equal(parts.flatMap(p => p.choices).length, 459);
    assert.equal(parts.filter(p => p.module === 'BDC_BODY3').length, 37);
    assert.equal(parts.filter(p => p.module === 'HU_MGU').length, 25);
    for (const [section, ecu, choices] of published) {
        for (const [id, labels] of Object.entries(choices)) {
            const p = remaining.get(id);
            assert.ok(p, id);
            assert.equal(p.section, section, id);
            assert.equal(p.module, ecu, id);
            assert.deepEqual(p.choices, labels, id);
            assert.equal(new Set(p.choices).size, labels.length, id);
            assert.equal(p.resource, id === '5_FACH_TIPPBLINKEN' ? '_5_FACH_TIPPBLINKEN' : id, id);
            assert.equal(p.url, 'https://bimmercode.app/vehicles/g15/#' + id, id);
            const adapter = ecu === 'BDC_BODY3' || ecu === 'ACSM_5';
            assert.equal(p.adapter, adapter ? 'https://bimmercode.app/adapters/?series=g' : undefined, id);
            remaining.delete(id);
        }
    }
    assert.deepEqual([...remaining.keys()], []);
});

test('each feature explains its effect, includes evidence and uses the choices of its primary part', () => {
    assert.equal(catalog.length, 99);
    assert.equal(byId.size, catalog.length);
    assert.equal(new Set(catalog.map(item => item.title)).size, catalog.length);
    for (const item of catalog) {
        const { id, title, effect, condition, parts, modules, choices, references } = item;
        assert.equal(id, parts[0].id);
        assert.deepEqual(item.sources, parts.map(p => p.id), id);
        assert.deepEqual(choices, parts[0].choices, id);
        const requirements = (item.instances || parts).map(p => p.module);
        assert.deepEqual(modules, Array.from(new Set(requirements)), id);
        assert.match(title, /[a-z]/, id);
        assert.match(effect, /[a-z]/, id);
        assert.doesNotMatch(title + effect, /_|https?:|0x[0-9A-F]+/, id);
        if (id !== 'VOLUME_POPUP_DISPLAY') assert.match(condition, /[a-z]/, id);
        assert.ok(references.length, id);
        for (const url of references) assert.equal(new URL(url).protocol, 'https:', id);
        for (const [choice, help] of Object.entries(item.choiceConditions || {})) {
            assert.ok(choices.includes(choice), id + ' ' + choice);
            assert.match(help, /[a-z]/, id);
        }
    }
});

test('rain closing, automatic heating and lane change each retain all required parts', () => {
    const linked = [
        ['SUNROOF_RAIN_CLOSING_1_OF_2', 'SUNROOF_RAIN_CLOSING_2_OF_2'],
        ['AUTO_HEATED_STEERING_WHEEL_1_2', 'AUTO_HEATED_STEERING_WHEEL_2_2'],
        ['AUTO_SEAT_HEATING_2_2', 'AUTO_SEAT_HEATING_FRONT_1_2', 'AUTO_SEAT_HEATING_REAR_1_2'],
        ['SPURWECHSELASSISTENT_1_OF_3', 'SPURWECHSELASSISTENT_2_OF_3', 'SPURWECHSELASSISTENT_3_OF_3']
    ];
    assert.equal(catalog.filter(i => i.parts.length > 1).length, linked.length);
    for (const ids of linked) {
        const item = byId.get(ids[0]);
        assert.deepEqual(item.sources, ids);
        for (const part of item.parts) assert.match(part.condition, /[a-z]/, part.id);
        for (const extra of ids.slice(1)) assert.equal(byId.has(extra), false);
    }
    const seat = byId.get('SA_MEMORY_ZEIT');
    assert.deepEqual(seat.instances.map(i => [i.id, i.module]), [['driver', 'CFAS_S15'], ['passenger', 'CBFS_S15']]);
    assert.match(seat.instances[0].title, /driver/i);
    assert.match(seat.instances[1].title, /passenger/i);
    const heat = byId.get('AUTO_SEAT_HEATING_2_2');
    assert.match(heat.parts[1].condition, /BDC_BODY2.*BDC_BODY3/);
    assert.match(heat.parts[2].condition, /rear seat heaters/i);
    assert.match(heat.choiceConditions['All seats'], /front and rear/i);
    assert.match(heat.choiceConditions['Driver only'], /driver/i);
    assert.match(heat.choiceConditions['Front seats'], /front/i);
});

test('separate settings keep their prerequisites, including the two distinct door switch strokes', () => {
    assert.equal(byId.get('ASP_BORDSTEINAUTOMATIK_DELTA').requires, 'ASP_BORDSTEINAUTOMATIK');
    for (const id of ['ESS_ON_VERZ', 'EMERGENCY_STOP_SIGNAL_SPEED'])
        assert.equal(byId.get(id).requires, 'GEFAHRENBREMSLICHT_TYP');
    for (const input of ['HKL_ROCKERSWITCHPOS1', 'HKL_REMOTECONTROLLIFTGATEBUTTON']) {
        for (const suffix of ['_LONGPRESS_CLOSE', '_BEEPER_ACTIVE']) {
            const item = byId.get(input + suffix);
            assert.equal(item.requires, input + '_BUTTON_TYPE');
            assert.equal(item.requiresChoice, 'Open and close');
            assert.ok(byId.get(item.requires).choices.includes(item.requiresChoice));
        }
    }
    assert.match(byId.get('HKL_ROCKERSWITCHPOS1_BUTTON_TYPE').title, /push.*down/i);
    assert.match(byId.get('HKL_ROCKERSWITCHPOS2_BUTTON_TYPE').title, /pull.*up/i);
    assert.match(byId.get('ACOUSTICAL_LOCK_CONFIRM_CHECKBOX').title, /iDrive/);
    assert.match(byId.get('ACOUSTICAL_LOCK_CONFIRMATION').effect, /chirp/i);
    assert.match(byId.get('RDC_DRUCK_TEMP').condition, /sensor/i);
    assert.match(byId.get('TIRE_WIDGET').condition, /sensor/i);
});

test('equipment, software, market and per-choice limits remain visible alongside the options', () => {
    const limit = (id, pattern) => assert.match(byId.get(id).condition, pattern, id);
    const fold = byId.get('ASP_BEIKLAPPEN_BEI_KOMFORTSCHLIESSEN');
    assert.deepEqual(fold.excludedVariants, ['G14', 'F91']);
    const roof = byId.get('SUNROOF_RAIN_CLOSING_1_OF_2');
    assert.deepEqual(roof.excludedVariants, ['G14', 'G15', 'F91', 'F92']);
    assert.match(roof.effect, /rain.*six hours/i);
    limit(roof.id, /glass roof.*iDrive/);
    limit('ASP_BORDSTEINAUTOMATIK', /power-folding.*memory.*driver/i);
    limit('ASD_INSIDE', /factory.*activation code/i);
    limit('B_AND_W_MENU', /Harman Kardon/);
    limit('DISABLE_OPEN_LID_AT_NOT_UNLOCKED', /Tailgate.*iDrive/);
    limit('ASSISTED_DRIVING_VIEW', /Active Cruise Control/);
    limit('SPURWECHSELASSISTENT_1_OF_3', /Driving Assistant Professional.*8TR.*local rules/);
    limit('SPEEDLIMIT_WARNUNG', /local rules/i);
    limit('LAYOUT', /hybrid/i);
    for (const id of ['MSA', 'TCM_MSA_MEMORY']) limit(id, /gasoline.*23-03/i);
    assert.match(byId.get('TCM_MSA_MEMORY').effect, /ECO PRO/);
    for (const id of ['BATTERY_CAPACITY', 'BATTERY_TYPE_DME']) limit(id, /replacement.*register/i);
    for (const id of ['D_SCHWELLE_1_G', 'D_SCHWELLE_2', 'V_SCHWELLE_1_G', 'V_SCHWELLE_2']) limit(id, /speed or distance/);
    const redline = byId.get('DZM_VARIANTE');
    for (const rpm of redline.choices) {
        const layouts = rpm.startsWith('7,') ? /M layout only/ : /Standard.*M Sport.*M Performance/;
        assert.match(redline.choiceConditions[rpm], layouts, rpm);
    }
    const modes = byId.get('FES_DEFAULT_MODE');
    for (const choice of modes.choices.filter(c => /hybrid|electric/i.test(c)))
        assert.match(modes.choiceConditions[choice], /hybrid|electric/i, choice);
    for (const id of Object.keys(temperatures)) {
        limit(id, id.endsWith('_FOND') ? /heated rear seats/i : /heated front seats/i);
        assert.match(byId.get(id).effect, id.startsWith('TEMP_SITZ') ? /cushions/ : /backrests/, id);
    }
});
