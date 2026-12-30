# Third-party notices

## Protocol references

The Geberit application-protocol implementation of this app was
informed by these public projects:

- `jens62/geberit-aquaclean`
  (<https://github.com/jens62/geberit-aquaclean>), MIT License.
- `thomas-bingel/geberit-aquaclean`
  (<https://github.com/thomas-bingel/geberit-aquaclean>).
- `barloew/geberit-aquaclean-bridge-for-esp`
  (<https://github.com/barloew/geberit-aquaclean-bridge-for-esp>), MIT License
  (Copyright (c) 2026 the geberit-aquaclean-bridge-for-esp authors).

No code from the first two is bundled in the Homey app. They were used to verify
UUID roles, message framing, CRC behavior, session initialization, flow control, and
safe system-state parameters. Icons taken from the first one are listed under
[Icons](#icons).

From the third come the codes and names of the maintenance procedures (descaling, arm
cleaning, lid calibration), the settings for water hardness and odor extraction after
use, the settings for one visit, the toilet's usage counters, the days until the shower is locked, and the meaning of
the arm cleaning status and the descaling steps. `docs/PROTOCOL.md` says for each of them
whether it has been confirmed on a toilet.

## Bundled runtime code

None. The app has no npm dependencies: its ESPHome native API client
(`lib/esphome-api.js`, `lib/esphome-ble.js`), the firmware upload
(`lib/esphome-ota.js`) and its Geberit protocol code (`lib/aquaclean-protocol.js`) are this
project's own.

## Product photography

The app and driver store images are Geberit product photography, used with
permission from Geberit AG. Copyright remains with Geberit AG; they are not
covered by this project's MIT licence and may not be reused from here.

Everything else in this project (code, icons, diagrams) is covered by the
licences described below.

## Icons

Where each icon comes from:

| Icon | Source |
|---|---|
| App icon (`assets/icon.svg`) | The Geberit logo, scaled to Homey's canvas. It identifies the brand the app is for, as Homey's app guidelines ask. The logo is a trademark of Geberit AG and is not covered by this project's MIT licence. |
| Driver icon (`drivers/mera_comfort/assets/icon.svg`) | This project's own line drawing of the toilet. No third-party glyph. |
| `assets/capability-icons/` | Material Design Icons and the jens62 reference repository, file by file below. |
| `assets/capabilities/` | Several sources, see [below](#icons-in-assetscapabilities). |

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
| `user-seat.svg` | `is_user_sitting.svg` | Metadata in the source file names `icons8-toilet-100.svg`: **originally from Icons8**. No longer used; kept for devices that got it with an earlier version |
| `filter.svg` | `filter.svg` | |
| `fan.svg` | `fan.svg` | |
| `oscillation.svg` | `oscillation.svg` | |
| `seat-heater.svg` | `toiletseatheater.svg` | |
| `shower-arm.svg` | `showerarm_forward.svg` | |
| `spray.svg` | `spray.svg` | |

Not every file is wired to a capability at present (`bluetooth.svg`, `fan.svg`,
`flush.svg`, `oscillation.svg`, `seat-heater.svg`, `spray.svg`,
`thermometer.svg`, `user-seat.svg` and `water-temperature.svg` are not), but all of them ship in the
repository and are therefore listed.

These files are redistributed here with attribution, on the basis of that
repository's MIT licence. This app builds directly on the protocol work in
`jens62/geberit-aquaclean`, and both the icons and the protocol knowledge are
credited to that project.

**Provenance note, kept for transparency:** an MIT licence covers a
repository author's own work; where a file has third-party origins the
original licence applies. The source file of `user-seat.svg`,
`is_user_sitting.svg` in that repository, carries metadata naming `icons8-toilet-100.svg`. If any rights holder objects to a file's inclusion, it
will be replaced on request: each icon is a separate, drop-in-replaceable file.

### Icons in `assets/capabilities/`

- **Material Design Icons**, the same icon set and licence as above: the 16 files named
  `mdi-*.svg`. Path data is verbatim from `@mdi/svg` 7.4.47, scaled to the 500x500 canvas.
  The choice of glyph mostly follows the firmware of the project
  `barloew/geberit-aquaclean-bridge-for-esp`. Glyphs used: `arrow-expand-horizontal`, `barcode`, `calendar-clock`, `chip`, `counter`, `human-cane`, `identifier`, `lock-clock`, `thermometer`, `thermometer-water`, `timer-outline`, `timer-play-outline`, `timer-sand`, `water-opacity`, `water-sync`, `water-thermometer`.
- **barloew/geberit-aquaclean-bridge-for-esp** (<https://github.com/barloew/geberit-aquaclean-bridge-for-esp>),
  MIT License, Copyright (c) 2026 the geberit-aquaclean-bridge-for-esp authors: `bulb.svg`,
  `dryer_heating.svg`, `dryer_intensity.svg`, `lady_spray_intensity.svg`,
  `lid_sensor_range.svg`, `seat_heating.svg`, `spray_intensity.svg` and `system_flush.svg`
  are taken from that project's `images/ui/`. Per the project's own notes, its glyphs are
  redrawn from Geberit's app icons.
- **Made for this app from drawings of jens62/geberit-aquaclean** (MIT):
  `oscillating-shower.svg` has the drawing of `anal-shower.svg` (`analshower.svg`), and
  `oscillating-lady-shower.svg`, `oscillating-lady-shower-session.svg` and
  `oscillating-lady-shower-always.svg` have the figure of `lady-shower.svg` (`ladywash.svg`).
  The double arrow, the clock and the infinity sign are drawn for this app.
- **Drawn for this app**: `toilet.svg`, the same line drawing as the driver icon,
  `user-on-toilet.svg`, `fault-log.svg`, and `profile1_uses.svg` to `profile4_uses.svg`. Only the outlines of
  the digits in the last four are from the profile icons in `images/ui/` of
  barloew/geberit-aquaclean-bridge-for-esp (MIT).

The MIT License of the two projects reads as follows, each with its own copyright notice:

> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

## Trademarks

Geberit, AquaClean, Sela, Mera, Tuma, Cama and Alba are trademarks of Geberit AG; other names (Bluetooth, Wi-Fi, Espressif, ESP32,
ESPHome, Home Assistant, Homey) belong to their respective owners. This app is
independent and not affiliated with or endorsed by Geberit AG.
