# Third-party notices

The Geberit application-protocol implementation was informed by these public
projects:

- `jens62/geberit-aquaclean`
  (<https://github.com/jens62/geberit-aquaclean>), MIT License.
- `thomas-bingel/geberit-aquaclean`
  (<https://github.com/thomas-bingel/geberit-aquaclean>).

No third-party runtime code or dependency is bundled in the Homey app. The
references were used to verify UUID roles, message framing, CRC behavior,
session initialization, flow control, and safe system-state parameters.

## Product photography

The app and driver store images are Geberit product photography, used with
permission from Geberit AG. Copyright remains with Geberit AG; they are not
covered by this project's MIT licence and may not be reused from here.

Everything else in this project (code, icons, diagrams) is covered by the
licences described below.

## Icons

The app icon, the driver icon, and the capability icons of the ESPHome proxy
device type are derived from **Material Design Icons** by Pictogrammers
(<https://pictogrammers.com/library/mdi/>), licensed under the
**Apache License 2.0**.

Each icon file names the source glyph in a comment. The path data is used
verbatim; only the canvas was scaled from the original 24x24 viewBox to the
500x500 one Homey expects.

Glyphs used: `bluetooth-connect`, `bluetooth-off`, `clock-check-outline`,
`gender-female`, `hair-dryer`, `air-filter`, `fan-clock`, `water-sync`,
`toilet`, `stop-circle-outline`, `spray-bottle`, `alert-circle-outline`,
`text-box-outline`, `refresh`.

`anal-shower.svg` is derived from the MDI glyph `sprinkler-variant`: the canvas
is rotated a quarter turn and the downward spray fan is removed, so the nozzle
reads as a shower arm spraying upward. The remaining path data is unmodified.

### Icons taken from the jens62 reference repository

Eight capability icons come from `graphics/` in
<https://github.com/jens62/geberit-aquaclean>. They are scaled and centred into
a 500x500 canvas; the drawings themselves are unchanged.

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

The **ESPHome proxy** device type above is this app's own work and bundles no
third-party runtime code. The optional **Bridge** device type (ESP32-S3) is a client
for a third-party project and reuses some of its material under the terms below.

### @2colors/esphome-native-api

The Bridge driver talks to the ESP32-S3 over the ESPHome native API using
[`@2colors/esphome-native-api`](https://github.com/Nafaya/esphome-native-api) (MIT).
This is the one runtime dependency the app has, and it is only used by the Bridge driver.

### geberit-aquaclean-bridge-for-esp (barloew)

The Bridge device type is a Homey client for the ESP32-S3 bridge firmware
**geberit-aquaclean-bridge-for-esp** by **barloew**
(<https://github.com/barloew/geberit-aquaclean-bridge-for-esp>), MIT License
(Copyright (c) 2026 the geberit-aquaclean-bridge-for-esp authors).

All Bluetooth and Geberit-protocol work for this path is done by that firmware; the app
only consumes the entities it exposes. The entity names, object ids and capability
layout in `lib/bridge-entities.js` were derived from that project. `firmware/` holds
barloew's reference ESPHome config (MIT) for convenience; the firmware itself is
built with ESPHome (GPL-3.0 core) and is not vendored here. Users flash it from our own
fork's web installer (<https://torp93.github.io/geberit-aquaclean-bridge-for-esp/>), a
fork of barloew's upstream project kept pinned and under our control; all
Bluetooth and Geberit-protocol work remains his.

The Bridge device type's Flow cards, including their titles in all 13 languages, are
taken from the Homey app in that repository (`homey/`, MIT, upstream commit `e7167b1`):
`tools/gen-bridge-flow.js` copies the cards for the entities this app has as
capabilities into `app.json`, and `lib/bridge-flows.js` follows that app's
`homey/lib/flows.js` for its run listeners and trigger firing.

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
