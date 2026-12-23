# What the AquaClean exposes over Bluetooth

The Mera Comfort's BLE interface, mapped by measurement rather than
assumption. Everything below was verified against a live Mera Comfort
(RS30.0 TS206) through an ESPHome bluetooth_proxy on 2026-08-18, with the
method and timestamps kept so the claims can be checked or disproved.

Where this disagrees with prior art it says so. Two devices of the same model
family do not necessarily report the same things in the same places.

---

## Architecture

Redrawn from the electronic functional diagram in the Geberit service manual
`967.008.00.0(04)`. The facts are Geberit's; this rendering is ours.

```mermaid
flowchart TB
    subgraph bus["Function units (I²C bus, 5 V / 24 V DC)"]
        spray["Spray arm unit<br/>rotary valve · arm drive<br/>position-0 sensors"]
        dryerdrive["Dryer drive<br/>arm motor · position-0 sensor"]
        lid["Lid lever ¹<br/>lid motor · lid sensor<br/><b>lid position</b>"]
        userdet["User detection<br/>weight sensor"]
        panel["Side control panel<br/>RGB LED · buttons"]
        iface["Flush actuation interface ²<br/>voltage converter"]
    end

    main["<b>Main control</b><br/>control · Bluetooth · USB ³<br/>real-time clock · ambient temp<br/>5 V PSU · mains filter · triac · relay"]

    subgraph mains230["Mains 230 V AC loads"]
        dryerheat["Dryer<br/>fan · PTC heating · thermostat"]
        seatheat["WC seat heating ¹<br/>foil · thermostat · temp sensor"]
        odour["Odour extraction<br/>fan"]
        light["Orientation light ¹<br/>brightness sensor"]
        hotwater["Hot water preparation<br/>reservoirs · pumps · level sensors"]
        heater["Instantaneous water heater<br/>flow · temp sensors"]
    end

    grid["Mains input<br/>main switch · fuse"] --> main
    psu["24 V DC power supply"] -.-> main
    main --- bus
    main --- mains230
    remote["Remote control<br/>LCD · front and rear buttons"] -. "Bluetooth" .- main
    homey["Homey<br/>via ESPHome proxy"] -. "Bluetooth" .- main
    iface -. "optional" .- flush["Geberit flush actuation"]
```

¹ Mera Comfort only.  ² Optional interface module, sold separately.
³ Factory programming only (see below).

The point of the diagram for this app: **the lid sensor reports to the lid
lever module, which talks to the main control over the internal I²C bus.**
Homey sits on the other side of the main control's Bluetooth. Whether an
internal signal is visible from there is a separate question from whether the
hardware measures it, and for the lid, the answer turns out to be no.

---

## System parameters (`GetSystemParameterList`, procedure `0x0D`)

The app's live state. Each row below was confirmed by sending the command and
watching which index answered.

| Index | Meaning | How it was confirmed |
|---|---|---|
| 0 | User present | Followed sitting down and standing up |
| **1** | **Anal shower running** | Command sent 22:27-ish; high 68.2 s and 69.2 s across two runs |
| **2** | **Lady shower running** | Command 1 sent 22:27:48 → index 2 rose 22:27:50, high 59 s |
| **3** | **Dryer running** | Command 2 sent 22:30:04 → index 3 rose 22:30:06 |
| 4 | Descaling state | 0 idle, 1 preparing, 2 waiting, 3 running |
| 5 | Descaling minutes | Counts down during state 3; shown as "Descaling time left" |
| 6 | **Last error** | See [ERROR_CODES.md](ERROR_CODES.md) |
| 7 | Service state | Normally 0; observed as 3 once, cleared by itself. The bridge firmware of the project barloew/geberit-aquaclean-bridge-for-esp reads it as the arm cleaning status (1 shower arm, 2 dryer arm, 3 both not cleaned), which fits, and the app shows it that way |
| 8–10 | - | **Rejected with status `0x80`** on this device |
| 11–14 | Unknown | Readable, values 0 / 11 / 13 / 10, meaning not established |

Both showers and the dryer answered **two seconds after** the command, which
fits the parameter being set when the function actually starts rather than
when the command is received.

Index 4 has not been watched through a real descaling run from this app. The
four names above predate that. The bridge firmware of the project
barloew/geberit-aquaclean-bridge-for-esp reads five steps for the Mera family at the same place: 0 idle, 1 descaling 2, 2 waiting for
user 1, 3 descaling 1, 4 waiting for user 2. The app keeps its four names until
a run has been observed, shows anything else as "Unknown", and treats every
value but 0 as a run in progress: the eight-parameter read then replaces every
idle poll, so "Descaling time left" keeps counting down whatever the step is
called. A fifth name is only added once the numbers have been seen (see the
checklist below).

### This differs from other hardware

jens62's device (`HB2304EU298413`) reports the **anal shower on index 3**, and
records index 1 as *"always 0 in all monitored sessions including with user
seated and showers running"*. On this Mera Comfort index 1 is the anal shower
and index 3 is the dryer, both confirmed by command.

The app carries a device setting for exactly this (`anal_status_parameter`,
choice of 1 or 3). The measurements above are why that setting exists and why
its default is 1.

### Eight parameters per request is the safe limit

A `GetSystemParameterList` request whose parameter IDs run past the end of the
first BLE frame and into a continuation frame answers normally, and then
leaves the toilet unable to answer `GetFilterStatus` (`0x59`) at all. The
state survives reconnecting, a different client, and restarting the proxy.
Only cycling mains power on the WC clears it.

Reported by Flachzange against this same firmware in
[jens62/geberit-aquaclean#44](https://github.com/jens62/geberit-aquaclean/pull/44),
with `[0,1,2,3,4,5,6,7,12,13]` as the request that triggers it.

This app asks for `[0,1,2,3,4,5,6,7]` (eight) and `[0,1,2,3]` for the live
poll, so it stays inside the first frame and has never provoked this. That is
worth stating explicitly, because the obvious way to add a parameter is to
append it to the existing list, and that is exactly the change that breaks it.
Read anything past index 7 in a **separate request**.

The eight-parameter request is the one sent at startup and on a manual
refresh. While nobody is using the toilet it also takes the place of one idle
poll in every five minutes (every idle poll during a descaling run), because
indices 4 to 7 are what the fault alarm, the descaling countdown and the arm
cleaning status are read from, and the four-parameter live poll never sees
them.

### Indices 11–14 are not what a positional reading suggests

The `AC_STATUS_*` enumeration in the jens62 register catalogue would name
index 13 "days until next descale". It is not: `GetStatisticsDescale` returned
58 days in the same connection where index 13 read 13. Because indices 8–10
are absent on this device, positional alignment past index 7 does not hold.
Do not map these by position.

An earlier hypothesis that index 12 tracked lid position is **withdrawn**:
see below.

---

## Lid position is not exposed

The hardware measures it. The functional diagram shows a **lid sensor**
feeding a **lid position** signal into the lid lever module. It does not reach
Bluetooth.

Tested, all read-only, with the lid fully closed and fully open:

| Surface | Result |
|---|---|
| System parameters 0–14 | No index followed the lid |
| Common settings 0–14 | Lid entries are *settings* (sensor range, auto open/close), not state |
| Procedure `0x0E`, both call variants | **Byte-for-byte identical**, 61 bytes each |
| Procedure `0x07`, arg `0x0a` | **Identical**, `0100` |

Three readings (closed, open, closed again) with no difference in any of
them.

### Procedures `0x0E` and `0x07` are static

Both were listed as *"completely unknown"* in the jens62 corpus, observed once
in an Android capture during init and never decoded. They answer, and the
answer does not change with device state.

`0x0E` called with the same parameter list the official app uses
(`[1,3,4,5,6,7,8,9,10,11,12,14]`) returns 61 bytes in `[node][value]` pairs
covering nodes `01, 03–0C, 0E`. The second call (`[15]`) returns a single
short record. Neither varied across lid open, lid closed, or between sessions.

Read as: a static description of the fitted function units (versions or
capabilities), not live state. Useful to know so nobody spends another evening
on it.

---

## Profile settings: stored versus active

Profile settings are read and written **per profile** with procedures `0x53`
(read) and `0x54` (write); the payload starts with the profile id (0–4).
Profile 0 is the base settings, used when no user profile is selected.

There is a separate procedure for the **current session**: `0x08`
(`SetActiveProfileSetting`), payload `[setting_id, value_lo, value_hi]` with no
profile id. It sets the value in use right now rather than in a stored profile,
which is how the official app's sliders take effect live during a shower.

Confirmed on this device against seat heat (id 7): `0x08` is accepted with
status 0. But it is **transient**. The toilet reloads the default profile every
time the user leaves the seat and sits down again, so a `0x08` override lasts
only for the current sitting and is then wiped. Nothing over this GATT service
changes which profile is the persistent default. That is set on the toilet
itself.

The matching read is procedure `0x07`, payload `[setting_id]`, answering the
value as a little-endian 16-bit number. That is how the bridge firmware of the project
barloew/geberit-aquaclean-bridge-for-esp reads its "session" settings, and it fits the one answer recorded
here (`0x07` with argument `0x0a` returned `01 00`, see above: session setting
10 is the system flush switch, and it was on). The earlier note in this file that
the active setting cannot be read back was written before that connection was
made.

Practical consequence: a "use profile N" automation could only ever apply for
the current session, and would have to fire right after the user is detected.
Nothing here can switch the toilet's default profile, so the app does not expose
a profile-switch action. What it does expose is the Flow action "Set a level
for the current visit", which writes one level with `0x08` and reads it back
with `0x07`.

## Taken from the bridge firmware, not yet measured here

Everything above was measured on the toilet. The three things below were not:
they come from the source of the
bridge firmware of the open source project
[barloew/geberit-aquaclean-bridge-for-esp](https://github.com/barloew/geberit-aquaclean-bridge-for-esp),
which lists them for the Mera Comfort. The app uses them defensively. Each
request waits 2.5 seconds instead of the usual 8, a refusal (status `0x80`, or
a flow-control error frame), a time-out with the link proven alive, or an
answer of the wrong shape counts against that request only, and after three in
a row the request is left alone for a week. A request that ends in a dropped
link is judged by the status poll after it: if that one works, the request was
the problem and it counts the same. Nothing that was measured depends on any of
them, and two of them are only read and logged for now (see below).

| Request | Payload | Answer | Used for |
|---|---|---|---|
| `0x49` statistics counter | `[index]` | little-endian uint32, index not echoed | Lifetime counters: 3 shower, 6 lady shower, 12 dryer, 13 odour extraction, 18 users |
| `0x07` session setting | `[setting_id]` | little-endian uint16 | Setting 0: is odour extraction switched on for this visit |
| `0x51` / `0x52` / `0x0B` common setting 0 | as the other common settings | 0 soft, 1 medium, 2 hard | Water hardness |
| `0x51` / `0x52` / `0x0B` common setting 5 | as the other common settings | 0 off, 1 on | Odour extraction run-on |

The counters are read once an hour while nobody is using the toilet, in a
connection of their own that replaces one idle poll, logged, and shown under
Device information. They do not touch the app's own counting: the tiles count
the uses the polling sees, as before. The code that would add what the toilet
counted beyond that since the previous reading exists but is **switched off**
(`STATISTICS_TOP_UP_ENABLED` in `drivers/mera_comfort/device.js`): the
firmware's source suggests the toilet counts things the app would not call a
use (it throws away timer entries of 0 seconds itself), and the totals cannot be
lowered again. Until it is switched on, each reading logs what it would have
added ("would add"). The firmware also reads usage timers (`0x4B`, pages of 25
little-endian uint16 durations) and histograms (`0x4A`); the app does not,
because the visit length is already timed from the poll and the timer pages
take several multi-frame requests to walk.

### What to check on a real Mera Comfort

1. **Counters.** After the first hour the app log has one line "AquaClean
   usage counters read from the toilet" with the five values and their raw
   bytes, and the device settings show them under Device information. Do the
   numbers look like a lifetime of use, and does each one go up by exactly one
   per visit, shower, dryer run and odour extraction? If the log instead says
   the toilet "did not answer an optional request" for `statistics`, this
   model does not have them and nothing else changes.
2. **Odour switch of the visit.** The answer is only logged for now
   (`SESSION_ODOUR_SWITCH_ENABLED` is off): the odour status goes on for every
   visit, as it always did. With "Odour extraction" switched off in the
   profile, sit down: the log line "AquaClean odour extraction for this visit"
   should say `enabled: false`; switched on, `true`. It is asked twice per
   visit, `reading: at sit-down` and `later in the visit` (ten seconds in).
   What to check: whether the first value is already the new visit's at the
   moment the seat sensor reports someone, or still the previous visit's, and
   whether the second follows a profile chosen on the remote after sitting
   down. Once both hold, switch the constant on: the odour status then waits
   for the answer at sit-down and stays off for a visit that has it off.
3. **Water hardness and run-on.** The line "Read from the toilet" under the
   two settings says for each whether it was read (with the time), was not
   answered by this toilet, or has not been read yet; until it was read, water
   hardness shows "Not read yet" instead of a value. Once read: do the two
   settings show the values the remote control shows, and does a change made
   in Homey show up on the remote? A refusal reads "did not accept ... this
   model may not have that setting".
4. **A level for the current visit.** Confirmed for the seat heat only. Does
   a shower pressure set this way change the running shower, and does the
   read-back agree?
5. **Descaling steps.** Which numbers does parameter 4 go through during a
   real descaling, from start to finish? Enable "Log every Bluetooth frame" or
   read the raw status line on the device page during a run and note each
   value with what the toilet was doing (the control panel shows the step). If
   a 4 shows up, the tile reads "Unknown" for that step while "Descaling time
   left" keeps counting; that is the cue to add the fifth state.
6. **Days until shower lock and "Descaling requested since".** Both come from
   `GetStatisticsDescale` (`0x45`), which is proven, but their meaning is the
   firmware's reading: bytes 3 and 4 as the days of grace after the descaling
   is due (the tile shows due days plus grace days), bytes 10 to 13 as the time
   of the last descaling prompt. Once per app start the log has the line
   "AquaClean descaling figures as read from the toilet" with the raw numbers.
   Compare them with what the Geberit Home app shows under descaling. If the
   second number is not a grace period, the tile is wrong and should go.
7. **Last descaling, both device types.** Compare the date under Device
   information with the Geberit Home app. The proxy path shows the toilet's
   timestamp in Homey's time zone; the bridge path shows the date as the
   firmware sends it, without shifting it. Around midnight the two can differ
   by a day, and only one of them can match the Geberit app.

## The USB port

The main control carries a USB-B connector. The service manual labels it
*"USB interface (for factory programming)"*.

It is not a service port: Geberit's own ServiceApp does firmware updates over
Bluetooth. Being USB-B it is a *device* port, so it expects a host and does
not source power: an ESP32 plugged in gets neither data nor 5 V.

Reading what enumerates is harmless. **Writing to a factory programming
interface is not**. That is the one path that can leave the main control
unusable, and it is the most expensive board in the device.

---

## Method

Everything above came from one small read-only script per question, using the
app's own transport (`lib/esphome-api.js`, `lib/aquaclean-protocol.js`) so the
results reflect what the app itself would see.

Two rules were kept throughout:

- **Reads only** for anything undocumented. The one write performed (common
  setting 12, to see whether an unmapped setting was writable) was read
  first, written, verified, and written back, with the original value
  confirmed restored.
- **Unsupported is not zero.** A parameter rejected with status `0x80` is
  recorded as rejected, never as a reading of 0. The difference matters:
  one means "the device says no such thing", the other means "the device says
  nothing is wrong".

Commands sent during confirmation were the ordinary production ones the app
already exposes: 1 lady shower, 2 dryer, 3 stop. No experimental writes.

---

## Sources

- Geberit AquaClean Mera service manual `967.008.00.0(04)`, 05-2023:
  functional diagram (p. 75), plug assignments, USB label.
- [jens62/geberit-aquaclean](https://github.com/jens62/geberit-aquaclean):
  `docs/developer/unknown-procedures.md` for the `0x0E` / `0x07` observations
  and the differing index mapping, `bluetooth_le/LE/dp_ids.py` for the
  register catalogue.
- Live measurements on this device, 2026-08-18, logged with timestamps.
