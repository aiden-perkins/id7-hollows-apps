# live data viewer

## tabs

### driving / dynamics

#### data

| Data                               | units                     | min | max             | need to be fast?                   | source                                 | notes                   |
| ---------------------------------- | ------------------------- | --- | --------------- | ---------------------------------- | -------------------------------------- | ----------------------- |
| RPM                                | #                         | 0   | 7000            | instant/as fast as possible (AFAP) | bmw function (fn)                      | done                    |
| Torque                             | lb/ft                     | 0   | 1000            | instant/AFAP                       | bmw fn                                 | done                    |
| Boost                              | psi                       | 0   | 32              | instant/AFAP                       | bmw fn                                 | done                    |
| Power                              | hp                        | 0   | 1000            | instant/AFAP                       | bmw fn                                 | done                    |
| Exhaust Valve Controller           | open/closed               | N/A | N/A             | N/A                                | ecu diag                               | done                    |
| Coolant Temperature                | F                         | N/A | N/A             | 1s                                 | bmw fn                                 | done                    |
| Oil Temperature                    | F                         | N/A | N/A             | 1s                                 | bmw fn                                 | done                    |
| Transmission Temperature           | F                         | N/A | N/A             | 1s                                 | ecu diag                               | done                    |
| Battery                            | V                         | N/A | N/A             | 5s                                 | ecu diag                               | done                    |
| G-Force Meter                      | G                         | 0   | 1.5             | instant/AFAP                       | bmw fn                                 | done                    |
| Tire Temperature                   | F                         | N/A | N/A             | 5s                                 | bmw fn                                 | done                    |
| Tire Speed                         | raw / mph                 | N/A | N/A             | instant/AFAP                       | bmw fn                                 | done                    |
| Tire Pressure                      | psi                       | N/A | N/A             | 5s                                 | bmw fn                                 | done                    |
| Front Wheel Steering Angle         | degrees                   | N/A | N/A             | instant/AFAP                       | bmw fn                                 | done                    |
| Rear Wheel Steering Angle          | degrees                   | N/A | N/A             | instant/AFAP                       | ecu diag                               | too slow                |
| Front Sway Bar Torque              | nm                        | -?  | ?               | instant/AFAP                       | ecu diag                               | too slow                |
| Rear Sway Bar Torque               | nm                        | -?  | ?               | instant/AFAP                       | ecu diag                               | too slow                |
| Damper Compression Current (Comp)  | Amps                      | 0   | ?               | instant/AFAP                       | ecu diag                               | too slow                |
| Damper Rebound Current (Reb)       | Amps                      | 0   | ?               | instant/AFAP                       | ecu diag                               | too slow                |
| Transfer Case Power Distribution   | % / estimated hp          | 0%  | 100%            | instant/AFAP                       | bmw fn (fallback ecu diag for HP only) | need to check           |
| Rear Differential Lock Torque      | Nm                        | ?   | ?               | instant/AFAP                       | ecu diag                               | need to check           |
| Front Automatic Differential Brake | ?                         | ?   | ?               | instant/AFAP                       |                                        | needs datasource        |
| Accelerator Pedal                  | %                         | 0   | 100             | instant/AFAP                       | bmw fn                                 | done                    |
| Brake Pedal                        | raw / bar                 | 0   | 62 raw / 84 bar | instant/AFAP                       | bmw fn (fallback ecu diag)             | testing new data source |
| Kickdown                           | on/off                    | N/A | N/A             | instant/AFAP                       | ecu diag                               | too slow                |
| Parking Brake                      | on/releasing/engaging/off | N/A | N/A             | instant/AFAP                       | bmw fn                                 | done                    |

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
