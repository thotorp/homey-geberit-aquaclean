# Bridge firmware - optional setup guide

The **Bridge** device type (ESP32-S3) is an optional alternative to the **ESPHome
proxy** device type. It talks to a small ESP32-S3 box that runs the
**geberit-aquaclean-bridge-for-esp** firmware by Barry Loewer. That firmware holds one
permanent Bluetooth connection to the toilet and re-serves it over the ESPHome native
API, so Homey, the physical remote, the Geberit Home app and Apple HomeKit can all work
at once.

You flash that firmware yourself; this app only talks to it afterwards. Everything below
is optional - if you use the ESPHome proxy device type, you do not need any of this.

## Flasher (web installer)

Flash the bridge straight from the browser (Chrome or Edge), no ESPHome or CLI needed:

- **https://torp93.github.io/geberit-aquaclean-bridge-for-esp/**

This installer is served from our own fork,
https://github.com/torp93/geberit-aquaclean-bridge-for-esp, so the firmware this app is
tested against stays pinned and under our control. The fork tracks the upstream project
by **Barry Loewer**, https://github.com/barloew/geberit-aquaclean-bridge-for-esp (MIT),
whose firmware does all the Bluetooth and Geberit-protocol work.

## Hardware

- A dedicated **ESP32-S3 with at least 8 MB flash** (4 MB boards do not fit). Validated
  boards: M5Stack AtomS3 Lite, LilyGo T-Dongle-S3. One bridge per toilet, placed close
  to it (Bluetooth about -60 dBm ideal, -80 dBm minimum), on USB power and 2.4 GHz Wi-Fi.
- An ESP32-C3 / C6 / classic ESP32 does **not** run this firmware - use the ESPHome
  proxy device type for those instead.

## Steps

1. Open the flasher above in Chrome or Edge, connect the ESP32-S3 by USB, pick **Route:
   api**, your board and language, and press **Install**. Enter your Wi-Fi in the same
   window when asked.
2. Open `http://aquaclean-xxxxxx.local/setup` (the last 6 characters are from the board's
   MAC; on the setup hotspot it is `http://192.168.4.1/setup`). Press **Generate random
   key**, copy it, and **Save to bridge**. This is the API encryption key.
3. In Homey: **Add device -> Geberit AquaClean -> AquaClean Mera Comfort (Bridge)**, let
   it discover the bridge (or type `aquaclean-xxxxxx.local`), paste the API key, Connect.

If you build the firmware yourself without `api: encryption:`, leave the key blank.

## Supported toilet models

Validated on AquaClean **Sela**. Mera, Tuma and Cama are supported through the firmware's
feature discovery but are not individually hardware-verified; capabilities a given model
does not have simply stay empty. Alba (series 250) is not supported by the main firmware.

## Reference config

`aquaclean-bridge-atoms3-lite.yaml` is Barry Loewer's example ESPHome config (MIT),
included only as a reference for building the firmware by hand. The actual component is
pulled from his repository at build time; see the project link above. Apple HomeKit is a
compile-time option in that firmware (`geberit_aquaclean: homekit:`), independent of this
app.

This guide and the reference config describe third-party firmware. See
`../THIRD_PARTY_NOTICES.md` for licensing and attribution.
