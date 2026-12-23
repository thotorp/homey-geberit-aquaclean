'use strict';

// Single source of truth for the bridge device type.
//
// Every entry describes ONE Geberit AquaClean function as the ESP32 bridge by
// barloew (https://github.com/barloew/geberit-aquaclean-bridge-for-esp, MIT)
// exposes it over the ESPHome native API. The data here was extracted from that
// project's own component (components/geberit_aquaclean/__init__.py + lang/en.yaml)
// and its Homey app (homey/lib/entities.json); all credit for the firmware and the
// protocol work is barloew's.
//
// Four files consume this list:
//   tools/gen-bridge-match.js -> writes lib/bridge-match.json: the names the firmware
//                                gives the entities listed here, in its 29 languages,
//                                and lib/bridge-options.json: the firmware's option
//                                lists (`optionKeys`). Re-run it after adding a spec
//                                with a new bridgeKey. Run it FIRST: the other two
//                                generators read what it writes.
//   tools/gen-app-json.js     -> writes the Homey `capabilities` block + the driver's
//                                capability list into app.json (so 100+ capabilities are
//                                generated, never hand-maintained).
//   tools/gen-bridge-flow.js  -> writes the bridge_* Flow cards into app.json and
//                                lib/bridge-flow.json.
//   lib/entity-map.js         -> matches the ESPHome entities of a session to their
//                                capabilities at runtime.
//
// Matching strategy (see entity-map.js): the firmware names its entities in the language
// it was built in, ESPHome no longer sends an object_id, and with the bridge's
// sub_devices:true the same name exists on several sub-devices. So an entity is matched
// on its sub-device and name through lib/bridge-match.json, by its `bridgeKey` (the
// firmware's own key for the entity; `altKeys` for a second firmware entity that fills
// the same capability on other models). `objectId`, `name`, `altIds` and `altNames`
// are the English fallback for a name the table does not know.
//
// `kind` drives UI + command/state behaviour:
//   button       -> Homey boolean, setable only, uiComponent "button"; command = push()
//   switch       -> Homey boolean, get+set, uiComponent "toggle";     command = setState(bool)
//   number       -> Homey number,  get+set;                           command = setState(num)
//   enum         -> Homey enum,     get+set;                           command = setState(optionString)
//   binsensor    -> Homey boolean, read-only, uiComponent "sensor", insights
//   numsensor    -> Homey number,  read-only, uiComponent "sensor", insights
//   textsensor   -> Homey string,  read-only, uiComponent "sensor"  (strings are not charted in Insights)
//   text         -> same as textsensor in Homey, but the ESPHome entity is a writable Text
//                   (the profile user names); writable from Flow only, command = setState(string)
//   light        -> Homey boolean, get+set, uiComponent "toggle"; the ESPHome entity is a
//                   Light, of which only on/off is used;             command = setState(bool)
//   timestamp    -> Homey string, read-only: an ESPHome Sensor that carries a moment in
//                   time (seconds since 1970 on the toilet's clock, which keeps local
//                   time), shown as the local date YYYY-MM-DD
//   time         -> Homey string "HH:MM", read-only in the UI; the ESPHome entity is a
//                   Time, writable from Flow only;                   command = setState("HH:MM")
//   event        -> no value and no capability: an ESPHome Event entity, which only fires
//                   Flow triggers (the remote control button)
//   daycount     -> Homey number, read-only, insights; no ESPHome entity. Derived by the
//                   device from the lifetime counter named in `from` (count since local midnight)
//   appstate     -> Homey boolean, read-only, uiComponent "sensor", insights; no ESPHome
//                   entity. Something the toilet does not report and the device works out
//                   itself (whether the odor extraction is running). `from` names the
//                   capability whose entity tells that the toilet has the function at all:
//                   the capability goes and comes with that one
//
// `cat` is only used to group things in docs. `icon` (optional) is an SVG filename in
// /assets/capabilities that the generator wires onto the capability, or the full path of an
// icon of the proxy device type: what both device types have looks the same on both.
//
// Optional fields:
//   flowOnly     the entity is used from Flow cards only and gets NO Homey capability, so
//                the device page is not flooded with tiles. `cap` is then only the id the
//                Flow map and the device know the entity by.
//   neutral      (enum) what the options mean differs per toilet model, so the option ids
//                in `options` say nothing but the position; the labels and the valid set
//                come from the entity's own option list (drivers/bridge/device.js).
//   optionsNo    (enum) the Norwegian titles of `options`, in the same order. The ids in
//                `options` are the firmware's English option texts and so double as the
//                English titles; the other eleven languages are kept in app.json.
//   optionKeys   the firmware's option lists (keys of "options" in its lang files) an
//                enum or a text sensor takes its values from, in lib/bridge-options.json.
//                Give every enum whose list the firmware has one: its values are then
//                titled from that list in all 13 languages (tools/gen-app-json.js; the
//                ids and `optionsNo` are checked against it), and the same words name
//                the options in the Flow cards and in the "changed" token. An enum
//                without it shows its English ids there.
//   faultText    the "Last error" sensor: a fault code inside a sentence, read by
//                lib/bridge-faults.js; its Flow condition suggests the "no error" text.
//   absentValue  the value the capability shows while the firmware lists no entity for it
//                (the maintenance switch, which is listed only while it is on).
//   remoteOnly   (switch) can only be switched off from here; see the device.
//   stored       { setting, profile }: a comfort setting as it is STORED, in the default
//                settings (profile 0) or in user profile 1 to 6, as opposed to the same
//                setting of the active session. Always Flow-only: two Flow actions and two
//                conditions with a setting and a profile argument reach all of them
//                (tools/gen-bridge-flow.js), and the repair view lists them per profile.
//   secret       the entity is about a phone's Identity Resolving Key. The text of such an
//                entity is never kept, logged or passed on: the device only notes whether
//                a key is stored (drivers/bridge/device.js).
//   ownCard      the spec's one Flow card is written by tools/gen-bridge-flow.js itself
//                (OWN_CARDS there): the firmware's own Homey app has no card for it.
//   desc         { en, no }: the description of the capability (Homey's `desc`), for one
//                whose value needs explaining. The other eleven languages are kept in
//                app.json, like those of a title.
//   noCards      no Flow cards at all: something that is done from the device's repair
//                views only (pairing, entering a key, the lid procedures, searching for
//                another toilet), or a statistic that is worth a tile and nothing more.
//   anyGroup     an entity that barloew's firmware does not have (OWN_BUILD_SPECS), so no
//                lang file says which sub-device it is on: it is matched by its English
//                name on whichever sub-device lists it (lib/entity-map.js).

const PROFILES = [1, 2, 3, 4, 5, 6];

// --- single-instance entities --------------------------------------------------

const BASE = [
  // ---- controls: buttons ----
  { cap: 'aqc_shower', kind: 'button', bridgeKey: 'shower_toggle', objectId: 'start_or_stop_shower', name: 'Start or stop shower', cat: 'control', icon: '/assets/capability-icons/anal-shower.svg', title: { en: 'Anal shower', no: 'Analdusj' } },
  { cap: 'aqc_lady_shower', kind: 'button', bridgeKey: 'lady_shower_toggle', objectId: 'start_or_stop_lady_shower', name: 'Start or stop Lady shower', cat: 'control', icon: '/assets/capability-icons/lady-shower.svg', title: { en: 'Lady shower', no: 'Damedusj' } },
  { cap: 'aqc_dryer_toggle', kind: 'button', i18nFrom: 'aquaclean_button_dryer', bridgeKey: 'dryer_toggle', objectId: 'toggle_dryer', name: 'Toggle dryer', cat: 'control', icon: '/assets/capability-icons/dryer.svg', title: { en: 'Dryer', no: 'Tørker' } },
  { cap: 'aqc_stop', kind: 'button', bridgeKey: 'stop_all', altKeys: ['stop_shower'], objectId: 'stop_shower_and_dryer', name: 'Stop shower and dryer', altIds: ['stop_shower'], altNames: ['Stop shower'], cat: 'control', icon: '/assets/capability-icons/stop.svg', title: { en: 'Stop', no: 'Stopp' } },
  { cap: 'aqc_flush', kind: 'button', bridgeKey: 'flush', objectId: 'flush', name: 'Flush', cat: 'control', icon: 'system_flush.svg', title: { en: 'Flush', no: 'Spyling' } },
  { cap: 'aqc_lid_toggle', kind: 'button', i18nFrom: 'aquaclean_button_lid', bridgeKey: 'lid_toggle', objectId: 'open_or_close_lid', name: 'Open or close lid', cat: 'control', icon: '/assets/capability-icons/lid.svg', title: { en: 'Toggle lid', no: 'Åpne/lukk lokk' } },
  { cap: 'aqc_odor_toggle', kind: 'button', i18nFrom: 'aquaclean_button_odour_extraction', bridgeKey: 'odor_toggle', objectId: 'toggle_odor_extraction', name: 'Toggle odor extraction', cat: 'control', icon: '/assets/capability-icons/odour.svg', title: { en: 'Odor extraction', no: 'Luktavsug' } },
  { cap: 'aqc_odor_run_on_toggle', kind: 'button', i18nFrom: 'aquaclean_button_odour_run_on', bridgeKey: 'odor_run_on_toggle', objectId: 'toggle_odor_extraction_run-on', name: 'Toggle odor extraction run-on', cat: 'control', icon: '/assets/capability-icons/odour-run-on.svg', title: { en: 'Odor run-on', no: 'Etterløp luktavsug' } },

  // ---- controls: switches ----
  // "dryer" and "odor_extraction" are SETTINGS of the current session (session ids 0x09
  // and 0x00: whether the function is enabled for whoever sits there now), not the
  // functions themselves. What starts and stops them are the command buttons above
  // (dryer_toggle 0x02, odor_toggle 0x0C, odor_run_on_toggle 0x0D), hence the titles.
  { cap: 'aqc_dryer', kind: 'switch', bridgeKey: 'dryer', objectId: 'dryer', name: 'Dryer', cat: 'control', icon: '/assets/capability-icons/dryer.svg', title: { en: 'Dryer this session', no: 'Tørker denne økten' } },
  { cap: 'aqc_odor', kind: 'switch', bridgeKey: 'odor_extraction', objectId: 'odor_extraction', name: 'Odor extraction', cat: 'control', icon: '/assets/capability-icons/odour.svg', title: { en: 'Extraction this session', no: 'Luktavsug denne økten' } },
  { cap: 'aqc_orientation_light', kind: 'light', bridgeKey: 'orientation_light', objectId: 'orientation_light', name: 'Orientation light', cat: 'control', icon: 'bulb.svg', title: { en: 'Orientation light', no: 'Orienteringslys' } },
  { cap: 'aqc_odor_run_on', kind: 'switch', bridgeKey: 'odor_extraction_run_on', objectId: 'odor_extraction_run-on', name: 'Odor extraction run-on', cat: 'control', icon: '/assets/capability-icons/odour-run-on.svg', title: { en: 'Odor run-on', no: 'Etterløp for luktavsug' } },
  { cap: 'aqc_oscillation', kind: 'switch', bridgeKey: 'oscillating_spray', objectId: 'oscillating_spray', name: 'Oscillating spray', cat: 'control', icon: 'mdi-sine-wave.svg', title: { en: 'Oscillating spray', no: 'Oscillerende dusj' } },
  { cap: 'aqc_seat_heating_on', kind: 'switch', bridgeKey: 'seat_heating_on', objectId: 'seat_heating_on', name: 'Seat heating on', cat: 'control', icon: 'seat_heating.svg', title: { en: 'Seat heating', no: 'Setevarme' } },
  { cap: 'aqc_wc_water_heating', kind: 'switch', bridgeKey: 'wc_water_heating', objectId: 'wc_water_heating', name: 'WC water heating', cat: 'control', icon: 'mdi-water-thermometer.svg', title: { en: 'WC water heating', no: 'WC-vannvarme' } },
  { cap: 'aqc_preflush', kind: 'switch', bridgeKey: 'preflush', objectId: 'pre-flush', name: 'Pre-flush', cat: 'control', icon: 'mdi-water-sync.svg', title: { en: 'Pre-flush', no: 'Forspyling' } },
  { cap: 'aqc_lid_auto_open', kind: 'switch', bridgeKey: 'lid_auto_open', objectId: 'open_lid_automatically', name: 'Open lid automatically', cat: 'control', icon: 'lid_opens.svg', title: { en: 'Auto open lid', no: 'Åpne lokk automatisk' } },
  { cap: 'aqc_lid_auto_close', kind: 'switch', bridgeKey: 'lid_auto_close', objectId: 'close_lid_automatically', name: 'Close lid automatically', cat: 'control', icon: 'lid_closes.svg', title: { en: 'Auto close lid', no: 'Lukk lokk automatisk' } },
  { cap: 'aqc_accessibility', kind: 'switch', bridgeKey: 'accessibility_mode', objectId: 'accessibility_mode', name: 'Accessibility mode', cat: 'control', icon: 'mdi-human-cane.svg', title: { en: 'Accessibility mode', no: 'Tilgjengelighetsmodus' } },

  // ---- controls: numbers (levels 1-5 / 0-5) ----
  { cap: 'aqc_spray_intensity', kind: 'number', bridgeKey: 'spray_intensity', objectId: 'spray_intensity', name: 'Spray intensity', min: 1, max: 5, cat: 'control', icon: 'spray_intensity.svg', title: { en: 'Spray intensity', no: 'Styrke analdusj' } },
  { cap: 'aqc_spray_arm_position', kind: 'number', bridgeKey: 'spray_arm_position', objectId: 'spray_arm_position', name: 'Spray arm position', min: 1, max: 5, cat: 'control', icon: 'mdi-arrow-expand-horizontal.svg', title: { en: 'Spray arm position', no: 'Armposisjon analdusj' } },
  { cap: 'aqc_lady_spray_intensity', kind: 'number', bridgeKey: 'lady_spray_intensity', objectId: 'spray_intensity_lady', name: 'Spray intensity Lady', min: 1, max: 5, cat: 'control', icon: 'lady_spray_intensity.svg', title: { en: 'Lady spray intensity', no: 'Styrke damedusj' } },
  { cap: 'aqc_lady_spray_arm_position', kind: 'number', bridgeKey: 'lady_spray_arm_position', objectId: 'spray_arm_position_lady', name: 'Spray arm position Lady', min: 1, max: 5, cat: 'control', icon: 'mdi-arrow-expand-horizontal.svg', title: { en: 'Lady spray arm position', no: 'Armposisjon damedusj' } },
  { cap: 'aqc_water_temperature', kind: 'number', bridgeKey: 'water_temperature', objectId: 'water_temperature', name: 'Water temperature', min: 0, max: 5, cat: 'control', icon: 'mdi-thermometer-water.svg', title: { en: 'Water temperature', no: 'Vanntemperatur' } },
  { cap: 'aqc_seat_heating', kind: 'number', bridgeKey: 'seat_heating', objectId: 'seat_heating', name: 'Seat heating', min: 0, max: 5, cat: 'control', icon: 'seat_heating.svg', title: { en: 'Seat heating level', no: 'Setevarmenivå' } },
  { cap: 'aqc_dryer_temperature', kind: 'number', bridgeKey: 'dryer_temperature', objectId: 'dryer_temperature', name: 'Dryer temperature', min: 0, max: 5, cat: 'control', icon: 'dryer_heating.svg', title: { en: 'Dryer temperature', no: 'Tørketemperatur' } },
  { cap: 'aqc_dryer_intensity', kind: 'number', bridgeKey: 'dryer_intensity', objectId: 'dryer_intensity', name: 'Dryer intensity', min: 1, max: 5, cat: 'control', icon: 'dryer_intensity.svg', title: { en: 'Dryer intensity', no: 'Tørkestyrke' } },
  { cap: 'aqc_lid_sensor_range', kind: 'number', bridgeKey: 'lid_sensor_range', objectId: 'lid_sensor_range', name: 'Lid sensor range', min: 1, max: 5, cat: 'control', icon: 'lid_sensor_range.svg', title: { en: 'Lid sensor range', no: 'Rekkevidde lokksensor' } },
  { cap: 'aqc_light_brightness', kind: 'number', bridgeKey: 'light_brightness', objectId: 'orientation_light_brightness', name: 'Orientation light brightness', min: 1, max: 5, cat: 'control', icon: 'bulb.svg', title: { en: 'Light brightness', no: 'Lysstyrke orienteringslys' } },
  { cap: 'aqc_light_sensitivity', kind: 'number', bridgeKey: 'light_sensor_sensitivity', objectId: 'light_sensor_sensitivity', name: 'Light sensor sensitivity', min: 1, max: 5, cat: 'control', icon: 'mdi-brightness-auto.svg', title: { en: 'Light sensor sensitivity', no: 'Følsomhet lyssensor' } },

  // ---- controls: enum selects ----
  // The four options differ per model: Off, On, Automatic, Time-controlled on the Sela;
  // Off, On, On approach, In the dark on the Mera Comfort (the firmware swaps the list in
  // when it has learned the model). So the ids only number the positions.
  { cap: 'aqc_light_activation', kind: 'enum', bridgeKey: 'light_activation', objectId: 'orientation_light_activation', name: 'Orientation light activation', options: ['mode_1', 'mode_2', 'mode_3', 'mode_4'], neutral: true, optionKeys: ['light_activation', 'light_activation_approach'], cat: 'control', icon: 'bulb.svg', title: { en: 'Light activation', no: 'Aktivering av orienteringslys' } },
  { cap: 'aqc_light_color', kind: 'enum', bridgeKey: 'light_color', objectId: 'orientation_light_color', name: 'Orientation light color', options: ['Blue', 'Turquoise', 'Magenta', 'Orange', 'Yellow', 'Warm white', 'White'], optionsNo: ['Blå', 'Turkis', 'Magenta', 'Oransje', 'Gul', 'Varmhvit', 'Hvit'], optionKeys: ['light_color'], cat: 'control', icon: 'bulb.svg', title: { en: 'Light color', no: 'Farge på orienteringslys' } },
  { cap: 'aqc_light_run_on', kind: 'enum', bridgeKey: 'light_run_on_time', objectId: 'orientation_light_run-on_time', name: 'Orientation light run-on time', options: ['5 min', '10 min', '20 min', '30 min', '60 min'], optionsNo: ['5 min', '10 min', '20 min', '30 min', '60 min'], optionKeys: ['light_run_on_time'], cat: 'control', icon: 'mdi-timer-outline.svg', title: { en: 'Light run-on time', no: 'Etterløp for orienteringslys' } },
  { cap: 'aqc_auto_flush', kind: 'enum', bridgeKey: 'auto_flush', objectId: 'automatic_flush', name: 'Automatic flush', options: ['Off', 'On', 'Pre-flush'], optionsNo: ['Av', 'På', 'Forspyling'], optionKeys: ['auto_flush'], cat: 'control', icon: 'auto_flush.svg', title: { en: 'Automatic flush', no: 'Automatisk spyling' } },
  { cap: 'aqc_water_hardness', kind: 'enum', bridgeKey: 'water_hardness', objectId: 'water_hardness', name: 'Water hardness', options: ['Soft', 'Medium', 'Hard'], optionsNo: ['Mykt', 'Middels', 'Hardt'], optionKeys: ['water_hardness'], cat: 'control', icon: 'mdi-water-opacity.svg', title: { en: 'Water hardness', no: 'Vannhardhet' } },

  // ---- controls: the two time windows of the "time-controlled" light (Sela only) ----
  { cap: 'aqc_light_window_1_start', kind: 'time', bridgeKey: 'light_window_1_start', objectId: 'orientation_light_window_1_start', name: 'Orientation light window 1 start', cat: 'control', icon: 'mdi-timer-outline.svg', title: { en: 'Light window 1 start', no: 'Lystidsrom 1 start' } },
  { cap: 'aqc_light_window_1_end', kind: 'time', bridgeKey: 'light_window_1_end', objectId: 'orientation_light_window_1_end', name: 'Orientation light window 1 end', cat: 'control', icon: 'mdi-timer-outline.svg', title: { en: 'Light window 1 end', no: 'Lystidsrom 1 slutt' } },
  { cap: 'aqc_light_window_2_start', kind: 'time', bridgeKey: 'light_window_2_start', objectId: 'orientation_light_window_2_start', name: 'Orientation light window 2 start', cat: 'control', icon: 'mdi-timer-outline.svg', title: { en: 'Light window 2 start', no: 'Lystidsrom 2 start' } },
  { cap: 'aqc_light_window_2_end', kind: 'time', bridgeKey: 'light_window_2_end', objectId: 'orientation_light_window_2_end', name: 'Orientation light window 2 end', cat: 'control', icon: 'mdi-timer-outline.svg', title: { en: 'Light window 2 end', no: 'Lystidsrom 2 slutt' } },

  // ---- detection: binary sensors ----
  { cap: 'aqc_user_present', kind: 'binsensor', bridgeKey: 'seated', objectId: 'user_detected', name: 'User detected', cat: 'detection', icon: '/assets/capability-icons/user-seat.svg', title: { en: 'User detected', no: 'Bruker registrert' } },
  { cap: 'aqc_shower_active', kind: 'binsensor', bridgeKey: 'shower_active', objectId: 'shower_active', name: 'Shower active', cat: 'detection', icon: '/assets/capability-icons/anal-shower.svg', title: { en: 'Anal shower active', no: 'Analdusj aktiv' } },
  { cap: 'aqc_lady_shower_active', kind: 'binsensor', bridgeKey: 'lady_shower_active', objectId: 'lady_shower_active', name: 'Lady shower active', cat: 'detection', icon: '/assets/capability-icons/lady-shower.svg', title: { en: 'Lady shower active', no: 'Damedusj aktiv' } },
  { cap: 'aqc_dryer_active', kind: 'binsensor', bridgeKey: 'dryer_active', objectId: 'dryer_running', name: 'Dryer running', cat: 'detection', icon: '/assets/capability-icons/dryer.svg', title: { en: 'Dryer running', no: 'Tørker går' } },
  // The toilet does not report whether its odor extraction fan is running, and the
  // firmware has no entity for it. The device works it out, as the proxy device type has
  // done for months (drivers/bridge/device.js "odor extraction running"): on when someone
  // sits down, on for the run-on time after they get up, and flipped by the button above.
  // Only for a toilet that has odor extraction (`from`: the button's entity is listed).
  // Its Flow cards are the proxy's (tools/gen-bridge-flow.js FROM_PROXY).
  { cap: 'aqc_odor_running', kind: 'appstate', from: 'aqc_odor_toggle', cat: 'detection', icon: '/assets/capability-icons/odour.svg', title: { en: 'Odor extraction running', no: 'Luktavsug går' }, desc: { en: 'Worked out by this app, because the toilet does not report it: on when someone sits down with odor extraction enabled for the session, on for the run-on time after they get up, and switched by the odor extraction button in Homey.', no: 'Regnet ut av denne appen, fordi toalettet ikke rapporterer det: på når noen setter seg med luktavsug aktivert for økten, på i etterløpstiden etter at de reiser seg, og slått av og på med luktavsugknappen i Homey.' } },
  { cap: 'aqc_remote_connected', kind: 'binsensor', bridgeKey: 'remote_connected', objectId: 'remote_control_connected', name: 'Remote control connected', cat: 'detection', icon: 'remote.svg', title: { en: 'Remote connected', no: 'Fjernkontroll tilkoblet' } },
  { cap: 'aqc_app_connected', kind: 'binsensor', bridgeKey: 'app_connected', objectId: 'geberit_home_app_connected', name: 'Geberit Home app connected', cat: 'detection', icon: 'phone.svg', title: { en: 'Geberit app connected', no: 'Geberit-app tilkoblet' } },
  { cap: 'aqc_spray_calibration', kind: 'binsensor', bridgeKey: 'spray_calibration', objectId: 'spray_calibration', name: 'Spray calibration', cat: 'maintenance', icon: 'mdi-tune-vertical.svg', title: { en: 'Calibrating spray', no: 'Dysekalibrering pågår' } },
  { cap: 'aqc_toilet_connected', kind: 'binsensor', bridgeKey: 'connected', objectId: 'toilet_connected', name: 'Toilet connected', cat: 'diagnostic', icon: '/assets/capability-icons/bluetooth-plain.svg', title: { en: 'Toilet connected', no: 'Toalett tilkoblet' } },
  { cap: 'aqc_bridge_problem', kind: 'binsensor', bridgeKey: 'bridge_problem', objectId: 'bridge_problem', name: 'Bridge problem', cat: 'diagnostic', icon: 'mdi-alert.svg', title: { en: 'Bridge problem', no: 'Bridge-problem' } },

  // ---- identity / info: text sensors ----
  { cap: 'aqc_recognized_user', kind: 'textsensor', bridgeKey: 'recognized_user', objectId: 'recognized_user', name: 'Recognized user', cat: 'user', icon: 'user.svg', title: { en: 'Recognized user', no: 'Gjenkjent bruker' } },
  { cap: 'aqc_active_user', kind: 'textsensor', bridgeKey: 'active_user', objectId: 'active_user', name: 'Active user', cat: 'user', icon: 'user.svg', title: { en: 'Active user', no: 'Aktiv bruker' } },
  { cap: 'aqc_remote_last_button', kind: 'textsensor', bridgeKey: 'remote_last_button', objectId: 'remote_control_last_button', name: 'Remote control last button', cat: 'detection', icon: 'remote.svg', title: { en: 'Last remote button', no: 'Siste knappetrykk' } },
  { cap: 'aqc_descaling_status', kind: 'textsensor', bridgeKey: 'descaling_state', objectId: 'descaling_status', name: 'Descaling status', optionKeys: ['descaling_state', 'descaling_state_v2', 'descaling_state_v3'], cat: 'maintenance', icon: '/assets/capability-icons/descaling.svg', title: { en: 'Descaling status', no: 'Avkalkingsstatus' } },
  { cap: 'aqc_arm_cleaning_status', kind: 'textsensor', bridgeKey: 'service_state', objectId: 'arm_cleaning_status', name: 'Arm cleaning status', optionKeys: ['service_state'], cat: 'maintenance', icon: 'mdi-spray.svg', title: { en: 'Arm cleaning status', no: 'Armrengjøringsstatus' } },
  { cap: 'aqc_last_error', kind: 'textsensor', bridgeKey: 'last_error_text', objectId: 'last_error', name: 'Last error', faultText: true, cat: 'diagnostic', icon: '/assets/capability-icons/error.svg', title: { en: 'Last error', no: 'Siste feil' } },
  { cap: 'aqc_model', kind: 'textsensor', bridgeKey: 'model', objectId: 'model', name: 'Model', cat: 'diagnostic', icon: 'mdi-toilet.svg', title: { en: 'Model', no: 'Modell' } },
  { cap: 'aqc_firmware', kind: 'textsensor', bridgeKey: 'firmware', objectId: 'firmware', name: 'Firmware', cat: 'diagnostic', icon: 'mdi-chip.svg', title: { en: 'Toilet firmware', no: 'Toalett-firmware' } },
  { cap: 'aqc_serial', kind: 'textsensor', bridgeKey: 'serial_number', objectId: 'serial_number', name: 'Serial number', cat: 'diagnostic', icon: 'mdi-identifier.svg', title: { en: 'Serial number', no: 'Serienummer' } },
  { cap: 'aqc_article', kind: 'textsensor', bridgeKey: 'article_number', objectId: 'article_number', name: 'Article number', cat: 'diagnostic', icon: 'mdi-barcode.svg', title: { en: 'Article number', no: 'Artikkelnummer' } },
  { cap: 'aqc_registration', kind: 'textsensor', bridgeKey: 'registration', objectId: 'registration', name: 'Registration', optionKeys: ['registration'], cat: 'diagnostic', icon: 'mdi-account-key.svg', title: { en: 'Registration', no: 'Registrering' } },
  { cap: 'aqc_production_date', kind: 'textsensor', bridgeKey: 'production_date', objectId: 'production_date', name: 'Production date', cat: 'diagnostic', icon: 'mdi-calendar-clock.svg', title: { en: 'Production date', no: 'Produksjonsdato' } },
  { cap: 'aqc_commissioning_date', kind: 'textsensor', bridgeKey: 'commissioning_date', objectId: 'commissioning', name: 'Commissioning', cat: 'diagnostic', icon: 'mdi-calendar-clock.svg', title: { en: 'Commissioning', no: 'Oppstart' } },
  { cap: 'aqc_bridge_health', kind: 'textsensor', bridgeKey: 'bridge_health', objectId: 'bridge_health', name: 'Bridge health', optionKeys: ['bridge_health'], cat: 'diagnostic', icon: 'mdi-alert.svg', title: { en: 'Bridge health', no: 'Bridge-tilstand' } },
  { cap: 'aqc_homekit_code', kind: 'textsensor', bridgeKey: 'homekit_code', objectId: 'homekit_code', name: 'HomeKit code', cat: 'config', icon: 'mdi-home-automation.svg', title: { en: 'HomeKit code', no: 'HomeKit-kode' } },

  // ---- maintenance: moments in time (seconds on the toilet's clock, a local date here) ----
  { cap: 'aqc_last_descaling', kind: 'timestamp', bridgeKey: 'last_descaling', objectId: 'last_descaling', name: 'Last descaling', cat: 'maintenance', icon: 'mdi-calendar-clock.svg', title: { en: 'Last descaling', no: 'Siste avkalking' } },
  { cap: 'aqc_descaling_requested', kind: 'timestamp', bridgeKey: 'descaling_requested', objectId: 'descaling_requested_since', name: 'Descaling requested since', cat: 'maintenance', icon: 'mdi-calendar-clock.svg', title: { en: 'Descaling due since', no: 'Avkalking kreves siden' } },

  // ---- maintenance / counters: number sensors ----
  { cap: 'aqc_descaling_days', kind: 'numsensor', bridgeKey: 'days_until_descaling', objectId: 'next_descaling_in', name: 'Next descaling in', unit: { en: 'days', no: 'dager' }, cat: 'maintenance', icon: '/assets/capability-icons/descaling.svg', title: { en: 'Days until descaling', no: 'Dager til avkalking' } },
  // Days until the toilet stops the shower because it was not descaled (days until
  // descaling plus the grace period). Disabled by default in the firmware, but listed.
  { cap: 'aqc_shower_restricted_in', kind: 'numsensor', bridgeKey: 'shower_restricted_in', objectId: 'without_descaling_the_shower_stops_in', name: 'Without descaling the shower stops in', unit: { en: 'days', no: 'dager' }, cat: 'maintenance', icon: 'mdi-lock-clock.svg', title: { en: 'Days until shower lock', no: 'Dager til dusjen sperres' } },
  { cap: 'aqc_descaling_time_left', kind: 'numsensor', bridgeKey: 'descaling_time_left', objectId: 'descaling_time_left', name: 'Descaling time left', unit: { en: 'min', no: 'min' }, cat: 'maintenance', icon: 'mdi-timer-sand.svg', title: { en: 'Descaling time left', no: 'Avkalking gjenstår' } },
  { cap: 'aqc_filter_days', kind: 'numsensor', bridgeKey: 'days_until_filter_change', objectId: 'days_until_filter_change', name: 'Days until filter change', unit: { en: 'days', no: 'dager' }, cat: 'maintenance', icon: '/assets/capability-icons/filter.svg', title: { en: 'Days to filter change', no: 'Dager til filterbytte' } },
  { cap: 'aqc_showers_until_unlock', kind: 'numsensor', bridgeKey: 'showers_until_unlock', objectId: 'showers_until_unlock', name: 'Showers until unlock', cat: 'maintenance', icon: 'mdi-lock-clock.svg', title: { en: 'Showers until unlock', no: 'Dusjer til opplåsing' } },
  { cap: 'aqc_descaling_count', kind: 'numsensor', bridgeKey: 'descaling_count', objectId: 'number_of_descalings', name: 'Number of descalings', cat: 'maintenance', icon: 'mdi-counter.svg', title: { en: 'Number of descalings', no: 'Antall avkalkinger' } },
  { cap: 'aqc_showers_today', kind: 'numsensor', bridgeKey: 'shower_count', objectId: 'showers_today', name: 'Showers today', cat: 'diagnostic', icon: '/assets/capability-icons/anal-shower.svg', title: { en: 'Showers today', no: 'Dusjer i dag' } },
  { cap: 'aqc_signal', kind: 'numsensor', bridgeKey: 'toilet_signal', objectId: 'toilet_signal', name: 'Toilet signal', unit: { en: 'dBm', no: 'dBm' }, cat: 'diagnostic', icon: '/assets/capability-icons/bluetooth-plain.svg', title: { en: 'Toilet signal', no: 'Signalstyrke toalett' } },

  // ---- statistics: number sensors (lifetime counters/timers from the toilet) ----
  { cap: 'aqc_stat_uptime', kind: 'numsensor', bridgeKey: 'stat_uptime', objectId: 'toilet_operating_time', name: 'Toilet operating time', unit: { en: 'h', no: 't' }, cat: 'statistics', icon: 'mdi-timer-outline.svg', title: { en: 'Operating time', no: 'Driftstid' } },
  { cap: 'aqc_stat_run_time', kind: 'numsensor', bridgeKey: 'stat_run_time', objectId: 'active_operating_time', name: 'Active operating time', unit: { en: 'h', no: 't' }, cat: 'statistics', icon: 'mdi-timer-play-outline.svg', title: { en: 'Active operating time', no: 'Aktiv driftstid' } },
  { cap: 'aqc_stat_showers', kind: 'numsensor', bridgeKey: 'stat_showers', objectId: 'showers_total', name: 'Showers total', cat: 'statistics', icon: '/assets/capability-icons/anal-shower.svg', title: { en: 'Anal shower counter', no: 'Analdusjteller' } },
  { cap: 'aqc_stat_lady_showers', kind: 'numsensor', bridgeKey: 'stat_lady_showers', objectId: 'lady_showers_total', name: 'Lady showers total', cat: 'statistics', icon: '/assets/capability-icons/lady-shower.svg', title: { en: 'Lady shower counter', no: 'Damedusjteller' } },
  { cap: 'aqc_stat_dryer', kind: 'numsensor', bridgeKey: 'stat_dryer', objectId: 'dryer_uses_total', name: 'Dryer uses total', cat: 'statistics', icon: '/assets/capability-icons/dryer.svg', title: { en: 'Dryer counter', no: 'Tørkerteller' } },
  { cap: 'aqc_stat_odor', kind: 'numsensor', bridgeKey: 'stat_odor', objectId: 'odor_extraction_uses', name: 'Odor extraction uses', cat: 'statistics', icon: '/assets/capability-icons/odour.svg', title: { en: 'Odor extraction uses', no: 'Bruk av luktavsug' } },
  { cap: 'aqc_stat_seat_heating', kind: 'numsensor', bridgeKey: 'stat_seat_heating', objectId: 'seat_heating_uses', name: 'Seat heating uses', cat: 'statistics', icon: 'seat_heating.svg', title: { en: 'Seat heating uses', no: 'Bruk av setevarme' } },
  { cap: 'aqc_stat_lid', kind: 'numsensor', bridgeKey: 'stat_lid', objectId: 'lid_lifter_uses', name: 'Lid lifter uses', cat: 'statistics', icon: '/assets/capability-icons/lid.svg', title: { en: 'Lid lifter uses', no: 'Bruk av lokkløfter' } },
  { cap: 'aqc_stat_users', kind: 'numsensor', bridgeKey: 'stat_users', objectId: 'toilet_visits_total', name: 'Toilet visits total', cat: 'statistics', icon: '/assets/capability-icons/user-seat.svg', title: { en: 'Visit counter', no: 'Besøksteller' } },
  // Four more lifetime counters, tiles only (noCards): a Flow on "showers with oscillation
  // changed" is of no use to anyone. The toilet lists each only if it has the function
  // (oscillation, arm cleaning, the flush module); the others are pruned like any tile.
  { cap: 'aqc_stat_oscillation', kind: 'numsensor', noCards: true, bridgeKey: 'stat_oscillation', objectId: 'showers_with_oscillation', name: 'Showers with oscillation', cat: 'statistics', icon: 'mdi-sine-wave.svg', title: { en: 'Oscillating anal shower', no: 'Oscillerende analdusj' } },
  { cap: 'aqc_stat_lady_oscillation', kind: 'numsensor', noCards: true, bridgeKey: 'stat_lady_oscillation', objectId: 'lady_showers_with_oscillation', name: 'Lady showers with oscillation', cat: 'statistics', icon: 'mdi-sine-wave.svg', title: { en: 'Oscillating lady shower', no: 'Oscillerende damedusj' } },
  { cap: 'aqc_stat_cleaning', kind: 'numsensor', noCards: true, bridgeKey: 'stat_cleaning', objectId: 'cleanings', name: 'Cleanings', cat: 'statistics', icon: 'mdi-spray.svg', title: { en: 'Arm cleaning counter', no: 'Armrengjøringsteller' } },
  { cap: 'aqc_stat_system_flush', kind: 'numsensor', noCards: true, bridgeKey: 'stat_system_flush', objectId: 'system_flushes', name: 'System flushes', cat: 'statistics', icon: 'system_flush.svg', title: { en: 'System flush counter', no: 'Systemspylingsteller' } },
  { cap: 'aqc_stat_last_shower', kind: 'numsensor', bridgeKey: 'stat_last_shower', objectId: 'last_shower_duration', name: 'Last shower duration', unit: { en: 's', no: 's' }, cat: 'statistics', icon: 'mdi-timer-sand.svg', title: { en: 'Last anal shower length', no: 'Lengde siste analdusj' } },
  { cap: 'aqc_stat_avg_shower', kind: 'numsensor', bridgeKey: 'stat_avg_shower', objectId: 'average_shower_duration', name: 'Average shower duration', unit: { en: 's', no: 's' }, cat: 'statistics', icon: 'mdi-timer-sand.svg', title: { en: 'Avg. anal shower length', no: 'Snittid analdusj' } },
  { cap: 'aqc_stat_last_lady', kind: 'numsensor', bridgeKey: 'stat_last_lady', objectId: 'last_lady_shower_duration', name: 'Last lady shower duration', unit: { en: 's', no: 's' }, cat: 'statistics', icon: 'mdi-timer-sand.svg', title: { en: 'Last lady shower length', no: 'Lengde siste damedusj' } },
  { cap: 'aqc_stat_avg_lady', kind: 'numsensor', bridgeKey: 'stat_avg_lady', objectId: 'average_lady_shower_duration', name: 'Average lady shower duration', unit: { en: 's', no: 's' }, cat: 'statistics', icon: 'mdi-timer-sand.svg', title: { en: 'Avg. lady shower length', no: 'Snittid damedusj' } },
  { cap: 'aqc_stat_last_sitting', kind: 'numsensor', bridgeKey: 'stat_last_sitting', objectId: 'last_toilet_visit_duration', name: 'Last toilet visit duration', unit: { en: 's', no: 's' }, cat: 'statistics', icon: '/assets/capability-icons/user-seat.svg', title: { en: 'Last visit duration', no: 'Siste besøksvarighet' } },
  { cap: 'aqc_stat_avg_sitting', kind: 'numsensor', bridgeKey: 'stat_avg_sitting', objectId: 'average_toilet_visit_duration', name: 'Average toilet visit duration', unit: { en: 's', no: 's' }, cat: 'statistics', icon: '/assets/capability-icons/user-seat.svg', title: { en: 'Average visit duration', no: 'Gj.sn. besøksvarighet' } },

  // ---- usage today: counted by this app from the lifetime totals above ----
  // No bridge entity behind these (no bridgeKey/objectId): the device derives them as
  // "total now minus total at local midnight" (drivers/bridge/device.js). Titles in all
  // 13 languages are borrowed from the proxy's matching capability (i18nFrom). The
  // toilet has a "Showers today" of its own (shower_count, which it resets once a
  // night); the anal shower's count here is named like the proxy's.
  { cap: 'aqc_visits_today', kind: 'daycount', from: 'aqc_stat_users', i18nFrom: 'aquaclean_visits_today', cat: 'statistics', icon: '/assets/capability-icons/user-seat.svg', title: { en: 'Visits today', no: 'Besøk i dag' } },
  { cap: 'aqc_anal_today', kind: 'daycount', from: 'aqc_stat_showers', i18nFrom: 'aquaclean_anal_today', cat: 'statistics', icon: '/assets/capability-icons/anal-shower.svg', title: { en: 'Anal shower today', no: 'Analdusj i dag' } },
  { cap: 'aqc_lady_today', kind: 'daycount', from: 'aqc_stat_lady_showers', i18nFrom: 'aquaclean_lady_today', cat: 'statistics', icon: '/assets/capability-icons/lady-shower.svg', title: { en: 'Lady shower today', no: 'Damedusj i dag' } },
  { cap: 'aqc_dryer_today', kind: 'daycount', from: 'aqc_stat_dryer', i18nFrom: 'aquaclean_dryer_today', cat: 'statistics', icon: '/assets/capability-icons/dryer.svg', title: { en: 'Dryer today', no: 'Tørker i dag' } },
  // The odor extraction's count is never less than the starts the app's own status above
  // (aqc_odor_running) showed today: the toilet's total is only read after a visit.
  { cap: 'aqc_odour_today', kind: 'daycount', from: 'aqc_stat_odor', i18nFrom: 'aquaclean_odour_today', cat: 'statistics', icon: '/assets/capability-icons/odour.svg', title: { en: 'Odor extraction today', no: 'Luktavsug i dag' } },

  // ---- diagnostics: number sensors ----
  { cap: 'aqc_reconnects', kind: 'numsensor', bridgeKey: 'reconnects', objectId: 'reconnections', name: 'Reconnections', cat: 'diagnostic', icon: 'mdi-connection.svg', title: { en: 'Reconnections', no: 'Gjentilkoblinger' } },
  { cap: 'aqc_free_heap', kind: 'numsensor', bridgeKey: 'free_heap', objectId: 'free_memory', name: 'Free memory', unit: { en: 'B', no: 'B' }, cat: 'diagnostic', icon: 'mdi-memory.svg', title: { en: 'Bridge free memory', no: 'Ledig minne i bridgen' } },

  // ---- maintenance: buttons (physical maintenance; safety-gated on the toilet) ----
  { cap: 'aqc_descaling_start', kind: 'button', bridgeKey: 'descaling_start', objectId: 'start_descaling', name: 'Start descaling', cat: 'maintenance', icon: 'mdi-play-circle-outline.svg', title: { en: 'Start descaling', no: 'Start avkalking' } },
  { cap: 'aqc_descaling_continue', kind: 'button', bridgeKey: 'descaling_continue', objectId: 'continue_descaling', name: 'Continue descaling', cat: 'maintenance', icon: 'mdi-skip-next-circle-outline.svg', title: { en: 'Continue descaling', no: 'Fortsett avkalking' } },
  { cap: 'aqc_descaling_cancel', kind: 'button', bridgeKey: 'descaling_cancel', objectId: 'cancel_descaling', name: 'Cancel descaling', cat: 'maintenance', icon: 'mdi-close-circle-outline.svg', title: { en: 'Cancel descaling', no: 'Avbryt avkalking' } },
  { cap: 'aqc_filter_reset', kind: 'button', bridgeKey: 'filter_reset', objectId: 'filter_replaced', name: 'Filter replaced', cat: 'maintenance', icon: '/assets/capability-icons/filter.svg', title: { en: 'Filter replaced', no: 'Filter byttet' } },
  { cap: 'aqc_shower_unlock', kind: 'button', bridgeKey: 'shower_unlock', objectId: 'unlock_shower', name: 'Unlock shower', cat: 'maintenance', icon: 'mdi-lock-open-variant-outline.svg', title: { en: 'Unlock shower', no: 'Lås opp dusj' } },
  { cap: 'aqc_arm_cleaning_start', kind: 'button', bridgeKey: 'arm_cleaning_start', objectId: 'start_arm_cleaning', name: 'Start arm cleaning', cat: 'maintenance', icon: 'mdi-spray.svg', title: { en: 'Start arm cleaning', no: 'Start armrengjøring' } },
  { cap: 'aqc_arm_cleaning_next', kind: 'button', bridgeKey: 'arm_cleaning_next', objectId: 'arm_cleaning_next_step', name: 'Arm cleaning next step', cat: 'maintenance', icon: 'mdi-skip-next.svg', title: { en: 'Arm cleaning next step', no: 'Neste rengjøringssteg' } },

  // ---- physical maintenance (the gate in front of the buttons above) ----
  // The firmware lists this switch only while maintenance is on, and it can only switch
  // it off: switching on takes a long press of the maintenance key on the remote control.
  // So here "no entity" means off, and the capability is never removed.
  { cap: 'aqc_maintenance_mode', kind: 'switch', bridgeKey: 'maintenance_mode', objectId: 'physical_maintenance', name: 'Physical maintenance', absentValue: false, remoteOnly: true, cat: 'maintenance', icon: 'mdi-tune-vertical.svg', title: { en: 'Physical maintenance', no: 'Fysisk vedlikehold' } },

  // ---- remote control button presses: an ESPHome event, Flow triggers only ----
  { cap: 'aqc_remote_button', kind: 'event', flowOnly: true, bridgeKey: 'remote_button', objectId: 'remote_control_button', name: 'Remote control button', cat: 'detection', title: { en: 'Remote control button', no: 'Fjernkontrollknapp' } },

  // ---- bridge-side HomeKit toggle (firmware feature, surfaced as a switch) ----
  { cap: 'aqc_homekit', kind: 'switch', bridgeKey: 'homekit_enable', objectId: 'apple_home', name: 'Apple Home', cat: 'config', icon: 'mdi-home-automation.svg', title: { en: 'Apple Home (HomeKit)', no: 'Apple Home (HomeKit)' } },

  // ---- the one classic Homey alarm capability (kept from the first cut) ----
  { cap: 'alarm_problem', kind: 'binsensor', bridgeKey: 'toilet_problem', objectId: 'toilet_fault', name: 'Toilet fault', altNames: ['Toilet problem'], cat: 'diagnostic', system: true, title: { en: 'Problem', no: 'Problem' } },
];

// --- per-profile user-identity entities (profiles 1-6) --------------------------
// These are the "user registration" feature. The four identity signals below are
// generated for each of the six profiles. The per-profile comfort SETTINGS
// (spray/dryer/seat values etc.) are the STORED_SPECS further down, which have no tiles.
//
// Matching caveat: with the bridge's sub_devices:true, the friendly names
// "Recognized" / "Seated" / "User" repeat across all six profile sub-devices and only
// the ESPHome sub-device tells them apart (entity-map.js). They carry objectId: null,
// because no object_id or name of their own identifies them. `profileDevice` is the
// English name of that sub-device, for reference.

const PROFILE_SPECS = [];
for (const p of PROFILES) {
  PROFILE_SPECS.push(
    { cap: `aqc_profile_${p}_name`, kind: 'text', bridgeKey: `profile_${p}_user_name`, objectId: null, name: 'User', profile: p, profileDevice: `User profile ${p}`, cat: 'user', icon: 'user.svg', title: { en: `Profile ${p} name`, no: `Profil ${p} navn` } },
    { cap: `aqc_profile_${p}_recognized`, kind: 'binsensor', bridgeKey: `profile_${p}_user_recognized`, objectId: null, name: 'Recognized', profile: p, profileDevice: `User profile ${p}`, cat: 'detection', icon: `profile${p}_recognized.svg`, title: { en: `Profile ${p} recognized`, no: `Profil ${p} gjenkjent` } },
    { cap: `aqc_profile_${p}_seated`, kind: 'binsensor', bridgeKey: `profile_${p}_user_active`, objectId: null, name: 'Seated', profile: p, profileDevice: `User profile ${p}`, cat: 'detection', icon: `profile${p}_seated.svg`, title: { en: `Profile ${p} seated`, no: `Profil ${p} sitter` } },
    { cap: `aqc_profile_${p}_rssi`, kind: 'numsensor', bridgeKey: `profile_${p}_user_rssi`, objectId: `device_signal_user_profile_${p}`, name: `Device signal user profile ${p}`, profile: p, profileDevice: `User profile ${p}`, unit: { en: 'dBm', no: 'dBm' }, cat: 'diagnostic', icon: `profile${p}_signal.svg`, title: { en: `Profile ${p} signal`, no: `Profil ${p} signal` } },
  );
}

// Activate (copy a profile into the session, as its key on the remote control does) and
// store (the session into the profile, as a long press does). Twelve buttons that are
// only of use in a Flow ("when profile 2 is recognized, activate profile 2"), so they
// are Flow actions with a profile argument and no tiles (flowOnly). The firmware puts
// them on the "Active session" sub-device, not on the profile's.
const PROFILE_ACTIONS = [];
for (const p of PROFILES) {
  PROFILE_ACTIONS.push(
    { cap: `aqc_profile_${p}_activate`, kind: 'button', flowOnly: true, bridgeKey: `profile_${p}_activate`, objectId: `activate_profile_${p}_settings`, name: `Activate profile ${p} settings`, profile: p, cat: 'user', title: { en: `Activate profile ${p} settings`, no: `Aktiver innstillinger for profil ${p}` } },
    { cap: `aqc_profile_${p}_store`, kind: 'button', flowOnly: true, bridgeKey: `profile_${p}_store`, objectId: `store_settings_in_profile_${p}`, name: `Store settings in profile ${p}`, profile: p, cat: 'user', title: { en: `Store settings in profile ${p}`, no: `Lagre innstillinger i profil ${p}` } },
  );
}

// How often each of the toilet's own profiles (1-4) was used: lifetime counters.
const PROFILE_STATS = [1, 2, 3, 4].map((p) => (
  { cap: `aqc_stat_profile_${p}`, kind: 'numsensor', bridgeKey: `stat_profile_${p}`, objectId: `profile_${p}_uses`, name: `Profile ${p} uses`, profile: p, cat: 'statistics', icon: 'users.svg', title: { en: `Profile ${p} uses`, no: `Bruk av profil ${p}` } }
));

// --- stored comfort settings: the default settings and the six user profiles ---------
// The firmware lists every comfort setting of the active session once more as a default
// ("Default spray intensity", on the "AquaClean Toilet" sub-device: what every session
// starts with) and once per user profile ("Spray intensity" on "User profile N").
// Profiles 1 to 3 are kept in the toilet, 4 to 6 on the bridge; those three have no
// pre-flush or WC water heating, but an oscillation and a water temperature of their
// own for the Lady shower (components/geberit_aquaclean/__init__.py, _profile_ents).
// That is about a hundred entities, so none of them is a capability.
//
// id: the firmware's key of the setting. session: the capability of the same setting in
// the active session, whose title names the setting in the Flow cards. name: what the
// firmware calls it in a profile; the default is "Default " plus that name in lower
// case, except for names that start with an abbreviation. profiles: where it exists.
const ALL_STORES = [0, 1, 2, 3, 4, 5, 6];
const STORED_SETTINGS = [
  { id: 'spray_intensity', kind: 'number', min: 1, max: 5, session: 'aqc_spray_intensity', name: 'Spray intensity', profiles: ALL_STORES },
  { id: 'spray_arm_position', kind: 'number', min: 1, max: 5, session: 'aqc_spray_arm_position', name: 'Spray arm position', profiles: ALL_STORES },
  { id: 'lady_spray_intensity', kind: 'number', min: 1, max: 5, session: 'aqc_lady_spray_intensity', name: 'Spray intensity Lady', profiles: ALL_STORES },
  { id: 'lady_spray_arm_position', kind: 'number', min: 1, max: 5, session: 'aqc_lady_spray_arm_position', name: 'Spray arm position Lady', profiles: ALL_STORES },
  { id: 'water_temperature', kind: 'number', min: 0, max: 5, session: 'aqc_water_temperature', name: 'Water temperature', profiles: ALL_STORES },
  { id: 'lady_water_temperature', kind: 'number', min: 0, max: 5, session: null, name: 'Water temperature Lady', profiles: [4, 5, 6], title: { en: 'Lady shower water temperature', no: 'Vanntemperatur damedusj' } },
  { id: 'seat_heating', kind: 'number', min: 0, max: 5, session: 'aqc_seat_heating', name: 'Seat heating', profiles: ALL_STORES },
  { id: 'dryer_temperature', kind: 'number', min: 0, max: 5, session: 'aqc_dryer_temperature', name: 'Dryer temperature', profiles: ALL_STORES },
  { id: 'dryer_intensity', kind: 'number', min: 1, max: 5, session: 'aqc_dryer_intensity', name: 'Dryer intensity', profiles: ALL_STORES },
  { id: 'oscillating_spray', kind: 'switch', session: 'aqc_oscillation', name: 'Oscillating spray', profiles: ALL_STORES },
  { id: 'lady_oscillating_spray', kind: 'switch', session: null, name: 'Oscillating spray Lady', profiles: [4, 5, 6], title: { en: 'Lady shower oscillating spray', no: 'Oscillerende damedusj' } },
  // The session capabilities of these two are titled "... enabled this session"; here
  // they are plainly "Dryer" and "Odor extraction", as in the proxy's cards.
  { id: 'dryer', kind: 'switch', session: 'aqc_dryer', name: 'Dryer', profiles: ALL_STORES, title: { en: 'Dryer', no: 'Tørker' } },
  { id: 'odor_extraction', kind: 'switch', session: 'aqc_odor', name: 'Odor extraction', profiles: ALL_STORES, title: { en: 'Odor extraction', no: 'Luktavsug' } },
  { id: 'seat_heating_on', kind: 'switch', session: 'aqc_seat_heating_on', name: 'Seat heating on', profiles: ALL_STORES },
  { id: 'preflush', kind: 'switch', session: 'aqc_preflush', name: 'Pre-flush', profiles: [0, 1, 2, 3] },
  { id: 'wc_water_heating', kind: 'switch', session: 'aqc_wc_water_heating', name: 'WC water heating', profiles: [0, 1, 2, 3] },
];

/** The capability id a stored setting is known by: profile 0 is the default settings. */
const storedCap = (setting, profile) => (Number(profile) === 0 ? `aqc_default_${setting}` : `aqc_profile_${profile}_${setting}`);

const STORED_SPECS = [];
for (const setting of STORED_SETTINGS) {
  const title = setting.title || BASE.find((s) => s.cap === setting.session).title;
  for (const p of setting.profiles) {
    const range = setting.kind === 'number' ? { min: setting.min, max: setting.max } : {};
    if (p === 0) {
      // "Default WC water heating" keeps its capitals, "Default spray intensity" does not.
      const name = `Default ${/^[A-Z]{2}/.test(setting.name) ? setting.name : setting.name[0].toLowerCase() + setting.name.slice(1)}`;
      STORED_SPECS.push({
        cap: storedCap(setting.id, 0), kind: setting.kind, flowOnly: true, stored: { setting: setting.id, profile: 0 }, bridgeKey: `default_${setting.id}`, objectId: name.toLowerCase().replace(/ /g, '_'), name, ...range, cat: 'stored', title: { en: `${title.en} (default settings)`, no: `${title.no} (grunninnstillinger)` },
      });
    } else {
      STORED_SPECS.push({
        cap: storedCap(setting.id, p), kind: setting.kind, flowOnly: true, stored: { setting: setting.id, profile: p }, bridgeKey: `profile_${p}_${setting.id}`, objectId: null, name: setting.name, profile: p, profileDevice: `User profile ${p}`, ...range, cat: 'stored', title: { en: `${title.en} (profile ${p})`, no: `${title.no} (profil ${p})` },
      });
    }
  }
}

// --- user recognition and pairing -------------------------------------------------------
// What it takes to make the bridge recognize who walks up to the toilet, and to pair the
// bridge with the toilet and the remote control (users.cpp, irk_capture.cpp and
// remote_link.cpp of the firmware). None of it is a tile: it is set up once, from the
// device's repair view (drivers/bridge/repair), and a few of them have Flow cards.
//
// A profile is linked to a phone, watch or tracker by that device's Identity Resolving
// Key (IRK). "Capture IRK" makes the bridge advertise for two minutes as something the
// phone can pair with, and the phone hands the key over; "Enter IRK" takes a key that is
// known already. The key is a credential: the firmware shows only its last digits (the
// "IRK" sensor), and this app does not even keep those (`secret`).
const WELCOME_OPTIONS = ['Off', 'Blue', 'Turquoise', 'Magenta', 'Orange', 'Yellow', 'Warm white', 'White'];
const RECOGNITION_SPECS = [
  // Signal strength a linked device must reach to count as "at the toilet" (-100 to -30 dBm).
  { cap: 'aqc_recognition_threshold', kind: 'number', flowOnly: true, bridgeKey: 'recognition_threshold', objectId: 'user_recognition_signal_strength', name: 'User recognition signal strength', min: -100, max: -30, cat: 'user', title: { en: 'User recognition signal strength', no: 'Signalstyrke for brukergjenkjenning' } },
  // An Android device hands its key to a keyboard, an Apple device to a heart rate sensor.
  { cap: 'aqc_capture_android', kind: 'switch', flowOnly: true, noCards: true, bridgeKey: 'irk_android', objectId: 'capture_irk_as_android_keyboard', name: 'Capture IRK as Android keyboard', cat: 'user', title: { en: 'Capture the key as an Android keyboard', no: 'Hent nøkkelen som Android-tastatur' } },
  // Pairing: the bridge with the toilet, and the remote control with the bridge.
  { cap: 'aqc_pair_toilet', kind: 'button', flowOnly: true, noCards: true, bridgeKey: 'pair_as_remote', objectId: 'pair_with_toilet', name: 'Pair with toilet', cat: 'config', title: { en: 'Pair with toilet', no: 'Koble til toalettet' } },
  { cap: 'aqc_remote_pairing', kind: 'switch', flowOnly: true, noCards: true, bridgeKey: 'remote_pairing', objectId: 'pair_remote_control', name: 'Pair remote control', cat: 'config', title: { en: 'Pair remote control', no: 'Koble til fjernkontroll' } },
  { cap: 'aqc_remote_unpair', kind: 'button', flowOnly: true, noCards: true, bridgeKey: 'remote_unpair', objectId: 'unpair_remote_control', name: 'Unpair remote control', cat: 'config', title: { en: 'Unpair remote control', no: 'Koble fra fjernkontroll' } },
];
for (const p of PROFILES) {
  const common = { flowOnly: true, objectId: null, profile: p, profileDevice: `User profile ${p}`, cat: 'user' };
  RECOGNITION_SPECS.push(
    { cap: `aqc_profile_${p}_welcome_light`, kind: 'enum', ...common, bridgeKey: `profile_${p}_welcome_light`, name: 'Welcome light', options: WELCOME_OPTIONS, optionKeys: ['welcome_light'], title: { en: `Profile ${p} welcome light`, no: `Profil ${p} velkomstlys` } },
    { cap: `aqc_profile_${p}_capture`, kind: 'button', ...common, bridgeKey: `profile_${p}_irk_capture`, name: 'Capture IRK', title: { en: `Link a device to profile ${p}`, no: `Koble en enhet til profil ${p}` } },
    // The "IRK" sensor: empty, or dots and the last four digits of the key. Only whether
    // it is empty is used ("a device is linked").
    { cap: `aqc_profile_${p}_linked`, kind: 'textsensor', secret: true, ...common, bridgeKey: `profile_${p}_user_irk`, name: 'IRK', title: { en: `Profile ${p} has a linked device`, no: `Profil ${p} har en koblet enhet` } },
    { cap: `aqc_profile_${p}_key`, kind: 'text', secret: true, noCards: true, ...common, bridgeKey: `profile_${p}_user_irk_set`, name: 'Enter IRK', title: { en: `Profile ${p} device key`, no: `Profil ${p} enhetsnøkkel` } },
    { cap: `aqc_profile_${p}_clear`, kind: 'button', ...common, bridgeKey: `profile_${p}_delete`, name: 'Clear profile', title: { en: `Clear profile ${p}`, no: `Tøm profil ${p}` } },
  );
}

// --- the automatic lid: calibration and opening angle (Mera Comfort) --------------------
// Two procedures of the "Physical maintenance" sub-device, which the firmware lists only
// while maintenance is switched on with the remote control (maintenance.cpp), for the
// models that have a motorised lid (capability "lid"):
//   lid_calibration   command 0x0B: the toilet calibrates the lid drive on its own;
//   lid_angle_start   command 0x21: opens the adjustment of the opening angle, which
//   lid_angle_up      0x23 and
//   lid_angle_down    0x24 then change a step at a time, and which
//   lid_angle_save    0x22 stores and closes.
// 0x21 to 0x24 are the commands the proxy device type sends from its own repair view.
// They move the lid and store a position, so they are neither tiles nor Flow cards:
// the device's repair view "Calibrate lid" leads through them (lib/bridge-service.js).
// lid_offset is the stored offset (status 0x68). The firmware creates it disabled and
// reads it only while its "discovery" switch is on, so it mostly has no value; the view
// shows it when it has one.
const LID_SERVICE_SPECS = [
  { cap: 'aqc_lid_calibration', kind: 'button', flowOnly: true, noCards: true, bridgeKey: 'lid_calibration', objectId: 'calibrate_lid', name: 'Calibrate lid', cat: 'maintenance', title: { en: 'Calibrate lid', no: 'Kalibrer lokket' } },
  { cap: 'aqc_lid_angle_start', kind: 'button', flowOnly: true, noCards: true, bridgeKey: 'lid_angle_start', objectId: 'adjust_lid_opening_angle', name: 'Adjust lid opening angle', cat: 'maintenance', title: { en: 'Adjust lid opening angle', no: 'Still inn lokkets åpningsvinkel' } },
  { cap: 'aqc_lid_angle_up', kind: 'button', flowOnly: true, noCards: true, bridgeKey: 'lid_angle_up', objectId: 'lid_opening_angle_larger', name: 'Lid opening angle larger', cat: 'maintenance', title: { en: 'Lid opening angle larger', no: 'Lokkets åpningsvinkel større' } },
  { cap: 'aqc_lid_angle_down', kind: 'button', flowOnly: true, noCards: true, bridgeKey: 'lid_angle_down', objectId: 'lid_opening_angle_smaller', name: 'Lid opening angle smaller', cat: 'maintenance', title: { en: 'Lid opening angle smaller', no: 'Lokkets åpningsvinkel mindre' } },
  { cap: 'aqc_lid_angle_save', kind: 'button', flowOnly: true, noCards: true, bridgeKey: 'lid_angle_save', objectId: 'save_lid_opening_angle', name: 'Save lid opening angle', cat: 'maintenance', title: { en: 'Save lid opening angle', no: 'Lagre lokkets åpningsvinkel' } },
  { cap: 'aqc_lid_offset', kind: 'numsensor', flowOnly: true, noCards: true, bridgeKey: 'lid_offset', objectId: 'lid_offset', name: 'Lid offset', cat: 'maintenance', title: { en: 'Lid offset', no: 'Lokkforskyvning' } },
];

// --- the bridge itself, and which toilet it talks to -----------------------------------
// No tiles. "Restart" is ESPHome's own restart button on the ESP (packages/aquaclean.yaml,
// in every image; its name comes from the YAML and is English in every build language).
// It has a Flow action, like the proxy's "Restart the Bluetooth proxy", and a button in
// the Status repair view.
// The other three are the firmware's remedy for a bridge that was moved, or that latched
// onto a neighbour's toilet (it picks the strongest Geberit signal and stores it):
//   search_toilet     forgets the stored toilet and searches again (on the ESP itself)
//   rediscover        runs the discovery of the toilet's functions again, which the
//                     entities the bridge lists (and so this app's tiles) depend on
//   refresh_settings  reads every setting from the toilet again
// They are disabled by default in the firmware, which hides them in Home Assistant only:
// they are listed over the API. Repair views only (Pairing and Status).
const BRIDGE_SERVICE_SPECS = [
  { cap: 'aqc_restart', kind: 'button', flowOnly: true, ownCard: true, bridgeKey: 'restart', objectId: 'restart', name: 'Restart', cat: 'config', title: { en: 'Restart the bridge', no: 'Start bridgen på nytt' } },
  { cap: 'aqc_search_toilet', kind: 'button', flowOnly: true, noCards: true, bridgeKey: 'search_toilet', objectId: 'search_for_a_nearby_toilet', name: 'Search for a nearby toilet', cat: 'config', title: { en: 'Search for a nearby toilet', no: 'Søk etter et toalett i nærheten' } },
  { cap: 'aqc_rediscover', kind: 'button', flowOnly: true, noCards: true, bridgeKey: 'rediscover', objectId: 'rediscover_functions', name: 'Rediscover functions', cat: 'config', title: { en: 'Rediscover functions', no: 'Finn funksjonene på nytt' } },
  { cap: 'aqc_refresh_settings', kind: 'button', flowOnly: true, noCards: true, bridgeKey: 'refresh_settings', objectId: 'refresh_settings', name: 'Refresh settings', cat: 'config', title: { en: 'Refresh settings', no: 'Les innstillingene på nytt' } },
];

// --- the toilet's raw status ------------------------------------------------------------
// All twelve status values of the toilet in one text ("0:0 1:0 ... 9:-1 ..."), one of the
// firmware's "discovery" entities: disabled by default in Home Assistant, listed over the
// API all the same. No tile and no Flow card: the device reads two things from it that
// the firmware's own entities get wrong or leave out (lib/bridge-status.js): whether
// someone is seated, and whether the toilet reports its orientation light at all.
const STATUS_SPECS = [
  { cap: 'aqc_raw_status', kind: 'textsensor', flowOnly: true, noCards: true, bridgeKey: 'raw_status', objectId: 'raw_status', name: 'Raw status', cat: 'diagnostic', title: { en: 'Raw status', no: 'Rå status' } },
];

// --- two buttons only the owner's own firmware builds have -------------------------------
// The builds "1.38.0-mera3" and later (barloew's firmware with changes for the Mera
// Comfort, whose remote control has no maintenance key and could not pass a long press
// of + through to the toilet on the hardware runs of 2026-12-22 and 2026-12-23) add two
// buttons that do from the bridge what barloew's firmware only does on a key of the
// remote control:
//   Add Geberit Home app  opens the window of about 60 seconds in which the Geberit Home
//                         app can add the toilet through the bridge (barloew's firmware:
//                         a long press of + that was passed through to the toilet);
//   Exit maintenance      hides physical maintenance again (barloew's firmware: its
//                         maintenance switch, which can only be switched off).
// No tiles and no Flow cards: the repair views "Pairing", "Calibrate lid" and "Status"
// press them, and offer what barloew's firmware has when a bridge does not list them.
// Their bridgeKey is this app's own name for them: no lang file of the firmware this
// app's tables were generated from has these entities, so their English names are in
// tools/gen-bridge-match.js (EXTRA_NAMES), and they are matched on any sub-device.
const OWN_BUILD_SPECS = [
  { cap: 'aqc_app_pairing', kind: 'button', flowOnly: true, noCards: true, anyGroup: true, bridgeKey: 'app_pairing', objectId: 'add_geberit_home_app', name: 'Add Geberit Home app', cat: 'config', title: { en: 'Add Geberit Home app', no: 'Legg til Geberit Home-appen' } },
  { cap: 'aqc_maintenance_exit', kind: 'button', flowOnly: true, noCards: true, anyGroup: true, bridgeKey: 'maintenance_exit', objectId: 'exit_maintenance', name: 'Exit maintenance', cat: 'maintenance', title: { en: 'Exit maintenance', no: 'Avslutt vedlikehold' } },
];

const SPECS = [...BASE, ...PROFILE_SPECS, ...PROFILE_STATS, ...PROFILE_ACTIONS, ...STORED_SPECS, ...RECOGNITION_SPECS, ...LID_SERVICE_SPECS, ...BRIDGE_SERVICE_SPECS, ...STATUS_SPECS, ...OWN_BUILD_SPECS];

// Homey ESPHome entity class per kind, for runtime type checks.
const ESP_CLASS_BY_KIND = {
  button: 'Button',
  switch: 'Switch',
  number: 'Number',
  enum: 'Select',
  binsensor: 'BinarySensor',
  numsensor: 'Sensor',
  textsensor: 'TextSensor',
  text: 'Text',
  light: 'Light',
  timestamp: 'Sensor',
  time: 'Time',
  event: 'Event',
};

// Whether a kind is a user-writable control (gets a capability listener).
const CONTROL_KINDS = new Set(['button', 'switch', 'number', 'enum', 'light']);

// Kinds the device computes itself; no ESPHome entity is ever matched to them.
const DERIVED_KINDS = new Set(['daycount', 'appstate']);

/** Whether a spec is a Homey capability of the device (the Flow-only ones are not). */
const isCapability = (spec) => !spec.flowOnly;

module.exports = {
  SPECS, BASE, PROFILE_SPECS, PROFILE_STATS, PROFILE_ACTIONS, PROFILES, ESP_CLASS_BY_KIND, CONTROL_KINDS, DERIVED_KINDS, isCapability,
  STORED_SETTINGS, STORED_SPECS, RECOGNITION_SPECS, WELCOME_OPTIONS, storedCap, LID_SERVICE_SPECS, BRIDGE_SERVICE_SPECS, STATUS_SPECS,
  OWN_BUILD_SPECS,
};
