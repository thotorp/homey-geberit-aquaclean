# The remote control, the side panel and Flow

What each key of a Geberit AquaClean Mera Comfort does, and what Homey learns when
somebody presses it. The menus on the back of the remote control are in
[The remote's menus](REMOTE_MENU.md).

The first column is a reference used in the tables further down. The second has the short
name in Norwegian too, since the app is used and tested in Norwegian. "Together" means that
the keys are down at the same time. A holding time is given only where the source gives one.

**Checked against:** version 1.18.0 of this app, which has the bridge and is not in the App
Store yet: its code and tests, and recorded logs of
one Mera Comfort with the older remote control. See [What this is based on](#what-this-is-based-on).

## In short

| | Bluetooth proxy | ESP32-S3 bridge |
|---|---|---|
| A key of the remote control starts a Flow | No | Yes, 22 keys |
| A long press can be told from a short one | No | Partly, see [How the key cards behave](#how-the-key-cards-behave) |
| Two keys together | No | No, two separate events |
| A key of the side panel starts a Flow | No | No |
| A Flow can start on what the key led to | Yes, for the showers, the dryer and more | Yes |

The toilet does not say **who** started something. A shower that starts can come from the
remote control, the side panel, the Geberit Home app or Homey, and looks the same in all four
cases.

With the proxy, the remote control has no connection to the toilet in the moments Homey is
connected. With the bridge both work at the same time.

## Two remote controls

| | Older | Newer |
|---|---|---|
| Manual | 2021 | 2024 and 2025 |
| Profile keys on the front | 4 | 3 |
| Position arrows on the front | left and right | up and down |
| Back | Display and four arrows | Also Home, Temperature, Care and maintenance, OK |

The three shortcut keys and OK of the newer one need firmware 28.0 or later on a Mera
Comfort [M24, p. 14].

## The front

| Ref. | Key and press | What it does | Source |
|---|---|---|---|
| F01 | Round key, short (*Dusj, kort*) | Seated and nothing running: starts the anal shower | M24 p. 13, 22 |
| F02 | Round key, short, while something runs | Stops the anal shower, the Lady shower or the dryer | M24 p. 13 |
| F03 | Round key, short, nobody seated | Opens or closes the lid. That nobody is seated comes from the bridge's logs, not from the manual | M24 p. 13 |
| F04 | Lady shower, short (*Ladydusj*) | Starts or stops the Lady shower | M24 p. 13, 23 |
| F05 | Dryer, short (*Tørker*) | Starts the dryer after a shower, or stops it | M24 p. 13, 23 |
| F06 | Odor extraction, short (*Luktavsug*) | Starts or stops the odor extraction | M24 p. 13 |
| F07 | Plus or minus, during a shower | Spray intensity up or down | M24 p. 24 |
| F08 | Plus or minus, while the dryer runs | Dryer intensity up or down | M24 p. 25 |
| F09 | One position arrow, during a shower | Moves the spray arm, in five steps | M24 p. 24 |
| F10 | Both position arrows together, during a shower | Oscillation on or off. The manual describes it for the anal shower; for the Lady shower see [U03](#open-questions) | M24 p. 22, M21 p. 21 |
| F11 | Profile key, short (*Brukerprofil*) | Gets the stored profile, after you have sat down | M24 p. 26, M21 p. 25 |
| F12 | Profile key, held for more than 2 seconds | Stores the settings in use in that profile. The newer remote control shows a short green light | M24 p. 25, M21 p. 24 |

### Store and get a profile

1. Sit down and set everything as you like it. Seat, water and dryer temperature are on the
   back of the remote control.
2. Hold **one** profile key for more than two seconds.
3. At a later visit, press the same key briefly after you have sat down.

## The back

| Ref. | Key and press | What it does | Source |
|---|---|---|---|
| B01 | Any key on the back | Wakes the display, which goes off after 30 seconds | M24 p. 27 |
| B02 | Home (*Hjem*) | Opens the main menu, newer remote control | M24 p. 14, 28 |
| B03 | Temperature (*Temperatur*) | A shortcut, newer remote control. The manual does not say what it opens | M24 p. 14 |
| B04 | Care and maintenance (*Pleie og vedlikehold*) | A shortcut, newer remote control. See K08 for the bridge | M24 p. 14 |
| B05 | Up, down, left, right (*Pil opp, ned, venstre, høyre*) | Moves in the menus and changes levels | M24 p. 14, 28, 31 |
| B06 | OK | Confirms and saves, newer remote control | M24 p. 28 |
| B07 | Up on the back, held for more than 2 seconds | Back to the base settings, older remote control | M21 p. 26 |

## The side panel on the toilet

| Ref. | Key and press | What it does | Source |
|---|---|---|---|
| S01 | Round key, short | Starts the anal shower when you are seated | M24 p. 16, 22 |
| S02 | Round key, held for 2 seconds | Starts the Lady shower | M24 p. 23 |
| S03 | Round key, short, during a shower | Stops the shower | M24 p. 16 |
| S04 | Upper or lower key, during a shower | Spray intensity up or down | M24 p. 16, 24 |

## Combinations, maintenance and pairing

**Careful:** K04 resets the toilet's settings and K05 resets the remote control. They are here
for reference. Do not use them to test anything.

| Ref. | Keys | What it does | Source |
|---|---|---|---|
| K01 | Upper side panel key and round key together, or plus and round key on the remote control | With the lid open and the seat ring raised: moves the spray arm out for cleaning | M24 p. 54 |
| K02 | Round key, during the cleaning | Moves the spray arm in and the dryer arm out | M24 p. 55 |
| K03 | Round key, at the next step | Moves the dryer arm in | M24 p. 55 |
| K04 | The two outermost profile keys, more than 2 seconds | **Factory reset of the toilet**, older remote control with four profile keys | M21 p. 17 |
| K05 | Home and Care and maintenance together, 5 seconds | **Factory reset of the remote control**, which then has to be assigned again | M24 p. 62 |
| K06 | Plus on the remote control and the upper side panel key together | Assigns the remote control to the toilet: about 30 seconds in the 2021 manual, about 20 in the newer ones. The 2024 text names only plus, but its drawing marks both keys | M21 p. 51, M24 p. 64, M25 p. 64 |
| K07 | Round key, after the lid has been fitted again | Puts the hinges in the right position | M24 p. 65 |
| K08 | Bridge only: the maintenance key, long. On a Mera Comfort, minus for 2 seconds with nobody seated | Shows or hides physical maintenance in the bridge, for at most 60 minutes. The minus key needs version 1.39.0 or later of the bridge's firmware | B1, B2, and the logs below for minus |
| K09 | Lady shower and Odor extraction together, 2 seconds, from the menu Care and maintenance | Opens the service menu | [The remote's menus](REMOTE_MENU.md#the-service-menu) |

K01, K04, K05, K06 and K09 are known to neither device type as combinations.

## What Homey sees

"State" means that a Flow can start on what happened, but not on the key. "Tile" means that
the value changes on the device, with no Flow card for the change.

| Ref. | Bluetooth proxy | ESP32-S3 bridge |
|---|---|---|
| F01, F02 | State: anal shower, Lady shower, dryer | Key `shower`, and the states |
| F03 | Nothing. The toilet does not report where the lid is | Key `shower`, with nobody seated |
| F04 | State: Lady shower | Key `lady_shower`, and the state |
| F05 | State: dryer. It also starts by itself after a shower | Key `dryer` ¹, and the state |
| F06 | The app's own estimate, from the switch of the visit | Key `odor_extraction` ¹. The state is the app's estimate |
| F07 | Tile | Keys `spray_plus`, `spray_minus`, and a card for the new level |
| F08 | Tile | The same two keys, and a card for the new level |
| F09 | Tile | Keys `arm_back`, `arm_forward`, and a card for the new position |
| F10 | Tile, but not during a Lady shower | The two arrow keys one by one, and a card for oscillation on or off |
| F11 | A counter per profile, read later | Keys `profile_1` to `profile_4` ¹. That a key was pressed, not that the profile was loaded |
| F12 | Nothing | Keys `profile_1_long` to `profile_4_long` ¹. That the key was held, not that anything was stored |
| B01 | Nothing | The firmware drops the wake-up signal. On the older remote control the key that wakes it still came through |
| B02 to B04, B06 | Nothing about the key | Keys `home`, `temperature`, `maintenance`, `ok`. Never seen in a log |
| B05 | Nothing about the key | Keys `arrow_up`, `arrow_down`, `arrow_left`, `arrow_right` |
| B07 | Nothing | Key `arrow_up_long`. Not whether the settings were reset |
| S01, S03 | State, as F01 and F02 | State |
| S02 | State: Lady shower | State |
| S04 | Tile | A card for the new level |
| K01 to K03 | The arm cleaning status, afterwards | Key `shower` from the remote control, and the arm cleaning status |
| K04, K05 | Nothing | Nothing |
| K06 | Nothing | Not examined |
| K07 | Nothing | Key `shower` |
| K08 | Does not apply | Keys `maintenance_long`, or `spray_minus_long` on a Mera Comfort, and a card for maintenance on or off |
| K09 | Nothing | Not seen in a log |

¹ The bridge's firmware 1.38.1 has no name for the dryer key, the odor extraction key and the
fourth profile key, and reports them as unknown, which starts no Flow. The release candidate of
1.39.0 names all three.

### The proxy on time and order

The proxy asks the toilet every 30 seconds, and every 2.5 seconds while somebody is seated.
A state card can therefore come that much later than the key, and something that starts and
stops between two questions is never seen. Levels of the visit are read about once a minute.

## The key cards of the bridge

All three are **When** cards and exist only on a bridge device.

| Card | Norwegian | What it gives |
|---|---|---|
| A remote control button was pressed<br>`bridge_remote_button_any` | En knapp på fjernkontrollen ble trykket | Tags: the key's name (`button`) and whether it was a long press (`long`) |
| A specific remote control button was pressed<br>`bridge_remote_button_one` | En bestemt knapp på fjernkontrollen ble trykket | A list with every key below, each also as a long press |
| A remote control button was pressed twice quickly<br>`bridge_remote_button_double` | En knapp på fjernkontrollen ble trykket to ganger raskt | The same list without the long presses |

The keys in the list. A long press has the same id with `_long` behind it, and the same name
with "(langt trykk)" in Norwegian.

| Id | English | Norwegian |
|---|---|---|
| `shower` | Anal shower | Analdusj |
| `spray_minus` | Spray − | Stråle − |
| `spray_plus` | Spray + | Stråle + |
| `arm_back` | Spray arm back | Dusjarm bakover |
| `arm_forward` | Spray arm forward | Dusjarm fremover |
| `lady_shower` | Lady shower | Ladydusj |
| `profile_1` | User profile 1 | Brukerprofil 1 |
| `profile_2` | User profile 2 | Brukerprofil 2 |
| `profile_3` | User profile 3 | Brukerprofil 3 |
| `arrow_right` | Arrow right | Pil høyre |
| `arrow_left` | Arrow left | Pil venstre |
| `arrow_down` | Arrow down | Pil ned |
| `arrow_up` | Arrow up | Pil opp |
| `oscillation` | Oscillating motion | Oscillering |
| `orientation_light` | Orientation light | Orienteringslys |
| `ok` | OK | OK |
| `temperature` | Temperature | Temperatur |
| `home` | Home | Hjem |
| `maintenance` | Care and maintenance | Pleie og vedlikehold |
| `dryer` | Dryer | Tørker |
| `odor_extraction` | Odor extraction | Luktavsug |
| `profile_4` | User profile 4 | Brukerprofil 4 |

`oscillation` and `orientation_light` are keys of their own on a Sela, not the two arrows
together.

Related cards on the bridge:

| Card | Kind | Norwegian | Use |
|---|---|---|---|
| `bridge_remote_last_button_changed` | When | Siste knappetrykk endres | The text of the last key, with pressed, long press or released |
| `bridge_remote_last_button_equals` | And | Siste knappetrykk er / er ikke … | |
| `bridge_remote_connected_on` | When | Fjernkontrollen kobler seg til | The remote control connects when a key is pressed and disconnects by itself |
| `bridge_remote_connected_off` | When | Fjernkontrollen kobler seg fra | So this is no battery alarm |
| `bridge_remote_connected_is_on` | And | Fjernkontrollen er / er ikke tilkoblet | |

### How the key cards behave

| Question | Answer | Based on |
|---|---|---|
| Two equal presses in a row | Both count. When they are at most a second apart, "pressed twice quickly" starts too, once however many quick presses follow | Code, and a log of the bridge |
| One short press | One event with firmware 1.38.1. **Two equal events with the release candidate of 1.39.0**: one when the key goes down and one when it is released. The app skips the second one, so a Flow runs once | Firmware source, logs, code. A Flow that ran twice for one press was seen on 30 December 2026, before the app skipped the second event |
| A long press | First the ordinary event, then the long one after about 2 seconds, and with the release candidate the ordinary one again on release, which the app skips. A Flow on the short press therefore also starts when the key is held | Firmware source, logs |
| Two keys together | Two separate events, no combination. Two events close to each other do not prove that the keys were down together | Firmware source, logs |
| App start, reconnect or restart of the bridge | An old press is not repeated as a new one by the key cards. "Last remote button changed" can come once, late, if another key was pressed while Homey was away | Code; partly simulated in tests |
| The round key with nobody seated | The tile calls it opening or closing the lid. The key cards still say `shower`. Add the condition "Bruker er / er ikke registrert" to tell the two apart | Code, tests |
| Does the toilet still do its own thing? | Yes, when the bridge passes the keys on to the toilet, which is its normal way of working | Firmware source, logs |

## Cards for what a key leads to

These start whoever or whatever was behind it. None of them proves a key press.

| When | Proxy | Bridge | Norwegian |
|---|---|---|---|
| Anal shower starts, stops | `aquaclean_anal_shower_running_true`, `_false` | `bridge_shower_active_on`, `_off` | Analdusjen starter, Analdusjen stopper |
| Lady shower starts, stops | `aquaclean_lady_shower_running_true`, `_false` | `bridge_lady_shower_active_on`, `_off` | Ladydusjen starter, Ladydusjen stopper |
| Dryer starts, stops | `aquaclean_dryer_running_true`, `_false` | `bridge_dryer_active_on`, `_off` | Tørkeren starter, Tørkeren stopper |
| Odor extraction starts, stops (the app's estimate) | `aquaclean_odour_extraction_running_true`, `_false` | `bridge_odor_running_on`, `_off` | Luktavsuget starter, Luktavsuget stopper |
| Oscillation on, off (both showers share it) | none | `bridge_oscillating_spray_on`, `_off` | Oscillerende analdusj ble slått på, Oscillerende analdusj ble slått av |
| Spray intensity | none | `bridge_spray_intensity_changed` | Strålestyrken for analdusjen endres |
| Lady shower spray intensity | none | `bridge_lady_spray_intensity_changed` | Strålestyrken for ladydusjen endres |
| Spray arm position | none | `bridge_spray_arm_position_changed` | Dusjarmposisjonen for analdusjen endres |
| Dryer intensity | none | `bridge_dryer_intensity_changed` | Tørkerluftstyrken endres |
| A user profile is recognized (by its key or by a phone) | none | `bridge_profile_user_recognized_on` | Brukerprofil … ble gjenkjent |
| Physical maintenance on, off | none | `bridge_maintenance_mode_on`, `_off` | Fysisk vedlikehold ble slått på, Fysisk vedlikehold ble slått av |
| Arm cleaning status changes | `aquaclean_service_state_changed` | `bridge_service_state_changed` | Status for armrengjøring endres |

## Then cards that do the same as a key

These are commands from Homey. They do not start the key cards.

| Then | Proxy | Bridge | Norwegian |
|---|---|---|---|
| Anal shower | `aquaclean_action_anal_shower_start`, `_stop` | `bridge_shower_start`, `_stop` | Start analdusjen, Stopp analdusjen |
| Lady shower | `aquaclean_action_lady_shower_start`, `_stop` | `bridge_lady_shower_start`, `_stop` | Start ladydusjen, Stopp ladydusjen |
| Dryer | `aquaclean_action_dryer_start`, `_stop` | `bridge_dryer_start`, `_stop` | Start tørkeren, Stopp tørkeren |
| Stop: the showers and the dryer, not the odor extraction | `aquaclean_action_stop` | `bridge_stop_all_press` | Stopp dusj og tørker |
| Odor extraction | `aquaclean_action_odour_extraction` | `bridge_odor_toggle_press` | Start eller stopp luktavsuget |
| Lid | `aquaclean_action_lid` | `bridge_lid_toggle_press` | Åpne eller lukk toalettlokket |
| Oscillation | none for the visit | `bridge_oscillating_spray_turn_on`, `_turn_off` | Slå på oscillerende analdusj, Slå av oscillerende analdusj |
| A level of the visit | `aquaclean_action_set_session_level` | one card per level, such as `bridge_spray_intensity_set` | Sett et nivå for denne økten; Sett strålestyrken for analdusjen til … |
| Use a stored profile | none, the toilet offers no way | `bridge_profile_activate_press` | Aktiver innstillinger for brukerprofil … |
| Store a profile | none for the settings in use | `bridge_profile_store_press` | Lagre innstillinger i brukerprofil … |

## Open questions

| Ref. | Question | What is known |
|---|---|---|
| U01 | Plus and minus together on the remote control | Not in the manuals of the Mera Comfort, and never seen in a log. The bridge project describes it for oscillation on the Alba |
| U02 | Both intensity keys of the side panel together | Nothing found |
| U03 | Both position arrows during the **Lady shower** | **They work on the one Mera Comfort that was tested**, with the older remote control: on 28 December 2026 the toilet switched oscillation on or off all eight times, and a short press was enough. The toilet switches it off about a second after a Lady shower starts, so press while it runs. The manual describes the arrows for the anal shower only |
| U04 | Both position arrows while the dryer runs | Nothing found |
| U05 | The Temperature key while the dryer runs | Plus and minus set the intensity. Whether a new temperature reaches a dryer that already runs is not known |
| U06 | Sela | Both the older and the 2024 remote control have a key of their own for oscillation and one for the orientation light [S1 p. 13, S2 p. 10]. No log of one was available |
| U07 | Alba: round key and minus for 5 seconds | Starts descaling, according to the bridge project. The bridge does not support the Alba. Do not try it on other models |
| U08 | Which stored profile the fourth key of the older remote control uses | Do not take it for user profile 4 of the bridge: with firmware 1.38.1 profiles 1 to 3 are in the toilet and 4 to 6 in the bridge only. The release candidate of 1.39.0 has the toilet's fourth profile as profile 4 when the remote control has four keys |

## What this is based on

- **Code**: the proxy in `drivers/mera_comfort/device.js` (`setStatusCapabilityValue` starts
  the cards) and `drivers/mera_comfort/tiles.js`; the bridge in `drivers/bridge/device.js`
  (`_bind`, `_onRemoteKey`) and `lib/bridge-flows.js` (`onEvent`). Every card is in `app.json`
  under its id. The names of the keys are in `tools/bridge-flow-texts.js` (`REMOTE_KEYS`).
- **Tests** simulate events, not a remote control: `test/bridge-controls.test.js`,
  `test/bridge-flows.test.js`, `test/bridge-tiles.test.js` and `test/device-status.test.js`.
- **Logs** of the bridge on one Mera Comfort with the older remote control, 22 to 30 December
  2026, with test builds of the bridge's firmware up to the release candidate of 1.39.0. All 16
  keys of that remote control were seen, short and long. `oscillation`, `orientation_light`,
  `ok`, `temperature`, `home` and `maintenance` were not: that remote control does not have them.
- **Not tested**: the newer remote control, a Sela, and the resets K04 and K05.

## Sources

- **M21**: [Geberit AquaClean Mera Comfort, 966.737.00.0 (06), 03/2021](https://cdn.data.geberit.com/documents/966.737.00.0_06.pdf)
- **M24**: [Geberit AquaClean Mera Comfort, 966.737.00.0 (09), 06/2024](https://cdn.data.geberit.com/documents/966.737.00.0_09.pdf)
- **M25**: [Geberit AquaClean Mera Comfort, 966.737.00.0 (10), 09/2025](https://media.flisekompaniet.no/626ff0a0-6744-46e4-a97f-b30c66fa0ecf/b46c88c6-85d9-4737-8dd1-661dbf6e573a/klhBi71g9MGbwrJUny9DwAQv3/QwNUHHT3G31N49wgPwU7fyEKw.pdf#page=64)
- **S1**: [Geberit AquaClean Sela, 968.686.00.0 (06)](https://cdn.data.geberit.com/documents/968.686.00.0_06.pdf#page=13)
- **S2**: [Geberit AquaClean Sela, 968.686.00.0 (07)](https://cdn.data.geberit.com/documents-a6/968.686.00.0_07-A6.pdf#page=10)
- **B1**: [barloew/geberit-aquaclean-bridge-for-esp](https://github.com/barloew/geberit-aquaclean-bridge-for-esp), the firmware of the bridge: user profiles and physical maintenance. The keys are in [remote_link.cpp](https://github.com/barloew/geberit-aquaclean-bridge-for-esp/blob/30fd2e664dbc2a7ef7bec3a8c528251ca14c965b/components/geberit_aquaclean/remote_link.cpp#L80-L96)
- **B2**: [its changelog](https://github.com/barloew/geberit-aquaclean-bridge-for-esp/blob/30fd2e664dbc2a7ef7bec3a8c528251ca14c965b/CHANGELOG.md) and [its models](https://github.com/barloew/geberit-aquaclean-bridge-for-esp/blob/30fd2e664dbc2a7ef7bec3a8c528251ca14c965b/docs/models.md)

This project is not made by Geberit.
