# Open G15 measurement questions

## Trip Data and Live Data Viewer

| Reading | Evidence still needed |
| --- | --- |
| GPS elevation | Trip Data accepts a valid 3D height. The October lab journals recorded heights of 5–6 m. The vertical datum is unknown, and accuracy and response over a known elevation change still need confirmation. |
| Transmission oil pressure and torque-converter temperature | Identify a live measurement for each on the fitted EGS7 gearbox. Clutch pressure adaptations are learned corrections. The available converter temperature histograms record time spent in temperature bands. |
| Cabin air and charge-cooler coolant temperatures | Identify the cabin sensor and a coolant sensor in the charge-cooler circuit on this car. Known DME temperature readings describe the charge air and the electric pump. |
| Rear-wheel toe | The rear steering controller reports an actuator angle (`2B-DB33`). Independent left and right wheel angles would need wheel-specific evidence. |
| Exhaust flap position | Both DMEs report electrical drive direction (`12-64FD` and `13-64FD`). A comparison with actual flap movement is still needed to establish the mechanical position on each bank. |

The diagnostic records named above are under `latest` in `out/other-data-evidence-1793411802398.json`. [Trip Data source notes](../apps/trip_data/sources.js) · [Live Data Viewer measurement definitions](../apps/live_data_viewer/definitions.js)

## Unresolved fields in the vehicle captures

The October 26 lab exports are in `out/mgu-lab-20261026-202547-a08b8b3e/` and `out/mgu-lab-20261026-203444-5cdfa8f3/`. Each contains a `lab-vehicle-snapshot.json` and event journals named `mgu_lab-events.jsonl` with rotated copies. The two snapshots have cumulative counts from the same session.

- **TPMS sensor IDs.** All four wheels returned unavailable values of `65534` for pressure and temperature and `65533` for target pressure. The internal TPMS provider supplied no serials, and the parked-supervision getter timed out at 1,200 ms. Mapping the four radio slots to physical wheels still needs a capture with known sensor IDs and wheel positions.
- **iDrive controller touchpad.** In the later export, the decoder labelled all 761 front-touch records as two-finger contacts. X1 took only the values 0 and 1, and Y2 stayed at 0. Known one- and two-finger contacts paired with the raw `touchpad.ZBETouchFrontSide` events would establish how the coordinates and contact count are packed.
- **Anti-roll torque.** The front and rear D6BB records contain raw values `10002` and `6` for `STAT_ISTMOM_STABI_ARS_WERT`. The field has an unsigned declaration and a documented range of ±1200 Nm. Its physical conversion remains open. D699 supplies a separately defined signed actuator torque. See `latest/25-D6BB/decoded/fields/13` and `latest/04-D6BB/decoded/fields/13` in the diagnostic capture.

## M850i combustion readings

- **Physical cylinder mapping.** Live Data Viewer assigns correction slots 1–4 on the first DME to cylinders 1–4 and the same slots on the second DME to cylinders 5–8. The BM3 export shows four changing slots per DME. Independent cylinder identification would confirm the numbering on this calibration. [Viewer mapping](../apps/live_data_viewer/bm3_feed.js)
- **Misfire counter window.** The two aggregate BM3 misfire streams reached 2 and returned to 0 in the saved log. Their counting interval, reset condition and scope across the two DMEs still need confirmation before summing them or comparing them with the per-cylinder counters. M850i Telemetry also exposes a separate knock indication per DME. Per-cylinder knock intensity would need its own mapping. [Telemetry profile](../apps/m850i_telemetry/profile.js) · [Archived BM3 export analysis](https://github.com/aiden-perkins/id7-hollows-apps/blob/8278974e5704a90b335677a0e8f315abd07f6297/docs/BM3_CHANNEL_MGU_FEASIBILITY.md#important-mapping-boundaries)
