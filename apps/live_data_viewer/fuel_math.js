'use strict';

const LITRES_PER_US_GALLON = 3.785411784;
const CAPACITY_GAL = 18;
const FUEL_DECIMALS = 3;
const PUMP_UNITS_PER_GALLON = 10 ** FUEL_DECIMALS;
const sliders = [
    { key: 'pump91', label: '91 pump ethanol', min: 0, max: 15, initial: 10 },
    { key: 'pumpE85', label: 'E85 pump ethanol', min: 60, max: 85, initial: 85 },
    { key: 'targetEthanol', label: 'Target ethanol', min: 40, max: 60, initial: 50 },
];

function gallons(litres) {
    return Number.isFinite(litres) ? litres / LITRES_PER_US_GALLON : null;
}

function tankPercent(gal) {
    return Number.isFinite(gal) ? Math.max(0, Math.min(100, 100 * gal / CAPACITY_GAL)) : null;
}

function planFill(remaining, ethanol, { pump91, pumpE85, targetEthanol }) {
    if (!Number.isFinite(remaining) || remaining < 0) return { note: 'Waiting for live tank level' };
    const room = CAPACITY_GAL - remaining;
    const totalUnits = Math.round(room * PUMP_UNITS_PER_GALLON);
    if (totalUnits <= 0) return { gal91: 0, galE85: 0, note: 'Tank full' };
    if (remaining > 0 && !Number.isFinite(ethanol)) return { note: 'Waiting for live ethanol content' };

    // At the low endpoint all available space is filled with 91. Replacing one
    // gallon of it with E85 adds (pumpE85 - pump91) percentage-gallons.
    const inTank = remaining > 0 ? remaining * ethanol : 0;
    const low = (inTank + room * pump91) / CAPACITY_GAL;
    const high = (inTank + room * pumpE85) / CAPACITY_GAL;
    if (targetEthanol < low - 1e-9 || targetEthanol > high + 1e-9) {
        return { unreachable: true, note: 'Target out of reach. Full tank range E' +
            low.toFixed(FUEL_DECIMALS) + ' – E' + high.toFixed(FUEL_DECIMALS) };
    }
    const e85 = Math.max(0, Math.min(room, (targetEthanol - low) * CAPACITY_GAL / (pumpE85 - pump91)));
    // Round the total once so the two pump quantities add up at the displayed precision.
    const e85Units = Math.round(e85 * PUMP_UNITS_PER_GALLON);
    return { gal91: (totalUnits - e85Units) / PUMP_UNITS_PER_GALLON, galE85: e85Units / PUMP_UNITS_PER_GALLON };
}

module.exports = { LITRES_PER_US_GALLON, CAPACITY_GAL, FUEL_DECIMALS, sliders, gallons, tankPercent, planFill };
