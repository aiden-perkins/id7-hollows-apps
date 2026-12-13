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

function planFill(liveGal, ethanol, blend) {
    // Keep the full precision of a measurement, including one pinned by the user.
    const startGal = Number.isFinite(blend.startGal) ? blend.startGal : liveGal;
    const known = Number.isFinite(startGal) && startGal >= 0;
    // Tank capacity supplies the Auto fill only. A manual plan uses the entered gallons.
    const manualAdd = Number.isFinite(blend.addGal);
    const autoGal = known ? Math.max(0, CAPACITY_GAL - startGal) : null;
    const addGal = manualAdd ? blend.addGal : autoGal;
    const plan = { startGal: known ? startGal : null, addGal, totalGal: known ? startGal + addGal : null };
    if (!known) return Object.assign(plan, { note: 'Waiting for live tank level' });
    const totalUnits = Math.round(addGal * PUMP_UNITS_PER_GALLON);
    if (totalUnits <= 0) return Object.assign(plan, { gal91: 0, galE85: 0,
        note: manualAdd ? 'No fuel to add' : 'Tank full' });
    if (startGal > 0 && !Number.isFinite(ethanol)) return Object.assign(plan, { note: 'Waiting for live ethanol content' });

    const { pump91, pumpE85, targetEthanol } = blend;
    const inTank = startGal > 0 ? startGal * ethanol : 0;
    const low = (inTank + addGal * pump91) / plan.totalGal;
    const high = (inTank + addGal * pumpE85) / plan.totalGal;
    if (targetEthanol < low - 1e-9 || targetEthanol > high + 1e-9) {
        return Object.assign(plan, { unreachable: true, note: 'Target out of reach. This fill allows E' +
            low.toFixed(FUEL_DECIMALS) + ' – E' + high.toFixed(FUEL_DECIMALS) });
    }
    const e85 = Math.max(0, Math.min(addGal, (targetEthanol - low) * plan.totalGal / (pumpE85 - pump91)));
    // Round the total once so the two pump quantities add up at the displayed precision.
    const e85Units = Math.round(e85 * PUMP_UNITS_PER_GALLON);
    plan.gal91 = (totalUnits - e85Units) / PUMP_UNITS_PER_GALLON;
    plan.galE85 = e85Units / PUMP_UNITS_PER_GALLON;
    return plan;
}

module.exports = { LITRES_PER_US_GALLON, CAPACITY_GAL, FUEL_DECIMALS, sliders, gallons, tankPercent, planFill };
