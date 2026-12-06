'use strict';

// id is saved in solProfile. menu follows the eleven-color CDevCarInteriorLight
// table in MGU O18_22w40.3-1-9. Numbers denote FARBAUSWAHL_n on ComfortFunctionIuK.
// The SDK names value 13 INDIVIDUALMODUS. The car supplies each slot's colors.
const PRESETS = [
    { id: 1, menu: 3, label: 'Bronze', primary: '#b97637' },
    { id: 2, menu: 4, label: 'Bronze and white', primary: '#b97637', secondary: '#eaf1ff' },
    { id: 3, menu: 5, label: 'Orange', primary: '#f56c28' },
    { id: 4, menu: 6, label: 'Orange and white', primary: '#f56c28', secondary: '#eaf1ff' },
    { id: 5, menu: 7, label: 'White', primary: '#eaf1ff' },
    { id: 6, menu: 8, label: 'Blue', primary: '#397ef6' },
    { id: 7, menu: 9, label: 'Blue and white', primary: '#397ef6', secondary: '#eaf1ff' },
    { id: 8, menu: 10, label: 'Green', primary: '#32cc79' },
    { id: 9, menu: 11, label: 'Green and white', primary: '#32cc79', secondary: '#eaf1ff' },
    { id: 10, menu: 12, label: 'Lilac', primary: '#b179f4' },
    { id: 11, menu: 'INDIVIDUALMODUS', label: 'Lilac and white', primary: '#b179f4', secondary: '#eaf1ff' },
];

function presetFor(id) { return PRESETS.find((preset) => preset.id === id); }

module.exports = { PRESETS, presetFor };
