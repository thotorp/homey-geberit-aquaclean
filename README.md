# Geberit AquaClean for Homey

[![Proxy firmware & install page](https://github.com/thotorp/homey-geberit-aquaclean/actions/workflows/build-firmware.yml/badge.svg)](https://github.com/thotorp/homey-geberit-aquaclean/actions/workflows/build-firmware.yml)

Control a **Geberit AquaClean** shower toilet from a Homey Pro, locally, through a
small **ESP32** board placed near the toilet. No cloud, no Geberit account, no
dependency on the Geberit Home app.

The app has two device types for the same toilet. You pick one per toilet when you
add the device:

- **AquaClean Mera Comfort (ESPHome proxy)**: the default, and this app's own work.
  A common ESP32 runs ESPHome as a Bluetooth proxy and the app speaks the Geberit
  protocol itself. Developed and verified against a real **Mera Comfort**.
- **AquaClean (ESP32-S3 bridge)**: optional and experimental. An ESP32-S3 runs the
  bridge firmware of the open source project
  [barloew/geberit-aquaclean-bridge-for-esp](https://github.com/barloew/geberit-aquaclean-bridge-for-esp),
  which speaks the Geberit protocol itself and keeps one permanent connection to the
  toilet. The app is a client for that firmware. This
  path has had **one first run on real hardware** with this app, on a Mera Comfort:
  see [Is the bridge path tested?](#faq) for what worked and what did not.

[Proxy or bridge?](#proxy-or-bridge) helps you choose. The installers:

- Proxy firmware: **<https://thotorp.github.io/homey-geberit-aquaclean/>**
- Bridge firmware (pinned build): **<https://thotorp.github.io/geberit-aquaclean-bridge-for-esp/>**

The protocol work of the proxy path builds on the
[jens62/geberit-aquaclean](https://github.com/jens62/geberit-aquaclean) project,
with corrections from testing against live hardware (see
[What was learned about the protocol](#what-was-learned-about-the-protocol)).

## Screenshots

Click to enlarge. The screenshots show the ESPHome proxy device type.

<p>
  <a href="docs/screenshots/device-controls.jpg"><img src="docs/screenshots/device-controls.jpg" alt="Device controls" width="250"></a>
  <a href="docs/screenshots/device-status.jpg"><img src="docs/screenshots/device-status.jpg" alt="Live status" width="250"></a>
  <a href="docs/screenshots/insights.jpg"><img src="docs/screenshots/insights.jpg" alt="Insights" width="250"></a>
</p>

## Proxy or bridge?

| | ESPHome proxy | ESP32-S3 bridge |
|---|---|---|
| Board | Classic ESP32, C3, C6 or S3. A **C3 or C6** is the most reliable | A dedicated **ESP32-S3 with at least 8 MB flash**. No other chip runs it |
| Firmware | ESPHome with `bluetooth_proxy`, from this project's browser installer | The bridge firmware of the project [barloew/geberit-aquaclean-bridge-for-esp](https://github.com/barloew/geberit-aquaclean-bridge-for-esp), from the pinned browser installer |
| Who speaks the Geberit protocol | This app | The firmware. The app reads and writes its ESPHome entities |
| Bluetooth link to the toilet | Short connections on demand (about 2 s, every 30 s when idle) | One permanent connection, held by the bridge |
| Status in Homey | Polled | Pushed as it happens |
| Remote control and Geberit Home app | Work between the app's short connections | Meant to connect through the bridge, after you have paired them with it once. On the one Mera Comfort this was tried on, with a test build of the firmware, the toilet refused to pair with the bridge, so the remote control could not be passed through to the toilet |
| Toilet models | Developed and verified on a Mera Comfort. Other models are untested | The firmware is validated on a Sela by its author; Mera, Tuma and Cama work through its feature discovery. AquaClean 4000 and Alba are not supported |
| User recognition by phone or watch, six profiles, welcome light, Apple Home | No | Yes, done by the firmware |
| Lid and seat calibration from Homey | Yes, in the repair screen | The lid routines of the firmware, in the repair screen, while maintenance is unlocked at the toilet |
| Run against real hardware with this app | Yes | Once, on a Mera Comfort (2026-12-22) |
| Capability ids and Flow cards | `aquaclean_*` | `aqc_*` and `bridge_*` |

If you have a working proxy and are happy with it, there is no need to change. The
bridge is for those who want the remote control, the Geberit Home app and Homey
connected at the same time, user recognition, or Apple Home. If you have a Mera
Comfort, read [Is the bridge path tested?](#faq) first: on the one first run there,
the remote control could not be passed through the bridge.

Four things to know before you choose:

- **One path per toilet, never both.** The toilet accepts a single Bluetooth
  connection, and the bridge holds it permanently. A proxy device for the same
  toilet can then no longer get through, and its retries and automatic recovery
  only disturb the bridge. Before you add a bridge, remove the proxy device from
  Homey or unplug its ESP32. Two different toilets may use different paths.
- **Nothing carries over between the two device types.** They are separate Homey
  devices with different capability ids and different Flow cards. Flows have to be
  rebuilt with the cards of the new device, the Insights history stays with the old
  device, and the device settings are not copied. To switch: add the new device,
  rebuild your Flows against it, then remove the old device.
- **The boards are not interchangeable.** An ESP32-C3, C6 or classic ESP32 cannot run
  the bridge firmware. An ESP32-S3 can run either firmware, one at a time.
- **One Homey app per bridge.** The firmware project has a Homey app of its own. Adding
  the same bridge to both apps gives you everything twice, and that combination
  is untested.

## Features

### ESPHome proxy

- Anal shower, lady shower and dryer: start, stop and toggle
- Lid open and close, odour extraction with a tunable run-on time
- Live status: who is sitting, what is running, descaling state and minutes
  left, arm cleaning status, last error (also as Homey's own problem alarm)
- The per-profile settings (shower pressure and arm position, water and dryer
  temperature, seat heat, fan power, oscillation), readable and writable, with
  each write read back from the toilet before it is reported as saved
- A level changed for the visit in progress only, the way the remote control's
  buttons do it, without touching a profile
- Maintenance: days until descaling, until the shower is locked and until the
  filter change, a filter reset, water hardness and the odour extraction run-on
- Usage counters per function, a count for today and a running total, counted by
  the app from what it sees. The toilet's own lifetime counters are read as well
  and shown under Device information; they are not added to the tiles until they
  have been checked against real use
- Error codes shown with the cause and repair measure from Geberit's manual
- Flow cards for the functions, the settings, the maintenance thresholds and a
  long-visit trigger
- A repair screen showing the current fault, signal strength and device details,
  and one for calibrating the resting position of the lid and seat
- Automatic recovery when the Bluetooth link wedges

New in 1.16 and not yet confirmed on a toilet: the arm cleaning status, the toilet's
own counters, water hardness and odour run-on as settings (the settings page says
whether each was read from the toilet), the days until the shower is locked, and the
level for the current visit (confirmed for seat heat). They come from the source of the bridge
firmware, not from a measurement here. See [docs/PROTOCOL.md](docs/PROTOCOL.md).

### ESP32-S3 bridge

This is what the firmware exposes and the app maps. On the first hardware run (one
Mera Comfort) pairing, the values and the lid were seen to work; the rest of this list
has not been confirmed on real hardware with this app.

- Anal shower, lady shower and dryer (start, stop, toggle), stop everything, lid,
  flush, odour extraction and its run-on
- The comfort settings of the visit in progress: spray intensity and arm position,
  water temperature, oscillation, seat heating, dryer temperature and intensity
- Toilet settings: automatic lid and its sensor range, the orientation light (on and
  off, the activation modes your model has, colour, brightness, run-on time, and the
  two time windows of the Sela), automatic flush, pre-flush, WC water heating, water
  hardness, accessibility mode. A Mera Comfort does not report whether the light is
  lit, so there the light's own tile follows the activation mode: on and off choose
  the modes On and Off
- Whether the odour extraction is running. The toilet does not report it, so the app
  works it out as on the proxy: from who is seated, a run-on time you can set, and the
  odour extraction button in Homey
- Status as it happens: user detected, shower and dryer running, remote control and
  Geberit Home app connected, and a Flow trigger for the buttons of the remote control
- User recognition: who was recognized and who is seated, per profile, with the signal
  strength of each linked device
- What the base settings and each of the six profiles store, from Flow cards and from
  the repair screen
- Maintenance, while it is unlocked at the toilet: descaling (start, continue,
  cancel), arm cleaning, unlocking the shower, the filter reset
- A repair screen that opens on the status: the current fault in words, the health of
  the bridge, whether it reaches the toilet, and the toilet's model, article and
  serial number, firmware, production and commissioning date
- The lid routines of the firmware, from the repair screen only and while maintenance
  is unlocked: the opening angle of the lid and the lid calibration
- The toilet's own statistics (lifetime counters, durations, descalings), day counters
  derived from them, and threshold cards for descaling, filter change and long visits
- The last error as text and as Homey's problem alarm, with fault triggers
- Diagnostics: toilet connected, signal, bridge health, a warning on the device while
  the bridge has no connection to the toilet, and Flow cards for a lost and a restored
  connection to the bridge
- The Apple Home switch of the firmware and its setup code
- Capabilities your toilet model does not have are removed from the device a few
  minutes after the bridge has identified the toilet
- The bridge's time zone kept equal to Homey's (a device setting, on by default)
- From the repair screen: restarting the bridge (also a Flow card), reading
  everything from the toilet again, setting the bridge's time zone to Homey's, and for
  a bridge that was moved or holds on to the wrong toilet, searching for a nearby
  toilet and rediscovering its functions

Not offered from Homey on the bridge, although the firmware has it: a few
diagnostics of the board itself, the demo mode, showing a stored device key, and
following a device that Home Assistant tracks.

## Architecture

```
ESPHome proxy
Homey Pro  ──TCP 6053──▶  ESP32 (ESPHome)       ──BLE, on demand──▶  Geberit AquaClean
           native API      bluetooth_proxy

ESP32-S3 bridge
Homey Pro  ──TCP 6053──▶  ESP32-S3 (bridge)     ──BLE, permanent──▶  Geberit AquaClean
           native API      Geberit protocol      ◀──BLE──  remote control, Geberit Home app
           (encrypted)
```

On the proxy path the app speaks the ESPHome native API with its own
implementation (plaintext protobuf) and does raw GATT through `bluetooth_proxy`.
On the bridge path it uses the app's one runtime dependency,
[`@2colors/esphome-native-api`](https://github.com/twocolors/esphome-native-api)
(MIT), for the encrypted connection, and reads the entities the firmware exposes.
Homey's own Bluetooth radio is used by neither, so the toilet only needs to be near
the ESP32, not near Homey.

Three behaviours of the proxy path worth knowing:

- **On-demand.** The toilet accepts one BLE central at a time, and its own
  remote is dead while anyone is connected. The app connects briefly (about 2 s),
  does its work and disconnects. Poll and keep-warm intervals are configurable.
- **Verified writes.** Every setting is read back before it is reported as saved.
- **Self-healing.** After repeated failures a circuit breaker restarts the proxy,
  then does a full transport reset if that does not help, and resets on the next
  success. It never factory-resets the proxy on its own.

And three of the bridge path:

- **Matched by name, in any firmware language.** ESPHome identifies an entity by its
  name only, and the firmware names its entities in the language it was built in.
  The app knows those names in all 29 firmware languages, so any language works.
- **Gated commands.** A command is refused with a reason, instead of being dropped
  silently, when the bridge has no connection to the toilet, when a shower is
  started while nobody is seated, or when a maintenance function is used while
  physical maintenance is switched off.
- **Followed by MAC address.** Homey finds the bridge by mDNS and follows it when its
  IP address changes. An address typed in the device settings is used first.

## Requirements

- Homey Pro (tested on Homey Pro 2023, firmware ≥ 12.2.0)
- A Geberit AquaClean (the table above lists the models of each path)
- For the proxy: an ESP32 running ESPHome with `bluetooth_proxy`, placed near the
  toilet. A **C3 or C6** board is the most reliable; a classic ESP32 can drop the
  link
- For the bridge: a dedicated ESP32-S3 with at least 8 MB flash, on USB power and
  2.4 GHz Wi-Fi, placed near the toilet

Aim for better than **−80 dBm** between the ESP32 and the toilet (about −60 dBm is
ideal for the bridge). Below that the link fails in confusing ways: the connection
succeeds, then GATT times out. A person sitting on the toilet costs about 13 dB,
and that is exactly when the app is used, so place the board close with clear line
of sight.

## Setup: ESPHome proxy

### 1. Flash the ESP32

Easiest path: **[flash it from your browser](https://thotorp.github.io/homey-geberit-aquaclean/)**.
Plug the board in over USB, click Install, pick the serial port and enter your
WiFi on the page. No ESPHome, Python or command line. It needs Chrome or Edge on
a computer, and works with classic ESP32, C3, C6 and S3 boards. A **C3 or C6** is
the most reliable; classic ESP32 boards have shown intermittent BLE disconnects
([jens62#48](https://github.com/jens62/geberit-aquaclean/issues/48)).

The advanced path builds the config yourself, with WiFi baked in.
[`esphome/geberit-aquaclean-proxy.yaml`](esphome/geberit-aquaclean-proxy.yaml)
is the config this app is developed against: put your `wifi_ssid` and
`wifi_password` in a `secrets.yaml` next to it, then flash. The first flash goes
over USB; later ones go over WiFi on their own.
**[docs/ESP32_SETUP.md](docs/ESP32_SETUP.md)** walks through it step by step,
per operating system, with troubleshooting.

Two details in the config are load-bearing: `connection_slots: 1` with
`active: true` (the toilet needs two-way GATT and grants one slot), and the
**restart** button (the app presses it to recover a wedged proxy; the
**clear-cache** button is only ever pressed by you, from the device settings). On an ESP32-C3, leave `web_server` and `captive_portal` off
unless the *Max Free Block* sensor stays above about 40 KB.

### 2. Connect it in Homey

1. Add a device and choose **AquaClean Mera Comfort (ESPHome proxy)**. Pairing
   asks for the proxy's address: its IP, or `geberit-aquaclean-proxy.local`,
   port **6053**. A test button confirms it before you continue. The same address
   can be changed later in the app settings.
2. Pairing then scans through the proxy and lists any AquaClean it sees. Close the
   Geberit Home app on your phone first: the toilet accepts one connection at a
   time.
3. Optional: adjust the poll intervals and the Bluetooth keep-warm window per
   device.

Give the board a fixed IP (a DHCP reservation in your router) so the app does
not lose it.

### Multiple toilets

One proxy serves one toilet. If you have more than one AquaClean, give each its
own ESP32: a toilet accepts a single Bluetooth connection at a time, and
Bluetooth does not pass through a floor well, so two toilets sharing one proxy
fight over the connection and one is usually out of range anyway. Flash a board
per toilet, then set each toilet's proxy address in its device settings under
**Bluetooth proxy**. Leave that field blank to use the app-wide proxy, so the
first toilet can keep the app-wide address and the others point at their own
board.

## Setup: ESP32-S3 bridge

The short version is below. [`firmware/README.md`](firmware/README.md) has the full
guide, and the pairing screen in Homey repeats the steps.

### 1. Check the toilet and the board

- Toilet: the firmware is validated on the **Sela**. Mera Comfort, Mera Classic,
  Tuma Comfort, Tuma Classic and Cama are supported through its feature discovery.
  The **AquaClean 4000** (it has no app and no remote control) and the **Alba**
  (Series 250, another protocol) are not supported.
- Board: an ESP32-S3 with **at least 8 MB flash**, used for nothing else. The
  installer has firmware for the M5Stack AtomS3 Lite (recommended by the firmware's
  author, and validated by him), the LilyGo T-Dongle-S3 (validated by him), the
  M5Stack AtomS3R (builds, untested on hardware) and the Seeed XIAO ESP32S3 (builds,
  not tested by the firmware's author; this app's first hardware run was on one, with
  a test build of the firmware and not with the installer's image). One bridge per
  toilet.

### 2. Flash the firmware

Open **<https://thotorp.github.io/geberit-aquaclean-bridge-for-esp/>** in Chrome or
Edge on a computer and connect the board by USB.

1. Choose **Route: Native API** (Home Assistant, Homey, ioBroker). An MQTT image
   cannot be added to Homey.
2. Choose your board and a language. Any language works: the app recognizes the
   entity names of all of them. The texts the firmware reports as values (descaling
   status, last error, bridge health) arrive in that language.
3. Press **Install** and enter your Wi-Fi in the same window. If the bridge knows no
   Wi-Fi afterwards, it opens the hotspot **AquaClean Setup**, where you can enter it.

This installer is served from a fork of the project
[barloew/geberit-aquaclean-bridge-for-esp](https://github.com/barloew/geberit-aquaclean-bridge-for-esp)
(<https://github.com/thotorp/geberit-aquaclean-bridge-for-esp>), so the firmware
build this app is developed against stays pinned.

### 3. Create the API key

Open `http://aquaclean-xxxxxx.local/setup` in a browser (the last six characters are
the end of the board's MAC address; on the hotspot it is `http://192.168.4.1/setup`).
Press **Generate random key**, copy the key, then **Save to bridge**.

The installer firmware starts in the time zone Europe/Amsterdam, and the bridge sets
the toilet's clock from it, so with the wrong zone the dates of the last and the next
descaling, and the time windows of a Sela's orientation light, are off by the
difference. Once the device is added, the app takes care of it: with the device
setting **Keep the bridge's time zone equal to Homey's** (on by default) it sets the
bridge's time zone to Homey's every time it connects, if the bridge offers that zone.
With the setting off, the repair screen **Status** shows the bridge's time zone, and
when it differs from Homey's, the button **Use Homey's time zone** sets it. You can
also set it on the bridge's web page (the same address without `/setup`, under the
time zone entry). A bridge built from your own YAML without the firmware's
`timezone.yaml` has no such entry; set the zone in that YAML.

### 4. Add the device in Homey

Add a device and choose **AquaClean (ESP32-S3 bridge)**. Homey lists the bridges it
finds on the network; pick yours or type its address, paste the key and connect.
If something is wrong, the pairing says what: nothing answers at the address, the
key is wrong or missing, the device is an ESPHome proxy and not a bridge, and so on.

### 5. Pair the bridge with the toilet, the remote control and the app

A new bridge is not yet known to the toilet. Open the device's repair screen in Homey
(in the device settings) and go to **Pairing**. It walks you through pairing the
bridge with the toilet (the toilet has to be switched off for about 30 seconds and on
again), then the remote control with the bridge, and tells you how to add the toilet
to the Geberit Home app again: the bridge opens a window of about 60 seconds for the
app on a long press of + on the remote control, once that press reaches the toilet.

The same screen has a section for **Apple Home**: the firmware's switch, the setup
code while it is on, and a link to the bridge's own page with the QR code. The Home
app warns that the accessory is not certified, which is expected. Switching Apple Home
off restarts the bridge.

On the first hardware run (a Mera Comfort, test build 1.38.0-test3 of the firmware)
this step did not succeed: the toilet refused to pair with the bridge, so the remote
control could not be passed through to the toilet. With the remote control paired with
the bridge, the bridge itself carried out the keys it knows (the anal shower, Lady shower,
spray intensity and arm position keys were seen to work; it does not know the dryer,
odor extraction and fourth profile keys). After a restart of the bridge with the
remote control still paired, the bridge lost the toilet every few seconds for eleven
minutes, until the remote control was unpaired from the bridge again. The bridge did
connect to the toilet by itself, which is the connection Homey uses.

### 6. Users and profiles (optional)

The repair screen **Users and profiles** links a phone or watch to each of the six
profiles, so the bridge recognizes its user and loads the profile. The device hands
the bridge its key once, in a two-minute window the view starts and counts down; a
key you already have can be typed in instead. The same view sets the user's name, the
welcome light and the recognition range, and shows and edits what the base settings
and each profile store, with the ranges the toilet gives.

In Flows, the stored settings have the same two cards as on the proxy, "Set [setting]
to [value] in [profile]" and "Turn [setting] on or off in [profile]", plus a condition
for each; "Link a device to [profile]" starts the two-minute window, and "A device is
linked to [profile]" says whether a profile has one. A device key (Identity Resolving
Key) is a credential: the app passes it on to the bridge and never stores, shows or
logs it, and on purpose no Flow card takes one.

### Maintenance functions

Descaling, arm cleaning, unlocking the shower and the filter reset need someone at
the toilet, so the firmware hides them until you unlock them:

1. Once: accept the notice on the bridge's own page,
   `http://<bridge-address>/maintenance`.
2. At the toilet: hold the maintenance key on the remote control. The bridge drops
   its connection for a moment and comes back with the maintenance entities. The
   first time, their tiles appear in Homey. The remote control of a Sela has that
   key. The remote control of a Mera Comfort does not, so with this firmware
   maintenance cannot be switched on there.
3. Maintenance ends after 60 minutes, with another long press of the key, with
   **Exit maintenance** on the repair screens **Status** and **Calibrate lid** or the
   **Physical maintenance** switch in Homey (which can only switch it off), or when
   the bridge restarts.

The tiles stay on the device from then on, with their history. While maintenance is
off they do nothing: a press, or a Flow card that uses one, fails with a message that
says so, and the descaling status and the minutes left show no value.

### Status and lid calibration

The repair screen of a bridge device opens on **Status**: the fault the toilet reports
(the code in Geberit's notation and what it means), the health of the bridge, whether
the bridge reaches the toilet, and the toilet's model, article number, serial number,
firmware, production date and commissioning date. "No connection to the bridge", "no
connection to the toilet" and "no error" are shown as three different things.
**Reconnect** makes the bridge list everything and send every value again.

**Calibrate lid**, for toilets with an automatic lid, has the two lid routines of the
firmware. They are maintenance functions, so the view first tells you to switch
physical maintenance on as described above and continues by itself when that is done.

- **Opening angle of the lid**: start, press **Larger** or **Smaller** while you watch
  the lid, then **Save position**. Starting puts the toilet into a service state in
  which normal operation stops and its remote control is locked until you save. If
  you close the screen before saving, Homey saves the position the lid has then. If it
  cannot (the bridge or the toilet is away, or maintenance was switched off), the
  device shows a warning and saves as soon as it can.
- **Calibration of the lid**: one command, after which the toilet calibrates the lid
  by itself. The lid can move on its own.

The toilet confirms none of this, so the view only says what was sent. Nobody may sit
on the toilet meanwhile: Homey refuses to start a lid routine while the seat is
occupied. Neither routine has a tile or a Flow card, on purpose. They have not been
run against a real toilet with this app yet.

## FAQ

**Which one should I choose?**

The proxy if you have a Mera Comfort and want the path that is verified. The bridge
if you want the remote control, the Geberit Home app and Homey connected at the same
time, automatic user recognition, six profiles or Apple Home, and you accept that it
is new and that its first run on a Mera Comfort did not get the remote control to
work through the bridge. See [Proxy or bridge?](#proxy-or-bridge).

**Can I use the proxy and the bridge for the same toilet?**

No. The bridge keeps the toilet's only Bluetooth connection, so the proxy cannot
connect any more. Remove the proxy device or unplug its ESP32 first.

**I switch from the proxy to the bridge. What happens to my Flows and Insights?**

They do not move. The bridge is another device with other capability ids
(`aqc_*` instead of `aquaclean_*`) and its own Flow cards, so Flows have to be
rebuilt and Insights start again. Keep the proxy device, with its ESP32 unplugged,
for as long as you want to look at its old Insights.

**Does anything go to the cloud?**

No. Homey talks to the ESP32 on your own network, and the ESP32 talks to the toilet
over Bluetooth.

**Do I need Home Assistant or the ESPHome dashboard?**

No. Both boards are flashed from a web page, and Homey talks to them directly.

**Proxy: the Bluetooth connection drops and reconnects about every 30 seconds. Is
something wrong?**

No, that is the normal idle behaviour. When nothing is running, the app connects
roughly every 30 seconds, reads the status in about two seconds, and disconnects
again so the toilet's own remote (and the Geberit app) can connect in between.
The AquaClean accepts only one Bluetooth connection at a time. During actual use
it switches to fast polling and holds the connection. If you want fewer
reconnects, raise **Status interval when idle** in the device's advanced
settings.

**Proxy: why do the usage tiles start at zero?**

The tiles count from the day the device was added. The toilet's own lifetime
figures are in the device settings under **Device information**.

**Bridge: which language should I flash?**

Whichever you want to read. The app recognizes the firmware's entity names in all of
its 29 languages, and shows the texts the firmware reports as values (last error,
bridge health, who is seated, the last remote button) in Homey's language. A Flow
condition matches such a text in any of the languages. A Flow tag has the text as the
tile shows it, so a Logic card that compares the tag needs the text in Homey's language.

**Bridge: some tiles disappeared a few minutes after I added the device.**

That is intended. The firmware lists only what your toilet model has, and the app
removes the capabilities the toilet has no entity for, about three minutes after the
bridge has identified the model. They come back by themselves if the bridge lists
them later, which is what happens with the maintenance functions.

**Bridge: the maintenance functions are missing, or do nothing.**

Their tiles appear the first time physical maintenance is switched on at the toilet,
and stay from then on. They only work while maintenance is on; otherwise a press gives
a message that says so. See [Maintenance functions](#maintenance-functions).

**Bridge: the device shows a warning that the bridge has no connection to the toilet.**

Homey reaches the bridge, but the bridge does not reach the toilet. Check that the
toilet has power, that the bridge is close enough, and that it has been paired with
the toilet (repair screen, **Pairing**). Commands are refused with a message while
this lasts. If it started after the remote control was paired with the bridge, see the
next entry.

**Bridge: the remote control or the Geberit Home app stopped working after I
installed the bridge.**

They now have to connect through the bridge. Pair them again from the repair screen
**Pairing**. On a Mera Comfort with the test firmware of the first hardware run that
did not work: the toilet refused to pair with the bridge, so the remote control could
not be passed through to the toilet. With the remote control paired with the bridge,
the bridge itself carried out the keys it knows (the anal shower, Lady shower, spray
intensity and arm position keys were seen to work), and not the dryer, odor extraction
and fourth profile keys, which it does not know.

On that run the pairing of the remote control also cost the bridge its toilet: after a
restart of the bridge with the remote control still paired, the bridge lost the toilet
every few seconds for eleven minutes. What ended it was unpairing the remote control
from the bridge, and four seconds later the bridge was connected to the toilet again.
If the device keeps warning that the bridge has no connection to the toilet after you
have paired the remote control, press **Forget the remote control** on the repair
screen **Pairing** (it presses the bridge's own button "Unpair remote control", which
also works while the toilet is away).

**Bridge: the device says the bridge has probably hung.**

Homey reached the bridge with this address and key before, and now the bridge accepts
the connection and closes it at once. On the first hardware run the bridge got into
that state after it had moved to another Wi-Fi access point, and stayed in it until it
was restarted. Cut its power for a moment, or press **Restart** on the bridge's own web
page. The device connects again by itself.

**Bridge: the orientation light tile changed the activation mode.**

Some toilets, a Mera Comfort among them, do not report whether the orientation light
is lit and do not react to the bridge's command for it. There the tile switches the
light with its activation mode: on chooses On, off chooses Off. In any other mode, such
as On approach, the tile shows off. Choose that mode again when you want it back.

**Bridge: the key is rejected.**

The key is the 44-character one from the bridge's `/setup` page. If you generate a new
one there, save it to the bridge and enter the same key in the device settings in
Homey. A bridge built by hand without `api: encryption:` takes an empty key.

**Bridge: the IP address changed.**

The device follows the bridge by its MAC address. Two limits: a device that you point
at a replacement board (another MAC address) is not followed until you remove it and
add it again, and a bridge moved to another toilet keeps its day counters and the
tiles of the previous toilet, because the board is the same. Move it with **Search
for a nearby toilet** and **Rediscover functions** on the repair screen **Pairing**
instead: the day counters then start again, and the tiles the new toilet does not
have are removed once the bridge has listed its functions.

**Is the bridge path tested?**

The firmware is validated by its author on a Sela. This app's bridge driver is built
from the firmware's source and covered by tests against a simulated bridge, and it has
had one run on real hardware: a Mera Comfort with a test build of the firmware
(1.38.0-test3) on a Seeed XIAO ESP32-S3, on 2026-12-22. Pairing in Homey, the
encrypted link, the recognition of the firmware's entities, the values and the lid
command worked. Three things did not: the orientation light cannot be switched on a
Mera Comfort with this firmware, passing the remote control through the bridge failed
because the toilet refused to pair with the bridge, and the bridge hung once after
moving to another Wi-Fi access point, until it was restarted. With the remote control
paired with the bridge, the bridge carried out the keys it knows itself, and after a
restart it kept losing the toilet until the remote control was unpaired again (see
the entry on the remote control above). Most of the driver has still not been looked
at on hardware. What to look at, step by step and with the log line or screen result
to expect, and the results of that first run, are in
[docs/BRIDGE_TEST_PLAN.md](docs/BRIDGE_TEST_PLAN.md). Please report what you find.

## What was learned about the protocol

Highlights from the proxy path that go beyond the prior art, all verified against a
live Mera Comfort:

- ESPHome's `BluetoothGATTNotifyRequest` does **not** write the CCCD
  descriptor; it only registers the callback locally on the ESP32. Without a
  manual descriptor write the toilet never sends a single notification.
- The 0x11/0x13 session-initialization handshake is unnecessary for request/
  response use: dropping it took a request from 6.3 s to 1.9 s.
- Profile-setting payloads start with the **profile id** (0 to 4). Profile 0 is
  the toilet's "base settings", used when no user profile is selected, and
  cannot be read as "active profile": no readable field reflects which profile
  is active.
- Stored profile values are read when a function **starts**; writing them
  mid-shower changes nothing. A level for the visit in progress is set with a
  separate procedure (`0x08`), which the Flow action "Set a level for the current
  visit" uses; it is confirmed on the toilet for seat heat only.
- Requesting more than eight system parameters in one call crosses a BLE frame
  boundary and leaves the toilet unable to answer `GetFilterStatus` until it is
  power-cycled. The app caps requests at eight.
- Command 37, `TriggerFlushManually`, is acknowledged with status 0 but does
  nothing observable. It actuates the *bowl* flush through the optional interface
  module (`147.039.00.1` / `147.049.00.1`) that wires the toilet to an
  electronic flush plate; without that module there is nothing to actuate, which
  is why it is not exposed on the proxy device.

## Documentation

- [Bridge firmware and setup](firmware/README.md): flashing the ESP32-S3, the API
  key, pairing, users and profiles, maintenance, supported models.
- [ESP32 setup for the proxy](docs/ESP32_SETUP.md): flashing by hand, per operating
  system, with troubleshooting.
- [Error codes](docs/ERROR_CODES.md): every fault code the toilet can report,
  with the cause and the repair measure from Geberit's service manual, plus
  what the app can and cannot see over Bluetooth.
- [The remote's menus](docs/REMOTE_MENU.md): the everyday menus and the
  service menu behind them: error display, device info, and the seat, lid and
  arm adjustments.
- [What the toilet exposes over Bluetooth](docs/PROTOCOL.md): the system
  parameter map confirmed by measurement, what is deliberately absent
  (lid position), and the two undocumented procedures resolved as static.
- [Third-party notices](THIRD_PARTY_NOTICES.md): licences, the bundled runtime
  dependency, and where every icon comes from.

## Credits

The ESPHome proxy path builds directly on the protocol research of
[jens62/geberit-aquaclean](https://github.com/jens62/geberit-aquaclean):
UUID roles, frame format, CRC behaviour and the procedure map all trace back
to that project, and fourteen of the proxy's capability icons come from its
`graphics/` directory.
[thomas-bingel/geberit-aquaclean](https://github.com/thomas-bingel/geberit-aquaclean)
served as an additional protocol reference.

The ESP32-S3 bridge path is a client for the bridge firmware of the open source project
[barloew/geberit-aquaclean-bridge-for-esp](https://github.com/barloew/geberit-aquaclean-bridge-for-esp)
(MIT). All Bluetooth and Geberit-protocol work on that path is that project's, and
most of its Flow cards, its entity names and many of its capability icons come from
it.

The remaining capability icons are Material Design Icons by Pictogrammers (Apache
License 2.0). The two driver icons are this project's own drawings, the app icon is
the Geberit logo, and the store images are Geberit product photography used with
permission. The app bundles one runtime dependency,
[`@2colors/esphome-native-api`](https://github.com/twocolors/esphome-native-api)
(MIT, with the packages npm installs for it), used only by the bridge driver.
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) has the full attribution, file by
file.

## Development

```bash
npm test                                # unit tests, no hardware needed
homey app validate --level publish
homey app install                       # deploy to your Homey
```

The `test/` suite covers the frame protocol, the ESPHome API encoding, the proxy
device's state machine (queueing, keep-warm, backoff, circuit breaker), the bridge
driver against a simulated bridge, and the consistency of `app.json`, the locales
and this documentation with the code.

The bridge's capabilities and Flow cards in `app.json` are generated from
`lib/bridge-entities.js` and are never edited by hand. After changing it, run, in
this order, `tools/gen-bridge-match.js`, `tools/gen-app-json.js` and
`tools/gen-bridge-flow.js` (the header of each file says what it needs).

## License

MIT, see [LICENSE](LICENSE). Third-party code, artwork and references are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

*This is a community project with no affiliation to Geberit AG. Geberit and
AquaClean are trademarks of Geberit AG, used here only to identify the
compatible product.*
