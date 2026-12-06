'use strict';
const { LITRES_PER_US_GALLON } = require('./fuel_math');

const KM_PER_MILE = 1.609344;
const L_PER_IMPERIAL_GAL = 4.54609;
const resetPeriods = ['DEFAULT', 'INDIVIDUAL', 'REFUEL', 'CHARGE', 'STARTOFDRIVING', 'LONGTERM', 'AVERAGE'];
const refuel = (period) => period === 2 || period === 'REFUEL';
const invalid = (note) => ({ state: 'invalid', note });
const live = (value, unit) => ({ state: 'live', value, unit });

function distanceUnit(unit) {
    if (unit === 'KM' || unit === 0) return 'km';
    if (unit === 'MLS' || unit === 1) return 'mi';
    return null;
}

function validDistanceCount(count) {
    return Number.isInteger(count) && count >= 0 && count < 0xFFFFFFFD;
}

// The factory journey display uses tenths of the selected unit for GWSZ,
// the trip distance counter and the combustion average digit.
function distance(count, unit) {
    if (!unit || !validDistanceCount(count)) return invalid('Missing distance or distance unit');
    return live(count / 10 / (unit === 'km' ? KM_PER_MILE : 1), 'mi');
}

function consumption(count, unit) {
    if (!Number.isInteger(count) || count < 0 || count >= 0xFFFD) return invalid('Missing average consumption');
    const value = count / 10;
    switch (unit) {
    case 'CONSUMPTION_US': case 3: return live(value, 'MPG');
    case 'CONSUMPTION_UK': case 2: return live(value * LITRES_PER_US_GALLON / L_PER_IMPERIAL_GAL, 'MPG');
    case 'CONSUMPTION_KML': case 4: return live(value * LITRES_PER_US_GALLON / KM_PER_MILE, 'MPG');
    case 'CONSUMPTION_KM': case 1:
        if (value > 0) return live(100 * LITRES_PER_US_GALLON / (KM_PER_MILE * value), 'MPG');
    }
    return invalid('Average consumption unavailable in US MPG');
}

function decode(d, raw) {
    // Both ConsumptionHistory versions deliver the period, unit and count independently.
    if (d.field === 'resetOption') {
        const period = Number.isInteger(raw) ? resetPeriods[raw] : raw;
        return resetPeriods.includes(period) ? live(period, '') : invalid('Unknown trip period');
    }
    if (d.field === 'unitDistance') {
        const unit = distanceUnit(raw);
        return unit ? live(unit, '') : invalid('Unknown trip distance unit');
    }
    if (d.field === 'counterDistance') return validDistanceCount(raw) ?
        live(raw, 'raw') : invalid('Missing trip distance count');

    if (!raw || typeof raw !== 'object') return invalid('Missing trip computer payload');
    if (d.field === 'gwsz') return distance(raw.drivenDistance, distanceUnit(raw.unit));

    const v3 = d.source === 'resetLogic3';
    const rows = v3 ? raw.bcData3 : raw.bcData;
    // Bit 2 of availableResetLogic enables the REFUEL row in the factory HMI.
    if (Number.isInteger(raw.availableResetLogic) && !(raw.availableResetLogic & 4)) {
        return { state: 'unavailable', note: 'Since-refuel trip disabled by the car' };
    }
    const trip = Array.isArray(rows) && rows.find((row) => row && refuel(row.resetOption));
    if (!trip) return { state: 'unavailable', note: 'No since-refuel trip in this report' };
    const units = raw.bcUnits || {};
    if (d.member === 'counterDistance') {
        // BCUnits3.Speedometer uses a different enum from GWSZ.UnitDrivenDistance.
        const unit = units.tachoDigital;
        const displayUnit = unit === 'MILES' || unit === 2 ? 'mi' : unit === 'KILOMETERS' || unit === 1 ? 'km' : null;
        return distance(trip.counterDistance, displayUnit);
    }
    const average = consumption(trip.consumptionCombustionAverageDigit, v3 ? units.averageConsumptionCombustion : units.consumption);
    if (!v3) {
        // The same BCDataAll2 report identifies the active trip even when its MPG is invalid.
        average.activeRefuel = Number.isInteger(raw.availableResetLogic) && refuel(raw.activeResetLogic);
    }
    return average;
}

function historyDistance(model, ids) {
    const [period, unit, count, selection] = ids.map((id) => model.state(model.definitions[id]));
    // With REFUEL active in ResetLogic2, this car reported DEFAULT, MLS and 1464
    // on ConsumptionHistory2 while iDrive showed 146.4 mi since refuelling.
    const useSelection = period.value === 'DEFAULT' && selection && selection.activeRefuel === true;
    if (period.state === 'live' && period.value !== 'REFUEL' && !useSelection) {
        return { state: 'unavailable', note: 'Trip distance has no confirmed since-refuel period' };
    }
    const missing = [period, unit, count].find((s) => s.state !== 'live');
    if (missing) return { state: missing.state, note: missing.note };
    const [periodReading, unitReading, countReading, selectionReading] = ids.map((id) => model.readings[id]);
    const countAtChange = Math.max(periodReading.countAtChange, unitReading.countAtChange, useSelection ? selectionReading.countAtChange : 0);
    if (countReading.samples <= countAtChange) {
        return { state: 'waiting', note: 'Waiting for distance in the current trip period and unit' };
    }
    return distance(count.value, unit.value);
}

module.exports = { decode, historyDistance };
