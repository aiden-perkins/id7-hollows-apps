# Coding Inspector for iDrive 7

Explore the settings in an 8 Series coding read, plan a change, and see which control units and bytes it would affect. The starting point is the G15 M850i. The [coverage matrix](CODING_INSPECTOR_COVERAGE.md) tracks the wider G14, G15, G16, F91, F92 and F93 family.

**This version reads the car and saves drafts on the device.** It cannot apply coding, flash an ECU, clear faults, register a battery or run an actuator. A saved draft remains a proposal. An exported NCD is the original file. A projected change is a JSON report.

Open **Customize → Find a setting** to look up a feature without connecting to the car. The [community guide](CODING_INSPECTOR_COMMUNITY.md) explains amber front side markers, anti-dazzle high beams, COMFORT PLUS, Assisted Driving View and other additions beyond the published list. Select a result to see its effect, the evidence for the current value and any missing requirements. **Other settings** in each category also shows unavailable entries. With a draft in progress, **Review changes** takes the top button and **Find a setting** moves to the end of the home list.

## Try a change

1. Open **Customize**. The app starts checking the car when its canvas is in the foreground. With no connection you can retry, use previously saved readings or switch to Expert.
2. Open **Doors, Windows & Mirrors** and choose **Reverse mirror tilt amount**. If the switch above it is off, follow the prompt to turn it on in the draft. With a supported mirror configuration, 59%, 60% and 63% are separate choices. A smaller percentage keeps more of the view behind you. The mirror selector needs to be on the driver's side to observe the dip.
3. Pick **60%**. The list returns to that row and shows the original and proposed values. A switch changes with one press. Selecting the original value undoes a change, including an unfamiliar original value.
4. **Review changes** follows you across categories. Reopen a row to revise it. Turning off a prerequisite asks before dropping related edits. Discard starts with **Keep changes** selected.
5. Under **Expert → Coding files → Saved settings**, open **Inspect current draft** for the projected bytes in each module. **Export current draft** saves a JSON report. A combined setting counts once even if it needs several fields or both engine controllers.

Tap a row anywhere or turn the controller and press. Dragging and turning only move the list or its focus. Tilt left for Back. Move above the list to reach Review and Back, then push up to reach the tabs. On controllers without a separate push-up event, turn one more step above the header. Push down to return to the last list row you selected. Switching tabs closes an unconfirmed picker. Press the active tab again for its main list. The **Settings** sheet controls page length on long Expert lists (24, 48 or 96 rows). Customize scrolls continuously.

### What the current value means

- **Saved** or **Last read** includes the age of the observation. Another control unit can be live at the same time. An incomplete section can be retried independently.
- **Custom value** means the reading does not have a verified preset label. The original bits remain available. **Partly enabled** means the required parts disagree.
- A **Custom** badge beside a proposal means its number comes from a documented example or scale outside the assignments listed in this revision. Pickers, switches, review and exports flag those values. A missing label on the original and a custom proposal are independent.
- A fresh matching reading retires an edit only when all its parts agree in the same check of the same identified car. A third value gives a choice between keeping the current value and rebasing the proposal. An unavailable proposal stays in review. Blocked and conflicting changes are omitted from the byte projection.
- Settings in a file, a selected folder, a recognized vehicle and an unconfirmed session have separate drafts. The app uses a device-local keyed digest of a valid VIN for matching. It never infers a particular vehicle from the module list or from its body style. Protect the data directory and treat NCDs, reports and exports as private.

## Use E-Sys files offline

Place copies in the app's `data/inbox`. The app looks one folder deep. Keep one car and one snapshot per folder. Use the full original CAFD filename, including all three revision numbers. For example,

```text
data/inbox/
  Before/CAFD_00003E52_008_010_064.ncd
  Before/CAFD_00007083_029_060_008.ncd
  After/CAFD_00003E52_008_010_064.ncd
  After/CAFD_00007083_029_060_008.ncd
```

1. Choose **Expert → Coding files → Import inbox**. Import one item or use **Import all**. A bad file leaves the other imports usable. Replacing an installed field map requires confirmation.
2. Open the module and snapshot. Choose **Open in Customize** for this file or **Customize this folder** to resolve related settings across modules. Confirm the files belong together. The folder needs one read per revision. Two engine controllers with the same revision need separate confirmed addresses, which an ordinary pair of filenames cannot establish. A deliberately selected source stays open until you select another one or choose **Check vehicle**.
3. Importing does not select a source. To compare whole sets, open each in Customize once, then use **Expert → Coding files → Saved settings → Compare saved settings**. Choose a baseline and a comparison. This compares readings with complete matching definitions and excludes drafts. Files absent from one side and settings left out are shown separately.
4. For a byte-level comparison, open a snapshot and choose **Compare with another read**. **Compare Before and After** appears where the inbox folders give an unambiguous pair. Open changed settings for their meaning and functions, changed fields for decoded values, changed FDL locations for masked values and arrays, or changed byte rows for additions and removals. Identical addressed data can still have different file hashes.

From **Compare saved settings**, choose **Compare FDL fields** for a technical comparison across the same readings. It matches identical revisions and pairs repeated controllers by their confirmed address, independent of list order. A single file on each side can be compared even when a physical position is missing. These are marked **File pair** for shared revisions. Ambiguous or unmatched files are listed under **Files left out**. Open a pair to inspect its changed fields or compare the complete files. **Export FDL comparison** includes changed field values and references. It is separate from the owner comparison export.

The library keeps a copy and verifies its SHA-256 when opening it. Removing a snapshot targets that copy and its file drafts only. The inbox original and previous exports remain in place. A Customize draft whose input disappeared can still be reviewed and removed.

## Expert tools

**Control units** distinguishes a live discovery from saved results. Open a module to inspect an available tree. **Vehicle reports** retains dated inventories, unanswered modules and head-unit settings. **Coding files** groups archived reads and imported files by module. Live reads require a matching address, SGBD, eight-byte CAF identity and complete data blocks. A matching family alone never enables built-in choices.

**Browse coding tree → Find function** searches the beginning of any word in a function name or its available explanation title. Enter an address without `0x` to find every field at that byte, even inside a long array. This also works on unnamed positions. To search several controllers at once, open **Coding files → Saved settings → Find across control units**. This searches only the selected set of readings and identifies the source of each result. Select successive letters or digits by touch or with the controller. **All matches** opens the results at any step.

**All FDL fields** includes unnamed locations, their group, mask, width, stored data and number of distinct assignments across configurations. Long arrays stay in file order. Open a value to see the whole range. The first changed byte and full list of differences are available even when two long arrays start identically.

**Listed codes** shows the read-only numeric choices found in the definition for a single-byte field. For a masked field it shows the byte that would result from each code, preserving the other bits of the stored byte. For example, a switch with mask `0x80` in a byte containing `0x82` produces `0x02` for code zero. During a comparison, the other bits come from the baseline. From a named function, use **Inspect FDL field** to reach this information.

**Check assignments** groups the actual readings by whether a complete value occurs in the exact definition. The app compares SHA-256 digests of the uppercase hex strings, including leading zeros. A single-byte field is shifted down to bit zero. An array is checked in its entirety. A listed value can come from a different configuration. It cannot establish the original value for one particular car. An unlisted value can be valid custom data. A field without fixed choices may be calculated. The draft inspector checks the combined proposal, including multiple zone edits in one table.

**Listed but excluded for G015** is a subset of listed values. It identifies codes whose factory selection rules are all explicitly false for the 8 Series Coupé. It does not attempt to resolve equipment conditions, infer the result for another body style or predict whether a control unit will accept a manual value. An unflagged code can still be inapplicable. The warning follows the field through Expert, the draft comparison and the JSON reports.

**Changed FDL locations → Interpretation** explains the likely effect and what still needs confirmation. The JSON reports include the source links. Notes from related layouts require the exact revision, address, width and mask. They supply no editable alternatives. Profile labels on 31-byte aiming tables require a match on every byte. Where multiple units share a definition, the comparison shows whether the captures identify the same physical address. Ordinary imported files can leave that unknown.

**Plan this setting** on a field with named alternatives goes directly to its file draft. **Plan settings** opens that draft at the top. A file draft is tied to the archived copy and the exact map hash. It rejects overlapping edits and checks local conditions against the original and proposed bytes. **Community** identifies candidate names transferred from matching layouts. Expert can inspect or propose the part in one file. Use Customize to check the complete decision across modules. Expert and Customize drafts are separate. If a custom map and the built-in definitions both apply, the app asks which to inspect.

### Optional field maps

An NCD can be up to 2 MiB. A `*.coding-map.json` file can be up to 256 KiB with 1 to 1,024 fields. This example uses the invented revision from the offline tests.

```json
{
  "schema": 1,
  "cafd": "CAFD_FFFFFFFE_000_000_001",
  "fields": [
    {
      "group": "Display",
      "name": "Palette",
      "address": "0x012000",
      "mask": "0x03",
      "values": { "0": "Slate", "1": "Amber" }
    }
  ]
}
```

Addresses are Motorola S-record addresses. The numeric fields use one to four bytes, a contiguous mask and `big` or `little` byte order. Values are unshifted. A field without value names is inspectable. Opaque data can only be compared at file offsets. Built-in maps and Customize require a matching S0 identifier and filename. For a known revision the internal CAF identity must match as well.

For an independently verified map, an explicit `"owner": { "id": "PART_ID", "module": "MODULE" }` can associate an otherwise missing field with an existing catalog part. The module and labels must match the catalog. Built-in fields take precedence. Imported names alone never enable a control. Only use maps you trust.

## Interior lighting

Start with **Expert → Coding files → BDC_BODY3 → 7083 snapshot → Cabin lighting setup** for the mode, layer and brightness configuration. In both archived reads, group `3073` selects layered RGB. All 48 driving-mode channels are zero and no layer is selected for those indications. An [earlier controller description](https://gizliozellikacma.com/en/bmw-g-series-bdc_body2-codes-and-descriptions-cafd-details#:~:text=AMBIENTE_FES_LAYER) associates these channels with temporary indications. The [M850i retrofit discussion](https://g30.bimmerpost.com/forums/showthread/1945866/ambient-lights-changing-by-itself?p=31762979) illustrates why a report of cycling colors alone cannot establish stock behavior. The selectable cabin presets are in the `51DD` file. Speaker colors are in the `4224` file.

Two different operations change what a preset would display. Both start from the selected file.

- **Customize → Interior & Ambient Lighting → Lighting preview** shows the upper and lower cabin zones for 11 iDrive presets. Select a preset to see each zone and its lamp value. Reassigning one zone changes its index into the existing palette. Other presets, the palette itself and the speaker colors stay unchanged.
- **Expert → Coding files → BDC_BODY3 → snapshot → Ambient color library** edits the color behind a slot. Check where the slot is used before changing it. Select all three lamp records or just the contour strips, footwells or overhead accent. Choose a named color or adjust red, green and blue individually, then **Save to draft**. Channels run from 0 to 254. **Use original file values** restores the file's own lamp values. **Use G15 reference values** loads reference colors, which can differ from that file. **Review palette** shows the projected bytes and exports the separate palette draft.

The decoder checks the `000051DD_017_072_004` revision, the library at `360A` and the profile table at `360D`. It recognizes both observed 10- and 12-slot layouts. Only the six regular cabin slots are editable in the RGB editor. An unknown, duplicate or mixed color never gets the nearest preset name. The on-screen swatches approximate the lamps. For example, BMW's calibrated cabin white has the stored triplet `90 E0 90`. The [Bimmerpost lighting discussion](https://g05.bimmerpost.com/forums/showthread/1738645/diy-change-ambient-lighting-colors-for-g05-x5-g06-x6-to-new-colors-amp-combos?p=26426459) and [8 Series manual](https://manualsfile.com/product/yvjpkrmxk.html) help explain the profile choices.

For a read-only view, open **All FDL fields** and select **Cabin lamp records** at `0x360A20` or **Cabin preset zones** at `0x360D03`. Follow **Stored color slots** to see individual lamp values, including unused slots, or **Stored preset zones** to see which index each zone selects. The [G15 interior lighting overview](https://f92.bimmerpost.com/forums/attachment.php?attachmentid=1948428&d=1543869051#page=21) describes the cabin lighting.

**Compare saved settings** and a comparison of individual files both show the stored color records separately from the owner settings. **Cabin lamp records** shows the RGB triplets, slots and linked zones. **Speaker color records** includes a change to a tag even if the three visible channels stay the same. On the two archived sets, eight cabin and six speaker records differ. Three of the speaker differences are on layers with assigned nodes. Changing one lamp record can affect more than one preset.

**Link reading lights to the cabin light button** is independent of these colors. It requests that the overhead button also control reading lights. Compare the [manual’s separate buttons](https://manualsfile.com/product/yvjpkrmxk.html) with the [related BDC flag](https://gizliozellikacma.com/en/bmw-g-series-bdc_body2-codes-and-descriptions-cafd-details#:~:text=KOPPLUNG_LESELICHT_AN_INNENLICHTTASTER). Which lamps respond on the G15 still needs a vehicle check.

### Speaker lighting

Open **Expert → Coding files → RAM → snapshot → Speaker lighting** for all 11 presets, six layers per preset and 198 tagged color words in groups `3004` and `3005`. The individual words and routes are read-only. [Bowers & Wilkins](https://www.bowerswilkins.com/en-us/about-us/collaborations/bmw.html) and the [8 Series launch document](https://www.bimmerpost.com/goodiesforyou/8/g15/pressrelease/8-series-press-release.pdf#page=10) describe the illuminated speakers. The suggested positions also draw on a [related owner report](https://www.bmwclub.ru/threads/kodirovanie-g05-delimsja-opytom.1325229/page-54). Hardware position and perceived color still need confirmation in the car.

**Plan speaker colors** appears beside that viewer for a matching `00004224_018_002_161` file with the seven-node G15 layout and compatible records. Choose a preset, a routed layer and a color from the original file. The speaker lighting mode in iDrive can override colors with white. Muting audio can turn the lights off. Select **Original** to undo. **Review speakers** shows the proposed changes, byte details and JSON export. Copying a color leaves the source layer, cabin settings, routing and all other drafts alone. The driving brightness preference is a separate control.

Choose **Match all three layers** to set the three routed layers of one preset in one save. It offers only colors available on all three. **Original** restores the complete original combination. The review counts each changed layer, so you can still revise or undo just one. A preset with an unrecognized or protected layer keeps its individual controls and omits the shortcut.

The editor checks the amplifier, controller, all 26 node slots and all 11 route entries. A complete color consists of three 16-bit words. Each offered record must occur in a recognized routed layer of this file and have a common assignment index across the three target fields. These checks limit the choices, without proving how a particular lamp will respond. The app leaves presets 2 layer 2, 6 layer 3 and 11 layer 3 alone. The first has a mixed tag, the second lacks a shared assignment for its recorded white, and the third has no alternative in the verified set. Unknown colors and inactive layers stay read-only.

For example, the first preset in the saved working file has green speaker records while its cabin zones use pink. The corresponding backup has bronze, bronze and white speaker layers and two purple cabin zones. The working file's remaining bronze-looking layer has a different tag. Copying just its RGB values would lose that distinction. The [Bimmerpost lighting discussion](https://g05.bimmerpost.com/forums/showthread/1738645/diy-change-ambient-lighting-colors-for-g05-x5-g06-x6-to-new-colors-amp-combos/page/2?p=26458987) also describes separate speaker lighting. BMW documents the [night driving preference](https://faq.bmwusa.com/s/article/FAQ-How-do-I-turn-on-and-adjust-the-ambient-lighting-in-my-BMW-0iLTV?language=en_US).

## Checking an option

**Expert → Coding files → Option guide** works without a vehicle or a file. Open a category, **Find a setting** by name, BMW function or alias, or choose **Coverage for this read**. Each entry describes its effect, requirements, supported choices and unresolved questions. Opening a function reveals its exact revision, address, mask and equipment checks. **Open in Customize** jumps to the original control when that reading still applies. **Export coverage and references** includes the source IDs, aliases, matched fields, per-choice codes and research links. It distinguishes a recognized stored value, a matching preset and the availability of a local proposal.

The [8 Series catalog](https://bimmercode.app/vehicles/g15/) and 5.2.0 Android resources establish the scope. All 105 titles match the resources, and 104 descriptions match after normalizing the five-flash ID. Cover artwork has only a title in both sources. The explanation draws on [BMW’s media description](https://www.press.bmwgroup.com/middle-east/article/attachment/T0096380EN/143467#page=45) and an [iDrive 7 owner’s USB example](https://g05.bimmerpost.com/forums/showthread/1920618/2022-x5-media-center?p=28873588). The APK's option model distinguishes grouped functions, series exclusions and software applicability. The app requests production definitions separately. The APK does not by itself verify any field or coding recipe.

Exact layouts, masks and conditional numbers were checked with Polygon's E-Sys 3.35.3 reader and the matching ISTA 4.60.13 files. The names in these stock definitions are trimmed. [Open CAFD Map](https://github.com/shamair28/OpenCAFDMap/blob/76550928254328f60bf3a98bf2a80eb68fe26751/definitions/README.md), [community recipes](https://github.com/packetpilot/bmw-f/tree/7db51ef8d1fe982a6b911da9f97ed555dd299056/cheats), owner manuals and [M850i reports](https://f92.bimmerpost.com/forums/showthread/1762210/esys-coding-m850-saunders-consolidated-coding-thread) provide separate evidence of meaning. References are bundled as text. The app makes no network requests to retrieve definitions. See [NOTICE](NOTICE) for reuse terms.

| Evidence in a choice | What it establishes |
| --- | --- |
| In definition | The exact number occurs in at least one conditional assignment for this revision. Its applicability to an individual car still depends on equipment. |
| Custom code | A documented numeric scale or example supports a local proposal outside those assignments. These choices are marked in the picker. |
| From this file | A recognized local library supplies the value, for example a particular ambient color. |
| Read-only | A value can be identified but lacks enough evidence for an owner draft. |
| Imported | The mapping came from an explicitly associated local field map. |
| Unverified | A location, choice, prerequisite or complete multi-module recipe is missing. |

The family matrix covers **105 published entries**. It records 85 with a code for every listed choice, six partial and 14 unresolved. Of the 85, **23 rely on a custom number for at least one choice**. The 459 published choice labels include 301 conditional assignments, 93 custom proposals, seven read-only labels and 58 unverified choices. These are measures of draft coverage. Equipment and physical behavior need separate checks.

Counting a multipart setting once gives 79 complete, six partial and 14 unresolved owner behaviors. Driver and passenger memory are separate controls on an individual read. The [additional catalog](CODING_INSPECTOR_COVERAGE.md#additional-controls) covers 134 behaviors, 140 controls when split by seat, plus up to 22 cabin lighting zones. These counts include entries that still need particular equipment or a matching file.

A few examples of how evidence limits the result follow.

- [Automatic steering-wheel heating](https://bimmercode.app/vehicles/g15/#AUTO_HEATED_STEERING_WHEEL_1_2) pairs the iDrive rule with the body controller's notification setting. The heated wheel and shared climate rules must also be present. The seat heating rule preserves the ventilation bits. Voice control has a separate check for the heated wheel.
- [AM radio](https://www.g20-forum.de/forum/thread/393-codierungen-was-ist-im-g2x-einstellbar-mit-den-richtigen-f%C3%A4higkeiten-codierern/?pageNo=220) checks both Americas tuner configurations. In the archived RAM layout, five new fields move 21 broadcast fields by four bytes. A transferred TV region name at `0x300206/0F` is suppressed. The corresponding [HU and RAM options](https://g20.bimmerpost.com/forums/showthread/1789488/bimmercode-expert-mode-cheat-sheet/page/29?p=32068818) have to agree.
- [Controller handwriting and map gestures](https://faq.bmwusa.com/s/article/BMW-iDrive-Operating-elements-BMW-Controller-Touchpad-V5SR7?language=en_US) require a touchpad controller. The [phone ringtone setting](https://g80.bimmerpost.com/forums/attachment.php?attachmentid=2647844&d=1626134707#page=65) needs ringtone audio from a compatible device.
- **iDrive startup screen** requests Animation or Welcome screen. **iDrive startup animation** chooses the logo. The [G-series guide](https://www.bimmerguide.de/g2x-coding-m-display-alpna-display/) identifies the two presentation codes. A [Bimmerpost discussion](https://g20.bimmerpost.com/forums/showthread/1789488/bimmercode-expert-mode-cheat-sheet/page/35?p=32650428) links the separate quick-resume cycle limit to how often an animation can appear. In Expert, search for `INSTANT_ON_MAX_LIFECYCLES`. Both archives have 80 cycles. A lower number can lead to more full starts. The app makes no promise of playback at every start.
- **Rear camera switch-off** is read-only. An [earlier coding sheet](https://f30.bimmerpost.com/forums/attachment.php?attachmentid=709393#page=3) and [corresponding manual](https://www.carmanualsonline.info/bmw-535i-2011-f10-owner-s-manual/12) support direct units there. In a [G21 trial](https://minkara.carview.co.jp/userid/266865/car/2956794/6418190/note.aspx) both distances were changed together. The exact G15 camera field has code `0E` for speed and `0A` for distance. The cutoffs need independent checks.
- **Car color in iDrive** offers nine paints from the [M850i ordering guide, page 7](https://f92.bimmerpost.com/forums/attachment.php?attachmentid=2064953&d=1559075210&stc=1#page=7). The two saved head-unit reads select Black Sapphire. Swatches are approximate. [Other screens can keep the standard car graphic](https://www.g20-forum.de/forum/thread/393-codierungen-was-ist-im-g2x-einstellbar-mit-den-richtigen-f%C3%A4higkeiten-codierern/?pageNo=168).
- **FM station information (RDS)** checks both the head unit and radio. The station must transmit information. HD Radio and automatic frequency following have their own behavior.
- The [warm-climate recipe](https://github.com/packetpilot/bmw-f/blob/7db51ef8d1fe982a6b911da9f97ed555dd299056/cheats/jokinawa.xml#L7) pairs **Rest of world** with a **−3 °C** offset on a matching climate controller. The [G20 sheet](https://g20.bimmerpost.com/forums/attachment.php?attachmentid=2580132#page=1) describes the same pair. Both fields can also be edited separately. No saved IHKA read established this car's starting values. A stronger cooling effect on the M850i remains unconfirmed. ECO PRO climate and seat settings only add menu choices.
- **Chirp on lock and unlock** only requests a locking chirp if all lids are closed. The individual controls let you keep different policies. Restore the combined choice to its original value before editing a part independently. Showing the checkbox in iDrive is a separate decision.
- Only **Normal** appears in this alarm's definition for pitch and duration. The five other relative choices use [related BMW siren durations](https://github.com/packetpilot/bmw-f/blob/7db51ef8d1fe982a6b911da9f97ed555dd299056/cheats/Botho.xml#L599-L618) and a [reported pitch range](https://www.qhyxc.com/archives/512). These custom codes have no confirmed G15 timing, frequency or vendor-equivalent mapping. The quieter and louder levels use independent numeric controls. Four named volume presets, regional siren patterns, seat belt reminder meanings and drive-ready sound style remain unresolved.
- On this DME revision, [90 and 105 Ah main battery classes](https://www.manualslib.com/manual/1802309/Bmw-G15.html?page=46#manual) require both controllers and the observed battery configuration. The adjacent type byte has no verified chemistry labels. Capacity, chemistry and [replacement registration](https://bimmerlink.app/) are separate decisions. Use the specified configuration for the installed main battery.

## Diagnostics

**Fault codes** shows results by system with each code's raw status, dictionary match and time. Unknown meanings stay unknown. An incomplete scan identifies unanswered systems. **History** reopens a recorded result. **Live data** checks engine speed, vehicle speed, coolant temperature and engine controller voltage using the documented [Mode 01 identifiers](https://obd-data.com/pids/). A missing or stale reading is labeled. Leaving Live data stops its requests.

Fault scans, vehicle inventories and draft reports are separate. If the kit reports **Stop all**, vehicle requests stop. Resume in **Settings** and retry the reading explicitly. Service functions, battery registration and component controls are outside this version.

## Offline validation

These checks use the archived M850i files and simulated transport. The car was unavailable. The files span different dates. They do not establish the current vehicle configuration or the cause of any observed change.

The saved E-Sys folders contain 14 pairs. The selected inventory matches 13 revisions. The pair for `00000FA2_002_000_000` falls outside that inventory and was left out. Of the 13 matching pairs, five are byte-for-byte identical. The comparison counts them on both sides only after checking the recorded SHA-256 values. This rule is specific to the private evidence. The app never supplies a missing file from a different reading.

**Both complete sets offer 153 local controls.** They share 155 interpretable settings and differ in 30, including 20 cabin zones. The other ten differences concern the drive-ready sound, extra hold time for the trunk key, COMFORT PLUS, ECO PRO steering and damping, amber markers, anti-dazzle, predictive bends, roundabouts and the high-beam speed threshold. A lighting profile and its individual settings can share fields. The difference count omits combined shortcuts when their individual controls already describe the changes.

Across those 13 pairs, 54 of 6,814 FDL locations differ. Several zones can share a single array and one setting can involve several ECUs. The 417 alternative choices in the working set and 416 in the full backup produced 863 file projections, including 30 two-file choices. Four more cases combine a COMFORT PLUS proposal with a startup or group preference, adding eight projections.

Those 871 projections change 947 field readings across 951 bytes, counting repeated use of a location in separate drafts. Of the proposed readings, 373 are absent from the listed choices and 330 are listed but explicitly excluded from automatic selection on G015. A change to a single color slot is checked against the entire table. The [community guide](CODING_INSPECTOR_COMMUNITY.md) explains why one camera value in a matching anti-dazzle profile still carries a warning.

The working set contributed 85,805 pairs of choices and the full backup contributed 85,394. Both selection orders gave the same result for all 171,199 pairs. The planner accepted 171,111 and blocked 88 because of dependencies or conflicting proposals.

The packaged menu check opened every entry through **Find a setting** on each complete set and with no source. It used both the touch targets and rotary selection, checked the explanation and route to Expert for unavailable settings, and returned to the original row. There were 262 entries with a recognized cabin table and 240 without a read. All nine search terms reached the intended entries in each session. The only diagnostic warning was the expected offline connection failure.

An upgrade check used the previous 0.5.0 package. It preserved all 220 earlier setting IDs and verified that each of 364 working and 363 backup single-choice drafts retained its pending state and the same proposed byte changes on the same inputs. New source readings can still cause a draft to need review.

Using the complete backup, the packaged app saved three choices together. **Amber front side markers → Off**, **Anti-dazzle high beams → Selective beams** and **COMFORT PLUS with ECO PRO options → On** survived a restart. The exported draft covered five files, 27 changed fields and 31 changed bytes. All of them matched the separate drafts. The camera reflector field and both ECO PRO flags carried G015 warnings. Discarding the draft and reopening the app restored the original display. Both runtimes left all 13 input hashes unchanged.

### Checks on distinct files

To avoid counting the same input twice, the independent reader check used one copy of each of the 21 distinct files. The reduced backup below also exercises the app with five coding files left out.

| Result | Working files | Backup files with different hashes |
| --- | ---: | ---: |
| NCDs in this evidence set | 13 | 8 |
| Published owner controls with all choices mapped | 36 | 34 |
| With some choices mapped | 3 | 3 |
| Already at the only supported value | 2 | 2 |
| Excluded by body style | 1 | 1 |
| Equipment unconfirmed | 16 | 15 |
| Matching read needed | 28 | 31 |
| Unresolved | 14 | 14 |
| Additional draft controls, including lighting zones | 114 | 107 |
| Total controls offering local drafts | 153 | 144 |
| Alternative choices decoded again after in-memory projection | 417 | 405 |
| Different setting pairs tested in both orders | 85,805 | 80,887 |
| Pairs blocked by dependencies or conflicts | 49 | 38 |
| Named Expert alternatives projected, decoded and undone | 3,586 | 3,279 |
| Of those, community name candidates | 3,139 | 2,845 |
| Expert cabin color projections across 18 lamp records | 307 | 307 |
| Expert speaker color copies across 30 eligible layers | 104 | 134 |
| Shared speaker colors checked against individual copies | 31 | 40 |

The reduced backup shares 146 interpretable settings with the working files. The same 30 settings and 54 FDL locations differ in both comparisons.

- The November 2025 inventory supplied 44 distinct revisions at 37 addresses. The app includes 540 non-system groups, 18,395 positions, checks for 57,641 conditional assignments and 7,226 candidate name records before filtering reserved names and overlaps. All 34,209 numeric codes for 13,826 single-byte fields matched the stock reader. The remaining 23,432 checks cover whole arrays.
- The stock comparison covers 21 NCDs across 13 revisions. All 12,960 field extractions agreed, including byte arrays. Of those readings 12,948 matched a listed assignment, four were unlisted and eight had no fixed choices. All four unlisted readings were the two complete cabin lighting tables in each archive. The eight pairs shared 6,146 positions. All 54 changed positions have explanations, including provisional interpretations of camera, lamp and body control fields.
- Of the listed values, 33,293 at 7,941 positions are explicitly excluded from G015 automatic selection. The 12,960 readings include 37 such values. The original readings remain visible.
- An audit of 268 curated fields across 19 revisions verified 900 listed numbers, 95 custom numbers and 402 equipment or configuration checks. Six fields have raw numbers for inspection only. These are field-level counts. A repeated guard or a setting spanning two fields contributes more than once.
- Polygon's stock E-Sys 3.35.3 reader with PSdZ 5.09.04 decoded 2,564 in-memory projections on 20 files from 12 revisions. The 2,530 trials covered 837 owner choices and combinations, 841 nonoverlapping groups of 6,865 Expert choices, 614 cabin edits and 238 speaker copies. There were 34 two-file trials. All 9,140 target readings matched. The 1,937,854 comparisons of other fields and 1,946,994 comparisons after reversal found no differences.
- The reader returned `UNKNOWN` for 1,358 proposed field values across 1,323 projections. Each was absent from the corresponding choice list. A separate reader checked the original S-record checksums, masks, changed bits and expected values independently. All 21 archive files and 13 definitions kept their original hashes. These checks establish offline decoding and reversibility only. They give no assurance that a controller will accept a change or that the physical result will match its description.
- For the three highlighted settings, both selected values and E-Sys labels agreed with the other archive at all changed targets. The marker draft reproduced five brightness values and left three other electrical differences in place. The two directions of the beam comparison each reproduced 18 fields. COMFORT PLUS reproduced four fields in each direction.
- No saved vehicle NCDs, CAFD payloads, FA, SVT, VIN or APK files are included in the app. The generated index contains locations, counts, assignment digests and selected public name candidates.

From the repository root, build with the adjacent iDrive 7 kit first. The tests use its packaged canvas controls and simulated vehicle replies.

```sh
python3 -B cmd/mgu/tools/upstream.py --root . --upstream ../idrive7-apps build coding_inspector
node --test apps/coding_inspector/*.test.cjs
CODING_INSPECTOR_JS="$PWD/dist/coding_inspector/source/javascript" node --test apps/coding_inspector/*.test.cjs
node apps/coding_inspector/coverage.cjs --check
```

For a local Store-format build, `python3 -B cmd/mgu/tools/store_build.py coding_inspector` downloads the pinned kit and verifies the source checksum. It does not upload the result. Only this app's packaged kit copy receives the tab, input, text fitting and arrow drawing changes.

The archived head unit identifies Node 8.16.2 and V8 6.2.414.78. The offline runtime check used the matching Linux Node release with the unmodified packaged app and simulated native calls. All 72 rendered screens matched the desktop run byte for byte. All 253 tests passed on the source and the packaged app under Node 18.20.4 and on the packaged app under Node 8.16.2 with a test adapter for newer Node APIs. The archive check below runs directly on both runtimes.

[The catalog checker](../../cmd/mgu/tools/inspector_sources.py) takes the saved English G15 page and extracted Android base resources. It compares section IDs, ECU and adapter requirements, every choice label, source descriptions and the separate petrol start-stop software notice. It reports drift from the reviewed text. Neither input is included in this repository’s app package.

```sh
python3 -B cmd/mgu/tools/inspector_sources.py "$G15_HTML" "$ANDROID_BASE_STRINGS_XML"
```

The optional private comparison requires a stock reader evidence directory and the associated `ncd` directory with `working` and `backup` subfolders. It checks file hashes, selected values, changes, masks and round trips on temporary memory copies. It prints counts only. With `archive-provenance.json` present, it repeats the comparison with verified identical pairs restored. Add `--pairs` to exercise every pair of choices from different available settings, check the resulting values and confirm that the order of selection makes no difference. Use `--pairs=working` or `--pairs=backup` for one set of distinct files, or `--restored-pairs` for the reconstructed backup alone.

Use `--exports` to write, hash, reopen and remove each JSON report in a private temporary directory under `out`. This catches a difference in how Node 8 advances file offsets across multiple writes. The two runtimes each checked 30 reports in 428 chunks, covering all 12,960 fields and 102 changed byte rows. The checks never replace the source files.

```sh
node apps/coding_inspector/verify-archives.cjs "$READER_EVIDENCE" "$NCD_DIRECTORY" --pairs --exports
```

[The index generator](../../cmd/mgu/tools/inspector_catalog.py) needs the private layout summaries, independent identification reports, G015 condition extracts, the pinned public Git tree, name tables and kit. It checks the bound manifests and rejects a mismatched revision or public blob. The index keeps exclusion flags without the underlying factory rules. Regenerate the matrix with `node apps/coding_inspector/coverage.cjs` when the catalog changes. Keep [the source plan](CODING_INSPECTOR_SIMPLE_MODE_PLAN.md) and [the UI plan](CODING_INSPECTOR_UI_PLAN.md) as the design references.
