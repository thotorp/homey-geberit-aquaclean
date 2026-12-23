# Third-party notices

## Protocol references

The Geberit application-protocol implementation of the ESPHome proxy device type was
informed by these public projects:

- `jens62/geberit-aquaclean`
  (<https://github.com/jens62/geberit-aquaclean>), MIT License.
- `thomas-bingel/geberit-aquaclean`
  (<https://github.com/thomas-bingel/geberit-aquaclean>).

No code from these two projects is bundled in the Homey app. They were used to verify
UUID roles, message framing, CRC behavior, session initialization, flow control, and
safe system-state parameters. Icons taken from the first one are listed under
[Icons](#icons).

## Bundled runtime code

The app has exactly one direct runtime dependency, and only the optional Bridge device
type uses it:

- [`@2colors/esphome-native-api`](https://github.com/twocolors/esphome-native-api)
  1.3.7, MIT License. The Bridge driver uses it for the encrypted ESPHome native API
  connection to the ESP32-S3 (`lib/bridge-link.js`).

npm installs these packages with it, and they ship inside the app too:

| Package | Licence |
|---|---|
| `@richardhopton/noise-c.wasm` | 0BSD |
| `google-protobuf` | BSD-3-Clause and Apache-2.0 |
| `multicast-dns` | MIT |
| `dns-packet` | MIT |
| `@leichtgewicht/ip-codec` | MIT |
| `thunky` | MIT |

The ESPHome proxy device type uses none of them: its ESPHome native API client
(`lib/esphome-api.js`, `lib/esphome-ble.js`) and its Geberit protocol code
(`lib/aquaclean-protocol.js`) are this project's own.

## Product photography

The app and driver store images are Geberit product photography, used with
permission from Geberit AG. Copyright remains with Geberit AG; they are not
covered by this project's MIT licence and may not be reused from here.

The images of the Bridge driver are the same photograph with a badge in the lower left
corner that shows a microcontroller chip, so the two device types can be told apart in
Homey's list. `tools/gen-bridge-images.py` draws the badge from plain shapes; nothing
from a third party is added, and the photograph under it stays Geberit's.

Everything else in this project (code, icons, diagrams) is covered by the
licences described below.

## Icons

Where each icon comes from:

| Icon | Source |
|---|---|
| App icon (`assets/icon.svg`) | The Geberit logo, scaled to Homey's canvas. It identifies the brand the app is for, as Homey's app guidelines ask. The logo is a trademark of Geberit AG and is not covered by this project's MIT licence. |
| ESPHome proxy driver icon (`drivers/mera_comfort/assets/icon.svg`) | This project's own line drawing of the toilet. No third-party glyph. |
| Bridge driver icon (`drivers/bridge/assets/icon.svg`) | The same drawing with a microcontroller chip, see [Bridge driver icon](#bridge-driver-icon). |
| `assets/capability-icons/` (ESPHome proxy device type) | Material Design Icons and the jens62 reference repository, file by file below. |
| `assets/capabilities/` (Bridge device type) | The bridge firmware project and Material Design Icons, see [Bridge capability icons](#bridge-capability-icons). |

### Material Design Icons

Eleven files in `assets/capability-icons/` are glyphs from **Material Design Icons** by
Pictogrammers (<https://pictogrammers.com/library/mdi/>), licensed under the
**Apache License 2.0**. Each file names its source glyph in a comment. The path data is
used verbatim; only the canvas was scaled from the original 24x24 viewBox to the
500x500 one Homey expects.

| File in this app | Glyph |
|---|---|
| `bluetooth.svg` | `bluetooth-connect` |
| `bluetooth-alert.svg` | `bluetooth-off` |
| `bluetooth-plain.svg` | `bluetooth` |
| `clock-check.svg` | `clock-check-outline` |
| `error.svg` | `alert-circle-outline` |
| `odour-run-on.svg` | `fan-clock` |
| `raw-status.svg` | `text-box-outline` |
| `refresh.svg` | `refresh` |
| `stop.svg` | `stop-circle-outline` |
| `thermometer.svg` | `thermometer` |
| `water-temperature.svg` | `thermometer-water` |

### Icons taken from the jens62 reference repository

Fourteen files in `assets/capability-icons/` come from `graphics/` in
<https://github.com/jens62/geberit-aquaclean>. They are scaled and centred into
a 500x500 canvas; the drawings themselves are unchanged. Each file names its source in
a comment.

| File in this app | Source file | Notes |
|---|---|---|
| `anal-shower.svg` | `analshower.svg` | Inkscape, no stated origin |
| `lady-shower.svg` | `ladywash.svg` | Inkscape, no stated origin |
| `dryer.svg` | `airdryer.svg` | Inkscape, no stated origin |
| `odour.svg` | `odourextraction.svg` | Inkscape, no stated origin |
| `lid.svg` | `adjustabletoiletseat.svg` | Inkscape, no stated origin |
| `flush.svg` | `flush.svg` | Inkscape, no stated origin |
| `descaling.svg` | `descaling.svg` | Inkscape, no stated origin |
| `user-seat.svg` | `is_user_sitting.svg` | Metadata names `icons8-toilet-100.svg`: **originally from Icons8** |
| `filter.svg` | `filter.svg` | |
| `fan.svg` | `fan.svg` | |
| `oscillation.svg` | `oscillation.svg` | |
| `seat-heater.svg` | `toiletseatheater.svg` | |
| `shower-arm.svg` | `showerarm_forward.svg` | |
| `spray.svg` | `spray.svg` | |

Not every file is wired to a capability at present (`bluetooth.svg`, `fan.svg`,
`flush.svg`, `oscillation.svg`, `seat-heater.svg`, `shower-arm.svg`, `spray.svg`,
`thermometer.svg` and `water-temperature.svg` are not), but all of them ship in the
repository and are therefore listed.

These files are redistributed here with attribution, on the basis of that
repository's MIT licence. This app builds directly on the protocol work in
`jens62/geberit-aquaclean`, and both the icons and the protocol knowledge are
credited to that project.

**Provenance note, kept for transparency:** an MIT licence covers a
repository author's own work; where a file has third-party origins the
original licence applies. One file (`user-seat.svg`) carries metadata naming
`icons8-toilet-100.svg` as its source. If any rights holder objects to a
file's inclusion, it will be replaced on request: each icon is a separate,
drop-in-replaceable file, and a hand-drawn clean-licence alternative for
`user-seat.svg` exists and can be swapped in immediately.

## Bridge device type (optional)

The **ESPHome proxy** device type above is this app's own work and uses no third-party
runtime code. The optional **Bridge** device type (ESP32-S3) is a client for a
third-party project and reuses some of its material under the terms below.

### @2colors/esphome-native-api

The Bridge driver talks to the ESP32-S3 over the ESPHome native API using
[`@2colors/esphome-native-api`](https://github.com/twocolors/esphome-native-api) (MIT),
the one direct runtime dependency listed under
[Bundled runtime code](#bundled-runtime-code). `lib/esphome-patch.js` completes that
library's message-id table at start-up from the library's own `api.proto`; nothing in
`node_modules` is modified.

### barloew/geberit-aquaclean-bridge-for-esp

The Bridge device type is a Homey client for the ESP32-S3 bridge firmware of the open
source project
[barloew/geberit-aquaclean-bridge-for-esp](https://github.com/barloew/geberit-aquaclean-bridge-for-esp),
MIT License (Copyright (c) 2026 the geberit-aquaclean-bridge-for-esp authors).

All Bluetooth and Geberit-protocol work for this path is done by that firmware; the app
only consumes the entities it exposes. The entity names, object ids and capability
layout in `lib/bridge-entities.js` were derived from that project. `firmware/` holds
that project's reference ESPHome config (MIT) for convenience; the firmware itself is
built with ESPHome (GPL-3.0 core) and is not vendored here. Users flash it from our own
fork's web installer (<https://thotorp.github.io/geberit-aquaclean-bridge-for-esp/>), a
fork of the upstream project kept pinned and under our control; all
Bluetooth and Geberit-protocol work remains that project's.

The Bridge device type's Flow cards, including their titles in all 13 languages, are
taken from the Homey app in that repository (`homey/`, MIT, upstream commit `e7167b1`):
`tools/gen-bridge-flow.js` copies the cards for the entities this app knows
(`lib/bridge-entities.js`) into `app.json`, and `lib/bridge-flows.js` follows that app's
`homey/lib/flows.js` for its run listeners and trigger firing. The remaining bridge cards
are this project's own: cloned from the ESPHome proxy cards, or written for it in
`tools/bridge-flow-texts.js`.

The names by which the app recognizes the firmware's entities and sub-devices in all
29 firmware languages come from the same source (the `match` table of
`homey/lib/entities.json`, plus `components/geberit_aquaclean/lang/` for the entities that
table leaves out): `tools/gen-bridge-match.js` reduces them to `lib/bridge-match.json`.
`lib/bridge-link.js` follows that app's `homey/lib/esphome.js` in how it lists entities
and addresses them by sub-device.

The same tool writes `lib/bridge-options.json`: the option texts of the firmware's
selects and status sensors in its 29 languages (the `options` section of the files in
`components/geberit_aquaclean/lang/`, MIT). The app uses them to recognize which
orientation light modes a toilet has, to tell an idle descaling status from a running
one, and to read a fault code out of the firmware's "last error" text; the titles of the
light modes shown in Homey are these texts. The titles of the capabilities that carry
the firmware's own entity name (orientation light, last descaling, the profile use
counters and the like) are the `names` of the same files in Homey's 13 languages.

### Bridge driver icon

`drivers/bridge/assets/icon.svg` is this project's own line drawing of the toilet (the
proxy driver's icon), reduced, with a microcontroller chip drawn for it from plain
shapes by `tools/gen-bridge-images.py`. It contains no third-party glyph.

### Bridge capability icons

The icons in `assets/capabilities/` are used only by the Bridge device type. They come
from two sources:

- Files without a prefix are taken from that project's `images/ui/` (MIT). Per the
  project's own notes, its AquaClean function/profile glyphs are derived (redrawn) from
  Geberit's app icons.
- Files named `mdi-*.svg` cover the entities that have no glyph in `images/ui/`. Each one
  is the **Material Design Icons** glyph (Apache License 2.0, see above) that the firmware
  itself assigns to the same entity (`components/geberit_aquaclean/__init__.py`, upstream
  commit `e7167b1`), so the app shows the same symbol the firmware does. Path data is
  verbatim from `@mdi/svg` 7.4.47, scaled to the 500x500 canvas. One substitution: the
  firmware uses `apple` (the Apple logo) for the Apple Home switch; this app uses
  `home-automation` instead, since the Apple logo is a trademark.

  Glyphs used: `account-key`, `alert`, `alert-circle-outline`, `arrow-expand-horizontal`,
  `barcode`, `brightness-auto`, `calendar-clock`, `chip`, `close-circle-outline`,
  `connection`, `counter`, `home-automation`, `human-cane`, `identifier`, `lock-clock`,
  `lock-open-variant-outline`, `memory`, `play-circle-outline`, `seat-recline-normal`,
  `sine-wave`, `skip-next`, `skip-next-circle-outline`, `spray`, `stop-circle-outline`,
  `thermometer-water`, `timer-outline`, `timer-play-outline`, `timer-sand`, `toilet`,
  `tune-vertical`, `water-opacity`, `water-sync`, `water-thermometer`.

The `aquaclean_*` capabilities of the ESPHome proxy device type keep their own Material
Design icons described above, unchanged.

### Trademarks

Geberit, AquaClean, Sela, Mera, Tuma, Cama and Alba are trademarks of Geberit AG; Apple,
HomeKit and Siri belong to Apple Inc.; other names (Bluetooth, Wi-Fi, Espressif, ESP32,
ESPHome, Home Assistant, Homey) belong to their respective owners. This app is
independent and not affiliated with or endorsed by Geberit AG.
