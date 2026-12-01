# live data viewer

## current problems/things to change

- test

## tabs

### driving / dynamics

#### data

| Data                                 | units                     | min | max             | need to be fast?                   | status                  | notes                                          |
| ------------------------------------ | ------------------------- | --- | --------------- | ---------------------------------- | ----------------------- | ---------------------------------------------- |
| RPM                                  | #                         | 0   | 7000            | instant/as fast as possible (AFAP) | keep upstream           | done                                           |
| Torque                               | lb/ft                     | 0   | 1000            | instant/AFAP                       | keep how it is/upstream | done                                           |
| Boost                                | psi                       | 0   | 32              | instant/AFAP                       | keep how it is/upstream | done                                           |
| Power                                | hp                        | 0   | 1000            | instant/AFAP                       | keep upstream           | done                                           |
| Exhaust Valve Controller             | open/closed               | N/A | N/A             | N/A                                | keep upstream           | done                                           |
| Coolant Temperature                  | F                         | N/A | N/A             | 1s                                 |                         | done                                           |
| Oil Temperature                      | F                         | N/A | N/A             | 1s                                 |                         | done                                           |
| Transmission Temperature             | F                         | N/A | N/A             | 1s                                 |                         | done                                           |
| Fuel Tank                            | Gal/%                     | N/A | N/A             | 5s                                 |                         | done                                           |
| Battery                              | V                         | N/A | N/A             | 5s                                 |                         | done                                           |
| G-Force Meter                        | G                         | 0   | 1.5             | instant/AFAP                       |                         | done                                           |
| Tire Temperature                     | F                         | N/A | N/A             | 5s                                 |                         | done                                           |
| Tire Speed                           | raw / mph                 | N/A | N/A             | instant/AFAP                       |                         | done                                           |
| Tire Pressure                        | psi                       | N/A | N/A             | 5s                                 |                         | done                                           |
| Front Wheel Steering Angle           | degrees                   | N/A | N/A             | instant/AFAP                       |                         | done                                           |
| Rear Wheel Steering Angle            | degrees                   | N/A | N/A             | instant/AFAP                       |                         | too slow                                       |
| Front Sway Bar Torque                | nm                        | -?  | ?               | instant/AFAP                       |                         | need to check                                  |
| Rear Sway Bar Torque                 | nm                        | -?  | ?               | instant/AFAP                       |                         | need to check                                  |
| Transfer Case Power Distribution     | % / estimated hp          | 0%  | 100%            | instant/AFAP                       |                         | need to check                                  |
| Rear Differential Power Distribution | hp/lb-ft/%                | ?   | ?               | instant/AFAP                       |                         | need to check                                  |
| Front Automatic Differential Brake   | ?                         | ?   | ?               | instant/AFAP                       |                         | needs datasource                               |
| Accelerator Pedal                    | %                         | 0   | 100             | instant/AFAP                       |                         | jumps around all over the place - not accurate |
| Brake Pedal                          | raw / bar                 | 0   | 62 raw / 84 bar | instant/AFAP                       |                         | testing new data source                        |
| Kickdown                             | on/off                    | N/A | N/A             | instant/AFAP                       |                         | too slow                                       |
| Parking Brake                        | on/releasing/engaging/off | N/A | N/A             | instant/AFAP                       |                         | done                                           |

#### temperature readiness

| Driving readout  | Display key   | Ready from (°F) | Red from (°F) |
| ---------------- | ------------- | --------------- | ------------- |
| Engine oil       | oilCds        | 180             | 250           |
| Coolant          | coolantCds    | 175             | 230           |
| Transmission     | transmission2 | 130             | 220           |
| All four tires   | tyreTemp      | 80              | 140           |

Readings are blue below Ready, match the theme's main gauges from Ready up to the red cutoff, and turn red at the cutoff. The thresholds apply to the displayed whole-degree temperature. Held or unavailable readings are gray.

To change these display defaults, edit the two temperature columns and rebuild Live Data Viewer. Use whole degrees Fahrenheit in ascending order for each reading.

#### ideas

*   maybe a way to record the current drive to a file, so the ui can be remade later and added to a video
*   parking brake engage from touchscreen
*   change traction from touch screen
*   look into adaptive dampers data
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

### settings

#### changes

*   remove the engine family setting - just get this from the car?
*   getter refresh should always be 100ms, no need for this setting
*   boost source shouldnt be selectable - keep it the same as it is
*   add 5 minutes to graph window
*   what is category order, remove this, not sure why its here

ill have u try a few things first before we meet up, prolly not gonna work but its worth a shot

first thing is have you tried connecting/searching for updates at a different real world location? could just be bad cellular at ur house or smth
next I would make sure data is on, go to Apps -> All Apps -> System settings -> Data Privacy - make sure "No service" isn't selected
lastly, go to Apps -> Vehicle -> Vehicle status -> Check Control - is there anything here? send photo if possible

if none of those work i have more things I can try with ista in person with my laptop, i can do it remotely but yeah u need a windows laptop & enet cable

lmk if u do just want to meet up

