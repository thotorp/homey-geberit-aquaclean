# Bridge firmware: setup guide (optional)

The **Bridge** device type (ESP32-S3) is an optional alternative to the **ESPHome
proxy** device type. It talks to a small ESP32-S3 box that runs the
bridge firmware of the open source project
[barloew/geberit-aquaclean-bridge-for-esp](https://github.com/barloew/geberit-aquaclean-bridge-for-esp).
That firmware holds one
permanent Bluetooth connection to the toilet and re-serves it over the ESPHome native
API, so Homey, the physical remote, the Geberit Home app and Apple HomeKit can all work
at once.

You flash that firmware yourself; this app only talks to it afterwards. Everything below
is optional: if you use the ESPHome proxy device type, you do not need any of this.

This path is experimental. The firmware is validated by its author; this app's bridge
driver is built from the firmware's source and has had one first run against a real
board (see [Testing on real hardware](#testing-on-real-hardware)).

## Before you start

- **One path per toilet.** The toilet accepts a single Bluetooth connection, and the
  bridge holds it permanently. Do not keep an ESPHome proxy device running for the same
  toilet: remove it from Homey or unplug its ESP32 first. The same goes for any earlier
  bridge board: only one bridge may run per toilet.
- **Nothing carries over from a proxy device.** The bridge is another Homey device with
  other capability ids (`aqc_*`) and its own Flow cards, so Flows have to be rebuilt and
  Insights start again.

## Flasher (web installer)

Flash the bridge straight from the browser (Chrome or Edge on a computer), no ESPHome
or command line needed:

- **https://thotorp.github.io/geberit-aquaclean-bridge-for-esp/**

This installer is served from our own fork,
https://github.com/thotorp/geberit-aquaclean-bridge-for-esp, so the firmware this app is
developed against stays pinned and under our control. The fork tracks the upstream
project **barloew/geberit-aquaclean-bridge-for-esp**, https://github.com/barloew/geberit-aquaclean-bridge-for-esp (MIT),
whose firmware does all the Bluetooth and Geberit-protocol work.

## Hardware

- A dedicated **ESP32-S3 with at least 8 MB flash** (4 MB boards do not fit), with no
  other Bluetooth work on it. The installer has firmware for four boards: M5Stack AtomS3
  Lite (recommended by the firmware's author, validated by him), LilyGo T-Dongle-S3
  (validated by him), M5Stack AtomS3R (builds, untested on hardware) and Seeed XIAO
  ESP32S3 (builds, not tested by the firmware's author; this app's first hardware run
  was on one, with a test build of the firmware and not with the installer's image;
  the XIAO needs its U.FL antenna connected).
- One bridge per toilet, placed close to it (Bluetooth about -60 dBm ideal, -80 dBm
  minimum), on USB power and 2.4 GHz Wi-Fi.
- An ESP32-C3 / C6 / classic ESP32 does **not** run this firmware. Use the ESPHome
  proxy device type for those instead.

## Steps

1. **Flash.** Open the flasher above, connect the ESP32-S3 by USB and choose:
   - **Route: Native API** (Home Assistant, Homey, ioBroker). This is what Homey needs;
     an MQTT image cannot be added to Homey.
   - your **board**;
   - a **language**. Any language works: the app recognizes the entity names of all
     29. The texts the firmware reports as values (descaling status, last error, bridge
     health) arrive in that language, so pick the one you want to read.

   Press **Install** and enter your Wi-Fi in the same window when asked. If the bridge
   knows no Wi-Fi afterwards, it opens the hotspot **AquaClean Setup** (a captive
   portal) where you can enter it.
2. **Create the API key.** Open `http://aquaclean-xxxxxx.local/setup` (the last 6
   characters are from the board's MAC address; on the setup hotspot it is
   `http://192.168.4.1/setup`). Press **Generate random key**, copy it, and **Save to
   bridge**. This is the API encryption key, 44 characters of base64.
   The installer firmware starts in the time zone Europe/Amsterdam, and the bridge
   sets the toilet's clock from it. After step 3 the app sets the bridge's time zone
   to Homey's each time it connects (the device setting **Keep the bridge's time zone
   equal to Homey's**, on by default). With that setting off, set it on the bridge's
   web page (the same address without `/setup`), or on the device's repair screen in
   Homey: **Status** shows the bridge's time zone and has **Use Homey's time zone**.
3. **Add the device.** In Homey: **Add device -> Geberit AquaClean -> AquaClean
   (ESP32-S3 bridge)**. Let it discover the bridge (or type `aquaclean-xxxxxx.local`
   or its IP address), paste the API key and connect.
4. **Pair.** Open the device's repair screen in Homey (in the device settings) and go to
   **Pairing**: it pairs the bridge with the toilet (press the button, then switch the
   toilet off for about 30 seconds and on again), then the remote control with the
   bridge, and says how to add the toilet to the Geberit Home app again. Holding the
   button on the board for 3 seconds also starts the pairing with the toilet.
5. **Users (optional).** See [Users and profiles](#users-and-profiles).

If you build the firmware yourself without `api: encryption:`, leave the key blank.

Homey keeps track of the bridge by its MAC address (mDNS). When the bridge gets another
IP address, the device follows it by itself; an address typed in the device settings
still works and is used first. If the bridge cannot be reached, the device says why:
nothing answers at the address, the connection is refused, the key is wrong or missing,
or the bridge uses no encryption while a key is entered. Two limits: a device pointed
at a replacement board (another MAC address) is not followed until it is removed and
added again, and a bridge moved to another toilet keeps its day counters.

## Maintenance functions

Descaling, arm cleaning, unlocking the shower and the filter reset are procedures that
need someone at the toilet, so the firmware keeps them hidden until they are unlocked:

1. Give consent once. On the web-installer firmware: open
   `http://<bridge-address>/maintenance` and accept the notice. In a build of your own:
   set `maintenance_disclaimer_accepted: "true"`.
2. At the toilet, hold the maintenance key on the remote control. The bridge drops
   its connection for a moment and comes back with the maintenance entities. The first
   time, their tiles appear in Homey.
3. Maintenance ends after 60 minutes, with another long press of the key, with the
   **Physical maintenance** switch in Homey, or when the bridge restarts.

From Homey the Physical maintenance switch can only be switched off: switching it on
has to happen at the toilet. The maintenance tiles stay on the device once they have
appeared. While maintenance is off they do nothing: a press, or a Flow card that uses
one, fails with a message that says so. A procedure started from a distance cannot be
supervised; read the warning in the firmware project before you use these.

## Status and lid calibration

The repair screen of the device opens on **Status**: the current fault with its code
and meaning, the firmware's own "Last error" text, the bridge health, whether the
bridge reaches the toilet, and the toilet's model, article number, serial number,
firmware, production date and commissioning date. From there you reach **Pairing**,
**Users and profiles** and **Calibrate lid**.

**Calibrate lid** drives the firmware's lid buttons, for models with an automatic lid:
"Adjust lid opening angle", "Lid opening angle larger", "Lid opening angle smaller"
and "Save lid opening angle" as a guided sequence, and "Calibrate lid" as a single
step. They are on the firmware's Physical maintenance device, so they only work while
maintenance is unlocked as described above; the view says so and waits. An opening
angle that was started and not saved is saved by the app when the repair screen is
closed, and the device shows a warning if that was not possible. The app has no tile
and no Flow card for these, and it refuses to start one while someone is seated. The
firmware's "Lid offset" sensor is shown in the view when it has a value (the firmware
reads it only while its discovery switch is on).

## Users and profiles

The firmware recognizes who walks up to the toilet by the phone, watch or tracker they
carry, loads that user's profile and blinks the welcome light. The web-installer
firmware has no page of its own for setting this up, so the app has one: the repair
screen **Users and profiles** of the device.

- Pick a profile (1 to 3 are kept in the toilet, the same as the profile keys of the
  remote control; 4 to 6 are kept on the bridge), give its user a name and a welcome
  light color.
- **Link a phone or watch**: choose iPhone or Apple Watch, or Android, and start. Within
  two minutes, pair the phone with "AquaClean IRK" (Apple) or "AquaClean Keyboard"
  (Android) in its Bluetooth settings. The phone hands the bridge its Identity
  Resolving Key, and the view says so when it has arrived. During those two minutes
  the remote control and the Geberit Home app cannot reach the toilet through the
  bridge. A key you already have (32 hex digits, or base64) can be typed in instead.
- **Recognition range**: how strong the signal must be, -60 dBm to start with, about
  -80 for a phone in a pocket.
- **Stored settings**: what the base settings and each profile store (spray, water,
  seat, dryer), with the levels this toilet has. The Flow cards "Set [setting] to
  [value] in [profile]" and "Turn [setting] on or off in [profile]" write the same
  values.

An Identity Resolving Key is a credential: with it a device can be followed. The app
passes a key on to the bridge and does not store, show or log it; of the firmware's
"IRK" sensor it only uses whether a key is there. Linking a device that Home Assistant
tracks, and the firmware's "Show IRK", are not available from Homey.

## Supported toilet models

- **Validated** by the firmware's author: AquaClean **Sela**.
- **Supported** through the firmware's feature discovery, not individually
  hardware-verified: Mera Comfort, Mera Classic, Tuma Comfort, Tuma Classic and Cama.
- **Not supported**: the **AquaClean 4000** (it has no app and no remote control) and
  the **Alba** (Series 250, another protocol).

Capabilities a given model does not have are removed from the Homey device a few
minutes after the bridge has identified the toilet, and come back by themselves if the
bridge lists them later (the maintenance functions, for instance).

## Apple Home

Apple HomeKit is compiled into every web-installer image and stays off until it is
switched on. The Homey device has that switch (**Apple Home (HomeKit)**) and shows the
**HomeKit code** to add the accessory with; the bridge's own page
`http://<bridge-address>/homekit` shows the same code. In a build of your own it can
instead be made always-on (`geberit_aquaclean: homekit: enabled: true`). Apple Home
works beside Homey and does not go through this app.

## What the app does not offer

The app maps nearly every entity the firmware's own Homey app has. Not mapped: a few
diagnostics of the board itself, the demo mode, "Show IRK", and linking a device that
Home Assistant tracks. Use the firmware's own tools for those.

## Testing on real hardware

The app's bridge driver has had one run against a real board: a Mera Comfort with a
test build of the firmware (1.38.0-test3) on a Seeed XIAO ESP32-S3, on 2026-12-22.
Pairing in Homey, the encrypted link, the recognition of the entities, the values and
the lid command worked. What did not:

- The orientation light cannot be switched on a Mera Comfort with this firmware: the
  toilet does not report whether it is lit, and the firmware then drops the command.
  The app switches the light with its activation mode instead.
- Passing the remote control through the bridge did not work: the toilet refused to
  pair with the bridge. With the remote control paired with the bridge, the bridge
  itself carried out the keys it knows (the shower, Lady shower, spray intensity and
  arm position keys were seen to work; it does not know the dryer, odor extraction and
  fourth profile keys).
- After a restart of the bridge with the remote control still paired, the bridge lost
  the toilet every few seconds for eleven minutes, until "Unpair remote control" was
  pressed on the bridge. In Homey that button is **Forget the remote control** on the
  repair screen **Pairing**.
- The bridge hung once after moving to another Wi-Fi access point, until it was
  restarted. The app now says that the bridge has probably hung, instead of pointing
  at the API key.

The checks to make, with the log line or screen result to expect for each, and the
results of that run, are in [docs/BRIDGE_TEST_PLAN.md](../docs/BRIDGE_TEST_PLAN.md).

## Reference config

`aquaclean-bridge-atoms3-lite.yaml` is the example ESPHome config of the upstream project
barloew/geberit-aquaclean-bridge-for-esp (MIT),
included only as a reference for building the firmware by hand. The actual component is
pulled from that project's repository at build time; see the project link above. A hand-built
`route: api` image has no web interface, so there is no `/setup` or `/maintenance` page:
the API key comes from `secrets.yaml` and the maintenance consent from the substitution
named above.

This guide and the reference config describe third-party firmware. See
`../THIRD_PARTY_NOTICES.md` for licensing and attribution.
