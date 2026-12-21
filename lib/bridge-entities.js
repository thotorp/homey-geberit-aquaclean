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
// Two files consume this list:
//   tools/gen-app-json.js  -> writes the Homey `capabilities` block + the driver's
//                             capability list into app.json (so 90+ capabilities are
//                             generated, never hand-maintained).
//   lib/entity-map.js      -> matches each discovered ESPHome entity to its capability
//                             at runtime, and drives commands/state updates.
//
// Matching strategy (see entity-map.js): ESPHome >=1.14 may omit object_id, and with
// the bridge's sub_devices:true the per-profile friendly names collide. So we match on,
// in order: exact object_id, then exact English friendly name (unique for every
// single-instance entity), and for the six user profiles additionally on the ESPHome
// sub-device id discovered at connect time.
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
//   daycount     -> Homey number, read-only, insights; no ESPHome entity. Derived by the
//                   device from the lifetime counter named in `from` (count since local midnight)
//
// `cat` is only used to group things in docs. `icon` (optional) is an SVG filename in
// /assets/capabilities that the generator wires onto the capability.

const PROFILES = [1, 2, 3, 4, 5, 6];

// --- single-instance entities --------------------------------------------------

const BASE = [
  // ---- controls: buttons ----
  { cap: 'aqc_shower', kind: 'button', bridgeKey: 'shower_toggle', objectId: 'start_or_stop_shower', name: 'Start or stop shower', cat: 'control', icon: 'shower.svg', title: { en: 'Shower', no: 'Dusj' } },
  { cap: 'aqc_lady_shower', kind: 'button', bridgeKey: 'lady_shower_toggle', objectId: 'start_or_stop_lady_shower', name: 'Start or stop Lady shower', cat: 'control', icon: 'lady_shower.svg', title: { en: 'Lady shower', no: 'Ladydusj' } },
  { cap: 'aqc_stop', kind: 'button', bridgeKey: 'stop_all', objectId: 'stop_shower_and_dryer', name: 'Stop shower and dryer', altIds: ['stop_shower'], altNames: ['Stop shower'], cat: 'control', icon: 'mdi-stop-circle-outline.svg', title: { en: 'Stop', no: 'Stopp' } },
  { cap: 'aqc_flush', kind: 'button', bridgeKey: 'flush', objectId: 'flush', name: 'Flush', cat: 'control', icon: 'system_flush.svg', title: { en: 'Flush', no: 'Spyling' } },
  { cap: 'aqc_lid_toggle', kind: 'button', bridgeKey: 'lid_toggle', objectId: 'open_or_close_lid', name: 'Open or close lid', cat: 'control', icon: 'lid_opens.svg', title: { en: 'Open or close lid', no: 'Åpne eller lukke lokk' } },

  // ---- controls: switches ----
  { cap: 'aqc_dryer', kind: 'switch', bridgeKey: 'dryer', objectId: 'dryer', name: 'Dryer', cat: 'control', icon: 'dryer.svg', title: { en: 'Dryer', no: 'Tørker' } },
  { cap: 'aqc_odor', kind: 'switch', bridgeKey: 'odor_extraction', objectId: 'odor_extraction', name: 'Odor extraction', cat: 'control', icon: 'odour_extraction.svg', title: { en: 'Odor extraction', no: 'Luktavsug' } },
  { cap: 'aqc_odor_run_on', kind: 'switch', bridgeKey: 'odor_extraction_run_on', objectId: 'odor_extraction_run-on', name: 'Odor extraction run-on', cat: 'control', icon: 'odour_run_on.svg', title: { en: 'Odor run-on', no: 'Luktavsug etterløp' } },
  { cap: 'aqc_oscillation', kind: 'switch', bridgeKey: 'oscillating_spray', objectId: 'oscillating_spray', name: 'Oscillating spray', cat: 'control', icon: 'mdi-sine-wave.svg', title: { en: 'Oscillating spray', no: 'Oscillerende dusj' } },
  { cap: 'aqc_seat_heating_on', kind: 'switch', bridgeKey: 'seat_heating_on', objectId: 'seat_heating_on', name: 'Seat heating on', cat: 'control', icon: 'seat_heating.svg', title: { en: 'Seat heating on', no: 'Setevarme på' } },
  { cap: 'aqc_wc_water_heating', kind: 'switch', bridgeKey: 'wc_water_heating', objectId: 'wc_water_heating', name: 'WC water heating', cat: 'control', icon: 'mdi-water-thermometer.svg', title: { en: 'WC water heating', no: 'WC vannvarme' } },
  { cap: 'aqc_preflush', kind: 'switch', bridgeKey: 'preflush', objectId: 'pre-flush', name: 'Pre-flush', cat: 'control', icon: 'mdi-water-sync.svg', title: { en: 'Pre-flush', no: 'Forspyling' } },
  { cap: 'aqc_lid_auto_open', kind: 'switch', bridgeKey: 'lid_auto_open', objectId: 'open_lid_automatically', name: 'Open lid automatically', cat: 'control', icon: 'lid_opens.svg', title: { en: 'Auto open lid', no: 'Auto åpne lokk' } },
  { cap: 'aqc_lid_auto_close', kind: 'switch', bridgeKey: 'lid_auto_close', objectId: 'close_lid_automatically', name: 'Close lid automatically', cat: 'control', icon: 'lid_closes.svg', title: { en: 'Auto close lid', no: 'Auto lukke lokk' } },
  { cap: 'aqc_accessibility', kind: 'switch', bridgeKey: 'accessibility_mode', objectId: 'accessibility_mode', name: 'Accessibility mode', cat: 'control', icon: 'mdi-human-cane.svg', title: { en: 'Accessibility mode', no: 'Tilgjengelighetsmodus' } },

  // ---- controls: numbers (levels 1-5 / 0-5) ----
  { cap: 'aqc_spray_intensity', kind: 'number', bridgeKey: 'spray_intensity', objectId: 'spray_intensity', name: 'Spray intensity', min: 1, max: 5, cat: 'control', icon: 'spray_intensity.svg', title: { en: 'Spray intensity', no: 'Dusjstyrke' } },
  { cap: 'aqc_spray_arm_position', kind: 'number', bridgeKey: 'spray_arm_position', objectId: 'spray_arm_position', name: 'Spray arm position', min: 1, max: 5, cat: 'control', icon: 'mdi-arrow-expand-horizontal.svg', title: { en: 'Spray arm position', no: 'Dusjarm posisjon' } },
  { cap: 'aqc_lady_spray_intensity', kind: 'number', bridgeKey: 'lady_spray_intensity', objectId: 'spray_intensity_lady', name: 'Spray intensity Lady', min: 1, max: 5, cat: 'control', icon: 'lady_spray_intensity.svg', title: { en: 'Lady spray intensity', no: 'Ladydusj styrke' } },
  { cap: 'aqc_lady_spray_arm_position', kind: 'number', bridgeKey: 'lady_spray_arm_position', objectId: 'spray_arm_position_lady', name: 'Spray arm position Lady', min: 1, max: 5, cat: 'control', icon: 'mdi-arrow-expand-horizontal.svg', title: { en: 'Lady spray arm position', no: 'Ladydusj armposisjon' } },
  { cap: 'aqc_water_temperature', kind: 'number', bridgeKey: 'water_temperature', objectId: 'water_temperature', name: 'Water temperature', min: 0, max: 5, cat: 'control', icon: 'mdi-thermometer-water.svg', title: { en: 'Water temperature', no: 'Vanntemperatur' } },
  { cap: 'aqc_seat_heating', kind: 'number', bridgeKey: 'seat_heating', objectId: 'seat_heating', name: 'Seat heating', min: 0, max: 5, cat: 'control', icon: 'seat_heating.svg', title: { en: 'Seat heating level', no: 'Setevarme nivå' } },
  { cap: 'aqc_dryer_temperature', kind: 'number', bridgeKey: 'dryer_temperature', objectId: 'dryer_temperature', name: 'Dryer temperature', min: 0, max: 5, cat: 'control', icon: 'dryer_heating.svg', title: { en: 'Dryer temperature', no: 'Tørketemperatur' } },
  { cap: 'aqc_dryer_intensity', kind: 'number', bridgeKey: 'dryer_intensity', objectId: 'dryer_intensity', name: 'Dryer intensity', min: 1, max: 5, cat: 'control', icon: 'dryer_intensity.svg', title: { en: 'Dryer intensity', no: 'Tørkestyrke' } },
  { cap: 'aqc_lid_sensor_range', kind: 'number', bridgeKey: 'lid_sensor_range', objectId: 'lid_sensor_range', name: 'Lid sensor range', min: 1, max: 5, cat: 'control', icon: 'lid_sensor_range.svg', title: { en: 'Lid sensor range', no: 'Lokksensor rekkevidde' } },
  { cap: 'aqc_light_brightness', kind: 'number', bridgeKey: 'light_brightness', objectId: 'orientation_light_brightness', name: 'Orientation light brightness', min: 1, max: 5, cat: 'control', icon: 'bulb.svg', title: { en: 'Light brightness', no: 'Lysstyrke orienteringslys' } },
  { cap: 'aqc_light_sensitivity', kind: 'number', bridgeKey: 'light_sensor_sensitivity', objectId: 'light_sensor_sensitivity', name: 'Light sensor sensitivity', min: 1, max: 5, cat: 'control', icon: 'mdi-brightness-auto.svg', title: { en: 'Light sensor sensitivity', no: 'Lyssensor følsomhet' } },

  // ---- controls: enum selects ----
  { cap: 'aqc_light_activation', kind: 'enum', bridgeKey: 'light_activation', objectId: 'orientation_light_activation', name: 'Orientation light activation', options: ['Off', 'On', 'Automatic', 'Time-controlled'], cat: 'control', icon: 'bulb.svg', title: { en: 'Light activation', no: 'Orienteringslys aktivering' } },
  { cap: 'aqc_light_color', kind: 'enum', bridgeKey: 'light_color', objectId: 'orientation_light_color', name: 'Orientation light color', options: ['Blue', 'Turquoise', 'Magenta', 'Orange', 'Yellow', 'Warm white', 'White'], cat: 'control', icon: 'bulb.svg', title: { en: 'Light color', no: 'Orienteringslys farge' } },
  { cap: 'aqc_light_run_on', kind: 'enum', bridgeKey: 'light_run_on_time', objectId: 'orientation_light_run-on_time', name: 'Orientation light run-on time', options: ['5 min', '10 min', '20 min', '30 min', '60 min'], cat: 'control', icon: 'mdi-timer-outline.svg', title: { en: 'Light run-on time', no: 'Orienteringslys etterløp' } },
  { cap: 'aqc_auto_flush', kind: 'enum', bridgeKey: 'auto_flush', objectId: 'automatic_flush', name: 'Automatic flush', options: ['Off', 'On', 'Pre-flush'], cat: 'control', icon: 'auto_flush.svg', title: { en: 'Automatic flush', no: 'Automatisk spyling' } },
  { cap: 'aqc_water_hardness', kind: 'enum', bridgeKey: 'water_hardness', objectId: 'water_hardness', name: 'Water hardness', options: ['Soft', 'Medium', 'Hard'], cat: 'control', icon: 'mdi-water-opacity.svg', title: { en: 'Water hardness', no: 'Vannhardhet' } },

  // ---- detection: binary sensors ----
  { cap: 'aqc_user_present', kind: 'binsensor', bridgeKey: 'seated', objectId: 'user_detected', name: 'User detected', cat: 'detection', icon: 'user.svg', title: { en: 'User detected', no: 'Bruker registrert' } },
  { cap: 'aqc_shower_active', kind: 'binsensor', bridgeKey: 'shower_active', objectId: 'shower_active', name: 'Shower active', cat: 'detection', icon: 'shower.svg', title: { en: 'Shower active', no: 'Dusj aktiv' } },
  { cap: 'aqc_lady_shower_active', kind: 'binsensor', bridgeKey: 'lady_shower_active', objectId: 'lady_shower_active', name: 'Lady shower active', cat: 'detection', icon: 'lady_shower.svg', title: { en: 'Lady shower active', no: 'Ladydusj aktiv' } },
  { cap: 'aqc_dryer_active', kind: 'binsensor', bridgeKey: 'dryer_active', objectId: 'dryer_running', name: 'Dryer running', cat: 'detection', icon: 'dryer.svg', title: { en: 'Dryer running', no: 'Tørker går' } },
  { cap: 'aqc_remote_connected', kind: 'binsensor', bridgeKey: 'remote_connected', objectId: 'remote_control_connected', name: 'Remote control connected', cat: 'detection', icon: 'remote.svg', title: { en: 'Remote connected', no: 'Fjernkontroll tilkoblet' } },
  { cap: 'aqc_app_connected', kind: 'binsensor', bridgeKey: 'app_connected', objectId: 'geberit_home_app_connected', name: 'Geberit Home app connected', cat: 'detection', icon: 'phone.svg', title: { en: 'Geberit app connected', no: 'Geberit-app tilkoblet' } },
  { cap: 'aqc_spray_calibration', kind: 'binsensor', bridgeKey: 'spray_calibration', objectId: 'spray_calibration', name: 'Spray calibration', cat: 'maintenance', icon: 'mdi-tune-vertical.svg', title: { en: 'Spray calibration running', no: 'Dysekalibrering pågår' } },
  { cap: 'aqc_toilet_connected', kind: 'binsensor', bridgeKey: 'connected', objectId: 'toilet_connected', name: 'Toilet connected', cat: 'diagnostic', icon: 'wifi.svg', title: { en: 'Toilet connected', no: 'Toalett tilkoblet' } },
  { cap: 'aqc_bridge_problem', kind: 'binsensor', bridgeKey: 'bridge_problem', objectId: 'bridge_problem', name: 'Bridge problem', cat: 'diagnostic', icon: 'mdi-alert.svg', title: { en: 'Bridge problem', no: 'Bridge-problem' } },

  // ---- identity / info: text sensors ----
  { cap: 'aqc_recognized_user', kind: 'textsensor', bridgeKey: 'recognized_user', objectId: 'recognized_user', name: 'Recognized user', cat: 'user', icon: 'user.svg', title: { en: 'Recognized user', no: 'Gjenkjent bruker' } },
  { cap: 'aqc_active_user', kind: 'textsensor', bridgeKey: 'active_user', objectId: 'active_user', name: 'Active user', cat: 'user', icon: 'user.svg', title: { en: 'Active user', no: 'Aktiv bruker' } },
  { cap: 'aqc_remote_last_button', kind: 'textsensor', bridgeKey: 'remote_last_button', objectId: 'remote_control_last_button', name: 'Remote control last button', cat: 'detection', icon: 'remote.svg', title: { en: 'Last remote button', no: 'Siste fjernkontrollknapp' } },
  { cap: 'aqc_descaling_status', kind: 'textsensor', bridgeKey: 'descaling_state', objectId: 'descaling_status', name: 'Descaling status', cat: 'maintenance', icon: 'mdi-water-sync.svg', title: { en: 'Descaling status', no: 'Avkalkingsstatus' } },
  { cap: 'aqc_arm_cleaning_status', kind: 'textsensor', bridgeKey: 'service_state', objectId: 'arm_cleaning_status', name: 'Arm cleaning status', cat: 'maintenance', icon: 'mdi-spray.svg', title: { en: 'Arm cleaning status', no: 'Armrengjøring status' } },
  { cap: 'aqc_last_error', kind: 'textsensor', bridgeKey: 'last_error_text', objectId: 'last_error', name: 'Last error', cat: 'diagnostic', icon: 'mdi-alert-circle-outline.svg', title: { en: 'Last error', no: 'Siste feil' } },
  { cap: 'aqc_model', kind: 'textsensor', bridgeKey: 'model', objectId: 'model', name: 'Model', cat: 'diagnostic', icon: 'mdi-toilet.svg', title: { en: 'Model', no: 'Modell' } },
  { cap: 'aqc_firmware', kind: 'textsensor', bridgeKey: 'firmware', objectId: 'firmware', name: 'Firmware', cat: 'diagnostic', icon: 'mdi-chip.svg', title: { en: 'Toilet firmware', no: 'Toalett-firmware' } },
  { cap: 'aqc_serial', kind: 'textsensor', bridgeKey: 'serial_number', objectId: 'serial_number', name: 'Serial number', cat: 'diagnostic', icon: 'mdi-identifier.svg', title: { en: 'Serial number', no: 'Serienummer' } },
  { cap: 'aqc_article', kind: 'textsensor', bridgeKey: 'article_number', objectId: 'article_number', name: 'Article number', cat: 'diagnostic', icon: 'mdi-barcode.svg', title: { en: 'Article number', no: 'Artikkelnummer' } },
  { cap: 'aqc_registration', kind: 'textsensor', bridgeKey: 'registration', objectId: 'registration', name: 'Registration', cat: 'diagnostic', icon: 'mdi-account-key.svg', title: { en: 'Registration', no: 'Registrering' } },

  // ---- maintenance / counters: number sensors ----
  { cap: 'aqc_descaling_days', kind: 'numsensor', bridgeKey: 'days_until_descaling', objectId: 'next_descaling_in', name: 'Next descaling in', unit: { en: 'days', no: 'dager' }, cat: 'maintenance', icon: 'mdi-calendar-clock.svg', title: { en: 'Days until descaling', no: 'Dager til avkalking' } },
  { cap: 'aqc_descaling_time_left', kind: 'numsensor', bridgeKey: 'descaling_time_left', objectId: 'descaling_time_left', name: 'Descaling time left', unit: { en: 'min', no: 'min' }, cat: 'maintenance', icon: 'mdi-timer-sand.svg', title: { en: 'Descaling time left', no: 'Avkalking tid igjen' } },
  { cap: 'aqc_filter_days', kind: 'numsensor', bridgeKey: 'days_until_filter_change', objectId: 'days_until_filter_change', name: 'Days until filter change', unit: { en: 'days', no: 'dager' }, cat: 'maintenance', icon: 'filter.svg', title: { en: 'Days until filter change', no: 'Dager til filterbytte' } },
  { cap: 'aqc_showers_until_unlock', kind: 'numsensor', bridgeKey: 'showers_until_unlock', objectId: 'showers_until_unlock', name: 'Showers until unlock', cat: 'maintenance', icon: 'mdi-lock-clock.svg', title: { en: 'Showers until unlock', no: 'Dusjer til opplåsing' } },
  { cap: 'aqc_descaling_count', kind: 'numsensor', bridgeKey: 'descaling_count', objectId: 'number_of_descalings', name: 'Number of descalings', cat: 'maintenance', icon: 'mdi-counter.svg', title: { en: 'Number of descalings', no: 'Antall avkalkinger' } },
  { cap: 'aqc_showers_today', kind: 'numsensor', bridgeKey: 'shower_count', objectId: 'showers_today', name: 'Showers today', cat: 'diagnostic', icon: 'shower.svg', title: { en: 'Showers today', no: 'Dusjer i dag' } },
  { cap: 'aqc_signal', kind: 'numsensor', bridgeKey: 'toilet_signal', objectId: 'toilet_signal', name: 'Toilet signal', unit: { en: 'dBm', no: 'dBm' }, cat: 'diagnostic', icon: 'wifi.svg', title: { en: 'Toilet signal', no: 'Signalstyrke toalett' } },

  // ---- statistics: number sensors (lifetime counters/timers from the toilet) ----
  { cap: 'aqc_stat_uptime', kind: 'numsensor', bridgeKey: 'stat_uptime', objectId: 'toilet_operating_time', name: 'Toilet operating time', unit: { en: 'h', no: 't' }, cat: 'statistics', icon: 'mdi-timer-outline.svg', title: { en: 'Operating time', no: 'Driftstid' } },
  { cap: 'aqc_stat_run_time', kind: 'numsensor', bridgeKey: 'stat_run_time', objectId: 'active_operating_time', name: 'Active operating time', unit: { en: 'h', no: 't' }, cat: 'statistics', icon: 'mdi-timer-play-outline.svg', title: { en: 'Active operating time', no: 'Aktiv driftstid' } },
  { cap: 'aqc_stat_showers', kind: 'numsensor', bridgeKey: 'stat_showers', objectId: 'showers_total', name: 'Showers total', cat: 'statistics', icon: 'shower.svg', title: { en: 'Showers total', no: 'Dusjer totalt' } },
  { cap: 'aqc_stat_lady_showers', kind: 'numsensor', bridgeKey: 'stat_lady_showers', objectId: 'lady_showers_total', name: 'Lady showers total', cat: 'statistics', icon: 'lady_shower.svg', title: { en: 'Lady showers total', no: 'Ladydusjer totalt' } },
  { cap: 'aqc_stat_dryer', kind: 'numsensor', bridgeKey: 'stat_dryer', objectId: 'dryer_uses_total', name: 'Dryer uses total', cat: 'statistics', icon: 'dryer.svg', title: { en: 'Dryer uses total', no: 'Tørkerbruk totalt' } },
  { cap: 'aqc_stat_odor', kind: 'numsensor', bridgeKey: 'stat_odor', objectId: 'odor_extraction_uses', name: 'Odor extraction uses', cat: 'statistics', icon: 'odour_extraction.svg', title: { en: 'Odor extraction uses', no: 'Luktavsug bruk' } },
  { cap: 'aqc_stat_seat_heating', kind: 'numsensor', bridgeKey: 'stat_seat_heating', objectId: 'seat_heating_uses', name: 'Seat heating uses', cat: 'statistics', icon: 'seat_heating.svg', title: { en: 'Seat heating uses', no: 'Setevarme bruk' } },
  { cap: 'aqc_stat_users', kind: 'numsensor', bridgeKey: 'stat_users', objectId: 'toilet_visits_total', name: 'Toilet visits total', cat: 'statistics', icon: 'users.svg', title: { en: 'Toilet visits total', no: 'Toalettbesøk totalt' } },
  { cap: 'aqc_stat_last_shower', kind: 'numsensor', bridgeKey: 'stat_last_shower', objectId: 'last_shower_duration', name: 'Last shower duration', unit: { en: 's', no: 's' }, cat: 'statistics', icon: 'mdi-timer-sand.svg', title: { en: 'Last shower duration', no: 'Siste dusjvarighet' } },
  { cap: 'aqc_stat_avg_shower', kind: 'numsensor', bridgeKey: 'stat_avg_shower', objectId: 'average_shower_duration', name: 'Average shower duration', unit: { en: 's', no: 's' }, cat: 'statistics', icon: 'mdi-timer-sand.svg', title: { en: 'Average shower duration', no: 'Gj.sn. dusjvarighet' } },
  { cap: 'aqc_stat_last_sitting', kind: 'numsensor', bridgeKey: 'stat_last_sitting', objectId: 'last_toilet_visit_duration', name: 'Last toilet visit duration', unit: { en: 's', no: 's' }, cat: 'statistics', icon: 'mdi-seat-recline-normal.svg', title: { en: 'Last visit duration', no: 'Siste besøksvarighet' } },
  { cap: 'aqc_stat_avg_sitting', kind: 'numsensor', bridgeKey: 'stat_avg_sitting', objectId: 'average_toilet_visit_duration', name: 'Average toilet visit duration', unit: { en: 's', no: 's' }, cat: 'statistics', icon: 'mdi-seat-recline-normal.svg', title: { en: 'Average visit duration', no: 'Gj.sn. besøksvarighet' } },

  // ---- usage today: counted by this app from the lifetime totals above ----
  // No bridge entity behind these (no bridgeKey/objectId): the device derives them as
  // "total now minus total at local midnight" (drivers/bridge/device.js). Titles in all
  // 13 languages are borrowed from the proxy's matching capability (i18nFrom).
  { cap: 'aqc_visits_today', kind: 'daycount', from: 'aqc_stat_users', i18nFrom: 'aquaclean_visits_today', cat: 'statistics', icon: 'users.svg', title: { en: 'Visits today', no: 'Besøk i dag' } },
  { cap: 'aqc_anal_today', kind: 'daycount', from: 'aqc_stat_showers', i18nFrom: 'aquaclean_anal_today', cat: 'statistics', icon: 'shower.svg', title: { en: 'Anal shower today', no: 'Analdusj i dag' } },
  { cap: 'aqc_lady_today', kind: 'daycount', from: 'aqc_stat_lady_showers', i18nFrom: 'aquaclean_lady_today', cat: 'statistics', icon: 'lady_shower.svg', title: { en: 'Lady shower today', no: 'Ladydusj i dag' } },
  { cap: 'aqc_dryer_today', kind: 'daycount', from: 'aqc_stat_dryer', i18nFrom: 'aquaclean_dryer_today', cat: 'statistics', icon: 'dryer.svg', title: { en: 'Dryer today', no: 'Tørker i dag' } },
  { cap: 'aqc_odour_today', kind: 'daycount', from: 'aqc_stat_odor', i18nFrom: 'aquaclean_odour_today', cat: 'statistics', icon: 'odour_extraction.svg', title: { en: 'Odour extraction today', no: 'Luktavsug i dag' } },

  // ---- diagnostics: number sensors ----
  { cap: 'aqc_reconnects', kind: 'numsensor', bridgeKey: 'reconnects', objectId: 'reconnections', name: 'Reconnections', cat: 'diagnostic', icon: 'mdi-connection.svg', title: { en: 'Reconnections', no: 'Gjentilkoblinger' } },
  { cap: 'aqc_free_heap', kind: 'numsensor', bridgeKey: 'free_heap', objectId: 'free_memory', name: 'Free memory', unit: { en: 'B', no: 'B' }, cat: 'diagnostic', icon: 'mdi-memory.svg', title: { en: 'Bridge free memory', no: 'Bridge ledig minne' } },

  // ---- maintenance: buttons (physical maintenance; safety-gated on the toilet) ----
  { cap: 'aqc_descaling_start', kind: 'button', bridgeKey: 'descaling_start', objectId: 'start_descaling', name: 'Start descaling', cat: 'maintenance', icon: 'mdi-play-circle-outline.svg', title: { en: 'Start descaling', no: 'Start avkalking' } },
  { cap: 'aqc_descaling_continue', kind: 'button', bridgeKey: 'descaling_continue', objectId: 'continue_descaling', name: 'Continue descaling', cat: 'maintenance', icon: 'mdi-skip-next-circle-outline.svg', title: { en: 'Continue descaling', no: 'Fortsett avkalking' } },
  { cap: 'aqc_descaling_cancel', kind: 'button', bridgeKey: 'descaling_cancel', objectId: 'cancel_descaling', name: 'Cancel descaling', cat: 'maintenance', icon: 'mdi-close-circle-outline.svg', title: { en: 'Cancel descaling', no: 'Avbryt avkalking' } },
  { cap: 'aqc_filter_reset', kind: 'button', bridgeKey: 'filter_reset', objectId: 'filter_replaced', name: 'Filter replaced', cat: 'maintenance', icon: 'filter.svg', title: { en: 'Filter replaced', no: 'Filter byttet' } },
  { cap: 'aqc_shower_unlock', kind: 'button', bridgeKey: 'shower_unlock', objectId: 'unlock_shower', name: 'Unlock shower', cat: 'maintenance', icon: 'mdi-lock-open-variant-outline.svg', title: { en: 'Unlock shower', no: 'Lås opp dusj' } },
  { cap: 'aqc_arm_cleaning_start', kind: 'button', bridgeKey: 'arm_cleaning_start', objectId: 'start_arm_cleaning', name: 'Start arm cleaning', cat: 'maintenance', icon: 'mdi-spray.svg', title: { en: 'Start arm cleaning', no: 'Start armrengjøring' } },
  { cap: 'aqc_arm_cleaning_next', kind: 'button', bridgeKey: 'arm_cleaning_next', objectId: 'arm_cleaning_next_step', name: 'Arm cleaning next step', cat: 'maintenance', icon: 'mdi-skip-next.svg', title: { en: 'Arm cleaning next step', no: 'Armrengjøring neste steg' } },

  // ---- bridge-side HomeKit toggle (firmware feature, surfaced as a switch) ----
  { cap: 'aqc_homekit', kind: 'switch', bridgeKey: 'homekit_enable', objectId: 'apple_home', name: 'Apple Home', cat: 'config', icon: 'mdi-home-automation.svg', title: { en: 'Apple Home (HomeKit)', no: 'Apple Home (HomeKit)' } },

  // ---- the one classic Homey alarm capability (kept from the first cut) ----
  { cap: 'alarm_problem', kind: 'binsensor', bridgeKey: 'toilet_problem', objectId: 'toilet_fault', name: 'Toilet fault', altNames: ['Toilet problem'], cat: 'diagnostic', system: true, title: { en: 'Problem', no: 'Problem' } },
];

// --- per-profile user-identity entities (profiles 1-6) --------------------------
// These are the "user registration" feature. The four identity signals below are
// generated for each of the six profiles. The per-profile comfort SETTINGS
// (spray/dryer/seat values etc.) are intentionally NOT generated here - that is the
// 6x15 matrix noted as deferred in COMPARISON.md.
//
// Matching caveat: with the bridge's sub_devices:true, the friendly names
// "Recognized" / "Seated" / "User" repeat across all six profile sub-devices and only
// the ESPHome sub-device id tells them apart. `profileDevice` holds the English
// sub-device name the bridge uses ("User profile N"); entity-map.js resolves it to the
// runtime device id. The RSSI entity is the exception - its object_id already carries
// the number, so it matches on object_id alone.

const PROFILE_SPECS = [];
for (const p of PROFILES) {
  PROFILE_SPECS.push(
    { cap: `aqc_profile_${p}_name`, kind: 'text', bridgeKey: `profile_${p}_user_name`, objectId: null, name: 'User', profile: p, profileDevice: `User profile ${p}`, cat: 'user', icon: 'user.svg', title: { en: `Profile ${p} name`, no: `Profil ${p} navn` } },
    { cap: `aqc_profile_${p}_recognized`, kind: 'binsensor', bridgeKey: `profile_${p}_user_recognized`, objectId: null, name: 'Recognized', profile: p, profileDevice: `User profile ${p}`, cat: 'detection', icon: `profile${p}_recognized.svg`, title: { en: `Profile ${p} recognized`, no: `Profil ${p} gjenkjent` } },
    { cap: `aqc_profile_${p}_seated`, kind: 'binsensor', bridgeKey: `profile_${p}_user_active`, objectId: null, name: 'Seated', profile: p, profileDevice: `User profile ${p}`, cat: 'detection', icon: `profile${p}_seated.svg`, title: { en: `Profile ${p} seated`, no: `Profil ${p} sitter` } },
    { cap: `aqc_profile_${p}_rssi`, kind: 'numsensor', bridgeKey: `profile_${p}_user_rssi`, objectId: `device_signal_user_profile_${p}`, name: `Device signal user profile ${p}`, profile: p, profileDevice: `User profile ${p}`, unit: { en: 'dBm', no: 'dBm' }, cat: 'diagnostic', icon: `profile${p}_signal.svg`, title: { en: `Profile ${p} signal`, no: `Profil ${p} signal` } },
  );
}

const SPECS = [...BASE, ...PROFILE_SPECS];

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
};

// Whether a kind is a user-writable control (gets a capability listener).
const CONTROL_KINDS = new Set(['button', 'switch', 'number', 'enum']);

// Kinds the device computes itself; no ESPHome entity is ever matched to them.
const DERIVED_KINDS = new Set(['daycount']);

module.exports = { SPECS, BASE, PROFILE_SPECS, PROFILES, ESP_CLASS_BY_KIND, CONTROL_KINDS, DERIVED_KINDS };
