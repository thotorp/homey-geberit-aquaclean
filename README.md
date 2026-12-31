# Geberit AquaClean for Homey

<p align="center">
  <img src="docs/images/overview.png" alt="Geberit AquaClean for Homey: an ESP32 running ESPHome links the toilet to Homey" width="100%">
</p>

<p>
  <a href="https://homey.app/a/com.thomastorp.geberit-aquaclean/"><img src="docs/images/badge-homey.svg" alt="Homey: App Store"></a>
  <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fthotorp%2Fhomey-geberit-aquaclean%2Fmain%2Fapp.json&query=%24.version&label=version&color=2ea44f" alt="App version">
  <img src="https://img.shields.io/badge/Homey%20Pro-%E2%89%A5%2012.2.0-475569" alt="Requires Homey Pro 12.2.0 or newer">
  <a href="https://thotorp.github.io/homey-geberit-aquaclean/"><img src="https://img.shields.io/badge/ESPHome-bluetooth__proxy-18BCF2?logo=esphome&logoColor=white" alt="ESPHome: bluetooth_proxy"></a>
  <a href="https://github.com/thotorp/homey-geberit-aquaclean/actions/workflows/build-firmware.yml"><img src="https://github.com/thotorp/homey-geberit-aquaclean/actions/workflows/build-firmware.yml/badge.svg" alt="Proxy firmware and install page"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
</p>

**[Install](#install)** · **[Screenshots](#screenshots)** · **[Features](#features)** · **[iPhone app](#iphone-app)** · **[Setup](#setup)** · **[FAQ](#faq)** · **[Protocol](#what-was-learned-about-the-protocol)** · **[Error codes](docs/ERROR_CODES.md)** · **[Development](#development)**

Control a **Geberit AquaClean** shower toilet from a Homey Pro over Bluetooth
LE, through an **ESP32 running ESPHome**. No cloud, no Geberit account, no
dependency on the Geberit Home app.

Developed and verified against a **Mera Comfort**. Other AquaClean models share
the same Bluetooth protocol and are likely to work, but are untested; reports
are welcome. The protocol work builds on the
[jens62/geberit-aquaclean](https://github.com/jens62/geberit-aquaclean)
project, with corrections from testing against live hardware (see
[What was learned about the protocol](#what-was-learned-about-the-protocol)).

## Install

In the Homey App Store: <https://homey.app/a/com.thomastorp.geberit-aquaclean/>

## Screenshots

Click to enlarge.

<p>
  <a href="docs/screenshots/device-controls.png"><img src="docs/screenshots/device-controls.png" alt="Buttons" width="200"></a>
  <a href="docs/screenshots/device-status.png"><img src="docs/screenshots/device-status.png" alt="Live status" width="200"></a>
  <a href="docs/screenshots/device-maintenance.png"><img src="docs/screenshots/device-maintenance.png" alt="Faults, descaling, filter and arm cleaning" width="200"></a>
  <a href="docs/screenshots/device-counters.png"><img src="docs/screenshots/device-counters.png" alt="Durations and usage counters" width="200"></a>
</p>

The maintenance menus, under Repair on the device, from version 1.17.5. The values are examples:

<p>
  <a href="docs/screenshots/menu-maintenance.png"><img src="docs/screenshots/menu-maintenance.png" alt="Maintenance: read this first, guides and descaling" width="200"></a>
  <a href="docs/screenshots/menu-arm-cleaning.png"><img src="docs/screenshots/menu-arm-cleaning.png" alt="Cleaning the shower arm and the dryer arm" width="200"></a>
  <a href="docs/screenshots/menu-lid.png"><img src="docs/screenshots/menu-lid.png" alt="Maximum lid position" width="200"></a>
  <a href="docs/screenshots/menu-faults.png"><img src="docs/screenshots/menu-faults.png" alt="Fault codes with causes and measures" width="200"></a>
  <a href="docs/screenshots/menu-log.png"><img src="docs/screenshots/menu-log.png" alt="The log of the toilet by day" width="200"></a>
  <a href="docs/screenshots/menu-guides.png"><img src="docs/screenshots/menu-guides.png" alt="Links to the Geberit manuals" width="200"></a>
</p>

## Features

- Anal shower, Lady shower and dryer: start, stop and toggle
- Lid open and close, odor extraction with a tunable run-on time
- Live status: who is sitting, what is running, descaling state and minutes
  left, arm cleaning status and the date of the last one, last error (also as Homey's own
  problem alarm, the tile "Toilet fault")
- What each profile stores (spray intensity and arm position, water and dryer
  temperature, seat heat, fan power, oscillation), on the page **Users and profiles**
  under Repair, with each write read back from the toilet before it is reported as saved
- Switches and sliders for the visit in progress, which change that visit only, the way
  the remote control's buttons do, without touching a profile
- An oscillating Lady shower, for once, for the visit, always, or per profile on the page
  **Users and profiles**<br>
  **Geberit warns:** In certain cases, oscillation during the Lady shower may cause
  bacteria to spread from the anal area.
- Two buttons for the anal shower: "Anal shower" starts it without oscillation and
  "Oscillating anal shower" with it. The setting for oscillation is put back when the shower
  has ended. The remote control and the Flow cards follow the setting
- Dryer, odor extraction, oscillation, seat heating and system flush each have a switch for
  this session and one that says "Always", which also writes the base settings and the profiles
- Seat heating on and off, orientation light, automatic lid, sensor range and water
  hardness as tiles on the device. A Mera Comfort has only a level for the seat heating, so
  there off is level 0 and on is the last level that was not 0
- Flush, WC water heating and accessibility mode, only on models that have them
- Maintenance: days until descaling, until the shower is locked and until the
  filter change, a filter reset, water hardness and the odor extraction run-on
- Usage counters per function, a count for today and a running total, counted by
  the app from what it sees. The toilet's own lifetime counters have tiles of their own
- Error codes shown with the cause and repair measure from Geberit's manual
- Flow cards for the functions, the settings, the maintenance thresholds and a
  long-visit trigger
- A repair screen showing the current fault, signal strength and device details,
  and a [Maintenance](#maintenance) screen: descaling, arm cleaning, filter,
  maximum lid position, lid calibration and demo mode
- **Fault codes and log** in the repair screen: the faults the toilet has stored itself, with
  time, possible causes and the measures in Geberit's service manual, to share with service.
  The times are corrected when the toilet's own clock is wrong: the app works out the difference
  after a shower that gives a new fault, or you set the minutes yourself.
  A new one also shows on the tile **Last fault in the log** and in Homey's timeline, and starts
  the Flow card **New fault in the log**
- **Guides** in the repair screen: links to Geberit's own manuals for your toilet
- [Firmware updates](#firmware-updates) of the ESP32 from the repair screen
- Automatic recovery when the Bluetooth link wedges

Not yet confirmed on a toilet: a change of the water hardness, the days until the shower is
locked, and what the Mera Comfort does not have (flush, WC water heating, accessibility
mode). A tile the toilet refuses three times comes off the device page. These functions come
from the source of the project
[barloew/geberit-aquaclean-bridge-for-esp](https://github.com/barloew/geberit-aquaclean-bridge-for-esp),
not from a measurement here. See [docs/PROTOCOL.md](docs/PROTOCOL.md).

## iPhone app

I also make a free iPhone app for the same toilets:
**[Geberit Service (Unofficial)](https://github.com/thotorp/geberit-service-ios)**. It connects
directly to the toilet over Bluetooth, without Homey or an ESP32. It has a remote control, and shows
maintenance, stored faults and statistics. You can also start descaling, clean the shower arm, set
the lid position, change settings, keep a backup of them and make a service report. It is not in the
App Store:
[how to install it](https://github.com/thotorp/geberit-service-ios/blob/main/docs/INSTALLATION.md).

<p>
  <a href="docs/screenshots/iphone-home.jpg"><img src="docs/screenshots/iphone-home.jpg" alt="iPhone app: first page with maintenance data" width="200"></a>
  <a href="docs/screenshots/iphone-remote.jpg"><img src="docs/screenshots/iphone-remote.jpg" alt="iPhone app: remote control" width="200"></a>
  <a href="docs/screenshots/iphone-maintenance.jpg"><img src="docs/screenshots/iphone-maintenance.jpg" alt="iPhone app: maintenance" width="200"></a>
  <a href="docs/screenshots/iphone-faults.jpg"><img src="docs/screenshots/iphone-faults.jpg" alt="iPhone app: fault codes with cause and measure" width="200"></a>
</p>

The toilet accepts one connection at a time. Switch off the proxy while you use the iPhone app.

## Architecture

```
Homey Pro  ──TCP 6053──▶  ESP32 (ESPHome)  ──BLE──▶  Geberit AquaClean
           native API        bluetooth_proxy
```

The app speaks the ESPHome native API directly (plaintext protobuf, no external
dependencies) and does raw GATT through `bluetooth_proxy`. Homey's own Bluetooth
radio is not used, so the toilet only needs to be near the ESP32, not near Homey.

Three behaviours worth knowing:

- **On-demand.** The toilet accepts one BLE central at a time, and its own
  remote is dead while anyone is connected. The app connects briefly (about 2 s),
  does its work and disconnects. Poll and keep-warm intervals are configurable.
- **Verified writes.** Every setting is read back before it is reported as saved.
- **Self-healing.** After repeated failures a circuit breaker restarts the proxy,
  then does a full transport reset if that does not help, and resets on the next
  success. It never factory-resets the proxy on its own.

## Requirements

- Homey Pro (tested on Homey Pro 2023, firmware ≥ 12.2.0)
- An ESP32 running ESPHome with `bluetooth_proxy`, placed near the toilet
  (a **C3 or C6** board is the most reliable; classic ESP32 can drop the link)
- A Geberit AquaClean (developed against a Mera Comfort)

Aim for better than **−80 dBm** between the ESP32 and the toilet. Below that the
link fails in confusing ways: the connection succeeds, then GATT times out. A
person sitting on the toilet costs about 13 dB, and that is exactly when the app
is used, so place the board close with clear line of sight.

## Setup

### 1. Flash the ESP32

Easiest path: **[flash it from your browser](https://thotorp.github.io/homey-geberit-aquaclean/)**.
Plug the board in over USB, press the install button, pick the serial port and enter your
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
**clear-cache** button is only ever pressed by you, on the **Status** page under Repair). If you add
`web_server` or `captive_portal` to it on an ESP32-C3, as the installer's firmware does, check
that the *Max Free Block* sensor stays above about 40 KB.

### 2. Connect it in Homey

1. Add a device and choose **AquaClean Mera Comfort**. Pairing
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

## Maintenance

Under **Repair**, **Maintenance** a device has descaling (start, continue, cancel), unlocking
the shower, the arm cleaning, the filter reset, the maximum lid position and the lid
calibration. These need someone at the toilet, so they are on that screen only, without a
tile or a Flow card. The exception is the filter reset, which also has a Flow card. Good to
know:

- The toilet acknowledges each command, but not what comes of it. Watch the toilet.
- Before a routine starts or goes on to its next step, the app asks the toilet whether
  someone is seated, and refuses if so. It does not ask again for each press on Raise and
  Lower: nobody may sit down while you adjust the lid.
- A step that counts (raise, lower, next, continue) is sent once. If the connection drops
  right after it, the screen says so instead of sending it again.
- While the screen is open Homey keeps its connection, so the remote control does not work.
- The date of the last arm cleaning is also on a tile. The app reads the toilet's counter once
  an hour, and soon after a step you press here. The Flow card for it works the same way.
- The toilet tells the stored maximum lid position. While you adjust it, the app works out where
  it is now from your presses, from 0 to 19: watch the lid.

The maximum lid position, the lid calibration and the arm cleaning have been run this way on a Mera Comfort.
The codes of the other commands come from the project
[barloew/geberit-aquaclean-bridge-for-esp](https://github.com/barloew/geberit-aquaclean-bridge-for-esp),
and have not been tried from this app yet.

## Firmware updates

The ESP32 can be updated over Wi-Fi from Homey: open the repair screen of the
device and choose **Firmware update**. **Look for an update** compares the version on the
ESP32 with the one on this project's GitHub page and shows what has changed since. Nothing
is installed until you press **Install the update** and confirm it. The same version can be installed again. The screen also
lists the earlier versions the page has kept (the last three in all), with what each
brought, and you can go back to one of them.

It can also be updated automatically. This is off until you switch it on, for every hour
("As soon as possible") or for one hour of the day. It installs only a newer version, waits
until the toilet is not in use and no maintenance step was run in the last hour, tells you
with a notification, and gives a version up after three failures. Going back to an earlier
version switches it off.

While it is off, Homey looks at the GitHub page once a day and tells you with one notification
when there is a newer version for the proxy. There is a Flow card for it too, "New firmware is
available". Neither installs anything, and neither comes for a build you compiled yourself.

- It works for firmware from the web installer. A build you compiled yourself is left
  alone, because your Wi-Fi details are in it, and so are test versions. The exception is a
  build made from the installer's own files in `esphome/webinstall` with Wi-Fi added: the app
  cannot tell it from the installer's, and it loses its Wi-Fi when you update it here.
- The app checks the checksum and the type of chip before it sends anything. If the upload
  breaks off, the ESP32 keeps its old firmware.
- The update does not start while someone is seated.
- The web installer's firmware accepts updates without a password, so anyone on your
  network can send it firmware. That was already so before the app could do it.

From version 1.1 the proxy can also do this from its own web page (the board's IP address in
a browser): **Check for Update**, then, from version 1.3, **Install** if there is one. It fetches the same
images from the same GitHub page. The chip temperature is also a tile in Homey, with a Flow card
for when it rises above a limit; with version 1.0, which does not measure it, neither is there. That page also shows it, together with the firmware
version, whether Homey is connected and the free memory. From version 1.2 a file can be uploaded
there too: the `.ota.bin` for your chip.

From version 1.3 that page is in 13 languages. It lists the toilets the board hears, with
their signal, which helps when you look for a good place for it, and it has the button that
installs an update: in 1.1 and 1.2 the page only shows that there is one. When the saved
Wi-Fi network is gone for 3 minutes, the board opens its own network, **AquaClean Proxy
Setup**, where you can choose another one with a phone. That network has no password.

The upload has been tested on a real ESP32-C3 with the proxy firmware, including one that was
broken off halfway.

## FAQ

**Does anything go to the cloud?**

Nothing about you or your toilet. Homey talks to the ESP32 on your own network, and the
ESP32 talks to the toilet over Bluetooth. These are the times something goes online:

- **Homey, for firmware updates.** The app gets the list of versions, what changed and the
  firmware itself from this project's page on GitHub. It does so when you press **Look for
  an update** or install one,
  and also by itself: once a day to tell you of a newer version, or as often as
  you choose if you have switched on automatic updates. GitHub sees your IP address, as it
  does with any download.
- **The links under Guides.** They open Geberit's pages in your own browser when you press
  them. The app itself sends nothing.
- **The proxy, from its own web page.** It looks on the same GitHub page when you press
  **Check for Update** there, and fetches the firmware from it if you then press
  **Install**. From version 1.3 your browser also reads the list of versions there when you
  open the page. The page itself loads its layout from ESPHome's website, in your browser.

**Do I need Home Assistant or the ESPHome dashboard?**

No. The board is flashed from a web page, and Homey talks to it directly.

**The Bluetooth connection drops and reconnects about every 30 seconds. Is
something wrong?**

No, that is the normal idle behaviour. When nothing is running, the app connects
roughly every 30 seconds, reads the status in about two seconds, and disconnects
again so the toilet's own remote (and the Geberit app) can connect in between.
The AquaClean accepts only one Bluetooth connection at a time. During actual use
it switches to fast polling and holds the connection. If you want fewer
reconnects, raise **Status interval when idle** in the device's advanced
settings.

**Why do the usage tiles start at zero?**

The tiles count from the day the device was added. The toilet's own lifetime
figures are in the device settings under **Device information**.

## What was learned about the protocol

Highlights that go beyond the prior art, all verified against a live Mera
Comfort:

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
  separate procedure (`0x08`), which the Flow action "Set a level for this
  session" uses; it is confirmed on the toilet for seat heat only.
- Requesting more than eight system parameters in one call crosses a BLE frame
  boundary and leaves the toilet unable to answer `GetFilterStatus` until it is
  power-cycled. The app caps requests at eight.
- Command 37, `TriggerFlushManually`, is acknowledged with status 0 but does
  nothing observable. It actuates the *bowl* flush through the optional interface
  module (`147.039.00.1` / `147.049.00.1`) that wires the toilet to an
  electronic flush plate; without that module there is nothing to actuate, so the
  tile for it is there only when the toilet reports that module.

## Documentation

- [ESP32 setup](docs/ESP32_SETUP.md): flashing by hand, per operating system, with
  troubleshooting.
- [Error codes](docs/ERROR_CODES.md): every fault code the toilet can report,
  with the cause and the repair measure from Geberit's service manual, plus
  what the app can and cannot see over Bluetooth.
- [The remote control, the side panel and Flow](docs/REMOTE_CONTROL.md): what each key
  does, and which Flow cards it can start with the proxy and with the bridge.
- [The remote's menus](docs/REMOTE_MENU.md): the everyday menus and the
  service menu behind them: error display, device info, and the lid and arm
  adjustments.
- [What the toilet exposes over Bluetooth](docs/PROTOCOL.md): the system
  parameter map confirmed by measurement, what is deliberately absent
  (lid position), and the two undocumented procedures resolved as static.

## Geberit's own manuals

Open the menu of your toilet. The PDF files are on Geberit's server, and the links open them
there.

- **User manual**: how to use, clean and descale the toilet.
- **Maintenance manual**: repair, replacing parts and the error codes. It is written for
  service technicians. Switch off the power before opening the toilet. Mera Comfort and Mera
  Classic share one. I have not found one for the Tuma Comfort.

The app has only been tested on a Mera Comfort. The other toilets are here for their manuals.

<details>
<summary><b>AquaClean Mera Comfort</b></summary>

| Language | User manual | Maintenance manual |
| --- | --- | --- |
| Bulgarian (български) | [User manual](https://cdn.data.geberit.com/documents/966.749.00.0_10.pdf) |  |
| Chinese (中文) | [User manual](https://cdn.data.geberit.com/documents/966.753.00.0_10.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/967.017.00.0_05.pdf) |
| Croatian (hrvatski) | [User manual](https://cdn.data.geberit.com/documents/966.747.00.0_10.pdf) |  |
| Czech (čeština) | [User manual](https://cdn.data.geberit.com/documents/966.743.00.0_10.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/967.012.00.0_05.pdf) |
| Danish (dansk) | [User manual](https://cdn.data.geberit.com/documents/966.736.00.0_10.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/967.010.00.0_05.pdf) |
| Dutch (Nederlands) | [User manual](https://cdn.data.geberit.com/documents/966.735.00.0_10.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/967.009.00.0_05.pdf) |
| English | [User manual](https://cdn.data.geberit.com/documents/966.732.00.0_10.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/967.006.00.0_05.pdf) |
| Finnish (suomi) | [User manual](https://cdn.data.geberit.com/documents/966.739.00.0_10.pdf) |  |
| French (français) | [User manual](https://cdn.data.geberit.com/documents/966.733.00.0_10.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/967.008.00.0_05.pdf) |
| German (Deutsch) | [User manual](https://cdn.data.geberit.com/documents/966.731.00.0_10.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/966.826.00.0_05.pdf) |
| Hungarian (magyar) | [User manual](https://cdn.data.geberit.com/documents/966.745.00.0_10.pdf) |  |
| Italian (italiano) | [User manual](https://cdn.data.geberit.com/documents/966.734.00.0_10.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/967.007.00.0_05.pdf) |
| Norwegian (norsk) | [User manual](https://cdn.data.geberit.com/documents/966.737.00.0_10.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/967.011.00.0_05.pdf) |
| Polish (polski) | [User manual](https://cdn.data.geberit.com/documents/966.744.00.0_10.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/967.014.00.0_05.pdf) |
| Portuguese (português) | [User manual](https://cdn.data.geberit.com/documents/966.741.00.0_10.pdf) |  |
| Romanian (română) | [User manual](https://cdn.data.geberit.com/documents/966.750.00.0_10.pdf) |  |
| Russian (русский) | [User manual](https://cdn.data.geberit.com/documents/966.751.00.0_10.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/967.016.00.0_05.pdf) |
| Serbian (srpski) | [User manual](https://cdn.data.geberit.com/documents/966.748.00.0_10.pdf) |  |
| Slovak (slovenčina) | [User manual](https://cdn.data.geberit.com/documents/966.742.00.0_10.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/967.013.00.0_05.pdf) |
| Slovenian (slovenščina) | [User manual](https://cdn.data.geberit.com/documents/966.746.00.0_10.pdf) |  |
| Spanish (español) | [User manual](https://cdn.data.geberit.com/documents/966.740.00.0_10.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/967.015.00.0_05.pdf) |
| Swedish (svenska) | [User manual](https://cdn.data.geberit.com/documents/966.738.00.0_10.pdf) |  |
| Turkish (Türkçe) | [User manual](https://cdn.data.geberit.com/documents/966.752.00.0_10.pdf) |  |

</details>

<details>
<summary><b>AquaClean Mera Classic</b></summary>

| Language | User manual, wall-hung | User manual, floor-standing | Maintenance manual |
| --- | --- | --- | --- |
| Bulgarian (български) | [User manual](https://cdn.data.geberit.com/documents/967.033.00.0_10.pdf) |  |  |
| Chinese (中文) | [User manual](https://cdn.data.geberit.com/documents/967.037.00.0_10.pdf) |  | [Maintenance manual](https://cdn.data.geberit.com/documents/967.017.00.0_05.pdf) |
| Croatian (hrvatski) | [User manual](https://cdn.data.geberit.com/documents/967.031.00.0_10.pdf) |  |  |
| Czech (čeština) | [User manual](https://cdn.data.geberit.com/documents/966.990.00.0_10.pdf) |  | [Maintenance manual](https://cdn.data.geberit.com/documents/967.012.00.0_05.pdf) |
| Danish (dansk) | [User manual](https://cdn.data.geberit.com/documents/967.025.00.0_10.pdf) | [User manual](https://cdn.data.geberit.com/documents/968.552.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/967.010.00.0_05.pdf) |
| Dutch (Nederlands) | [User manual](https://cdn.data.geberit.com/documents/966.986.00.0_10.pdf) | [User manual](https://cdn.data.geberit.com/documents/968.551.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/967.009.00.0_05.pdf) |
| English | [User manual](https://cdn.data.geberit.com/documents/966.983.00.0_10.pdf) | [User manual](https://cdn.data.geberit.com/documents/968.548.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/967.006.00.0_05.pdf) |
| Finnish (suomi) | [User manual](https://cdn.data.geberit.com/documents/967.028.00.0_10.pdf) | [User manual](https://cdn.data.geberit.com/documents/968.555.00.0_07.pdf) |  |
| French (français) | [User manual](https://cdn.data.geberit.com/documents/966.984.00.0_10.pdf) | [User manual](https://cdn.data.geberit.com/documents/968.549.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/967.008.00.0_05.pdf) |
| German (Deutsch) | [User manual](https://cdn.data.geberit.com/documents/966.982.00.0_10.pdf) | [User manual](https://cdn.data.geberit.com/documents/968.547.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/966.826.00.0_05.pdf) |
| Hungarian (magyar) | [User manual](https://cdn.data.geberit.com/documents/967.029.00.0_10.pdf) |  |  |
| Italian (italiano) | [User manual](https://cdn.data.geberit.com/documents/966.985.00.0_10.pdf) | [User manual](https://cdn.data.geberit.com/documents/968.550.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/967.007.00.0_05.pdf) |
| Norwegian (norsk) | [User manual](https://cdn.data.geberit.com/documents/967.026.00.0_10.pdf) | [User manual](https://cdn.data.geberit.com/documents/968.553.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/967.011.00.0_05.pdf) |
| Polish (polski) | [User manual](https://cdn.data.geberit.com/documents/966.991.00.0_10.pdf) |  | [Maintenance manual](https://cdn.data.geberit.com/documents/967.014.00.0_05.pdf) |
| Portuguese (português) | [User manual](https://cdn.data.geberit.com/documents/966.988.00.0_10.pdf) |  |  |
| Romanian (română) | [User manual](https://cdn.data.geberit.com/documents/967.034.00.0_10.pdf) |  |  |
| Russian (русский) | [User manual](https://cdn.data.geberit.com/documents/967.035.00.0_10.pdf) |  | [Maintenance manual](https://cdn.data.geberit.com/documents/967.016.00.0_05.pdf) |
| Serbian (srpski) | [User manual](https://cdn.data.geberit.com/documents/967.032.00.0_10.pdf) |  |  |
| Slovak (slovenčina) | [User manual](https://cdn.data.geberit.com/documents/966.989.00.0_10.pdf) |  | [Maintenance manual](https://cdn.data.geberit.com/documents/967.013.00.0_05.pdf) |
| Slovenian (slovenščina) | [User manual](https://cdn.data.geberit.com/documents/967.030.00.0_10.pdf) |  |  |
| Spanish (español) | [User manual](https://cdn.data.geberit.com/documents/966.987.00.0_10.pdf) |  | [Maintenance manual](https://cdn.data.geberit.com/documents/967.015.00.0_05.pdf) |
| Swedish (svenska) | [User manual](https://cdn.data.geberit.com/documents/967.027.00.0_10.pdf) | [User manual](https://cdn.data.geberit.com/documents/968.554.00.0_07.pdf) |  |
| Turkish (Türkçe) | [User manual](https://cdn.data.geberit.com/documents/967.036.00.0_10.pdf) |  |  |

</details>

<details>
<summary><b>AquaClean Sela</b></summary>

| Language | User manual | Maintenance manual |
| --- | --- | --- |
| Bulgarian (български) | [User manual](https://cdn.data.geberit.com/documents/968.698.00.0_08.pdf) |  |
| Chinese (中文) | [User manual](https://cdn.data.geberit.com/documents/968.702.00.0_08.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.539.00.0_03.pdf) |
| Croatian (hrvatski) | [User manual](https://cdn.data.geberit.com/documents/968.696.00.0_08.pdf) |  |
| Czech (čeština) | [User manual](https://cdn.data.geberit.com/documents/968.692.00.0_08.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.534.00.0_03.pdf) |
| Danish (dansk) | [User manual](https://cdn.data.geberit.com/documents/968.685.00.0_08.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.532.00.0_03.pdf) |
| Dutch (Nederlands) | [User manual](https://cdn.data.geberit.com/documents/968.684.00.0_09.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.531.00.0_03.pdf) |
| English | [User manual](https://cdn.data.geberit.com/documents/968.681.00.0_09.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.528.00.0_03.pdf) |
| Finnish (suomi) | [User manual](https://cdn.data.geberit.com/documents/968.688.00.0_08.pdf) |  |
| French (français) | [User manual](https://cdn.data.geberit.com/documents/968.682.00.0_09.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.530.00.0_03.pdf) |
| German (Deutsch) | [User manual](https://cdn.data.geberit.com/documents/968.337.00.0_08.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.527.00.0_03.pdf) |
| Hungarian (magyar) | [User manual](https://cdn.data.geberit.com/documents/968.694.00.0_08.pdf) |  |
| Italian (italiano) | [User manual](https://cdn.data.geberit.com/documents/968.683.00.0_09.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.529.00.0_03.pdf) |
| Norwegian (norsk) | [User manual](https://cdn.data.geberit.com/documents/968.686.00.0_08.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.533.00.0_03.pdf) |
| Polish (polski) | [User manual](https://cdn.data.geberit.com/documents/968.693.00.0_08.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.536.00.0_03.pdf) |
| Portuguese (português) | [User manual](https://cdn.data.geberit.com/documents/968.690.00.0_08.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.540.00.0_03.pdf) |
| Romanian (română) | [User manual](https://cdn.data.geberit.com/documents/968.699.00.0_08.pdf) |  |
| Russian (русский) | [User manual](https://cdn.data.geberit.com/documents/968.700.00.0_08.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.538.00.0_03.pdf) |
| Serbian (srpski) | [User manual](https://cdn.data.geberit.com/documents/968.697.00.0_08.pdf) |  |
| Slovak (slovenčina) | [User manual](https://cdn.data.geberit.com/documents/968.691.00.0_08.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.535.00.0_03.pdf) |
| Slovenian (slovenščina) | [User manual](https://cdn.data.geberit.com/documents/968.695.00.0_08.pdf) |  |
| Spanish (español) | [User manual](https://cdn.data.geberit.com/documents/968.689.00.0_08.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.537.00.0_03.pdf) |
| Swedish (svenska) | [User manual](https://cdn.data.geberit.com/documents/968.687.00.0_08.pdf) |  |
| Turkish (Türkçe) | [User manual](https://cdn.data.geberit.com/documents/968.701.00.0_08.pdf) |  |

</details>

<details>
<summary><b>AquaClean Tuma Comfort</b></summary>

| Language | User manual |
| --- | --- |
| Bulgarian (български) | [User manual](https://cdn.data.geberit.com/documents/967.274.00.0_08.pdf) |
| Chinese (中文) | [User manual](https://cdn.data.geberit.com/documents/967.278.00.0_08.pdf) |
| Croatian (hrvatski) | [User manual](https://cdn.data.geberit.com/documents/967.272.00.0_08.pdf) |
| Czech (čeština) | [User manual](https://cdn.data.geberit.com/documents/967.269.00.0_08.pdf) |
| Danish (dansk) | [User manual](https://cdn.data.geberit.com/documents/967.262.00.0_08.pdf) |
| Dutch (Nederlands) | [User manual](https://cdn.data.geberit.com/documents/967.261.00.0_08.pdf) |
| English | [User manual](https://cdn.data.geberit.com/documents/967.258.00.0_08.pdf) |
| Finnish (suomi) | [User manual](https://cdn.data.geberit.com/documents/967.265.00.0_08.pdf) |
| French (français) | [User manual](https://cdn.data.geberit.com/documents/967.259.00.0_08.pdf) |
| German (Deutsch) | [User manual](https://cdn.data.geberit.com/documents/967.257.00.0_08.pdf) |
| Hungarian (magyar) | [User manual](https://cdn.data.geberit.com/documents/967.270.00.0_08.pdf) |
| Italian (italiano) | [User manual](https://cdn.data.geberit.com/documents/967.260.00.0_08.pdf) |
| Norwegian (norsk) | [User manual](https://cdn.data.geberit.com/documents/967.263.00.0_08.pdf) |
| Polish (polski) | [User manual](https://cdn.data.geberit.com/documents/967.302.00.0_08.pdf) |
| Portuguese (português) | [User manual](https://cdn.data.geberit.com/documents/967.267.00.0_08.pdf) |
| Romanian (română) | [User manual](https://cdn.data.geberit.com/documents/967.275.00.0_08.pdf) |
| Russian (русский) | [User manual](https://cdn.data.geberit.com/documents/967.276.00.0_08.pdf) |
| Serbian (srpski) | [User manual](https://cdn.data.geberit.com/documents/967.273.00.0_08.pdf) |
| Slovak (slovenčina) | [User manual](https://cdn.data.geberit.com/documents/967.268.00.0_08.pdf) |
| Slovenian (slovenščina) | [User manual](https://cdn.data.geberit.com/documents/967.271.00.0_08.pdf) |
| Spanish (español) | [User manual](https://cdn.data.geberit.com/documents/967.266.00.0_08.pdf) |
| Swedish (svenska) | [User manual](https://cdn.data.geberit.com/documents/967.264.00.0_08.pdf) |
| Turkish (Türkçe) | [User manual](https://cdn.data.geberit.com/documents/967.277.00.0_08.pdf) |

</details>

<details>
<summary><b>AquaClean Tuma Classic</b></summary>

| Language | User manual | Maintenance manual |
| --- | --- | --- |
| Bulgarian (български) | [User manual](https://cdn.data.geberit.com/documents/967.229.00.0_07.pdf) |  |
| Chinese (中文) | [User manual](https://cdn.data.geberit.com/documents/967.233.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.515.00.0_03.pdf) |
| Croatian (hrvatski) | [User manual](https://cdn.data.geberit.com/documents/967.227.00.0_07.pdf) |  |
| Czech (čeština) | [User manual](https://cdn.data.geberit.com/documents/967.223.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.510.00.0_03.pdf) |
| Danish (dansk) | [User manual](https://cdn.data.geberit.com/documents/967.216.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.508.00.0_03.pdf) |
| Dutch (Nederlands) | [User manual](https://cdn.data.geberit.com/documents/967.215.00.0_08.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.507.00.0_03.pdf) |
| English | [User manual](https://cdn.data.geberit.com/documents/967.212.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.504.00.0_03.pdf) |
| Finnish (suomi) | [User manual](https://cdn.data.geberit.com/documents/967.219.00.0_07.pdf) |  |
| French (français) | [User manual](https://cdn.data.geberit.com/documents/967.213.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.505.00.0_03.pdf) |
| German (Deutsch) | [User manual](https://cdn.data.geberit.com/documents/967.211.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.503.00.0_03.pdf) |
| Hungarian (magyar) | [User manual](https://cdn.data.geberit.com/documents/967.225.00.0_07.pdf) |  |
| Italian (italiano) | [User manual](https://cdn.data.geberit.com/documents/967.214.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.506.00.0_03.pdf) |
| Norwegian (norsk) | [User manual](https://cdn.data.geberit.com/documents/967.217.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.509.00.0_03.pdf) |
| Polish (polski) | [User manual](https://cdn.data.geberit.com/documents/967.224.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.512.00.0_03.pdf) |
| Portuguese (português) | [User manual](https://cdn.data.geberit.com/documents/967.221.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.516.00.0_03.pdf) |
| Romanian (română) | [User manual](https://cdn.data.geberit.com/documents/967.230.00.0_07.pdf) |  |
| Russian (русский) | [User manual](https://cdn.data.geberit.com/documents/967.231.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.514.00.0_03.pdf) |
| Serbian (srpski) | [User manual](https://cdn.data.geberit.com/documents/967.228.00.0_07.pdf) |  |
| Slovak (slovenčina) | [User manual](https://cdn.data.geberit.com/documents/967.222.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.511.00.0_03.pdf) |
| Slovenian (slovenščina) | [User manual](https://cdn.data.geberit.com/documents/967.226.00.0_07.pdf) |  |
| Spanish (español) | [User manual](https://cdn.data.geberit.com/documents/967.220.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.513.00.0_03.pdf) |
| Swedish (svenska) | [User manual](https://cdn.data.geberit.com/documents/967.218.00.0_07.pdf) | [Maintenance manual](https://cdn.data.geberit.com/documents/968.649.00.0_03.pdf) |
| Turkish (Türkçe) | [User manual](https://cdn.data.geberit.com/documents/967.232.00.0_07.pdf) |  |

</details>

## Credits

This app builds directly on the protocol research of
[jens62/geberit-aquaclean](https://github.com/jens62/geberit-aquaclean):
UUID roles, frame format, CRC behaviour and the procedure map all trace back
to that project, and several capability icons come from its `graphics/`
directory. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for the full
attribution, including Material Design Icons by Pictogrammers.

[thomas-bingel/geberit-aquaclean](https://github.com/thomas-bingel/geberit-aquaclean)
served as an additional protocol reference.

The codes and names of the maintenance procedures, the settings for water hardness and odor
extraction after use, the toilet's usage counters and the meaning of the arm cleaning status
come from the open source project
[barloew/geberit-aquaclean-bridge-for-esp](https://github.com/barloew/geberit-aquaclean-bridge-for-esp)
(MIT).

## Development

```bash
npm test                                # unit tests, no hardware needed
homey app validate --level publish
homey app install                       # deploy to your Homey
```

The `test/` suite covers the frame protocol, the ESPHome API encoding, the
device state machine (queueing, keep-warm, backoff, circuit breaker) and
the consistency of `app.json`,
the locales and this documentation with the code.

A new version of the proxy firmware needs a higher `version` in
`esphome/webinstall/base.yaml` and an entry for it in `webinstall/changelog.json`, in every
language of the app. Without the first, **Look for an update** finds nothing. The last
three versions stay on the page by themselves (`webinstall/keep-versions.mjs`).


## License

MIT, see [LICENSE](LICENSE). Third-party artwork and references are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

*This is a community project with no affiliation to Geberit AG. Geberit and
AquaClean are trademarks of Geberit AG, used here only to identify the
compatible product. The Homey logo is a trademark of Athom B.V.*
