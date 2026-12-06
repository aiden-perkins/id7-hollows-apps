'use strict';

// id is saved in solProfile and is the one-based BDC 360D profile row.
// menu follows the eleven-color CDevCarInteriorLight
// table in MGU O18_22w40.3-1-9. Numbers denote FARBAUSWAHL_n on ComfortFunctionIuK.
// The SDK names value 13 INDIVIDUALMODUS. The car supplies each slot's colors.
const PRESETS = [
    { id: 1, menu: 3, label: 'Bronze' },
    { id: 2, menu: 4, label: 'Bronze and white' },
    { id: 3, menu: 5, label: 'Orange' },
    { id: 4, menu: 6, label: 'Orange and white' },
    { id: 5, menu: 7, label: 'White' },
    { id: 6, menu: 8, label: 'Blue' },
    { id: 7, menu: 9, label: 'Blue and white' },
    { id: 8, menu: 10, label: 'Green' },
    { id: 9, menu: 11, label: 'Green and white' },
    { id: 10, menu: 12, label: 'Lilac' },
    { id: 11, menu: 'INDIVIDUALMODUS', label: 'Lilac and white' },
];

function presetFor(id) { return PRESETS.find((preset) => preset.id === id); }
function presetForMenu(menu) { return PRESETS.find((preset) => preset.menu === menu); }

module.exports = { PRESETS, presetFor, presetForMenu };
