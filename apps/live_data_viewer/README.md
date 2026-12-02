# live data viewer

## tabs

### driving / dynamics

#### data

| Data                                 | units                     | min | max             | need to be fast?                   | notes                                          |
| ------------------------------------ | ------------------------- | --- | --------------- | ---------------------------------- | ---------------------------------------------- |
| RPM                                  | #                         | 0   | 7000            | instant/as fast as possible (AFAP) | done                                           |
| Torque                               | lb/ft                     | 0   | 1000            | instant/AFAP                       | done                                           |
| Boost                                | psi                       | 0   | 32              | instant/AFAP                       | done                                           |
| Power                                | hp                        | 0   | 1000            | instant/AFAP                       | done                                           |
| Exhaust Valve Controller             | open/closed               | N/A | N/A             | N/A                                | done                                           |
| Coolant Temperature                  | F                         | N/A | N/A             | 1s                                 | done                                           |
| Oil Temperature                      | F                         | N/A | N/A             | 1s                                 | done                                           |
| Transmission Temperature             | F                         | N/A | N/A             | 1s                                 | done                                           |
| Battery                              | V                         | N/A | N/A             | 5s                                 | done                                           |
| G-Force Meter                        | G                         | 0   | 1.5             | instant/AFAP                       | done                                           |
| Tire Temperature                     | F                         | N/A | N/A             | 5s                                 | done                                           |
| Tire Speed                           | raw / mph                 | N/A | N/A             | instant/AFAP                       | done                                           |
| Tire Pressure                        | psi                       | N/A | N/A             | 5s                                 | done                                           |
| Front Wheel Steering Angle           | degrees                   | N/A | N/A             | instant/AFAP                       | done                                           |
| Rear Wheel Steering Angle            | degrees                   | N/A | N/A             | instant/AFAP                       | too slow                                       |
| Front Sway Bar Torque                | nm                        | -?  | ?               | instant/AFAP                       | need to check                                  |
| Rear Sway Bar Torque                 | nm                        | -?  | ?               | instant/AFAP                       | need to check                                  |
| Damper Compression Current (Comp)    | Amps                      | 0   | ?               | instant/AFAP                       | need to check                                  |
| Damper Rebound Current (Reb)         | Amps                      | 0   | ?               | instant/AFAP                       | need to check                                  |
| Transfer Case Power Distribution     | % / estimated hp          | 0%  | 100%            | instant/AFAP                       | need to check                                  |
| Rear Differential Power Distribution | hp/lb-ft/%                | ?   | ?               | instant/AFAP                       | need to check                                  |
| Front Automatic Differential Brake   | ?                         | ?   | ?               | instant/AFAP                       | needs datasource                               |
| Accelerator Pedal                    | %                         | 0   | 100             | instant/AFAP                       | jumps around all over the place - not accurate |
| Brake Pedal                          | raw / bar                 | 0   | 62 raw / 84 bar | instant/AFAP                       | testing new data source                        |
| Kickdown                             | on/off                    | N/A | N/A             | instant/AFAP                       | too slow                                       |
| Parking Brake                        | on/releasing/engaging/off | N/A | N/A             | instant/AFAP                       | done                                           |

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

| Data                          | Units   | need to be fast? | notes                                    | upstream? |
| ----------------------------- | ------- | ---------------- | ---------------------------------------- | --------- |
| Oil Temperature               | °F      | 1s               | done                                     | yes       |
| Coolant Temperature           | °F      | 1s               | done                                     | yes       |
| Transmission Temperature      | °F      | 1s               | done                                     | yes       |
| Rear Differential Temperature | °F      | 1s               | confirm it is correct/doesn't disconnect | no        |
| Charge Air Temperature        | °F      | 1s               | done                                     | yes       |
| Internal Air Temperature      | °F      | 1s               | confirm it is correct/doesn't disconnect | not both  |
| HPFP Target Pressure          | PSI     | instant/AFAP     | confirm it is correct/doesn't disconnect | yes       |
| HPFP Actual Pressure          | PSI     | instant/AFAP     | confirm it is correct/doesn't disconnect | yes       |
| Boost Target Pressure         | PSI     | instant/AFAP     | confirm it is correct/fast               | yes       |
| Boost Actual Pressure         | PSI     | instant/AFAP     | confirm it is correct/fast               | yes       |
| Oil Pressure                  | PSI     | instant/AFAP     | done                                     | yes       |
| Misfires                      | #       | same as bm3      | done                                     | yes       |
| Knocks Detected               | #       | same as bm3      | done                                     | yes       |
| Max Timing Correction         | Degrees | same as bm3      | bm3 RAM channels currently broken        | no        |
| Outside Temperature           | °F      | 1s               | confirm it is correct/doesn't disconnect | yes       |

#### ideas

*   things wanted but probably don't exist
    *   transmission oil pressure
    *   front diff oil temp
    *   transfer case oil temp
    *   charger cooler coolant temp
*   fix timing correction - wait for bm3 perfected

### settings

#### changes

*   remove the engine family setting - just get this from the car?
*   getter refresh should always be 100ms, no need for this setting
*   boost source shouldnt be selectable - keep it the same as it is
*   add 5 minutes to graph window
*   what is category order, remove this, not sure why its here
