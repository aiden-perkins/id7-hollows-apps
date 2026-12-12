# Coding Inspector UI plan

Open directly to **Customize**. A driver who wants the passenger mirror to tilt a little less should be able to choose **Doors, Windows & Mirrors (BDC_BODY3) → Reverse mirror tilt amount → 60%**. The list returns to the same row, now showing **80% → 60%**. The driver can adjust another setting, review the change, or reopen the picker and choose 80% to undo it.

The English name tells an owner where to go. The ECU name in parentheses tells someone familiar with BMW coding which control unit is involved. Both people use the same screen.

This is the proposed iDrive 7 experience. The [Simple Mode coverage plan](CODING_INSPECTOR_SIMPLE_MODE_PLAN.md) describes how to establish which functions and choices each car supports. Today's [planner](planner.js) saves local drafts for individual coding files and exports them. The combined vehicle draft, Diagnostics tab, and applying changes to the car are future capabilities.

## 1. Main navigation

Use the iDrive tab bar for the four destinations below, in this order. Each answers a different question.

| Tab | Owner's question | First screen |
|---|---|---|
| **Customize** | How do I change something about my car? | Familiar categories with the relevant ECU names in parentheses |
| **Expert** | What is in this module or saved file? | Control units, Vehicle reports, Coding files |
| **Diagnostics** | What is happening in the car right now? | Fault codes, Live data, Service functions, Component controls, History |
| **Settings** | How should the app behave? | App preferences provided through the iDrive kit |

- Start a fresh session in **Customize**. This is Simple Mode. Opening the app is enough to begin checking which settings are available.
- Keep the place in each tab for the session. A driver can inspect an ECU in Expert and return to the exact row they were editing in Customize.
- A tab change closes an unconfirmed picker. Keep every choice the driver already made. Returning to the active tab's main list takes one press on its tab.
- Show a destination when it has a working task. For example, introduce Diagnostics with its first usable diagnostic function and add the other rows as they become available.
- Give **Review changes** a place in Customize's header only while the current car has pending edits. The owner can reach it from any category without going back to the first screen.

## 2. Customize home

### The first screen

Use the available width for one list with a large touch target per row. The following example shows the first five complete rows on a connected M850i. The selected tab and focused row use the current iDrive theme.

~~~text
  Customize          Expert          Diagnostics          Settings

  M850i                                                       Done

  Doors, Windows & Mirrors                          (BDC_BODY3)  ›
  Exterior Lighting                           (BDC_BODY3, FLM2)  ›
  Interior & Ambient Lighting                       (BDC_BODY3)  ›
  iDrive & Infotainment                                (HU_MGU)  ›
  Audio & Sound                                   (RAM, HU_MGU)  ›
~~~

The car name identifies whose settings are on screen. When the model is unknown, use **Vehicle settings**. A short connection message may occupy the same space while the car is being checked. Once current values are available, the message clears. The list keeps its position throughout. **Done** closes the app at the root. Inside a category, **Back** returns to the list with the category still selected.

Use the normal bright label for the English name. Render the parenthesized ECU names in the kit's smaller, dimmer value style, just before the navigation arrow. Keep both on the same line. Tapping the name, ECU text, or arrow opens the same list. A driver who recognizes a code can scan the right-hand column straight down.

### Full category order

The examples use module names from the M850i's [saved vehicle inventory](</home/solid/files/car/m850i svt actual.xml>). Treat these category assignments as illustrations. Derive the actual list from the car's installed modules and the choices verified for them. Keep the order below as categories become available.

| Category as shown to the owner | What belongs here |
|---|---|
| **Doors, Windows & Mirrors** (BDC_BODY3) | Locking behavior, remote window operation, mirror folding, passenger mirror tilt in reverse |
| **Exterior Lighting** (BDC_BODY3, FLM2) | Welcome lights, exterior light delays, headlight behavior, turn-signal options |
| **Interior & Ambient Lighting** (BDC_BODY3) | Interior brightness, ambient colors, and separate lighting zones where supported |
| **iDrive & Infotainment** (HU_MGU) | Startup appearance, volume pop-up, cover artwork, visible iDrive menu options |
| **Audio & Sound** (RAM, HU_MGU) | Sound profiles, audio adjustments, and cabin sound preferences |
| **Instrument Cluster & Head-Up Display** (DKOMBI4) | Gauge layouts, information in the cluster, and information projected onto the windshield |
| **Seats & Seat Heating** (SM2, BDC_BODY3) | Seat position preferences, heating and ventilation memory, automatic seat heating |
| **Heating & Air Conditioning** (IHKA4) | Climate preferences, automatic climate behavior, and steering-wheel heating rules |
| **Alarm & Lock Sounds** (FZD2) | Audible lock confirmation, tone duration, and volume |
| **Trunk & Tailgate** (HKFM2) | Remote and interior button behavior, opening preferences, and closing sounds |
| **Engine & Battery** (DME_BAC2) | Available engine preferences, battery type, and capacity |
| **Driving Assistance** (SAS3, KAFAS4) | Supported assistance displays, parking preferences, and related driver options |

### How the ECU labels adapt

1. **Start with the settings available in the category.** Collect the actual module names behind those settings. For example, if only the body controller supplies the available exterior lighting options, show **Exterior Lighting (BDC_BODY3)**. Add **FLM2** when a supported lighting choice uses it.
2. **Keep a useful English grouping even when the same ECU appears several times.** The body controller can own both windows and lighting. Someone looking for window controls should never need to browse a long list called Body Domain Controller.
3. **Combine related ECUs.** A setting involving the head unit and body controller appears once. List the primary ECU first, then others in a stable order. If the names exceed the available width, keep complete names that fit, append an overflow count such as **(IHKA4, BDC_BODY3 +1)**, and show the full set under the category title. Preserve the English label first.
4. **Deduplicate identical module names.** Two seat modules produce one **SM2** in the category label. Inside the list, use **Driver's seat** and **Passenger seat** wherever the settings can differ. Expert can distinguish individual module addresses.
5. **Give every setting one editing location.** Keep the lock sound and its duration together under **Alarm & Lock Sounds**. If a related door setting depends on that sound, let its prerequisite message jump directly to the existing control. Back returns to the door setting.
6. **Distinguish missing equipment from a delayed response.** Omit a category when it has no supported features on this car. Keep previously available categories in place while their modules reconnect. A fresh result must never put a different action under a finger or the rotary selection.

## 3. Inside a category

Keep the same layout from one category to the next. The title tells the owner where they are. The left side of each row describes a behavior. The right side shows the current setting, a proposed change, or a brief reason the setting needs attention.

~~~text
  Doors, Windows & Mirrors                 Review changes (2)   Back

  Fold mirrors when locking                                       On
  Unfold mirrors when unlocking                                   On
  Mirror folding delay                                   0.5 seconds ›
  Tilt passenger mirror in reverse                                On
  Reverse mirror tilt amount                              80% → 60% ›
~~~

In this example, the other edit is in a different category. The header counts the whole vehicle draft. The on-screen **On** and **Off** examples represent the kit's switches.

### Choosing the right control

| Kind of choice | Interaction | Example |
|---|---|---|
| Two clear states | Tap the row or press the controller to change the draft. Repeat to undo. | **Fold mirrors when locking** |
| Several named choices | Show the current value and an arrow. Open a radio list focused on the current or proposed choice. | **Confirmation sound duration** with Short, Normal, Long, or Very long |
| A number with supported steps | Use the same radio list with units on every choice. Preserve the exact available steps. | **Reverse mirror tilt amount** can include 59%, 60%, and 63% as distinct choices. |
| A behavior requiring several settings | Present a single owner choice. Explain the combined effect if it matters to the decision. | **Automatic steering-wheel heating** covers its required head-unit and body-controller settings. |
| A choice that needs another setting | Keep the dependent row beside its prerequisite. Use its value area for the next action. | **Turn on mirror tilt first** takes the owner to the switch. |
| A value still being read | Show **Checking…**. Keep the other rows usable. | A delayed response from one seat leaves the other seat's controls available. |

Selecting a value closes the picker and restores the exact row and scroll position. Back cancels the open picker. Selecting the original value clears that edit. With a long list of percentages, opening at the selected value saves a trip through all the smaller numbers.

For example, reopening the mirror picker after a draft edit should bring the proposed 60% into focus. The selected radio mark stays at 60% while the driver turns the knob to inspect other choices. Only a press changes the draft.

~~~text
  Reverse mirror tilt amount                                    Back
  Set the mirror selector to the driver's side.

  59%                                                              ○
  60%                                                              ●
  63%                                                              ○
  70%                                                              ○
  71%                                                              ○
~~~

This is a scrolled portion of the available choices. Mark 80% as **Original** in its normal place in the list. When a saved value is unfamiliar, display **Custom value** and keep it available as the original. Never round it to the nearest preset.

### Wording and explanations

- Use everyday verbs and objects. Prefer **Fold mirrors when locking** to **Comfort folding activation** and **Show volume pop-up** to **VOLUME_POPUP_DISPLAY**.
- Put related controls next to each other. Show mirror folding, unfolding, and delay together. Keep the reverse tilt switch and tilt amount together. Use distinct labels for front and rear seats.
- Explain a condition where it matters. The reverse tilt picker can say **Set the mirror selector to the driver's side.** A driver can then tell why the mirror might stay still even with the setting enabled.
- If a selection adds an option to iDrive, name that result clearly. **Show lock sound setting in iDrive** and **Play a sound when locking** have different effects and can be changed independently where supported.
- Use one short line for information that affects a decision. Keep technical names, addresses, raw values, and file details in Expert. Mention additional ECUs in a feature explanation only when they clarify a dependency.

### Handling dependencies

Apply the owner's proposed choices to the list immediately. Turning on reverse tilt makes its amount selectable in the same visit. If the owner later switches tilt off with a pending amount edit, explain that the amount depends on tilt and offer **Keep tilt on** or **Turn off and remove amount change**. Preserve unrelated edits.

For a combined feature, show one row and count one change. If one required module is temporarily unavailable, identify the missing part in plain English and offer **Retry**. If the car reports a mixture of states, show **Partly enabled** and explain what remains before offering a complete choice. A mixed result must never look like a confirmed On or Off.

## 4. Review changes

### What happens after the first edit

Save the choice locally. Once it is saved, show **Review changes (1)** in the header and a brief **Draft saved on this device** message. Keep the driver on the setting. Reserve space for the header action so the rows stay put.

- A changed switch shows the proposed position and a small **Was on** or **Was off**.
- A changed value shows the original and proposed values together, such as **80% → 60%**.
- Editing the same feature repeatedly updates its single review entry. Changing 80% to 60% and then 50% leaves **80% → 50%**.
- Remove the review button when the count reaches zero. Switching tabs, going Back, or closing the app preserves saved choices.
- If saving fails, restore the last saved selection and show **Couldn't save this change. Try again.** Keep the other edits and the previous count.

### The review screen

~~~text
  Review changes                                                Back
  M850i · Saved on this device

  Reverse mirror tilt amount                              80% → 60% ›
  Show volume pop-up                                       On → Off ›
  Welcome lights                                           Off → On ›

  Discard changes
~~~

List only pending edits. Keep their order stable as the owner makes adjustments. Selecting a row opens that feature's control with its proposed value selected. Mark the original choice so the owner can remove a single edit. For an on/off change, offer the two explicit choices with the original marked. Return to the same review row afterward, or the nearest remaining row if it disappeared.

**Back** returns to the screen that opened review. Place **Discard changes** below the edits, outside the initial focus. Ask once whether to remove all edits for this vehicle, with **Keep changes** focused first. Removing the final edit returns to the originating list. Keep the original values and saved reports available.

### Returning to a saved draft

| What the car reports | What the driver sees |
|---|---|
| The original value is still present | Restore the proposed change and review count. |
| The car already matches the proposal | Clear that pending edit after a fresh, verified reading. |
| The car has a third value | Show **Car now** and **Your choice** side by side. Offer **Keep car value** or **Keep my choice**. Show the new comparison before proceeding. |
| The same vehicle cannot be confirmed | Keep the draft attached to its original vehicle. Show its saved date and allow inspection under the original source. |
| One setting is no longer available | Keep the proposal visible in review, explain what changed, and allow removal. Other edits remain usable. |

### When applying changes is supported

Introduce **Apply changes** on the review screen once the vehicle operation works end to end. Keep the distinction between a saved draft and a confirmed vehicle change visible throughout.

1. Show the vehicle, the number of owner choices, and any effect the owner should expect, such as an iDrive restart. Give one final confirmation for the batch.
2. During the operation, show meaningful progress in plain language and prevent a second submission. If the app reopens during an interruption, recover the status of the existing operation first.
3. Use **Applied** only for confirmed results. A partial result might say **2 changes applied · 1 needs attention**. Keep the outstanding choice visible with its specific next action.
4. If the result is uncertain, offer **Check again** before a retry. A combined feature stays open until all of its required settings agree.

## 5. Connection and empty states

Start discovery in the foreground on launch. Show useful information as it becomes available and prioritize the category the driver opens. Keep the normal Customize path free of manual scans, file selection, and version questions.

| Situation | Message or action | Behavior |
|---|---|---|
| First visit | **Checking vehicle…** | Show known categories as they become available. Let the owner enter ready sections while other values load. |
| Returning with saved information | **Last read Dec 9, 3:20 PM** | Show the saved source and refresh in place. Keep the timestamp visible until the displayed values are current. |
| One section fails to load | **Couldn't read the passenger seat. Retry** | Keep the driver's seat available. Retry only the affected section. |
| Offline with a known car | **Saved settings · Dec 9** and **Retry connection** | Allow inspection and local drafts from a matching saved source. Reconcile those choices with the car before any future application. |
| Offline with no usable settings | **Couldn't connect to the car** and **Retry connection** | Show a single recovery action. Expert remains available for local files. |
| Connected with no supported choices | **No supported settings found for this car** | Offer **View control units** in Expert. Keep this state distinct from a connection failure. |
| Interrupted by another iDrive screen | Return to the previous list and focused row | Resume the relevant check when the app is visible. A late result from the old screen cannot open a new page or change the current selection. |

## 6. Expert

Give Expert three starting points. The technical tools follow the selected control unit, report, or file. A driver opening a stored comparison can do so without starting a vehicle scan.

| Destination | First screen | Actions after selection |
|---|---|---|
| **Control units** | Friendly module names with BMW identifiers, plus a clear live or saved source indicator | Open a supported coding tree, inspect functions and their values, and drill down to raw data when needed. Distinguish repeated modules by position or address. |
| **Vehicle reports** | Previous inventories by date, newest first, with **Read vehicle** for a fresh report | Inspect the recorded head-unit settings and the modules that answered at the time. Preserve partial results and their original timestamps. |
| **Coding files** | Archived coding files grouped by module, plus **Import inbox** | Browse a coding tree, compare compatible reads, plan settings, inspect file details, export, or remove the archived copy. |

This gives each of the [seven current menu actions](main.js) a destination. **Saved vehicle reads** becomes the report list. **NCD library** becomes the file list. **Compare reads** starts with the selected file as the original and asks for a compatible comparison. Preserve the existing shortcut for an unambiguous Before and After pair. **Plan settings** opens the selected file's draft directly.

Keep imported files and vehicle captures visibly distinct. An old file's draft stays with that file. In Expert, show technical identifiers when they help distinguish two otherwise similar entries. Put file hashes, byte ranges, and projected bytes one level deeper. Confirm removal of an archived copy and identify exactly which copy will be removed.

## 7. Diagnostics and Settings

### Diagnostics

Use a task list so the owner can start with the problem they are trying to understand. Each destination should lead directly to a working action.

| Destination | First useful result |
|---|---|
| **Fault codes** | A scan summary grouped by affected system. Opening an item shows the plain-English meaning, code, module, and recorded status. Show which systems could not be checked. |
| **Live data** | Available readings with names, values, and units. Mark a stale or missing reading explicitly. |
| **Service functions** | Supported jobs with their purpose and requirements. Battery replacement registration belongs here. Battery type and capacity belong in Customize. |
| **Component controls** | Supported temporary actions with visible current status and a clear way to stop or exit the action. |
| **History** | Previous diagnostic scans and outcomes by date. Keep the original time and source visible when reopening one. |

Diagnostic actions have their own results and history. They do not contribute to the Customize review count. Keep a diagnostic scan with unanswered modules distinct from a completed scan with no faults.

### Settings

Use the kit's Settings sheet for app preferences. The existing **Rows per browser page** choice belongs to long Expert lists. Keep its 24, 48, and 96 row choices and the saved preference. Customize uses continuous scrolling. A person changing mirror behavior should never encounter a page number, file path, or display preference.

## 8. Touch, rotary control, and layout

Use the upstream iDrive kit's [canvas sheets and shared controls](../../../idrive7-apps/kit/runtime/sheet.js) and [input routing](../../../idrive7-apps/kit/runtime/display.js). Preserve the existing [canvas navigation](menu.js) across supported renderer layouts. The same row performs the same action with either input.

| Task | Touch | Rotary controller |
|---|---|---|
| Navigate a list | Drag vertically. A drag scrolls without selecting a row. | Turn to move focus. Keep the focused row fully visible. |
| Open or toggle | Tap anywhere on the row. | Press once. Turning alone never changes a value. |
| Pick a value | Tap a radio row. | Open on the selected value, turn to the desired choice, then press. |
| Go back | Tap **Back**. | Tilt left while in the list or picker. |
| Review edits | Tap **Review changes**. | Reach **Review changes** as the first header action above the list, then press. |
| Switch tabs | Tap the destination. | Move to the top header control, push up to the tab bar, turn and press. Push down to return to the list. |

### Visual details

- On the 1600 × 520 canvas, use the kit's 46-pixel top area, 66-pixel rows, 8-pixel gaps, and 40-pixel side margins. The normal header leaves space for five complete rows. Let the kit use additional height when available.
- Use the current theme for background, selection, and contrast. The existing 28-pixel primary label and 26-pixel secondary value give the English category name priority. Keep the navigation arrow in a consistent column.
- Reserve room for the value, unit, and arrow before fitting a long label. Keep paired labels distinguishable by putting **Driver**, **Passenger**, **Front**, or **Rear** early. Keep complete ECU identifiers together.
- Make pending edits visible through words, switch position, and before-and-after values. Color can reinforce the state. The focus outline always means “the controller is here.”
- Use the shared list for scrolling rows, radio sheets for discrete choices, and a compact confirmation card for a consequential action. Keep routine progress and recoverable errors on the relevant screen.
- Restore focus by the identity of the feature. If a refreshed list loses the selected row, move to its nearest surviving neighbor. Ignore taps left over from the previous screen and repeated presses while an action is in progress.

## 9. Delivery order and acceptance criteria

| Stage | What to build | What a reviewer should be able to do |
|---|---|---|
| **Navigation** | Customize home with the English labels, dynamic ECU names, Expert destinations, and Settings | Find mirrors by their everyday name or by scanning for BDC_BODY3. Reach every existing technical tool through Expert. |
| **Common choices** | One switch, one discrete picker, and one dependent pair | From a ready home screen, change a switch in two selections or a percentage in three, plus scrolling. Repeat with touch alone and with the controller alone. |
| **Draft and review** | Persistent edits across categories, undo, and conflict handling | Make three edits, revise one twice, undo another, and see exactly two review entries. Leave and reopen the app without losing the choices. |
| **Catalog expansion** | Remaining supported categories, paired modules, and combined features | Find a setting shared by two modules once. Change driver and passenger settings independently. Keep a previous selection visible when another module responds late. |
| **Interrupted sessions** | Saved values, connection recovery, partial reads, and changed vehicle values | Recognize whether a value is current or saved, retry one failed section, and resolve a stale proposal without repeating unrelated work. |
| **Diagnostics and vehicle changes** | Add each working diagnostic task and the future Apply flow as their capabilities become available | Distinguish local drafts, confirmed changes, and incomplete operations. Recover a result after interruption without submitting it twice. |

For every proposed addition, identify the decision it helps the owner make or the action it lets them take. A driver should be able to open Customize, recognize the right part of the car, see the current choice, and leave knowing exactly what changed in the draft.
