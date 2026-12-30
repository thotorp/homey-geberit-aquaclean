# The remote control's menus

How to reach the AquaClean's own settings from the remote control: the three
everyday menus, the service menu behind them, the error-code display and the
seat and lid adjustments.

**Sources:** Geberit AquaClean Mera Comfort user manual [`966.732.00.0(05)`](https://cdn.data.geberit.com/documents/966.732.00.0_05.pdf)
for the three everyday menus, and the Geberit AquaClean Mera service manual
[`967.006.00.0(04)`](https://cdn.data.geberit.com/documents/967.006.00.0_04.pdf) pages 70 to 72 for the service menu. Verified on a Mera
Comfort.

---

## Getting in

The menus live on the **rear side** of the remote control, not the front. The
front side is only for daily use: shower, dryer, lid, profiles.

1. Turn the remote over and **press any button on the back** to wake the LCD
   display.
2. Move between the three main menus with the **`<left>` / `<right>`** arrow
   keys:
   - `[Basic settings]`
   - `[Profile settings]`
   - `[Care and maintenance]` ← the lid calibration and the error code live here
3. Step through the items inside a menu with the **`<up>` / `<down>`** arrow
   keys.

Three things worth knowing before you start:

- **Holding `<up>` for more than 2 seconds** jumps back to `[Basic settings]`
  from anywhere.
- **The display switches off after 30 seconds** to save the battery. Anything
  half-finished is left half-finished.
- **To save a change you must run the menu through to the end**, until the
  main menu appears again. Walking away mid-menu discards the change.

## Where things are in [Care and maintenance]

The items come in a fixed order. Answering `no` to a prompt moves on to the
next one, so you can page through to the one you want:

| # | Display | What it is |
|---|---|---|
| 1 | `Next descaling in ddd days` | Days remaining |
| 2 | `Descale device now?` | Starts descaling (needs descaling agent) |
| 3 | `Descaling completed` | Confirmation that descaling finished |
| 4 | `Filter replaced?` | Resets the ceramic filter counter |
| 5 | `Show device info?` | Model, article number, **serial number**, commissioning date |
| 6 | **`Error message`** | **The fault code (see below)** |
| 7 | `Demonstration mode` | Showroom mode |
| 8 | **`Set WC lid?`** | **The lid calibration (see below)** |

## Reading the error code

Item 6, `Error message`, shows a code as four characters, e.g. `040B`.

The manual is explicit: *"An error code is displayed only in the event of an
error."* No error, nothing shown.

This is the same value the Homey app reads over Bluetooth as system parameter
6, and the app just shows it as a decimal number alongside the hex form. `040B`
on the remote is `1035` in the raw protocol; both mean the spray arm drive has
lost its position reference.

What each code means is in [`ERROR_CODES.md`](ERROR_CODES.md): all 149 of
them, with the cause and the repair measure from the service manual.

## The service menu

Documented, but only in the **service** manual: [`967.006.00.0(04)`](https://cdn.data.geberit.com/documents/967.006.00.0_04.pdf) page 70.
It is absent from the user manual, which is why it looks hidden.

**To open it:**

1. Go to the **`[Care and maintenance]`** main menu with the `<left>` /
   `<right>` arrows on the rear of the remote.
2. **Hold the `<Lady shower>` and `<Odor extraction>` buttons together for
   2 seconds.** The display changes to **`Service`**.
3. Step through the items with `<up>` / `<down>`.

**Settings here save themselves.** The manual is explicit: *"Settings are
saved automatically when the menu is changed"* (page 71): a change is stored as
soon as you move to the next item. This is the opposite of the everyday menus,
where you must run the menu to the end or lose the change. There is no
confirmation step and no way to back out.

### What is in it

| On the display | What it does |
|---|---|
| `Show device info?` | Model, article number, serial number, commissioning date, **manufacturing date**, **firmware version**, **operating hours**, descaling cycles, days since last descaling and last descaling prompt |
| `Error message` | The fault code (same value as in `[Care and maintenance]`) |
| **`Calibrate WC lid?`** ¹ | **Calibrates the lid** |
| **`Set WC lid?`** → `WC lid position` ¹ | Sets the lid position |
| `Set shower arm?` → `Shower arm offset` | Shifts the spray arm's rest position |
| `Set dryer arm?` → `Dryer arm offset` | Shifts the dryer arm's rest position |

¹ Marked *"Model: Geberit AquaClean Mera Comfort"*.

The two arm offsets exist for a specific reason, given on page 69: after
reassembly both arms should sit **slightly retracted into the ceramic bowl**
so the nozzles stay clean. If a nozzle looks like it protrudes further than it
used to after service work, this is the adjustment for it, not a fault.

The device info page is the fuller one: operating hours, firmware version and
manufacturing date appear here and nowhere else on the remote.

## Calibrating the WC lid

**There are two different adjustments of the lid.** The service menu above
calibrates it (`Calibrate WC lid?`) and sets its position (`Set WC lid?`). The
`[Care and maintenance]` menu has a `Set WC lid?` too, which sets the opening
angle. Calibrating and setting the angle are not the same routine.

Which of them the protocol's commands 33–36 drive is **UNVERIFIED**. The
reference implementation names them `START_LID_CALIBRATION`,
`LID_OFFSET_INCREMENT`, `LID_OFFSET_DECREMENT` and `LID_OFFSET_SAVE`, which
reads like a stepwise offset adjustment rather than this menu's single
`Set WC lid?` prompt, but the naming is inherited from another project and
has been wrong before.

What follows describes the `[Care and maintenance]` route from the user
manual.

1. Page down to **`Set WC lid?`**
2. Answer **`yes`**
3. The display shows **`WC lid position`** and the lid moves to its current
   set position
4. Adjust the opening angle, then run the menu through to the end so the value
   is stored

**When to use it.** The user manual lists exactly one symptom for this:

> *"The WC lid touches the wall: WC lid set incorrectly → Set the opening
> angle of the WC lid."*

So it is a fit adjustment for the room, not a repair. There is no
factory-correct number: the right angle is the one where the lid stays open
on its own, clears the wall and the cistern, and does not need pushing.

**Do not push the lid past its set top position by hand.** It reads as
travel beyond the learned endpoint and the lid closes itself. Repeatedly
forcing a motorised lid wears the drive.

**If a lid sensor is faulty, calibrate after it is replaced, not before.** The
routine measures the endpoint through that sensor, so calibrating against a
failing one stores a wrong value. Codes `050B`, `050C` and `050F` in
`ERROR_CODES.md` cover the angle sensor and lid reference faults.

## The lid routines over Bluetooth

The Homey app can set the maximum position of the lid from the device's **Repair** screen
(**Maintenance**): commands 33–36 in the AquaClean protocol (`START_LID_CALIBRATION`,
`LID_OFFSET_INCREMENT`, `LID_OFFSET_DECREMENT`, `LID_OFFSET_SAVE`). Whether
that is the `[Care and maintenance]` routine above or the service menu's is
**UNVERIFIED**; the names in the protocol match the service menu's wording
more closely.

Two warnings from experience, both now handled by the app:

- Starting the routine puts the toilet into a service state where normal
  operation stops and its own remote is locked out. Closing the repair screen
  without saving used to leave it there; the app now finishes the routine on
  the way out.
- The toilet does not report where the lid is now. It tells the stored maximum
  position (parameter 12, 0 to 19). The app shows that and works out the step you
  are at from your presses, so watch the lid, not a screen. System
  parameter `0x68`, named after the stored position, is refused with status
  `0x80` by a Mera Comfort.
- No indicator of the routine itself is known either: nothing the toilet reports
  says whether it is still in it. The app reads system parameter 7
  after every step into its log, for the record only. That parameter stayed 0 through
  the whole diagnostics run, and by the bridge firmware's reading it is the arm
  cleaning status (1 shower arm, 2 dryer arm, 3 both not cleaned; see
  [PROTOCOL.md](PROTOCOL.md)), which is how the device page shows it. A 3
  after "Save position" therefore means two arms are due for cleaning, not that
  the save failed.

The remote is the more reliable route. The app's version exists for the case
where the remote is not to hand.

One more piece of evidence on which routine this is: the bridge firmware of the
project [barloew/geberit-aquaclean-bridge-for-esp](https://github.com/barloew/geberit-aquaclean-bridge-for-esp),
whose entity list follows the device definitions of the Geberit Home app, names
commands 33 to 36 "Adjust lid opening angle", "Save lid opening angle", "Lid opening
angle larger" and "Lid opening angle smaller", and has a separate command 11,
"Calibrate lid". That points at commands 33 to 36 being the opening angle of the
`[Care and maintenance]` route, and command 11 the calibration. It is still not
confirmed on a toilet.

What was measured on the author's Mera Comfort (August 2026) fits that. The service
menu shows two entries for the lid there: one calibrates it, one sets it. Running the
calibration rewrote system parameter 12 from 16 to 9 without a position being chosen;
setting the top position afterwards moved it to 11. The Geberit Home app has only the
second one, as "Maximum lid position" with a Start button.

The app offers both from its repair screen (**Maintenance**): commands 33 to 36
as "Maximum lid position" and command 11 as "Calibration of the lid".

## Related

- [`ERROR_CODES.md`](ERROR_CODES.md): every fault code, cause and measure
- Geberit AquaClean Mera Comfort user manual [`966.732.00.0(05)`](https://cdn.data.geberit.com/documents/966.732.00.0_05.pdf)
- Geberit AquaClean Mera service manual [`967.006.00.0(04)`](https://cdn.data.geberit.com/documents/967.006.00.0_04.pdf): the service menu
  (pages 70 to 72), the arm-offset rationale (page 69), and the fault tables and
  repair procedures behind the codes
