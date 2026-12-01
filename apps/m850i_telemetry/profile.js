'use strict';

// N63T3 / V4C9J7N6B, the saved map named in both BM3 3.21.012 CSV trailers.
// Installed BM3 3.28.002 Mobile_amd64.dll SHA-256
// 8faa56d9eaff683a3d589c54ef0536323b21ed17ff5e6f02e8d951424aa580fc.
// SHA-256 of its N63T3 JSON: 829a7e4883d82310e4e60f69852384ec1ff0d6397c6cda0d7a96b6be02111dec.
// V4C9J7N6B JSON: a5ac0ccbbeadf460d737de2135de19b85fd94f97f32f0f37b212e16d10d57a13.
// 0x12 DME8FF_R and 0x13 DME8FF_L have the same SWFL/SWFK in the owner's SVT.
// Ordinary DIDs use big endian; each ROM measurement below declares MSB_LAST.
function did(name, id, type, scale, offset, unit) {
    return { name, did: id, bytes: Number(type.slice(1)) / 8, signed: type[0] === 'i', scale, offset, unit };
}

function measurement(name, symbol, address, type, scale, unit, count) {
    return { name, symbol, address, bytes: Number(type.slice(1)) / 8, signed: type[0] === 'i',
        scale, offset: 0, unit, little: true, count: count || 1 };
}

// Current catalog default/required identifier first, equivalent selectable aliases last.
const ordinary = [
    did('Accel. Pedal', 0x480B, 'i16', 0.01220703, 0, '%'),
    did('Ambient Pressure', 0x4201, 'u16', 10 / 256, 0, 'hPa'),
    did('Boost (Pre-Throttle)', 0x4205, 'u16', 20 / 256, 0, 'hPa'),
    did('Boost pressure (Target)', 0x4AB0, 'u16', 10 / 256, 0, 'hPa'),
    did('Coolant Temp', 0x5805, 'i16', 0.1, -273.14, 'C'),
    did('Engine speed', 0x4807, 'i16', 1 / 2, 0, '1/min'),
    did('Gear', 0x5881, 'u8', 1, 0, '-'),
    did('HPFP (Target)', 0x56C1, 'u16', 0.002, 0, 'MPa'),
    did('HPFP Act.', 0x56D7, 'u16', 0.002, 0, 'MPa'),
    did('IAT', 0x580F, 'u8', 0.75, -48, 'C'),
    did('Ignition Cyl 1', 0x580E, 'i8', 191.25 / 255, 0, 'deg'),
    did('Ignition Timing 1', 0x4A49, 'i16', 1 / 10, 0, 'deg'),
    did('Ignition Timing 2', 0x4A4D, 'i16', 1 / 10, 0, 'deg'),
    did('Ignition Timing 3', 0x4A4C, 'i16', 1 / 10, 0, 'deg'),
    did('Ignition Timing 4', 0x4A4A, 'i16', 1 / 10, 0, 'deg'),
    did('Intake manifold absolute pressure measured', 0x4A2D, 'u16', 20 / 256, 0, 'hPa'),
    did('Knock detected', 0x4A36, 'u8', 1, 0, '0-n'),
    did('Lambda', 0x582C, 'u16', 16 / 65536, 0, 'lambda'),
    did('Lambda Act. (Bank 1)', 0x5889, 'u16', 16 / 65536, 0, 'lambda'),
    did('Lambda Control Factor', 0x5855, 'u16', 2 / 65536, 0, 'ratio'),
    did('Load Act. (Rel.)', 0x5804, 'u8', 100 / 256, 0, '%'),
    did('Load Target (Rel.)', 0x5813, 'u8', 0.75, 0, '%'),
    did('LTFT', 0x5807, 'u16', 2 / 65536, 0, 'ratio'),
    did('MAF', 0x5818, 'u8', 4, 0, 'kg/h'),
    did('MAP', 0x580B, 'u16', 10 / 256, 0, 'hPa'),
    did('Oil Temp', 0x5822, 'u8', 1, -60, 'C'),
    did('STFT', 0x5806, 'u16', 2 / 65536, 0, 'ratio'),
    did('Throttle Angle', 0x4600, 'i16', 0.0078125, 0, '%'),
    did('totalizer count  counts exhaust gas relevant misfires over all cylinders', 0x58DB, 'u16', 1, 0, 'count'),
    did('Transmission temperature', 0x4650, 'u8', 0.75, -48, 'C'),
    did('Vehicle Speed', 0x580D, 'i16', 0.01, 0, 'km/h'),
    did('Wastegate Duty Cycle (Bank 1)', 0x4AAB, 'u16', 100 / 65536, 0, '%'),

    did('Accel. Pedal', 0x5814, 'i16', 0.01220703, 0, '%'),
    did('Ambient Pressure', 0x5801, 'u16', 10 / 256, 0, 'hPa'),
    did('Engine speed', 0x5819, 'i16', 1 / 2, 0, '1/min'),
    did('Throttle Angle', 0x5826, 'i16', 0.0078125, 0, '%'),
    did('Vehicle Speed', 0x4AB1, 'i16', 0.01, 0, 'km/h'),
];

const ram = [
    measurement('(RAM) Boost (MAP)', 'psrg_w', 0x5001EEE8, 'u16', 5 / 64, 'hPa'),
    measurement('(RAM) Boost (Pre-Throttle)', 'pvd_w_msg', 0x50021C26, 'u16', 20 / 256, 'hPa'),
    measurement('(RAM) Boost Deviation', 'BMWtchbas_p_Dif_sw', 0x60001F4C, 'i16', 1 / 8, 'hPa'),
    measurement('(RAM) Boost Pressure (Manifold Target)', 'SwSABMW_ADD_BMWtchsp_p_Req_uw', 0x60010B7C, 'u16', 1 / 8, 'hPa'),
    measurement('(RAM) Boost Pressure (Target)', 'Pld_soll', 0x60001754, 'u16', 1 / 8, 'hPa'),
    measurement('(RAM) Boost Setpoint', 'BMWtchsp_rat_p_CmprLim_uw', 0x60001FBE, 'u16', 1 / 8192, 'ratio'),
    // The BM3 request builder at 0x1810F0492 uses the declared two bytes at the
    // base of the 30-word array. Its 3/128 degree resolution matches both logs.
    measurement('(RAM) Fuel Inj. Angle (End)', 'BMWeng_ag_InjEndActXpl_sw', 0x600035A4, 'i16', 3 / 128, 'deg'),
    measurement('(RAM) HPFP Angle (Final)', 'dwmsvd_w_msg', 0x60010F86, 'i16', 1 / 10, 'Grad KW'),
    measurement('(RAM) Ignition Timing Corr. (Total)', 'Dzw_tot_kr', 0x6000314E, 'i16', 1 / 10, 'deg'),
    measurement('(RAM) Ignition Timing Corr. Cyl.', 'Dzw_kr', 0x60003688, 'i16', 1 / 10, 'deg', 6),
    measurement('(RAM) Intake Valve Lift (Actual)', 'Hubev_ist', 0x60002F64, 'u16', 1 / 1000, 'mm'),
    measurement('(RAM) Load (Limit)', 'Rf_max', 0x600017EE, 'i16', 1 / 100, '%'),
    measurement('(RAM) Load (Target)', 'Rf_soll', 0x60002C3E, 'i16', 1 / 100, '%'),
    measurement('(RAM) Load Rf (Actual)', 'Rf', 0x60002ED0, 'i16', 1 / 100, '%'),
    measurement('(RAM) Load Rf_ist (Actual)', 'Rf_ist', 0x60002F54, 'i16', 1 / 100, '%'),
    measurement('(RAM) Pressure Ratio (Turbine)', 'Prat_turb', 0x60002C28, 'u16', 1 / 16384, 'ratio'),
    measurement('(RAM) Rel. Fill Limit (Flag)', 'BMWls_idx_rf_Max', 0x60003AD5, 'u8', 1, 'index'),
    measurement('(RAM) Torque at Clutch (Actual)', 'Mdk_ist', 0x60002A70, 'i16', 1 / 10, 'Nm'),
    measurement('(RAM) Torque at Clutch (Target)', 'Mdk_soll', 0x600028B8, 'i16', 1 / 10, 'Nm'),
    measurement('(RAM) Torque at Clutch Pre-DrivDynmcs (Target)', 'Mdk_wunsch', 0x6000272E, 'i16', 1 / 10, 'Nm'),
    // The CSV exports the full numeric status words, including bits above bit 15.
    measurement('(RAM) Torque Limit (Flag)', 'BMWtqe_st_EngTqLimdRaw', 0x50004D18, 'u32', 1, 'status'),
    measurement('(RAM) Torque Limit Active (Flag)', 'St_mdinfo_s', 0x60001550, 'u32', 1, 'status'),
    measurement('(RAM) Torque Limit Active 2 (Flag)', 'BMWtqe_st_tq_LimSrc_ul', 0x6000154C, 'u32', 1, 'status'),
    measurement('(RAM) Torque Limit Active 3 (Flag)', 'Stat_mdinfo_tqe', 0x60001554, 'u32', 1, 'status'),
    measurement('(RAM) Turbine Distribution Factor (Turbine/Wastegate)', 'BMWtchctr_rat_mf_TrbWg_uw', 0x60001F80, 'u16', 1 / 16384, 'ratio'),
    measurement('(RAM) Turbine MAF Target (After Corr.)', 'BMWtchsp_mf_CmprNorm_uw', 0x60001FC8, 'u16', 1 / 32, 'kg/h'),
    measurement('(RAM) Turbine Power (Actual)', 'BMWtchctr_pwr_Ctr_uw', 0x60001F9C, 'u16', 1 / 512, 'kW'),
    measurement('(RAM) Turbine Power (Base)', 'BMWtchctr_pwr_Pctl_uw', 0x60001FA2, 'u16', 1 / 512, 'kW'),
    measurement('(RAM) Turbine Power (D-Gain)', 'BMWtchctr_pwr_Dp_sw', 0x60001FA0, 'i16', 1 / 512, 'kW'),
    measurement('(RAM) Turbine Power (P-Gain)', 'BMWtchctr_pwr_Pp_sw', 0x60001FA4, 'i16', 1 / 512, 'kW'),
    measurement('(RAM) Vanos Exhaust (Actual)', 'wsprnwa_w_msg', 0x6001111A, 'i16', 1 / 10, 'Grad KW'),
    measurement('(RAM) Vanos Exhaust (Target)', 'wsprnwsa_w_msg', 0x6001111E, 'i16', 1 / 10, 'Grad KW'),
];

// BMW SVK_STANDARD (F101): status, count, programming date / optional fields,
// then exactly count eight-byte process-class/ID/version records.
function matchesSoftware(bytes) {
    if (bytes.length < 7) return false;
    const count = bytes[2] * 256 + bytes[3], start = bytes.length - 8 * count;
    if (!count || start < 7) return false;
    const records = new Set();
    for (let pos = start; pos < bytes.length; pos += 8) {
        records.add(Buffer.from(bytes.slice(pos, pos + 8)).toString('hex'));
    }
    return records.has('0800004963465006') && records.has('0d00007945465098');
}

function matchesCalibration(reply) {
    const count = reply[2];
    if (!count || reply.length !== 3 + count * 16) return false;
    for (let pos = 3; pos < reply.length; pos += 16) {
        const id = Buffer.from(reply.slice(pos, pos + 16)).toString('latin1').replace(/[\x00 ]+$/, '');
        if (id === 'V4C9J7N6B') return true;
    }
    return false;
}

module.exports = { ordinary, ram, matchesSoftware, matchesCalibration };
