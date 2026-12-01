'use strict';

// DME8FF_R v55 SG_FUNKTIONEN maps these diagnostic readings to the exact
// measurement labels in bootmod3's V4C9J7N6B catalog. Scale/offset convert
// the big-endian DID payload to the given source unit on the responding DME.
// Diagnostic resolution and sampling time can differ from a direct RAM read.
module.exports = [
    // pvd_w_msg. Both identifiers encode absolute charge pressure in hPa.
    { name: '(RAM) Boost (Pre-Throttle)', did: 0x4205, bytes: 2, signed: false, scale: 0.078125, offset: 0, unit: 'hPa' },
    { name: '(RAM) Boost (Pre-Throttle)', did: 0x57C1, bytes: 2, signed: false, scale: 0.078125, offset: 0, unit: 'hPa' },
    // dwmsvd_w_msg. Pump delivery angle in crankshaft degrees.
    { name: '(RAM) HPFP Angle (Final)', did: 0x5745, bytes: 2, signed: true, scale: 0.1, offset: 0, unit: 'Grad KW' },
    // wsprnwa_w_msg and wsprnwsa_w_msg. Actual and requested exhaust cam spread.
    { name: '(RAM) Vanos Exhaust (Actual)', did: 0x452C, bytes: 2, signed: true, scale: 0.1, offset: 0, unit: 'Grad KW' },
    { name: '(RAM) Vanos Exhaust (Target)', did: 0x452A, bytes: 2, signed: true, scale: 0.1, offset: 0, unit: 'Grad KW' },
];
