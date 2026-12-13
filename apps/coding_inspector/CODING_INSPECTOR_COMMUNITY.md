# Community settings for the iDrive 7 8 Series

Use **Customize → Find a setting** even when the car is unavailable. The first rows include the headlights, driving modes and Assisted Driving View. **Search by name** accepts the beginning of any word in the title, common names such as `sidemarker` and `antidazzle`, control units and BMW functions. With a draft in progress, **Review changes** takes the top button and **Find a setting** moves to the end of the home list.

A row can be visible for inspection while its choices are unavailable. Open **Other settings** in a category to check missing data, equipment and remaining research. The [coverage matrix](CODING_INSPECTOR_COVERAGE.md#additional-controls) lists the choices, exact software, locations and sources. The [offline checks](README.md#offline-validation) cover the saved M850i files. Everything here is a local draft or comparison.

## Four examples from the forums

| Look for | What the two saved sets show | What remains unknown |
| --- | --- | --- |
| **Exterior Lighting → Amber front side markers** | Five US brightness levels in the backup. All five levels, both voltage codes and the LED count are zero in the working file. | An ordinary E-Sys file does not identify the physical side. The actual lamp output needs a separate observation. |
| **Exterior Lighting → Anti-dazzle high beams** | The backup matches 2 of 20 fields in the F92 reference. The working files match all 20. | The files cannot show whether the beam avoids other road users. |
| **Engine & Battery → COMFORT PLUS with ECO PRO options** | The selector, iDrive menu, ECO PRO damping and ECO PRO steering all change from Off to On. | A menu entry cannot demonstrate different damper, steering or drivetrain calibration. |
| **Driving Assistance → Assisted Driving View** | The software inventory identifies the expected cluster. Neither file set contains its coding. | The active cluster values and on-screen behavior remain unknown. Search still opens the requirements. |

These files span several dates. “Backup” and “working” name the source folders. Neither is a confirmed factory baseline or a current car read.

### What changed in 0.6.0

The [coverage matrix](CODING_INSPECTOR_COVERAGE.md#additional-controls) includes 42 new settings. All 220 previous rows still appear with a matching lighting library. The working and backup sets each support a draft for 36 of the additions. The remaining six depend on the selected file.

| Customize category | New | Decisions |
| --- | ---: | --- |
| Exterior Lighting | 18 | Amber marker and anti-dazzle profiles, high-beam memory and entry speed, predictive bends, three cornering settings, rear daytime lights and their menu, illuminated grille menu and seven welcome, approach, exit and door lighting settings |
| iDrive & Infotainment | 9 | Wireless charging reminder, call merging, contact order, parked screen mirroring, quick destination entry, GPS coordinates, fuel stop suggestions, automatic time, tire reset progress |
| Engine & Battery | 6 | SPORT PLUS, the four-part COMFORT PLUS choice, SPORT, COMFORT and ECO PRO group preferences, recall of the last mode |
| Instrument Cluster & Head-Up Display | 4 | Following distance menu and symbol, sport tachometer and the Always setting |
| Seats & Seat Heating | 2 | Front ventilation menu and rear heating balance |
| Doors, Windows & Mirrors | 1 | One-touch front window closing |
| Heating & Air Conditioning | 1 | ECO PRO mirror and rear window heating option |
| Driving Assistance | 1 | Rear camera zoom for a trailer hitch |

Both sources lack a matching cluster read for three of the new HUD controls. The grille and rear heater settings fail equipment checks. The working lamp file cannot support a brightness-only restore. In the backup, the COMFORT group preference has no alternative until COMFORT PLUS is offered.

### Amber front side markers

The steady amber lights sit at the outside edges of the headlights. The passive reflector and the turn signal have different functions. For US road use, keep the required amber front side markers active. [FMVSS 108, Table I-a](https://www.law.cornell.edu/cfr/text/49/571.108) lists lamps and reflex reflectors separately.

The precise [F92 thread](https://f92.bimmerpost.com/forums/showthread/2135502/amber-sidemarker-delete?p=31492269&postcount=1) could not be retrieved during review. The channel interpretation uses independent [X3 owner evidence](https://x3.xbimmers.com/forums/showthread/1477248/bimmercode-coding-on-g01-share-you-coding-changes/page/192?p=31925160), a [related lighting discussion](https://www.supramkv.com/threads/disable-us-amber-side-marker-using-bimmercode.38664/), [public layout names](https://github.com/shamair28/OpenCAFDMap/blob/76550928254328f60bf3a98bf2a80eb68fe26751/definitions/untrimmed/transferred/raw/000043AF.tsv.gz) and the following local checks.

- ISTA identifies zero-based output 19 in the 69-byte FLM02 `D9FC` data as the side marker. Two saved left replies contain raw `03` at that position. The channel interpretation agrees with binning and temperature sensors at all 18 occupied positions across 11 outputs. FLM02X and FLM2_1 use position 23 on a longer layout.
- Both archived `000043AF_015_192_000` files have the US lamp configuration, function `08` in the lower half of `300E6A` and matching current classes. The evidence supports LM03 for this combination. It does not establish a universal meaning for function `08`.
- The draft changes the five brightness classes at `300F19–300F1D`. The backup holds `C8 BC B2 AC A6`. These are calibration codes. The two voltage thresholds at `300F23–300F24` and LED count at `30100C` stay unchanged. **US levels** requires the observed electrical setup. The working file cannot offer that restore because all three values are zero.
- Historical deployment records match the hashes of both profiles on both sides. These records establish intended destinations. Only the left has a saved diagnostic output reading. A single imported file is labeled **One file · side unknown**. With identified lamp reads, both left `0x43` and right `0x44` must qualify independently.

### Anti-dazzle high beams

[The F92 owner reference](https://f92.bimmerpost.com/forums/showthread/2088815/enabling-anti-dazzle-with-bimmercode-easy?p=30978628&postcount=5) combines several changes. Select **Compare with Selective beams · F92 reference**, open a controller, then select any row to inspect the exact reading and target in Expert. The original files remain unchanged.

| Area | What the comparison includes |
| --- | --- |
| Body controller `00001DF8_016_067_022` | Fourteen checks. Range control and basic high-beam assistance already match both references. The remaining twelve cover masking and dimming, entry speed, adaptive distribution, aim compensation, three complete calibration tables, predictive bends and roundabout lighting including two thresholds. |
| Front camera `000040F9_013_005_023` | Six checks. Region, Check Control message 3, reflector profile, sensitivity and two detection thresholds. The F92 reference selects Europe and suppresses the message. Camera region can also affect other assistance features. |
| Equipment and automatic selection | The saved vehicle order includes 5AC, 5AZ and 5AP. The 5AP restriction conflicts with automatic selection of the two body masking flags. The camera reflector value `01` is listed but excluded from automatic selection for G015 in all 21 inspected camera revisions. The draft leaves the vehicle order intact. |

The two 31-byte aim tables must match in full. A different table, unknown camera region or missing prerequisite keeps the comparison available and prevents a combined edit. The two references describe observed combinations. **Standard beams · US reference** cannot restore an unknown original configuration. The independent bend, roundabout and entry-speed settings share fields with this profile, so the app prevents competing proposals.

A [follow-up in the same discussion](https://f92.bimmerpost.com/forums/showthread.php?page=2&t=2088815) describes an indicator without the expected masking after a software update. A blue indicator or a complete match cannot establish beam behavior, safe aim or compliance with [adaptive beam requirements](https://www.nhtsa.gov/press-releases/nhtsa-allow-adaptive-driving-beam-headlights-new-vehicles-improving-safety-drivers).

### COMFORT PLUS, SPORT PLUS and memory

The [M850i example](https://f92.bimmerpost.com/forums/showthread/2154021/coding-comfort-plus-on-m850i?p=31719362&postcount=2) changes one BDC mode slot and three iDrive flags. The four-part shortcut appears alongside **Offer COMFORT PLUS** and the two individual ECO PRO settings. Choose either the combined draft or its components. SPORT PLUS separately checks its body and iDrive pair. Both saved sets already contain that pair.

The backup-to-working COMFORT PLUS comparison has four changed fields in three bytes. The selector goes from `00` to `05`. The iDrive mode menu and both ECO PRO choices go from `00` to `01`. The damping and steering flags share `0x300803`, with masks `20` and `40`. The exact head-unit definition lists both On values but excludes them from automatic selection for G015. [Owners report different impressions of the ride](https://f92.bimmerpost.com/forums/showthread.php?t=2154021).

**Driving mode at startup** and the SPORT, COMFORT and ECO PRO **group preferences** have independent meanings. The [group preference report](https://www.bimmerscene.com/showthread.php?pid=125791&tid=6656) concerns which mode appears first on a button press. A saved driver preference may take priority. A PLUS default requires the corresponding slot in the read or a complete enabling choice in the same draft.

**Remember last driving mode** requests recall after a stop. The [related coding sheet](https://g05.bimmerpost.com/forums/attachment.php?attachmentid=2775656&d=1640789206#page=1) and [public name table](https://github.com/shamair28/OpenCAFDMap/blob/76550928254328f60bf3a98bf2a80eb68fe26751/definitions/untrimmed/transferred/raw/00007083.tsv.gz) support the interval interpretation. Both files show Off. A [G15 owner on 24-03-525](https://www.cartechnology.co.uk/showthread.php?pid=678495&tid=90185) reported no effect with Always. The definition lists both recall requests and excludes both from automatic selection on G015.

### Assisted Driving View and the other cheat-sheet items

[G20 post 12](https://g20.bimmerpost.com/forums/showthread/1789488/bimmercode-expert-mode-cheat-sheet?p=27100011&postcount=12) lists a menu, navigation view and driver profile flag on a 330e. The [April sheet](https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2580132) also includes the display flag `SICHT_ABSICHT_ENABLE`. The post refers to cars built before July 2019 and the sheet specifies a software level of 2019/07 or later. Build date and software level are separate checks. The app keeps all four functions together on DKOMBI4 and checks the Active Cruise Control configuration. The saved 5AU option cannot supply the missing cluster read.

The broader [owner checklist](https://g20.bimmerpost.com/forums/showthread/1789488/bimmercode-expert-mode-cheat-sheet?p=27099788) spans several software families. The following distinctions matter on this G15.

| Owner request | Result and limits |
| --- | --- |
| Rear daytime running lights | Separate iDrive menu and rear lamp policy. The exact [8TN comparison](https://g20.bimmerpost.com/forums/showthread/2170402/yes-ok-to-coding-features-on-idrive-8-5-with-secure-coding?p=31921764) supports opposite polarity for the menu and `LIC_FEATURE_4`. Both saved sets have the menu and rear policy off. |
| Illuminated grille | The [iDrive menu](https://cartechnology.co.uk/archive/index.php/thread-86595.html) requires the body lighting flag. Both files lack that flag even though a default policy exists. The control leaves the radiator shutters alone. [8 Series owner observations](https://f92.bimmerpost.com/forums/showthread/2193716/lci-kidney-grille-conversion) and [BMW model information](https://www.press.bmwgroup.com/usa/article/detail/T0365413EN_US/the-new-2023-8-series-coupe-convertible-and-gran-coupe) describe the fitted lamps. |
| Welcome, approach and exit lighting | Unlocking, detecting a nearby key, leaving the car, driver preferences and door lights have separate controls. The parked detection interval is consistent with [BMW’s three-day example](https://bmwtechinfo.bmwgroup.com/tech_training_manual/ST1856%20General%20Vehicle%20Electronics%202018.pdf#page=42). The zero code and actual timing remain unconfirmed. |
| Phone reminder and connections | The [wireless tray reminder](https://faq.bmwusa.com/s/article/Vehicle-Interior-Wireless-charging-tray-Reminder-function-24JUM?language=en_US) is an iDrive menu choice with a body equipment check. Bluetooth phone and audio counts use the separate microphone configuration. [G15 technical information](https://f92.bimmerpost.com/forums/attachment.php?attachmentid=1948432&d=1543869051#page=18) also describes screen mirroring. |
| HUD following distance and sport displays | The iDrive menu and cluster symbol have separate checks. Sport tachometer permission, gear, shift lights and the Always menu entry are distinct. [Later owner reports](https://g20.bimmerpost.com/forums/showthread/1789488/bimmercode-expert-mode-cheat-sheet/page/34?p=32417066) disagree with the April six-flag recipe. The app preserves the two existing exit choices and avoids applying all six flags. |
| Seat climate and ECO PRO | Front seat ventilation, rear heater balance, and ECO PRO seat, cabin and glass settings check their own equipment. The saved rear heater configuration fails the balance checks. [Light and sight](https://www.carmanualsonline.info/bmw-8-series-coupe-2020-owners-manual/29) reduces mirror and rear defroster heating power. |
| Trailer zoom and camera cutoffs | The hitch zoom control requires a compatible parking system. The two reversing-camera cutoffs stay read-only. The [G21 experiment](https://minkara.carview.co.jp/userid/266865/car/2956794/6418190/note.aspx) changed three values together and [lacked Parking Assistant Plus](https://minkara.carview.co.jp/userid/266865/blog/45194689/). [Panorama View](https://g30.bimmerpost.com/forums/attachment.php?attachmentid=1590700#page=57) uses a separate camera function. |
| Other checklist items | Mirror dip, one-touch windows, running-engine horn, tailgate controls, tire readings, five flashes, volume, startup graphics, climate region, seat memory, cabin colors and speaker lighting remain searchable. Some require additional files. The [coverage matrix](CODING_INSPECTOR_COVERAGE.md) names missing choices and controller requirements. |

### Where the G20 list still has gaps

The [April sheet](https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2580132) and [June sheet](https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2618356) combine owner reports from several vehicles. These are the main limits when using them with this inventory.

- **Lane changes and automatic speed limits.** Several published recipes assume SAS2. The historical car identifies SAS3. A related menu and region code cannot establish either complete assistance function.
- **Camera behavior.** The parking controller in the sheet differs from the saved inventory. Camera cutoff units and the country-based view setting remain unresolved. Hitch zoom has its own camera requirements.
- **Coasting in COMFORT and speed correction.** A display flag cannot establish powertrain behavior or gauge calibration. Speed readout style and refresh rate are separate.
- **Speech, video and contacts.** Language preferences do not install speech assets. Parked screen mirroring and USB playback give no evidence for video, manual or contact access while driving.
- **Seat temperatures, warning sounds and panic lights.** Reported seat temperatures and hex values disagree. Reminder displays, startup chimes and driving warnings have different triggers. The panic-light caption and its named lamp also disagree. These gaps preclude a verified combined preset.

## How to interpret the evidence

Official E-Sys decoding and matching ISTA files establish layouts and conditional values. Most original BMW names are trimmed. Names can come from a matching public layout, a comparison with earlier layouts or a community report. The two available FAFP dictionaries agree on the relevant equipment mappings but differ in revision from the dictionaries declared by the three lighting definitions. A code present in a definition can still be excluded from automatic selection. An editable proposal only means the app can represent it and check the affected bits.

The [headlight mappings](headlight-map.js), [driving modes](driving-map.js), [equipment and menus](retrofit-map.js), [comfort controls](comfort-map.js), [iDrive additions](infotainment-map.js) and [other equipment](equipment-map.js) carry source links and limits. **Expert → Coding files → Option guide** exposes the locations, software and requirements without loading a car. The JSON export includes the underlying references.
