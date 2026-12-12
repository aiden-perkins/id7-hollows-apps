# live data viewer

## tabs

### driving / dynamics

#### data

| Data                               | units                     | min | max             | need to be fast?                   | source                                 | notes                   | observed min          | observed max               | observed refresh |
| ---------------------------------- | ------------------------- | --- | --------------- | ---------------------------------- | -------------------------------------- | ----------------------- | --------------------- | -------------------------- | ---------------- |
| RPM                                | #                         | 0   | 7000            | instant/as fast as possible (AFAP) | bmw function (fn)                      | done                    | 0                     | 6584                       | 10.93 Hz         |
| Torque                             | lb/ft                     | 0   | 1000            | instant/AFAP                       | bmw fn                                 | done                    | -102.15               | 558.70                     | 30.15 Hz         |
| Boost                              | psi                       | 0   | 32              | instant/AFAP                       | bmw fn                                 | done                    | 0.00                  | 29.01                      | 10.07 Hz         |
| Power                              | hp                        | 0   | 1000            | instant/AFAP                       | bmw fn                                 | done                    | -112.75               | 618.79                     | 41.07 Hz         |
| Exhaust Valve Controller           | open/closed               | N/A | N/A             | N/A                                | ecu diag                               | done                    | closed                | open                       | 0.036 Hz         |
| Coolant Temperature                | F                         | N/A | N/A             | 1s                                 | bmw fn                                 | done                    | 59.0                  | 231.8                      | 1.00 Hz          |
| Oil Temperature                    | F                         | N/A | N/A             | 1s                                 | bmw fn                                 | done                    | 32.0                  | 226.4                      | 1.00 Hz          |
| Transmission Temperature           | F                         | N/A | N/A             | 1s                                 | ecu diag                               | done                    | 60.8                  | 188.6                      | 0.91 Hz          |
| Battery                            | V                         | N/A | N/A             | 5s                                 | ecu diag                               | done                    | 11.48                 | 15.26                      | 0.19 Hz          |
| G-Force Meter                      | G                         | 0   | 1.5             | instant/AFAP                       | bmw fn                                 | done                    | 0.00041               | 1.16177                    | 20.15 Hz         |
| Tire Temperature                   | F                         | N/A | N/A             | 5s                                 | bmw fn                                 | done                    | 46                    | 109                        | 0.21 Hz each     |
| Tire Speed                         | raw / mph                 | N/A | N/A             | instant/AFAP                       | bmw fn                                 | done                    | -0.56 mph             | 101.65 mph                 | 198.99 Hz each   |
| Tire Pressure                      | psi                       | N/A | N/A             | 5s                                 | bmw fn                                 | done                    | 36                    | 44                         | 0.21 Hz each     |
| Front Wheel Steering Angle         | degrees                   | N/A | N/A             | instant/AFAP                       | bmw fn                                 | done                    | -33.978               | 33.657                     | 9.42 Hz          |
| Rear Wheel Steering Angle          | degrees                   | N/A | N/A             | instant/AFAP                       | ecu diag                               | too slow                | -2.368                | 2.365                      | 0.24 Hz          |
| Front Sway Bar Torque              | nm                        | -?  | ?               | instant/AFAP                       | ecu diag                               | too slow                | -7.665                | 6.523                      | 0.24 Hz          |
| Rear Sway Bar Torque               | nm                        | -?  | ?               | instant/AFAP                       | ecu diag                               | too slow                | -7.588                | 7.568                      | 0.23 Hz          |
| Damper Compression Current (Comp)  | Amps                      | 0   | ?               | instant/AFAP                       | ecu diag                               | too slow                | 0.003                 | 1.846                      | 0.21 Hz each     |
| Damper Rebound Current (Reb)       | Amps                      | 0   | ?               | instant/AFAP                       | ecu diag                               | too slow                | 0.003                 | 2.018                      | 0.21 Hz each     |
| Transfer Case Power Distribution   | % / estimated hp          | 0%  | 100%            | instant/AFAP                       | bmw fn (fallback ecu diag for HP only) | too slow                | F 0 hp<br>R -29.57 hp | F 300.28 hp<br>R 308.12 hp | 0.21 Hz          |
| Rear Differential Lock Torque      | Nm                        | ?   | ?               | instant/AFAP                       | ecu diag                               | too slow                | 6                     | 349                        | 0.23 Hz          |
| Front Automatic Differential Brake | ?                         | ?   | ?               | instant/AFAP                       |                                        | needs datasource        | unmeasured            | unmeasured                 | unmeasured       |
| Accelerator Pedal                  | %                         | 0   | 100             | instant/AFAP                       | bmw fn                                 | done                    | 0                     | 100                        | 9.41 Hz          |
| Brake Pedal                        | raw / bar                 | 0   | 62 raw / 84 bar | instant/AFAP                       | bmw fn (fallback ecu diag)             | testing new data source | 0.0 bar               | 41.5 bar                   | 0.23 Hz          |
| Kickdown                           | on/off                    | N/A | N/A             | instant/AFAP                       | ecu diag                               | too slow                | off                   | on                         | 0.38 Hz          |
| Parking Brake                      | on/releasing/engaging/off | N/A | N/A             | instant/AFAP                       | bmw fn                                 | done                    | off                   | on                         | 9.82 Hz          |

#### driving readiness

| Driving readout  | Display key   | Unit | Ready from | Red when |
| ---------------- | ------------- | ---- | ---------- | -------- |
| Engine oil       | oilCds        | °F   | 180        | ≥ 250    |
| Coolant          | coolantCds    | °F   | 175        | ≥ 230    |
| Transmission     | transmission2 | °F   | 130        | ≥ 220    |
| All four tires   | tyreTemp      | °F   | 80         | ≥ 140    |
| Ethanol content  | ethanolPct    | %    | 45         | > 55     |

Readings are blue below **Ready from** and use the theme's normal gauge color until **Red when** applies. Temperatures use the displayed whole degree. Ethanol uses the displayed percentage rounded to one decimal place. Held or unavailable readings use the theme's dim color.

Edit the thresholds and rebuild Live Data Viewer to apply them. `≥` includes the cutoff. `>` turns red only above it.

#### ideas

*   maybe a way to record the current drive to a file, so the ui can be remade later and added to a video
*   parking brake engage from touchscreen
*   change traction from touch screen
*   possible to write to the dynamics? sway bars, rear steering, and dampers

### car status

#### data

| Data                          | Units   | need to be fast? | source                     | notes                             | upstream? |
| ----------------------------- | ------- | ---------------- | -------------------------- | --------------------------------- | --------- |
| Oil Temperature               | °F      | 1s               | bmw fn (fallback ecu diag) | done                              | yes       |
| Coolant Temperature           | °F      | 1s               | bmw fn (fallback ecu diag) | done                              | yes       |
| Transmission Temperature      | °F      | 1s               | ecu diag                   | done                              | yes       |
| Rear Differential Temperature | °F      | 1s               | ecu diag                   | done                              | no        |
| Charge Air Temperature        | °F      | 1s               | ecu diag                   | done                              | yes       |
| Internal Air Temperature      | °F      | 1s               | ecu diag (BM3 IAT)         | done                              | not both  |
| HPFP Target Pressure          | PSI     | instant/AFAP     | ecu diag                   | confirm it is fast                | yes       |
| HPFP Actual Pressure          | PSI     | instant/AFAP     | ecu diag                   | confirm it is fast                | yes       |
| Boost Target Pressure         | PSI     | instant/AFAP     | ecu diag                   | confirm it is fast                | yes       |
| Boost Actual Pressure         | PSI     | instant/AFAP     | ecu diag                   | confirm it is fast                | yes       |
| Oil Pressure                  | PSI     | instant/AFAP     | ecu diag                   | done                              | yes       |
| Misfires                      | #       | same as bm3      | ecu diag                   | done                              | yes       |
| Knocks Detected               | #       | same as bm3      | ecu diag                   | done                              | yes       |
| Max Timing Correction         | Degrees | same as bm3      | ecu diag (BM3 RAM)         | bm3 RAM channels currently broken | no        |
| Outside Temperature           | °F      | 1s               | bmw fn (fallback ecu diag) | done                              | yes       |

#### ideas

*   things wanted but probably don't exist
    *   transmission oil pressure
    *   front diff oil temp
    *   transfer case oil temp
    *   charger cooler coolant temp
*   fix timing correction - wait for bm3 perfected

### settings

#### changes
