'use strict';

const Homey = require('homey');
const { translate } = require('../../lib/i18n');
const { formatErrorCode } = require('../../lib/aquaclean-error-codes');
const { languageOf, localeOf } = require('../../lib/languages');
const {
  AQUACLEAN_COMMANDS,
  AquaCleanProtocol,
  COMMON_SETTINGS,
  PROFILE_SETTINGS,
  SESSION_SETTINGS,
  STATISTIC_COUNTERS,
  SYSTEM_PARAMETER_IDS
} = require('../../lib/aquaclean-protocol');
const { resolveDeviceProxyConfig, isValidHost } = require('../../lib/proxy-config');

const AQUACLEAN_SERVICE_UUID = '00003ea000001000800000805f9b34fb';
const GEBERIT_GATT_SERVICE_UUID = '3334429d90f34c41a02d5cb3a03e0000';
const WRITE_CHARACTERISTIC_UUIDS = [
  '3334429d90f34c41a02d5cb3a13e0000',
  '3334429d90f34c41a02d5cb3a23e0000',
  '3334429d90f34c41a02d5cb3a33e0000',
  '3334429d90f34c41a02d5cb3a43e0000'
];
const READ_CHARACTERISTIC_UUIDS = [
  '3334429d90f34c41a02d5cb3a53e0000',
  '3334429d90f34c41a02d5cb3a63e0000',
  '3334429d90f34c41a02d5cb3a73e0000',
  '3334429d90f34c41a02d5cb3a83e0000'
];

const ACTIVE_STATUS_POLL_INTERVAL_MS = 2500;
// The toilet accepts one central at a time, and the physical remote is dead
// while anyone holds the connection: Geberit documents this for their own app.
// At 30 s the toilet is occupied for under two seconds per cycle, which is the
// interval jens62's bridge settled on for the same reason.
const IDLE_STATUS_POLL_INTERVAL_MS = 30 * 1000;
// The scheduler only checks whether a poll is due, so it may tick faster than
// the shortest interval a user can configure. Anything cheaper would put a
// floor under the active setting.
const POLL_SCHEDULER_INTERVAL_MS = 1000;
// The live poll asks for parameters 0-3 only. The fault code, the descaling
// state and countdown and the arm cleaning status are parameters 4-7, and until
// this was added they were read at startup and on a manual refresh and never
// again, so a fault that appeared on Tuesday showed up at the next app restart.
// While nobody is using the toilet, one idle poll in every five minutes asks for
// all eight instead. It is the same single request, already proven on the
// toilet at every start; the answer is one BLE frame longer.
const FULL_STATUS_INTERVAL_MS = 5 * 60 * 1000;
const IDLE_POLL_SETTING = 'status_poll_idle_seconds';
const ACTIVE_POLL_SETTING = 'status_poll_active_seconds';
const POLL_INTERVAL_MAX_MS = 10 * 60 * 1000;
const STATUS_HEARTBEAT_INTERVAL_MS = 15 * 1000;
// Just enough for the unsolicited INFO frames to land after the CCCD writes;
// measured, they arrive within about 400 ms of the subscription.
const INFO_FRAME_SETTLE_MS = 400;
const COMMAND_STATE_SETTLE_MS = 300;
const CONNECT_ATTEMPTS = 3;
const PROTOCOL_SESSION_ATTEMPTS = 2;
const DISCOVERY_BUSY_ATTEMPTS = 5;
const ADVERTISEMENT_SCAN_ATTEMPTS = 3;
const ADVERTISEMENT_RETRY_DELAY_MS = 1500;
const OPERATION_HANDOFF_TIMEOUT_MS = 45 * 1000;

const RECONNECT_DELAY_MIN_MS = 10 * 1000;
const RECONNECT_DELAY_MAX_MS = 2 * 60 * 1000;
const DISCONNECT_RECONNECT_DELAY_MS = 2 * 1000;
const BLE_CLEANUP_TIMEOUT_MS = 5 * 1000;
const BLE_SCAN_TIMEOUT_MS = 20 * 1000;
const BLE_CONNECT_TIMEOUT_MS = 25 * 1000;
const BLE_CONNECT_TIMEOUT_COOLDOWN_MS = 5 * 1000;
const BLE_DISCOVERY_TIMEOUT_MS = 10 * 1000;
const BLE_SUBSCRIBE_TIMEOUT_MS = 8 * 1000;
// How long a session survives after you last did something. Reconnecting costs
// about six seconds of handshake, so a short window makes every interaction
// feel slow. Held too long, the toilet stays occupied and the Geberit Home app
// on your phone cannot reach it: it accepts one central at a time.
const KEEP_WARM_SETTING = 'ble_keep_warm_seconds';
const KEEP_WARM_DEFAULT_MS = 30 * 1000;
const KEEP_WARM_MAX_MS = 15 * 60 * 1000;
const REFRESH_PREEMPTED_ERROR_CODE = 'AQUACLEAN_REFRESH_PREEMPTED';
const OPTIMISTIC_FUNCTION_STATE_HOLD_MS = 12 * 1000;
// A press repeated inside this window is one press the interface counted twice.
// Anything slower is a person pressing again, and must be sent.
const DUPLICATE_COMMAND_WINDOW_MS = 750;
const DEFAULT_ODOUR_RUN_ON_SECONDS = 120;
// 13: the Insights titles are pushed in every language of the manifest, not in
// English and Norwegian only (see manifestInsightsTitles).
const INSIGHTS_OPTIONS_VERSION = 13;

const CONTROL_CAPABILITY_COMMANDS = Object.freeze({
  aquaclean_button_anal_shower: {
    code: AQUACLEAN_COMMANDS.TOGGLE_ANAL_SHOWER,
    label: 'toggle anal shower'
  },
  aquaclean_button_lady_shower: {
    code: AQUACLEAN_COMMANDS.TOGGLE_LADY_SHOWER,
    label: 'toggle lady shower'
  },
  aquaclean_button_dryer: {
    code: AQUACLEAN_COMMANDS.TOGGLE_DRYER,
    label: 'toggle dryer'
  },
  aquaclean_button_stop: {
    code: AQUACLEAN_COMMANDS.STOP,
    label: 'stop'
  },
  aquaclean_button_lid: {
    code: AQUACLEAN_COMMANDS.TOGGLE_LID,
    label: 'toggle lid'
  },
  aquaclean_button_odour_extraction: {
    code: AQUACLEAN_COMMANDS.TOGGLE_ODOUR_EXTRACTION,
    label: 'toggle odour extraction'
  },
  aquaclean_button_odour_run_on: {
    code: AQUACLEAN_COMMANDS.ODOUR_EXTRACTION_RUN_ON,
    label: 'odour extraction run-on'
  }
});
// aquaclean_button_reset_filter moved into the device settings, where a rarely
// used and irreversible action belongs rather than on the main page.
// Stored profile settings the device page can change. Every entry writes with
// procedure 0x54 to the profile below; the ranges were probed against the
// toilet, and the device rejects anything outside them with status 0x80.
// Which of the toilet's five profiles the sliders read and write. This is not
// the profile the toilet is using: no procedure to change that is known.
const EDIT_PROFILE_SETTING = 'edit_profile';

// Measured, not assumed: with the remote on its profile 1, changing the seat
// heat on the remote altered profile 0 on the wire and nothing else. The
// remote's numbering is one higher than the protocol's, so its four buttons
// are profiles 0-3 here. Profile 0 is therefore the most important one of all:
// it was briefly removed from the list on the assumption that it was a
// system default, which made the active profile the one you could not edit.
const EDITABLE_PROFILE_IDS = Object.freeze([0, 1, 2, 3, 4]);

// A slider that snaps back tells you nothing about whether the toilet took the
// value. This line is the receipt: what was written, to which profile, when.
const LAST_WRITE_CAPABILITY = 'aquaclean_last_setting_write';
// User-facing runtime text lives in locales/en.json and locales/no.json and is
// resolved with homey.__(), so a Norwegian Homey shows Norwegian throughout.
// Setting labels reuse the same keys as their ids: setting.<settingId>.

const MAINTENANCE_CAPABILITIES = Object.freeze([
  'aquaclean_days_until_descaling',
  'aquaclean_days_until_filter'
]);

// Read-only labels behind the device's gear icon. Filled from the toilet.
const RESET_FILTER_SETTING = 'reset_filter_counter';
const REFRESH_INFORMATION_SETTING = 'refresh_device_information';
const DEBUG_FRAME_LOGGING_SETTING = 'debug_frame_logging';

// How many consecutive connection failures before the app considers itself
// genuinely cut off (Flow trigger fires) and before it starts pressing the
// proxy's own recovery buttons.
const CONNECTION_LOST_AFTER_FAILURES = 3;
const CIRCUIT_BREAKER_FAILURES = 5;
const CIRCUIT_BREAKER_COOLDOWN_MS = 30 * 60 * 1000;

// Buttons on the ESP32 proxy itself. They do nothing for a weak signal (that
// is physics), but they recover a proxy whose Bluetooth stack has wedged.
// Matched loosely by name because ESPHome may rename entities between versions.
const PROXY_BUTTON_SETTINGS = Object.freeze({
  restart_ble_proxy: { pattern: 'restart', label: 'restart the Bluetooth proxy' },
  clear_ble_cache: { pattern: 'clear', label: 'clear the proxy Bluetooth cache' }
});

// The four steps of the lid position calibration, in the order the repair view
// walks the user through them.
const LID_CALIBRATION_STEPS = Object.freeze({
  start: AQUACLEAN_COMMANDS.START_LID_CALIBRATION,
  up: AQUACLEAN_COMMANDS.LID_OFFSET_INCREMENT,
  down: AQUACLEAN_COMMANDS.LID_OFFSET_DECREMENT,
  save: AQUACLEAN_COMMANDS.LID_OFFSET_SAVE
});

// Device-wide settings that are editable from the device settings page.
// `kind` says how Homey hands the value over: a dropdown gives a string, a
// checkbox a boolean, a number the number itself. The device wants 0-N either way.
const CONFIG_SETTINGS = Object.freeze({
  light_mode: { setting: COMMON_SETTINGS.ORIENTATION_LIGHT_MODE, kind: 'dropdown' },
  light_colour: { setting: COMMON_SETTINGS.ORIENTATION_LIGHT_COLOUR, kind: 'dropdown' },
  light_brightness: { setting: COMMON_SETTINGS.ORIENTATION_LIGHT_BRIGHTNESS, kind: 'number' },
  lid_auto_open: { setting: COMMON_SETTINGS.LID_AUTO_OPEN, kind: 'checkbox' },
  lid_auto_close: { setting: COMMON_SETTINGS.LID_AUTO_CLOSE, kind: 'checkbox' },
  lid_sensor_range: { setting: COMMON_SETTINGS.LID_SENSOR_RANGE, kind: 'number' },
  // `optional`: taken from the bridge firmware's source and not yet seen on a
  // toilet from this app. Read after everything that is known to work, with a
  // short time-out, and a refusal leaves the rest of the settings read intact.
  // `unread`: what the dropdown shows until the toilet has answered the read or
  // kept a write (see showOptionalConfigState). Never written to the toilet.
  water_hardness: {
    setting: COMMON_SETTINGS.WATER_HARDNESS,
    kind: 'dropdown',
    optional: true,
    unread: 'unknown'
  },
  odour_run_on: {
    setting: COMMON_SETTINGS.ODOUR_EXTRACTION_RUN_ON,
    kind: 'checkbox',
    optional: true
  }
});

// Levels of the visit in progress that the "for the current visit" Flow action
// can change. The ids are the ones the profile cards and the settings page use
// for the same levels, so the labels and the range messages are shared.
const SESSION_LEVEL_SETTINGS = Object.freeze({
  profile_seat_heat: SESSION_SETTINGS.WC_SEAT_HEAT,
  profile_water_temperature: SESSION_SETTINGS.WATER_TEMPERATURE,
  profile_anal_pressure: SESSION_SETTINGS.ANAL_SHOWER_PRESSURE,
  profile_anal_position: SESSION_SETTINGS.ANAL_SHOWER_POSITION,
  profile_lady_pressure: SESSION_SETTINGS.LADY_SHOWER_PRESSURE,
  profile_lady_position: SESSION_SETTINGS.LADY_SHOWER_POSITION,
  profile_dryer_temperature: SESSION_SETTINGS.DRYER_TEMPERATURE,
  profile_dryer_fan_power: SESSION_SETTINGS.DRYER_FAN_POWER
});

// Requests this app has not yet seen a toilet answer: the usage counters, the
// odour switch of the visit in progress and the two newer device settings. Each
// one waits this long instead of the usual eight seconds, and one that is
// refused or left unanswered three times in a row is left alone for a week, so
// a toilet that does not know a request is not asked again on every poll.
// "Read device information now" in the settings clears the slate.
const OPTIONAL_READ_TIMEOUT_MS = 2500;
const OPTIONAL_READ_MAX_FAILURES = 3;
const OPTIONAL_READ_PAUSE_MS = 7 * 24 * 60 * 60 * 1000;
const OPTIONAL_READS_STORE_KEY = 'optionalReads';

// Session setting 0 is, by the bridge firmware's source, the odour extraction
// switch of the visit in progress: what the toilet loads from the user profile
// when a visit starts. With it the app would not have to assume that the fan
// runs for every visit. Whether the value is the new visit's at the moment
// someone sits down, and whether it follows a profile chosen on the remote
// afterwards, has not been seen on a toilet. Until it has, the answer is only
// READ AND LOGGED, after the sit-down has been applied, and the odour status,
// its trigger and its counter work as they always did: on for every visit.
// Set this to true once the log lines "AquaClean odour extraction for this
// visit" have been checked against the Mera Comfort. The path it switches on
// (followSessionOdourExtraction) is written and tested:
//   - the sit-down is still applied first, so "User sat down" never waits for
//     an optional request;
//   - an odour status that is on already is never switched off by an answer;
//   - the first answer is provisional: the question is asked once more later
//     in the visit, and a 1 then switches the status on after all.
const SESSION_ODOUR_SWITCH_ENABLED = false;
// How far into a visit the question is asked the second time: after the user
// has had time to pick a profile on the remote, which reloads the visit's values.
const SESSION_ODOUR_RECHECK_MS = 10 * 1000;

// The toilet said no, as opposed to the radio link failing: a refusal status,
// a request turned away at the frame level (a flow-control error frame), an
// answer of the wrong shape, or silence after a request that was written and
// acknowledged in full.
const isToiletRefusal = error => Boolean(error) && (
  error.code === 'AQUACLEAN_PROCEDURE'
  || error.code === 'AQUACLEAN_FLOW_CONTROL'
  || error.code === 'AQUACLEAN_UNEXPECTED_ANSWER'
  || (error.code === 'AQUACLEAN_TIMEOUT' && error.phase === 'response')
);

// An error whose message this app worded itself, in the user's language: a value
// out of range, a setting the toilet did not keep or does not have, a toilet that
// was not found. Such a message goes to the user as it is. Everything else that
// can come out of an operation is the transport's own English ("AquaClean BLE
// connect timed out after 12000 ms.", "The connection to the Bluetooth proxy
// dropped."), with or without a code, and is turned into a localized message
// before anyone sees it (userFacingError). The flag, not the presence of a code,
// is what tells the two apart: most link failures carry no code at all.
const localized = error => Object.assign(error, { aquacleanLocalized: true });

// An answer that is final: the toilet received the request and said no, or a
// task read back what it wrote and found something else. Sending the same
// thing again over a new connection gets the same answer, so
// runProtocolOperation does not. A task marks its own verdict with definitive().
const definitive = error => localized(Object.assign(error, { aquacleanDefinitive: true }));
const isDefinitiveAnswer = error => Boolean(error) && (
  error.code === 'AQUACLEAN_PROCEDURE'
  || error.code === 'AQUACLEAN_UNEXPECTED_ANSWER'
  || error.aquacleanDefinitive === true
);

// The status byte of a refused procedure as the protocol log shows it ("0x80").
const refusalStatus = error => (Number.isInteger(error && error.status)
  ? `0x${error.status.toString(16).padStart(2, '0')}`
  : '?');

const unexpectedAnswer = message => {
  const error = new Error(message);
  error.code = 'AQUACLEAN_UNEXPECTED_ANSWER';
  return error;
};

// Runs one read the toilet may not support. Resolves to { ok: true, value } or
// { ok: false, error }; only trouble with the connection itself is thrown.
// Silence alone does not prove a refusal, because a dying link is silent too,
// so after a time-out the link is checked with the one request that is known
// to be answered. If that fails as well, its error is the one thrown.
const tryOptionalRead = async (protocol, read) => {
  try {
    return { ok: true, value: await read() };
  } catch (error) {
    if (!isToiletRefusal(error)) throw error;
    if (error.code === 'AQUACLEAN_TIMEOUT') await protocol.getSystemState([0]);
    return { ok: false, error };
  }
};

// Settings on the same page that belong to a single profile rather than the
// whole toilet, so they read and write against the profile being edited.
const PROFILE_CONFIG_SETTINGS = Object.freeze({
  profile_oscillation: { setting: PROFILE_SETTINGS.OSCILLATOR_STATE, kind: 'checkbox' },
  profile_odour_extraction: { setting: PROFILE_SETTINGS.ODOUR_EXTRACTION, kind: 'checkbox' },
  profile_system_flush: { setting: PROFILE_SETTINGS.SYSTEM_FLUSH, kind: 'checkbox' },
  profile_dryer_state: { setting: PROFILE_SETTINGS.DRYER_STATE, kind: 'checkbox' },
  profile_seat_heat: { setting: PROFILE_SETTINGS.WC_SEAT_HEAT, kind: 'number' },
  profile_water_temperature: { setting: PROFILE_SETTINGS.WATER_TEMPERATURE, kind: 'number' },
  profile_dryer_temperature: { setting: PROFILE_SETTINGS.DRYER_TEMPERATURE, kind: 'number' },
  profile_dryer_fan_power: { setting: PROFILE_SETTINGS.DRYER_FAN_POWER, kind: 'number' },
  profile_anal_pressure: { setting: PROFILE_SETTINGS.ANAL_SHOWER_PRESSURE, kind: 'number' },
  profile_anal_position: { setting: PROFILE_SETTINGS.ANAL_SHOWER_POSITION, kind: 'number' },
  profile_lady_pressure: { setting: PROFILE_SETTINGS.LADY_SHOWER_PRESSURE, kind: 'number' },
  profile_lady_position: { setting: PROFILE_SETTINGS.LADY_SHOWER_POSITION, kind: 'number' }
});

const configEntryFor = settingId => CONFIG_SETTINGS[settingId] || PROFILE_CONFIG_SETTINGS[settingId];

// The optional settings (water hardness, odour run-on) show the manifest's
// placeholders until the toilet has answered for them, and for good on a model
// that never does. What the toilet last answered for each (a read that came
// back, or a write it kept) is stored here with the time, { at, value }, and
// the label setting below says it on the settings page: read at a time, not
// answered by this toilet, or not read yet.
const OPTIONAL_CONFIG_KNOWN_STORE_KEY = 'optionalConfigKnown';
const OPTIONAL_CONFIG_LABEL_SETTING = 'optional_settings_read';
// Homey rejects setSettings() while a save of the settings page is running, and
// applies the saved values when onSettings has returned. What the page should
// show after a save is written this long after it.
const AFTER_SETTINGS_SAVE_MS = 1000;
// The placeholder of a dropdown is a choice like any other on the page, but
// not a value: choosing it writes nothing.
const isUnreadPlaceholder = (settingId, value) => {
  const entry = CONFIG_SETTINGS[settingId];
  return Boolean(entry) && entry.unread !== undefined && value === entry.unread;
};

const toWireConfigValue = (kind, value) => {
  if (kind === 'checkbox') return value ? 1 : 0;
  return Math.round(Number(value));
};

const fromWireConfigValue = (kind, value) => {
  if (kind === 'checkbox') return value !== 0;
  if (kind === 'dropdown') return String(value);
  return value;
};

// The write of one setting from the settings page or a Flow. A refusal is told
// as what it is: the toilet answered and did not accept the setting, most likely
// because this model does not have it (for a setting this app has not yet seen a
// toilet accept, `unprobed`, that is the expected way to find out). A write of
// such a setting that was kept puts it back on the list of things worth reading.
//
// Whatever goes wrong reaches the user in their own language: the save on the
// settings page and every "Set ..." Flow card end here, and the most common
// failure there is (the remote control or the phone app holding the toilet)
// used to show as "AquaClean BLE connect timed out after 12000 ms.".
const runConfigWrite = async (device, settingId, entry, operation) => {
  try {
    await device.runProtocolOperation(operation);
  } catch (error) {
    if (error && error.code === 'AQUACLEAN_PROCEDURE') {
      // The toilet answered, and the answer was no: not a connection problem,
      // so "could not reach" would send the user looking in the wrong place.
      device.error(entry.setting.unprobed
        ? 'The AquaClean refused an unprobed setting'
        : 'The AquaClean refused a setting', {
        settingId,
        message: error.message
      });
      throw localized(new Error(translate(device.homey, 'error.setting_refused', {
        setting: device.homey.__(`setting.${settingId}`) || settingId
      })));
    }
    if (!(error && error.aquacleanLocalized === true)) {
      device.error('Writing an AquaClean setting failed', { settingId }, error);
    }
    throw device.userFacingError(error);
  }
  if (entry.setting.unprobed) await device.noteOptionalRead(`config_${settingId}`, true);
};

// Settings and maintenance counters change rarely, so they are read on a slow
// cadence of their own rather than on every status poll.
const SETTINGS_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;
// After a FAILED settings read: how long before the next try. Without this an
// unreachable toilet was retried back-to-back: a 21-round-trip read looping
// forever, holding _busy and starving the status poll entirely.
const SETTINGS_RETRY_INTERVAL_MS = 5 * 60 * 1000;

const STATUS_REFRESH_CAPABILITY = 'aquaclean_button_refresh_status';

// The AquaClean protocol only offers TOGGLE commands, which makes a Flow card
// that "toggles" non-deterministic: run it twice and you undo yourself. For
// every function whose state the toilet actually reports, the app can read
// first and only send the toggle when the state differs: turning the same
// card into "make it so".
//
// The lid is deliberately absent: its position is not exposed anywhere in the
// protocol (verified by exhausting the system parameters and context 0x00), so
// an "open the lid" card could not know whether it had succeeded. It stays a
// toggle, and its hint says why.
const DETERMINISTIC_FUNCTIONS = Object.freeze({
  anal_shower: {
    button: 'aquaclean_button_anal_shower',
    status: 'aquaclean_anal_shower_running',
    reported: true
  },
  lady_shower: {
    button: 'aquaclean_button_lady_shower',
    status: 'aquaclean_lady_shower_running',
    reported: true
  },
  dryer: {
    button: 'aquaclean_button_dryer',
    status: 'aquaclean_dryer_running',
    reported: true
  },
  // The toilet never reports odour extraction, so the app's own tracked state
  // is the only thing to compare against. Still deterministic from Homey's
  // point of view, which is what a Flow needs.
  odour_extraction: {
    button: 'aquaclean_button_odour_extraction',
    status: 'aquaclean_odour_extraction_running',
    reported: false
  }
});
// The toilet reports whether someone is sitting, never for how long. The
// duration is measured here from the transitions, so it is only as precise
// as the poll interval -- 2.5 s while a status is active.
const SITTING_DURATION_CAPABILITY = 'measure_aquaclean_sitting_duration';
const SIGNAL_STRENGTH_CAPABILITY = 'aquaclean_signal_strength';
// Capabilities whose definition changed after devices were already paired.
// Bump the version to have them re-created once on the next start.
const CAPABILITY_ICON_VERSION = 2;
const REDEFINED_CAPABILITIES = Object.freeze(['aquaclean_connection_state']);
// Usage counters. Occurrences are tallied here from the off->on transitions,
// from the day the device was added to Homey (the toilet's own lifetime
// counters only top these up, see USAGE_STATISTIC_COUNTERS below). "total" only
// ever rises, which
// stays readable at any Insights zoom -- unlike a boolean timeline (not even
// listed for app-defined capabilities) or a 0/1 number (averages into
// fractions when zoomed out). "today" resets at local midnight.
const USAGE_COUNTERS = Object.freeze({
  aquaclean_user_sitting: { today: 'aquaclean_visits_today', total: 'aquaclean_visits_total' },
  aquaclean_anal_shower_running: { today: 'aquaclean_anal_today', total: 'aquaclean_anal_total' },
  aquaclean_lady_shower_running: { today: 'aquaclean_lady_today', total: 'aquaclean_lady_total' },
  aquaclean_dryer_running: { today: 'aquaclean_dryer_today', total: 'aquaclean_dryer_total' },
  aquaclean_odour_extraction_running: { today: 'aquaclean_odour_today', total: 'aquaclean_odour_total' }
});
// Order matches the manifest tail exactly (every today, then every total), or
// the capability order rebuild fires and deletes every Insights log.
const USAGE_COUNT_CAPABILITIES = Object.freeze([
  ...Object.values(USAGE_COUNTERS).map(counter => counter.today),
  ...Object.values(USAGE_COUNTERS).map(counter => counter.total)
]);
const USAGE_STORE_KEY = 'usageCounts';
// The toilet keeps counts of its own as well: lifetime counters that the
// Geberit Home app reads with procedure 0x49. They are read once an hour while
// nobody is using the toilet, logged, and shown as they are under Device
// information ("Uses counted by the toilet").
//
// They can also top up the tiles: what they show beyond the edges counted here
// since the previous reading (a visit during a proxy outage, a short one that
// fell between two idle polls) would be added to the totals and to today.
// That part is SWITCHED OFF (STATISTICS_TOP_UP_ENABLED). Nothing in this app
// has seen request 0x49 answered by a toilet yet, and the bridge firmware's
// source suggests the toilet counts things the app would not call a use: it
// keeps one timer entry per counter increment and itself throws away entries
// of 0 seconds ("stopped right away: not counted"), so a seat detection of a
// second while cleaning may well be a "user". The totals have Insights history
// in production and cannot be lowered again, so until the logged counters have
// been compared with real use on a Mera Comfort the read only logs what it
// would have added ("would add") and keeps its bookkeeping going, so that
// switching it on later starts from a current baseline. The edge counting
// above is what the tiles show, exactly as before.
const STATISTICS_TOP_UP_ENABLED = false;
const USAGE_STATISTIC_COUNTERS = Object.freeze({
  aquaclean_user_sitting: STATISTIC_COUNTERS.USERS,
  aquaclean_anal_shower_running: STATISTIC_COUNTERS.SHOWER,
  aquaclean_lady_shower_running: STATISTIC_COUNTERS.LADY_SHOWER,
  aquaclean_dryer_running: STATISTIC_COUNTERS.DRYER,
  aquaclean_odour_extraction_running: STATISTIC_COUNTERS.ODOUR_EXTRACTION
});
const STATISTICS_INTERVAL_MS = 60 * 60 * 1000;
const STATISTICS_RETRY_INTERVAL_MS = 5 * 60 * 1000;
// A lifetime counter of a household toilet. Anything above this is not a
// counter, whatever the four bytes were.
const STATISTICS_MAX_COUNTER = 10 * 1000 * 1000;
// More missed uses than this per day since the previous reading is not a gap
// in the polling, it is a counter that does not mean what its name says.
const STATISTICS_MAX_TOP_UP_PER_DAY = 100;
// Edges counted here that the toilet had not counted yet at the reading (a
// visit still under way) are carried to the next reading, so they are not
// added a second time. Capped, so a seat sensor that flaps cannot hide real
// missed uses for long.
const STATISTICS_MAX_CARRY = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

// Capabilities introduced after devices were already paired. addCapability
// always appends, so these sit at the very end of the manifest's list in exactly
// this order, and ensureCapabilities adds them last and in this order: a paired
// device then matches the manifest by itself and the order rebuild, which
// deletes every Insights log, has nothing to do. Anything new goes at the END
// of this list and at the end of the manifest, never anywhere earlier.
const PROBLEM_CAPABILITY = 'alarm_problem';
const DESCALING_TIME_LEFT_CAPABILITY = 'aquaclean_descaling_time_left';
const SERVICE_STATE_CAPABILITY = 'aquaclean_service_state';
const SHOWER_LOCK_CAPABILITY = 'aquaclean_days_until_shower_lock';
const APPENDED_CAPABILITIES = Object.freeze([
  PROBLEM_CAPABILITY,
  DESCALING_TIME_LEFT_CAPABILITY,
  SERVICE_STATE_CAPABILITY,
  SHOWER_LOCK_CAPABILITY
]);
// Days until the toilet locks the shower because it was not descaled.
// GetStatisticsDescale (0x45, proven on the toilet and part of every settings
// read) carries two numbers: the days until descaling is due, and a second one
// that the bridge firmware by barloew reads as the days of grace after that
// ("descaling due in <days>, then <grace> days until the shower is
// restricted") and adds to the first. That reading is the firmware's and has
// not been compared with the Geberit Home app on a toilet from this app, so
// both raw numbers are logged once per app start (docs/PROTOCOL.md).
// A sum that is no plausible number of days is not shown.
const SHOWER_LOCK_MAX_DAYS = 3650;
const daysUntilShowerLock = descale => {
  if (!descale) return null;
  const due = descale.daysUntilNextDescale;
  const grace = descale.daysUntilShowerRestricted;
  if (!Number.isInteger(due) || !Number.isInteger(grace) || due < 0 || grace < 0) return null;
  const days = due + grace;
  return days <= SHOWER_LOCK_MAX_DAYS ? days : null;
};
// System parameter 7. The values are the bridge firmware's reading of it for
// the Mera family ("arm cleaning status"); on this toilet it has been seen as 0
// and once as 3, which fits. Anything else shows as unknown, and the raw number
// stays visible in the raw status line.
const SERVICE_STATES = Object.freeze({
  0: 'ok',
  1: 'shower_arm',
  2: 'dryer_arm',
  3: 'both'
});
const SERVICE_STATE_TEXT_KEYS = Object.freeze({
  ok: 'service_state.ok',
  shower_arm: 'service_state.shower_arm',
  dryer_arm: 'service_state.dryer_arm',
  both: 'service_state.both',
  unknown: 'service_state.unknown'
});
// Parameter 5 counts minutes. A day is already far more than a descaling run.
const DESCALING_TIME_LEFT_MAX_MINUTES = 24 * 60;
const STATUS_CAPABILITIES = Object.freeze([
  SIGNAL_STRENGTH_CAPABILITY,
  'aquaclean_connection_state',
  'aquaclean_connection_error',
  'aquaclean_last_status_update',
  'aquaclean_user_sitting',
  'aquaclean_anal_shower_running',
  'aquaclean_lady_shower_running',
  'aquaclean_odour_extraction_running',
  'aquaclean_descaling_state',
  'aquaclean_error_code',
  'aquaclean_error_text',
  'aquaclean_raw_status',
  'aquaclean_dryer_running',
  SITTING_DURATION_CAPABILITY,
  ...USAGE_COUNT_CAPABILITIES
]);
// Only capabilities the toilet actually reports may raise the poll rate.
// Odour extraction is deliberately absent: the toilet never reports it, so the
// value is the app's own inference and nothing can ever contradict it. Toggling
// it on sets it true with no off-timer, and with odour_auto_tracking disabled
// nothing clears it, which used to pin the poll to the 2.5 s active interval
// for good. Past the keep-warm window that is a cold connect and teardown every
// 2.5 s forever, and the toilet's own remote is dead while anyone is connected.
const ACTIVE_STATUS_CAPABILITY_IDS = Object.freeze([
  'aquaclean_user_sitting',
  'aquaclean_anal_shower_running',
  'aquaclean_lady_shower_running'
]);
const DESCALING_STATES = Object.freeze({
  0: 'idle',
  1: 'preparing',
  2: 'waiting',
  3: 'running'
});
const BOOLEAN_STATUS_TRIGGER_IDS = Object.freeze({
  aquaclean_dryer_running: {
    true: 'aquaclean_dryer_running_true',
    false: 'aquaclean_dryer_running_false'
  },
  aquaclean_odour_extraction_running: {
    true: 'aquaclean_odour_extraction_running_true',
    false: 'aquaclean_odour_extraction_running_false'
  },
  aquaclean_user_sitting: {
    true: 'aquaclean_user_sitting_true',
    false: 'aquaclean_user_sitting_false'
  },
  aquaclean_anal_shower_running: {
    true: 'aquaclean_anal_shower_running_true',
    false: 'aquaclean_anal_shower_running_false'
  },
  aquaclean_lady_shower_running: {
    true: 'aquaclean_lady_shower_running_true',
    false: 'aquaclean_lady_shower_running_false'
  }
});
const VALUE_STATUS_TRIGGER_IDS = Object.freeze({
  aquaclean_descaling_state: 'aquaclean_descaling_state_changed',
  aquaclean_error_code: 'aquaclean_error_code_changed',
  [DESCALING_TIME_LEFT_CAPABILITY]: 'aquaclean_descaling_time_left_changed',
  [SERVICE_STATE_CAPABILITY]: 'aquaclean_service_state_changed'
});

// Tokens of the value triggers above. The older ones carry none.
const statusTriggerTokens = (homey, capabilityId, value) => {
  if (capabilityId === DESCALING_TIME_LEFT_CAPABILITY) return { minutes: Number(value) || 0 };
  if (capabilityId === SERVICE_STATE_CAPABILITY) {
    const key = SERVICE_STATE_TEXT_KEYS[value] || SERVICE_STATE_TEXT_KEYS.unknown;
    return { state: translate(homey, key) };
  }
  return {};
};
const INSIGHTS_CAPABILITY_OPTIONS = Object.freeze({
  aquaclean_user_sitting: {
    // Explicit false, not absent: the manifest set preventInsights on these and
    // a spread that only adds insights leaves the suppression in place.
    insights: true,
    preventInsights: false,
    insightsTitleTrue: {
      en: 'User sitting',
      no: 'Bruker sitter'
    },
    insightsTitleFalse: {
      en: 'Seat vacant',
      no: 'Ingen bruker'
    }
  },
  aquaclean_anal_shower_running: {
    // Explicit false, not absent: the manifest set preventInsights on these and
    // a spread that only adds insights leaves the suppression in place.
    insights: true,
    preventInsights: false,
    insightsTitleTrue: {
      en: 'Anal shower running',
      no: 'Analdusj pågår'
    },
    insightsTitleFalse: {
      en: 'Anal shower off',
      no: 'Analdusj av'
    }
  },
  aquaclean_lady_shower_running: {
    // Explicit false, not absent: the manifest set preventInsights on these and
    // a spread that only adds insights leaves the suppression in place.
    insights: true,
    preventInsights: false,
    insightsTitleTrue: {
      en: 'Lady shower running',
      no: 'Ladydusj pågår'
    },
    insightsTitleFalse: {
      en: 'Lady shower off',
      no: 'Ladydusj av'
    }
  },
  aquaclean_odour_extraction_running: {
    // Explicit false, not absent: the manifest set preventInsights on these and
    // a spread that only adds insights leaves the suppression in place.
    insights: true,
    preventInsights: false,
    insightsTitleTrue: {
      en: 'Odour extraction running',
      no: 'Luktavsug pågår'
    },
    insightsTitleFalse: {
      en: 'Odour extraction off',
      no: 'Luktavsug av'
    }
  },
  aquaclean_dryer_running: {
    // Explicit false, not absent: the manifest set preventInsights on these and
    // a spread that only adds insights leaves the suppression in place.
    insights: true,
    preventInsights: false,
    insightsTitleTrue: {
      en: 'Dryer running',
      no: 'Tørker pågår'
    },
    insightsTitleFalse: {
      en: 'Dryer off',
      no: 'Tørker av'
    }
  },
  // Every other numeric history capability had insights in its definition from
  // the start; the error code did not, so Homey never created a log for it:
  // a fault could come and go without leaving a timestamp anywhere. The
  // definition in app.json now carries insights too; this entry pushes the
  // same options onto devices paired before the fix, without re-pairing.
  aquaclean_error_code: {
    insights: true,
    chartType: 'stepLine'
  }
});

// The Insights titles of a capability in every language the manifest has them in.
// The table above carries English and Norwegian only, and what is pushed with
// setCapabilityOptions replaces the manifest's value for that device: pushed as
// it stands, it would leave a German or Korean Homey with English titles although
// app.json has all thirteen languages. The manifest is the source; the table is
// what remains when the manifest cannot be read.
const INSIGHTS_TITLE_KEYS = Object.freeze(['insightsTitleTrue', 'insightsTitleFalse']);
const manifestInsightsTitles = (device, capabilityId) => {
  const sources = [];
  try {
    const driverManifest = device.driver && device.driver.manifest;
    const options = driverManifest && driverManifest.capabilitiesOptions;
    if (options && options[capabilityId]) sources.push(options[capabilityId]);
    const appManifest = device.homey && device.homey.manifest;
    const definitions = appManifest && appManifest.capabilities;
    if (definitions && definitions[capabilityId]) sources.push(definitions[capabilityId]);
  } catch (error) {
    return {};
  }
  const titles = {};
  for (const key of INSIGHTS_TITLE_KEYS) {
    const found = sources.find(source => source[key] && typeof source[key] === 'object'
      && typeof source[key].en === 'string');
    if (found) titles[key] = { ...found[key] };
  }
  return titles;
};

const normalizeUuid = value => String(value || '')
  .toLowerCase()
  .replace(/[^a-f0-9]/g, '');

const wait = (homey, milliseconds) =>
  new Promise(resolve => homey.setTimeout(resolve, milliseconds));

const withTimeout = (homey, operation, milliseconds, label) =>
  new Promise((resolve, reject) => {
    let settled = false;
    const timer = homey.setTimeout(() => {
      if (settled) return;
      settled = true;
      const error = new Error(`${label} timed out after ${milliseconds} ms.`);
      error.code = 'AQUACLEAN_TIMEOUT';
      reject(error);
    }, milliseconds);

    Promise.resolve()
      .then(operation)
      .then(value => {
        if (settled) return;
        settled = true;
        homey.clearTimeout(timer);
        resolve(value);
      }, error => {
        if (settled) return;
        settled = true;
        homey.clearTimeout(timer);
        reject(error);
      });
  });

const isAquaCleanAdvertisement = advertisement => {
  const name = String(advertisement.localName || '').toLowerCase();
  return name.includes('geberit')
    || name.includes('aquaclean')
    || name.includes('ac pro')
    || (advertisement.serviceUuids || [])
      .some(uuid => normalizeUuid(uuid) === AQUACLEAN_SERVICE_UUID);
};

const isBleInProgressError = error =>
  /in progress|sync of devices/i.test(String(error && error.message ? error.message : error));

const isStaleBleObjectError = error =>
  /org\.freedesktop\.DBus|UnknownObject|signature "ss"|doesn't exist/i
    .test(String(error && error.message ? error.message : error));

const makeRefreshPreemptedError = () => {
  const error = new Error('Background status refresh yielded to a control command.');
  error.code = REFRESH_PREEMPTED_ERROR_CODE;
  return error;
};

const isRefreshPreemptedError = error =>
  error && error.code === REFRESH_PREEMPTED_ERROR_CODE;

class MeraComfortDevice extends Homey.Device {
  async onInit() {
    this._busy = false;
    this._activeOperation = null;
    this._activeCommandCode = null;
    this._activeCommandStartedAt = 0;
    this._idleWaiters = [];
    this._timeZone = null;
    this._language = 'en';
    this._connectionLossNotified = false;
    this._controlRequestsWaiting = 0;
    this._refreshPreemptRequested = false;
    this._optimisticStateUntil = new Map();
    this._odourRunOnTimer = null;
    this._deleted = false;
    this._session = null;
    this._reconnectFailures = 0;
    this._nextReconnectAt = 0;
    this._forceFreshScan = false;
    this._lastStatusHeartbeatAt = 0;
    this._lastBackgroundPollFinishedAt = 0;
    this._lastSettingsRefreshAt = 0;
    this._lastSettingsAttemptAt = 0;
    this._lastLoggedStateFingerprints = {};
    this._lastFullStatusAt = 0;
    this._lastStatisticsReadAt = 0;
    this._lastStatisticsAttemptAt = 0;
    this._statisticsDue = true;
    this._statisticsLogged = false;
    this._optionalReads = null;
    this._optionalReadsThrew = new Map();
    this._sessionOdourVisit = null;
    this._breakerStage = 0;
    this._lastBreakerActionAt = 0;
    this.log('AquaClean device initialized', this.getName());

    await this.loadHomeyTimezone();
    // Before ensureCapabilities, which is what puts the re-created capability
    // back in the manifest's position on its way through.
    await this.refreshCapabilityDefinitions();
    await this.ensureCapabilities();
    await this.ensureInsightsCapabilityOptions();
    await this.syncUsageCounters();
    await this.syncProblemAlarm();
    // Before the first settings read, and on a toilet that cannot be reached:
    // the page says what has been read and what is a placeholder.
    await this.showOptionalConfigState().catch(error => {
      this.error('Could not show which optional AquaClean settings were read', error);
    });
    if (this.hasCapability('aquaclean_connection_state')) {
      await this.setCapabilityValue('aquaclean_connection_state', 'reconnecting');
    }
    this.registerControlCapabilityListeners();
    this.registerStatusRefreshListener();

    await this.refreshStatus().catch(async error => {
      if (!isRefreshPreemptedError(error)) {
        await this.handleRefreshFailure('Initial AquaClean connection failed', error);
      }
    });
    this._lastBackgroundPollFinishedAt = Date.now();
    if (this._deleted) return;

    // Settings and maintenance counters are fetched once at startup so the
    // device page is populated, then only every few hours. Startup is not a
    // user action, so it does not hold the toilet warm afterwards.
    this.refreshSettingsAndMaintenance({ keepWarm: false }).catch(error => {
      this.error('Initial AquaClean settings read failed', error);
    });

    this._interval = this.homey.setInterval(() => {
      this.closeExpiredKeepWarmSession().catch(error => {
        this.error('AquaClean keep-warm expiry check failed', error);
      });
      this.pollStatus().catch(error => {
        this.error('AquaClean background polling failed', error);
      });
      this.pollSettingsAndMaintenance().catch(error => {
        this.error('AquaClean settings polling failed', error);
      });
    }, POLL_SCHEDULER_INTERVAL_MS);
  }

  // addCapability always appends, so a capability introduced after pairing
  // keeps the position it was added in, not the one the manifest gives it.
  // There is no reorder API.
  //
  // Rebuilding only the diverging tail was tried first and did nothing: the
  // array changed, the device page did not. The LINAK app hit the same wall
  // and the answer there was to remove EVERY capability and add them all back
  // in order: a partial rebuild is not enough. Same approach here.
  //
  // Expensive and not atomic, so it runs only when the order is actually
  // wrong, and only once per target order.
  async alignCapabilityOrderToManifest() {
    if (typeof this.removeCapability !== 'function') return;

    const manifest = this.driver && this.driver.manifest;
    const declared = manifest && manifest.capabilities;
    if (!Array.isArray(declared)) return;

    const current = this.getCapabilities();
    const wanted = declared.filter(capabilityId => current.includes(capabilityId));
    // ensureCapabilities has already reconciled membership; if the two still
    // disagree on content, reordering is not the problem to solve here.
    if (wanted.length !== current.length) return;
    if (wanted.join('|') === current.join('|')) return;

    // A rebuild that does not take is worth one attempt, not one per restart.
    // The marker is written at the END, and only if nothing failed: a rebuild
    // that dies halfway leaves the device with a half-built page, and marking
    // it as attempted up front meant no restart would ever repair it.
    const signature = wanted.join(',');
    const attempted = this.getStoreValue('capabilityOrderAttempt');
    if (attempted === signature) {
      this.log('AquaClean capability order still differs from the manifest; not retrying');
      return;
    }
    // A capability appended since that attempt changes the signature without
    // changing the problem: the device still has the order the rebuild could
    // not fix, now with the new capabilities correctly at the end. Treating
    // that as a new target would rebuild the whole list a second time, and a
    // rebuild deletes every Insights log. The marker moves on; nothing else.
    if (
      typeof attempted === 'string'
      && attempted
      && signature.startsWith(`${attempted},`)
    ) {
      const appended = wanted.slice(attempted.split(',').length);
      if (current.slice(-appended.length).join('|') === appended.join('|')) {
        this.log('AquaClean capability order: only appended capabilities are new; not rebuilding', {
          appended
        });
        await this.setStoreValue('capabilityOrderAttempt', signature);
        return;
      }
    }

    let failed = false;
    this.log('Rebuilding the AquaClean capability order', { capabilities: wanted });
    for (const capabilityId of current) {
      await this.removeCapability(capabilityId).catch(error => {
        failed = true;
        this.error('Could not remove a capability while reordering', {
          capabilityId,
          message: error.message
        });
      });
    }
    for (const capabilityId of wanted) {
      await this.addCapability(capabilityId).catch(error => {
        failed = true;
        this.error('Could not re-add a capability while reordering', {
          capabilityId,
          message: error.message
        });
      });
    }

    if (failed) {
      this.error('AquaClean capability rebuild did not complete; it will run again on the next start');
      return;
    }
    await this.setStoreValue('capabilityOrderAttempt', signature);
  }

  // Homey snapshots a capability's icon and title when the capability is added
  // to the device, so editing the definition in the manifest never reaches a
  // device that already has it. Removing and re-adding is the only way to pick
  // up the new one. Keyed on a version so it happens once per change, and the
  // order rebuild above puts the capability back where the manifest wants it.
  async refreshCapabilityDefinitions() {
    if (typeof this.removeCapability !== 'function') return;
    if (this.getStoreValue('capabilityIconVersion') === CAPABILITY_ICON_VERSION) return;

    for (const capabilityId of REDEFINED_CAPABILITIES) {
      if (!this.hasCapability(capabilityId)) continue;
      this.log('Re-creating an AquaClean capability to pick up its new icon', capabilityId);
      try {
        await this.removeCapability(capabilityId);
        await this.addCapability(capabilityId);
      } catch (error) {
        this.error('Could not re-create an AquaClean capability', {
          capabilityId,
          message: error.message
        });
        return;
      }
    }

    // Re-adding appends, so the capability is now last. The order rebuild is
    // what puts it back, and it refuses to run while its marker still matches
    // the target order: clear it, or the tile stays where it landed.
    await this.setStoreValue('capabilityOrderAttempt', null);
    await this.setStoreValue('capabilityIconVersion', CAPABILITY_ICON_VERSION);
  }

  // Everything the user can see is localized. The raw error keeps flowing to
  // the app log, where it is worth having; the UI gets something actionable.
  //
  // userFacingError is what a write or a command throws on to a Flow card or
  // the settings page: the error itself when this app worded it (see
  // localized()), otherwise a new one with the message below. The raw error has
  // been logged by whoever caught it, and stays reachable as `cause`.
  userFacingError(error) {
    if (error && error.aquacleanLocalized === true) return error;
    const shown = localized(new Error(this.getUserErrorMessage(error)));
    shown.cause = error;
    return shown;
  }

  getUserErrorMessage(error) {
    if (isBleInProgressError(error)) return this.homey.__('error.busy_homey');
    // The toilet received the request and said no. That is the opposite of
    // "could not reach", which is what every error without words of its own
    // becomes below, and of "probably carried out": a refusal is an answer.
    if (error && error.code === 'AQUACLEAN_PROCEDURE') {
      return translate(this.homey, 'error.command_refused', { status: refusalStatus(error) });
    }
    // Checked before the timeout case, which it usually arrives as. The toggle
    // byte was written and the link dropped before the answer came back, so the
    // toilet has very likely already acted. "Could not reach the AquaClean"
    // invites a second press, and a second press on a toggle undoes the first.
    // This is the one error where the user needs to look at the toilet rather
    // than at Homey.
    if (error && error.aquacleanCommandAttempted) {
      return this.homey.__('error.command_uncertain');
    }
    if (error && error.code === 'AQUACLEAN_BUSY') return this.homey.__('error.busy_device');
    if (error && error.code === 'AQUACLEAN_TIMEOUT') return this.homey.__('error.timeout');
    return this.homey.__('error.unreachable');
  }

  // A toilet fault as Homey's own problem alarm: the badge on the device tile
  // and the standard alarm cards. It is set from the fault code wherever that
  // is read (applySystemState); this only fills it in at startup for a device
  // that just gained the capability, from the code it already knows, so the
  // alarm does not sit empty while the toilet is out of reach.
  async syncProblemAlarm() {
    if (!this.hasCapability(PROBLEM_CAPABILITY)) return;
    if (!this.hasCapability('aquaclean_error_code')) return;
    const current = this.getCapabilityValue(PROBLEM_CAPABILITY);
    if (current === true || current === false) return;
    const code = this.getCapabilityValue('aquaclean_error_code');
    if (!Number.isFinite(code)) return;
    await this.setCapabilityValue(PROBLEM_CAPABILITY, code !== 0).catch(error => {
      this.error('Could not set the AquaClean problem alarm', error.message);
    });
  }

  // Bookkeeping for the requests this app has not yet seen a toilet answer
  // (see OPTIONAL_READ_TIMEOUT_MS). Kept in the device store so a restart does
  // not start asking again, and in memory so the store is only read once.
  optionalReadState() {
    if (!this._optionalReads) {
      const stored = typeof this.getStoreValue === 'function'
        ? this.getStoreValue(OPTIONAL_READS_STORE_KEY)
        : null;
      this._optionalReads = stored && typeof stored === 'object' ? { ...stored } : {};
    }
    return this._optionalReads;
  }

  isOptionalReadEnabled(name) {
    const entry = this.optionalReadState()[name];
    return !(entry && entry.disabledUntil && Date.now() < entry.disabledUntil);
  }

  async noteOptionalRead(name, ok, error = null) {
    const all = this.optionalReadState();
    const entry = all[name] || { failures: 0, disabledUntil: 0 };
    if (ok) {
      if (!entry.failures && !entry.disabledUntil) return;
      all[name] = { failures: 0, disabledUntil: 0 };
    } else {
      const failures = (entry.failures || 0) + 1;
      const paused = failures >= OPTIONAL_READ_MAX_FAILURES;
      all[name] = {
        // One short of the limit while paused: when the pause is over a single
        // unanswered attempt pauses it again, instead of three more.
        failures: paused ? OPTIONAL_READ_MAX_FAILURES - 1 : failures,
        disabledUntil: paused ? Date.now() + OPTIONAL_READ_PAUSE_MS : 0
      };
      this.log('The AquaClean did not answer an optional request', {
        request: name,
        failures,
        message: error ? error.message : null,
        pausedForDays: paused ? OPTIONAL_READ_PAUSE_MS / DAY_MS : 0
      });
    }
    if (typeof this.setStoreValue !== 'function') return;
    await this.setStoreValue(OPTIONAL_READS_STORE_KEY, all).catch(storeError => {
      this.error('Could not store the AquaClean optional request state', storeError.message);
    });
  }

  // An optional read can also end in an error that is not a refusal: the
  // toilet drops the Bluetooth link on a request it does not know, say. On its
  // own that cannot be told from a link that failed for its own reasons, so it
  // is not counted at once. It is remembered here, and the next ordinary
  // status poll decides: if that one works, the link is fine and the request
  // was the problem, which counts against it like a refusal (three in a row
  // pause it for a week). If that poll fails too, the link was the problem and
  // the note is dropped. Without this such a request would be repeated for
  // ever, each time as a connection failure on the device page.
  markOptionalReadThrew(name, error) {
    if (!this._optionalReadsThrew) this._optionalReadsThrew = new Map();
    this._optionalReadsThrew.set(name, error);
  }

  clearOptionalReadThrew(name) {
    if (this._optionalReadsThrew) this._optionalReadsThrew.delete(name);
  }

  async settleOptionalReadsThatThrew(linkWorks) {
    const pending = this._optionalReadsThrew;
    if (!pending || pending.size === 0) return;
    const entries = [...pending];
    pending.clear();
    if (!linkWorks) return;
    for (const [name, error] of entries) {
      await this.noteOptionalRead(name, false, error);
    }
  }

  async resetOptionalReads() {
    this._optionalReads = {};
    if (this._optionalReadsThrew) this._optionalReadsThrew.clear();
    if (typeof this.setStoreValue !== 'function') return;
    await this.setStoreValue(OPTIONAL_READS_STORE_KEY, {}).catch(error => {
      this.error('Could not reset the AquaClean optional request state', error.message);
    });
  }

  async ensureCapabilities() {
    const capabilityIds = [
      ...Object.keys(CONTROL_CAPABILITY_COMMANDS),
      STATUS_REFRESH_CAPABILITY,
      ...STATUS_CAPABILITIES,
      ...MAINTENANCE_CAPABILITIES,
      LAST_WRITE_CAPABILITY,
      // Last, and in manifest order: see APPENDED_CAPABILITIES.
      ...APPENDED_CAPABILITIES
    ];

    for (const capabilityId of capabilityIds) {
      if (!this.hasCapability(capabilityId)) {
        this.log('Adding AquaClean capability', capabilityId);
        await this.addCapability(capabilityId);
      }
    }

    // The manifest sweep below replaces what used to be two hand-maintained
    // removal lists (legacy button.* aliases and per-version retired ids):
    // anything the manifest no longer declares is removed, whatever it was.
    await this.removeCapabilitiesMissingFromManifest();

    await this.alignCapabilityOrderToManifest();

    // The order below is the device's own, not the manifest's. Homey fixes it
    // when a capability is added and never reshuffles it, so this is the only
    // way to see what the page will actually look like.
    const manifest = this.driver && this.driver.manifest;
    this.log('AquaClean capability order', {
      device: this.getCapabilities(),
      manifest: manifest ? manifest.capabilities : null
    });
  }

  // Homey fixes a device's capability list when the device is created and never
  // prunes it, so anything dropped from the manifest in an earlier version stays
  // on the device with no code behind it. Pressing one of those answers
  // "missing capability listener". The manifest is the authority: whatever is
  // not in it cannot be served, so it should not be shown either.
  async removeCapabilitiesMissingFromManifest() {
    const manifest = this.driver && this.driver.manifest;
    const declared = manifest && Array.isArray(manifest.capabilities)
      ? new Set(manifest.capabilities)
      : null;
    // Without a manifest to compare against, removing anything would be a guess.
    if (!declared || declared.size === 0) return;

    for (const capabilityId of this.getCapabilities()) {
      if (declared.has(capabilityId)) continue;
      this.log('Removing AquaClean capability that is no longer in the manifest', capabilityId);
      await this.removeCapability(capabilityId).catch(error => {
        this.error('Could not remove stale AquaClean capability', {
          capabilityId,
          message: error.message
        });
      });
    }
  }

  async ensureInsightsCapabilityOptions() {
    if (typeof this.setCapabilityOptions !== 'function') return;
    if (this.getStoreValue('insightsOptionsVersion') === INSIGHTS_OPTIONS_VERSION) return;

    for (const [capabilityId, insightsOptions] of
      Object.entries(INSIGHTS_CAPABILITY_OPTIONS)) {
      if (!this.hasCapability(capabilityId)) continue;
      // getCapabilityOptions throws for a capability that has no options yet:
      // true for aquaclean_error_code, which ships without manifest options.
      // The four boolean statuses never hit this because theirs exist.
      let currentOptions = {};
      if (typeof this.getCapabilityOptions === 'function') {
        try {
          currentOptions = this.getCapabilityOptions(capabilityId) || {};
        } catch (error) {
          currentOptions = {};
        }
      }
      const pushed = { ...currentOptions, ...insightsOptions };
      // Every language of the manifest on top of the two in the table.
      const manifestTitles = manifestInsightsTitles(this, capabilityId);
      for (const key of INSIGHTS_TITLE_KEYS) {
        if (pushed[key] && manifestTitles[key]) pushed[key] = { ...pushed[key], ...manifestTitles[key] };
      }
      await this.setCapabilityOptions(capabilityId, pushed);

    }

    await this.setStoreValue('insightsOptionsVersion', INSIGHTS_OPTIONS_VERSION);
  }

  registerControlCapabilityListeners() {
    for (const capabilityId of Object.keys(CONTROL_CAPABILITY_COMMANDS)) {
      this.registerCapabilityListener(capabilityId, async () => {
        await this.executeControlCapability(capabilityId);
      });
    }
  }

  registerStatusRefreshListener() {
    this.registerCapabilityListener(STATUS_REFRESH_CAPABILITY, async () => {
      await this.executeStatusRefresh();
    });
  }

  // Deterministic Flow actions: "start the dryer" must leave the dryer running
  // whether it ran before or not, and must be a no-op the second time.
  async setFunctionState(functionKey, desired) {
    const fn = DETERMINISTIC_FUNCTIONS[functionKey];
    if (!fn) throw new Error(this.homey.__('error.unsupported_control'));

    // A stale reading would make the decision wrong, so the reported functions
    // are re-read first. The unreported one has nothing fresher to consult.
    if (fn.reported) {
      await this.refreshStatus({ keepWarm: true }).catch(error => {
        this.error('Could not refresh AquaClean state before a Flow action', error);
      });
    }

    const current = Boolean(this.getCapabilityValue(fn.status));
    if (current === desired) {
      this.log('AquaClean already in the requested state', {
        function: functionKey,
        desired
      });
      return;
    }
    await this.executeControlCapability(fn.button);
  }

  async executeControlCapability(capabilityId) {
    const command = CONTROL_CAPABILITY_COMMANDS[capabilityId];
    if (!command) {
      throw new Error(`Unsupported AquaClean control: ${capabilityId}`);
    }

    this.log('AquaClean control requested', {
      capabilityId,
      command: command.label,
      code: command.code
    });

    this._controlRequestsWaiting += 1;
    try {
      if (this._busy && this._activeOperation === 'refresh') {
        this._refreshPreemptRequested = true;
        const disconnectPromise = this.preemptActiveRefresh(command);
        await this.waitForIdle();
        await disconnectPromise;
        this._refreshPreemptRequested = false;
      }
      await this.runProtocolOperation({ command });
    } catch (error) {
      this.error(`AquaClean control failed: ${command.label}`, error);
      throw this.userFacingError(error);
    } finally {
      this._controlRequestsWaiting = Math.max(0, this._controlRequestsWaiting - 1);
      if (this._controlRequestsWaiting === 0) {
        this._refreshPreemptRequested = false;
      }
    }
  }

  getKeepWarmMilliseconds() {
    const seconds = Number(this.getSetting(KEEP_WARM_SETTING));
    if (!Number.isFinite(seconds) || seconds < 0) return KEEP_WARM_DEFAULT_MS;
    return Math.min(seconds * 1000, KEEP_WARM_MAX_MS);
  }

  getEditProfileId() {
    const stored = Number(this.getSetting(EDIT_PROFILE_SETTING));
    // Fall back to profile 0: Grunninnstillinger, measured to be what the
    // toilet actually uses, and the default the settings page already shows.
    // The protocol library's DEFAULT_PROFILE_ID of 1 predates that discovery.
    return EDITABLE_PROFILE_IDS.includes(stored) ? stored : 0;
  }

  // Apps run in UTC on Homey. Without the user's timezone every timestamp the
  // device page shows is off by the local offset: two hours behind in summer.
  async loadHomeyTimezone() {
    // One of the thirteen languages Homey offers; English when Homey cannot say.
    // The fault descriptions and the timestamps follow it.
    this._language = languageOf(this.homey);
    try {
      if (!this.homey.clock || typeof this.homey.clock.getTimezone !== 'function') return;
      const result = await this.homey.clock.getTimezone();
      this._timeZone = typeof result === 'string' ? result : (result && result.timezone) || null;
      this.log('AquaClean timestamps use timezone', {
        timeZone: this._timeZone,
        language: this._language
      });
    } catch (error) {
      this.error('Could not read the Homey timezone', error.message);
    }
  }

  // Written the way the user's language writes dates and times (lib/languages.js);
  // English is en-GB rather than en-US: 24-hour clock and day before month, which
  // is what the rest of the app assumes and what Homey shows elsewhere in Europe.
  // localeOf is a module function, not a method of the device, so every caller
  // keeps working with a plain object that only carries _language and _timeZone.
  formatLocalTime(date, options) {
    const locale = localeOf(this._language);
    const settings = { ...options };
    if (this._timeZone) settings.timeZone = this._timeZone;
    try {
      return date.toLocaleString(locale, settings);
    } catch (error) {
      // An unknown timezone name must not cost us the timestamp entirely.
      return date.toLocaleString(locale, options);
    }
  }

  async noteSettingSaved(settingId, value, profileId = null) {
    if (!this.hasCapability(LAST_WRITE_CAPABILITY)) return;

    const label = this.homey.__(`setting.${settingId}`) || settingId;
    const shown = typeof value === 'boolean'
      ? this.homey.__(value ? 'state.on' : 'state.off')
      : value;
    const where = profileId === null
      ? ''
      : ` (${this.homey.__('state.profile')} ${profileId})`;
    const time = this.formatLocalTime(new Date(), { hour: '2-digit', minute: '2-digit' });

    await this.setCapabilityValue(
      LAST_WRITE_CAPABILITY,
      `${label}: ${shown}${where}, ${this.homey.__('state.saved')} ${time}`
    ).catch(error => {
      this.error('Could not store the AquaClean save receipt', error.message);
    });
  }

  async pressProxyButton(settingId) {
    const { pattern, label } = PROXY_BUTTON_SETTINGS[settingId];
    this.log(`Asking the ESPHome proxy to ${label}`);

    // A restart takes the BLE link down with it, so let go of the session
    // rather than leaving a half-open one to time out later.
    await this.closeProtocolSession().catch(() => {});
    const pressed = await this.bleManager().pressProxyButton(pattern);
    this.log('Proxy button pressed', { button: pressed });
  }

  async executeFilterReset() {
    this.log('Resetting the AquaClean ceramic filter counter');
    try {
      await this.runProtocolOperation({
        command: {
          code: AQUACLEAN_COMMANDS.RESET_FILTER_COUNTER,
          label: 'reset filter counter'
        }
      });
    } catch (error) {
      this.error('Resetting the AquaClean ceramic filter counter failed', error);
      throw this.userFacingError(error);
    }
    // The counter jumps back to a full year, so re-read it straight away.
    await this.refreshSettingsAndMaintenance().catch(error => {
      this.error('Filter status read after reset failed', error);
    });
  }

  // The lid calibration behind the toilet's own service menu, driven from the
  // repair view. Sent as a task rather than a command so the raw acknowledgement
  // comes back to the caller: these four codes come from the reference
  // implementation and have never been observed on the wire here, so the repair
  // view shows what the toilet actually answered instead of claiming success.
  //
  // Deliberately not a Flow card and not a capability. A saved lid offset is
  // not something an automation should be able to change by accident.
  async runLidCalibrationStep(step) {
    const code = LID_CALIBRATION_STEPS[step];
    if (code === undefined) throw new Error(`Unknown lid calibration step "${step}".`);

    this.log('AquaClean lid calibration step', { step, code });
    const result = await this.runProtocolOperation({
      // System parameter 7 is read after every step and shown raw ("P7"). It is
      // NOT known to say anything about this routine: it stayed 0 through the
      // whole lid diagnostics run, and by the bridge firmware's reading it is
      // the arm cleaning status (see SERVICE_STATES), which is what the device
      // page shows it as. Nothing the toilet reports is known to tell whether
      // it is in the routine, so the value is evidence for the log, no more.
      task: async protocol => {
        const response = await protocol.executeCommand(code);
        let serviceState = null;
        try {
          ({ state: { serviceState = null } = {} } = await protocol.getSystemState([7]));
        } catch (error) {
          this.error('Service-state read after a calibration step failed', error);
        }
        return { response, serviceState };
      },
      taskLabel: `lid calibration ${step}`
    });

    const { response = null, serviceState = null } = result || {};
    this.log('AquaClean lid calibration acknowledged', { step, code, response, serviceState });
    return { step, code, response, serviceState };
  }

  async pollSettingsAndMaintenance() {
    if (this._deleted || this._busy) return;
    if (Date.now() - this._lastSettingsRefreshAt < SETTINGS_REFRESH_INTERVAL_MS) return;
    // A failed attempt waits its turn instead of retrying back-to-back, and an
    // unreachable toilet is left alone on the same backoff as the status poll.
    // User-triggered refreshes bypass this method entirely, so they are never
    // held back by either gate.
    if (Date.now() - this._lastSettingsAttemptAt < SETTINGS_RETRY_INTERVAL_MS) return;
    if (!this.isSessionReady() && Date.now() < this._nextReconnectAt) return;
    this._lastSettingsAttemptAt = Date.now();
    await this.refreshSettingsAndMaintenance({ keepWarm: false });
  }

  // keepWarm: false on the background path so a routine refresh does not hold
  // the toilet occupied afterwards. forceInformation re-reads the immutable
  // device information (identification, firmware, SOC) that is otherwise
  // served from the store: four round trips saved on every routine refresh.
  async refreshSettingsAndMaintenance({ keepWarm = true, forceInformation = false } = {}) {
    const cachedInformation = forceInformation
      ? null
      : this.getStoreValue('deviceInformation');
    // "Read device information now" also asks again for everything the toilet
    // declined before, e.g. after a firmware update, and re-reads its counters.
    if (forceInformation) {
      await this.resetOptionalReads();
      this._statisticsDue = true;
      this._lastStatisticsAttemptAt = 0;
    }

    const result = await this.runProtocolOperation({
      keepWarm,
      taskLabel: 'read settings, maintenance and device information',
      task: async protocol => {
        const profileId = this.getEditProfileId();
        const config = {};
        for (const [settingId, { setting, optional }] of Object.entries(CONFIG_SETTINGS)) {
          if (optional) continue;
          config[settingId] = await protocol.getCommonSetting(setting.id);
        }
        for (const [settingId, { setting }] of Object.entries(PROFILE_CONFIG_SETTINGS)) {
          config[settingId] = await protocol.getProfileSetting(setting.id, profileId);
        }

        const descale = await protocol.getStatisticsDescale();
        const filter = await protocol.getFilterStatus();

        if (cachedInformation) {
          const optional = await this.readOptionalConfigSettings(protocol);
          return {
            config: { ...config, ...optional.values },
            optionalOutcomes: optional.outcomes,
            descale,
            filter,
            information: cachedInformation,
            informationFromCache: true
          };
        }

        // Identification never changes and firmware only after an update, so a
        // failure here must not lose the settings that were already read.
        const information = {};
        for (const [key, read] of [
          ['identification', () => protocol.getDeviceIdentification()],
          ['initialOperationDate', () => protocol.getInitialOperationDate()],
          ['socVersions', () => protocol.getSocVersions()],
          ['firmware', () => protocol.getFirmwareVersions()]
        ]) {
          try {
            information[key] = await read();
          } catch (error) {
            this.error('AquaClean device information read failed', {
              part: key,
              message: error.message
            });
          }
        }

        // Last of all, so that nothing above depends on how the toilet takes
        // a question it may not know.
        const optional = await this.readOptionalConfigSettings(protocol);
        return {
          config: { ...config, ...optional.values },
          optionalOutcomes: optional.outcomes,
          descale,
          filter,
          information,
          informationFromCache: false
        };
      }
    });

    if (!result) return null;
    this._lastSettingsRefreshAt = Date.now();
    for (const outcome of result.optionalOutcomes || []) {
      await this.noteOptionalRead(outcome.name, outcome.ok, outcome.error);
    }

    // Cache only a complete read: caching a partial one would freeze the
    // missing fields as em-dashes forever.
    if (
      !result.informationFromCache
      && ['identification', 'initialOperationDate', 'socVersions', 'firmware']
        .every(key => result.information[key] !== undefined)
    ) {
      await this.setStoreValue('deviceInformation', result.information).catch(error => {
        this.error('Could not cache AquaClean device information', error.message);
      });
    }
    await this.noteProfileValuesRead(this.getEditProfileId(), true);
    await this.applyConfigSettings(result.config);
    // After the values are on the page: which of the optional ones are the
    // toilet's own, and which are still placeholders.
    await this.noteOptionalConfigKnown(Object.fromEntries(
      (result.optionalOutcomes || [])
        .filter(outcome => outcome.ok)
        .map(outcome => outcome.name.replace(/^config_/, ''))
        .map(settingId => [settingId, result.config[settingId]]),
    ));
    await this.applyMaintenance(result.descale, result.filter);
    await this.applyDeviceInformation(result);
    this.log('AquaClean settings and maintenance read', {
      daysUntilDescaling: result.descale.daysUntilNextDescale,
      daysUntilFilter: result.filter.daysUntilFilterChange,
      firmware: result.information.firmware ? result.information.firmware.main : null
    });
    return result;
  }

  // The device-wide settings marked optional in CONFIG_SETTINGS. A setting the
  // toilet refuses, leaves unanswered or answers outside its range is simply
  // left out, so the settings page keeps what it showed. Never throws: by the
  // time this runs every other value of the settings read is already in hand,
  // and a dropped connection here must not cost them.
  async readOptionalConfigSettings(protocol) {
    const values = {};
    const outcomes = [];
    let asking = null;
    try {
      for (const [settingId, { setting, optional }] of Object.entries(CONFIG_SETTINGS)) {
        if (!optional) continue;
        const name = `config_${settingId}`;
        if (!this.isOptionalReadEnabled(name)) continue;
        asking = name;
        const read = await tryOptionalRead(protocol, async () => {
          const value = await protocol.getCommonSetting(
            setting.id,
            { timeoutMs: OPTIONAL_READ_TIMEOUT_MS },
          );
          if (!Number.isInteger(value) || value < setting.min || value > setting.max) {
            throw unexpectedAnswer(
              `AquaClean common setting ${setting.id} read ${value}, `
              + `outside ${setting.min} to ${setting.max}.`,
            );
          }
          return value;
        });
        outcomes.push({ name, ok: read.ok, error: read.error });
        if (read.ok) values[settingId] = read.value;
        asking = null;
      }
    } catch (error) {
      if (isRefreshPreemptedError(error)) {
        // A control command took the connection: the toilet was not given the
        // chance to answer, so this says nothing about the request.
        this.log('Reading the optional AquaClean settings gave way to a waiting control', { asking });
        return { values, outcomes };
      }
      this.error('Reading the optional AquaClean settings stopped', error);
      // Whether that was the request or the link is for the next poll to say.
      if (asking) this.markOptionalReadThrew(asking, error);
    }
    return { values, outcomes };
  }

  // Reflects what the toilet actually holds, so the settings page never shows
  // a value the device disagrees with.
  async applyConfigSettings(config) {
    if (typeof this.setSettings !== 'function' || !config) return;

    const updates = {};
    for (const [settingId, wireValue] of Object.entries(config)) {
      if (wireValue === null || wireValue === undefined) continue;
      const { kind } = configEntryFor(settingId);
      const value = fromWireConfigValue(kind, wireValue);
      if (this.getSetting(settingId) === value) continue;
      updates[settingId] = value;
    }

    if (!Object.keys(updates).length) return;
    // setSettings() from code does not fire onSettings, so this cannot loop.
    await this.setSettings(updates).catch(error => {
      this.error('Could not store AquaClean configuration', error.message);
    });
    this.log('AquaClean configuration read from device', updates);
  }

  // profileIdOverride matters when the profile is switched in the same save as
  // the setting: getSetting() still reports the profile being left behind, so
  // the value would land there instead of in the one just chosen.
  async writeConfigSetting(settingId, value, profileIdOverride = null) {
    const entry = configEntryFor(settingId);
    if (!entry) throw localized(new Error(this.homey.__('error.unknown_setting')));

    const wireValue = toWireConfigValue(entry.kind, value);
    if (
      !Number.isInteger(wireValue)
      || wireValue < entry.setting.min
      || wireValue > entry.setting.max
    ) {
      throw localized(new Error(translate(this.homey, 'error.out_of_range', {
        setting: this.homey.__(`setting.${settingId}`) || settingId,
        min: entry.setting.min,
        max: entry.setting.max,
        value
      })));
    }

    // A profile setting is stored per profile, so it goes to the one the page
    // is editing rather than to the toilet as a whole.
    const profileId = settingId in PROFILE_CONFIG_SETTINGS
      ? (profileIdOverride === null ? this.getEditProfileId() : profileIdOverride)
      : null;
    this.log('Writing AquaClean configuration', { settingId, value: wireValue, profileId });
    await runConfigWrite(this, settingId, entry, {
      taskLabel: settingId,
      task: async protocol => {
        if (profileId !== null) {
          await protocol.setProfileSetting(entry.setting.id, wireValue, profileId);
          const kept = await protocol.getProfileSetting(entry.setting.id, profileId);
          if (kept !== wireValue) {
            throw definitive(new Error(translate(this.homey, 'error.not_kept_profile', {
              stored: kept, profile: profileId, value: wireValue
            })));
          }
          return kept;
        }

        // setCommonSetting writes the live value and the stored one, then
        // reads back: a silent no-op would otherwise look like success.
        const stored = await protocol.setCommonSetting(entry.setting.id, wireValue);
        if (stored !== wireValue) {
          throw definitive(new Error(translate(this.homey, 'error.not_kept', {
            stored, value: wireValue
          })));
        }
        return stored;
      }
    });

    if (entry.optional) await this.noteOptionalConfigKnown({ [settingId]: wireValue });
    await this.noteSettingSaved(
      settingId,
      entry.kind === 'checkbox' ? Boolean(wireValue) : wireValue,
      profileId
    );
  }

  optionalConfigKnown() {
    const stored = typeof this.getStoreValue === 'function'
      ? this.getStoreValue(OPTIONAL_CONFIG_KNOWN_STORE_KEY)
      : null;
    return stored && typeof stored === 'object' ? { ...stored } : {};
  }

  // The toilet answered for these optional settings just now: a read that came
  // back, or a write it kept. `values` maps setting id to the wire value.
  // Never throws.
  async noteOptionalConfigKnown(values = {}) {
    try {
      const ids = Object.keys(values).filter(id => (
        CONFIG_SETTINGS[id] && CONFIG_SETTINGS[id].optional && Number.isInteger(values[id])
      ));
      if (ids.length && typeof this.setStoreValue === 'function') {
        const known = this.optionalConfigKnown();
        for (const id of ids) known[id] = { at: Date.now(), value: values[id] };
        await this.setStoreValue(OPTIONAL_CONFIG_KNOWN_STORE_KEY, known);
      }
      await this.showOptionalConfigState();
    } catch (error) {
      this.error('Could not note that an optional AquaClean setting was read', error);
    }
  }

  // Writes the "Read from the toilet" label of the optional settings and keeps
  // the two in step with it: a setting the toilet has answered for shows that
  // answer (a Flow card may have written it, or "Not read yet" was chosen over
  // it), and a dropdown nobody has read shows its placeholder ("Not read yet")
  // instead of a value that only looks read.
  // Homey rejects setSettings() while a save of the settings page is running,
  // so onSettings calls this again once the save is over (_savingSettings).
  async showOptionalConfigState() {
    if (typeof this.setSettings !== 'function' || this._savingSettings) return;
    const known = this.optionalConfigKnown();
    const reads = this.optionalReadState();
    const parts = [];
    const updates = {};
    for (const [settingId, entry] of Object.entries(CONFIG_SETTINGS)) {
      if (!entry.optional) continue;
      const answer = known[settingId];
      const answered = Boolean(answer) && Number.isFinite(answer.at) && Number.isInteger(answer.value);
      const refused = reads[`config_${settingId}`];
      let text;
      if (answered) {
        text = `${this.homey.__('state.read')} ${this.formatLocalTime(new Date(answer.at))}`;
      } else if (refused && (refused.failures > 0 || refused.disabledUntil > 0)) {
        text = this.homey.__('state.not_answered');
      } else {
        text = this.homey.__('state.not_read_yet');
      }
      parts.push(`${this.homey.__(`setting.${settingId}`) || settingId}: ${text}`);

      const shown = this.getSetting(settingId);
      if (answered) {
        const value = fromWireConfigValue(entry.kind, answer.value);
        if (shown !== value) updates[settingId] = value;
      } else if (entry.unread !== undefined && shown !== entry.unread) {
        updates[settingId] = entry.unread;
      }
    }
    const label = parts.join('; ');
    if (this.getSetting(OPTIONAL_CONFIG_LABEL_SETTING) !== label) {
      updates[OPTIONAL_CONFIG_LABEL_SETTING] = label;
    }
    if (!Object.keys(updates).length) return;
    await this.setSettings(updates).catch(error => {
      this.error('Could not store which optional AquaClean settings were read', error.message);
    });
  }


  // A level for the visit in progress: what the remote control's plus and
  // minus buttons do, and what the Geberit Home app's sliders do while someone
  // is seated. Nothing stored is changed, and the toilet goes back to the
  // profile's own values for the next visit.
  //
  // Procedure 0x08 was confirmed on a Mera Comfort for the seat heat. Reading
  // the value back with 0x07 is how the bridge firmware does it and has not
  // been confirmed for every level here, so only a read-back that answers and
  // disagrees counts as a failure: silence after an accepted write does not.
  async writeSessionSetting(settingId, value) {
    const setting = SESSION_LEVEL_SETTINGS[settingId];
    if (!setting) throw localized(new Error(this.homey.__('error.unknown_setting')));

    const wireValue = Math.round(Number(value));
    if (!Number.isInteger(wireValue) || wireValue < setting.min || wireValue > setting.max) {
      throw localized(new Error(translate(this.homey, 'error.out_of_range', {
        setting: this.homey.__(`setting.${settingId}`) || settingId,
        min: setting.min,
        max: setting.max,
        value
      })));
    }

    this.log('Writing an AquaClean level for the current visit', { settingId, value: wireValue });
    try {
      await this.runProtocolOperation({
        taskLabel: `${settingId} for the current visit`,
        task: async protocol => {
          await protocol.setSessionSetting(setting.id, wireValue);
          const read = await tryOptionalRead(protocol, () => protocol.getSessionSetting(
            setting.id,
            { timeoutMs: OPTIONAL_READ_TIMEOUT_MS },
          ));
          if (!read.ok) {
            this.log('The AquaClean accepted the level but did not read it back', {
              settingId,
              message: read.error.message
            });
            return null;
          }
          if (read.value !== wireValue) {
            throw definitive(new Error(translate(this.homey, 'error.not_kept', {
              stored: read.value, value: wireValue
            })));
          }
          return read.value;
        }
      });
    } catch (error) {
      this.error('Writing an AquaClean level for the current visit failed', error);
      // The toilet answered, and the answer was no: not a connection problem,
      // so "could not reach" would send the user looking in the wrong place.
      if (error && error.code === 'AQUACLEAN_PROCEDURE') {
        throw localized(new Error(translate(this.homey, 'error.setting_refused', {
          setting: this.homey.__(`setting.${settingId}`) || settingId
        })));
      }
      // The range and read-back messages above are already in the user's
      // language; anything from the transport is turned into one here, whether
      // it carries a code or not ("The AquaClean BLE connection was lost." and
      // "The connection to the Bluetooth proxy dropped." do not).
      throw this.userFacingError(error);
    }
  }

  // The device page stays uncluttered; this lives behind the gear icon.
  async applyDeviceInformation({ descale, filter, information }) {
    if (typeof this.setSettings !== 'function') return;

    const identification = information.identification || {};
    const firmware = information.firmware || {};
    const asDate = seconds => (seconds
      ? this.formatLocalTime(new Date(seconds * 1000), {
        day: '2-digit', month: '2-digit', year: 'numeric'
      })
      : '-');
    const text = value => (value === null || value === undefined || value === ''
      ? '-'
      : String(value));

    const labels = {
      info_model: text(identification.description),
      info_serial_number: text(identification.serialNumber),
      info_sap_number: text(identification.sapNumber),
      info_production_date: text(identification.productionDate),
      info_initial_operation_date: text(information.initialOperationDate),
      info_firmware: text(firmware.main),
      info_soc_versions: text(information.socVersions),
      info_last_descale: asDate(descale && descale.lastDescaleAt),
      info_descale_cycles: text(descale && descale.numberOfDescaleCycles),
      // When the toilet last asked for a descaling ("time of last prompt" in
      // the bridge firmware's source); "-" when it never has.
      info_descale_requested: asDate(descale && descale.lastDescalePromptAt),
      info_last_filter_change: asDate(filter && filter.lastFilterChangeAt),
      info_filter_changes: text(filter && filter.filterChangeCount)
    };

    // Only write what changed. info_read_at would differ every time, so it is
    // excluded from the comparison and refreshed only when something real did
    // change: most routine refreshes now write no settings at all.
    const updates = {};
    for (const [key, value] of Object.entries(labels)) {
      if (typeof this.getSetting === 'function' && this.getSetting(key) === value) continue;
      updates[key] = value;
    }
    if (!Object.keys(updates).length) return;
    updates.info_read_at = this.formatLocalTime(new Date());

    await this.setSettings(updates).catch(error => {
      this.error('Could not store AquaClean device information', error.message);
    });
  }

  // The sliders are only trustworthy once they have been re-read from the
  // profile now selected. Until then they still show the previous profile's
  // values, and there is nothing on screen to say so.
  async noteProfileValuesRead(profileId, ok) {
    if (typeof this.setSettings !== 'function') return;
    const time = this.formatLocalTime(new Date(), { hour: '2-digit', minute: '2-digit' });
    const label = profileId === 0
      ? this.homey.__('state.base_settings')
      : translate(this.homey, 'state.profile_n', { n: profileId });
    await this.setSettings({
      profile_values_read: ok
        ? `${label}: ${this.homey.__('state.read')} ${time}`
        : `${label}: ${this.homey.__('state.read_failed')} ${time}, ${this.homey.__('state.do_not_trust')}`
    }).catch(error => {
      this.error('Could not store which profile the sliders show', error.message);
    });
  }

  async applyMaintenance(descale, filter) {
    const values = {
      aquaclean_days_until_descaling: descale ? descale.daysUntilNextDescale : null,
      aquaclean_days_until_filter: filter ? filter.daysUntilFilterChange : null,
      [SHOWER_LOCK_CAPABILITY]: daysUntilShowerLock(descale)
    };
    const triggerIds = {
      aquaclean_days_until_descaling: 'aquaclean_days_until_descaling_below',
      aquaclean_days_until_filter: 'aquaclean_days_until_filter_below',
      [SHOWER_LOCK_CAPABILITY]: 'aquaclean_days_until_shower_lock_below'
    };
    if (descale && !this._descaleFiguresLogged) {
      // Once per app start: what "Days until shower lock" and "Descaling
      // requested" are made from, for comparing with the Geberit Home app.
      this._descaleFiguresLogged = true;
      this.log('AquaClean descaling figures as read from the toilet', {
        daysUntilNextDescale: descale.daysUntilNextDescale,
        daysUntilShowerRestricted: descale.daysUntilShowerRestricted,
        daysUntilShowerLock: daysUntilShowerLock(descale),
        lastDescaleAt: descale.lastDescaleAt,
        lastDescalePromptAt: descale.lastDescalePromptAt,
        numberOfDescaleCycles: descale.numberOfDescaleCycles
      });
    }

    for (const [capabilityId, value] of Object.entries(values)) {
      if (!this.hasCapability(capabilityId)) continue;
      if (!Number.isFinite(value)) continue;
      const previous = this.getCapabilityValue(capabilityId);
      if (previous === value) continue;
      await this.setCapabilityValue(capabilityId, value).catch(error => {
        this.error('Could not store AquaClean maintenance value', {
          capabilityId,
          message: error.message
        });
      });

      // The card's run listener decides per flow whether the user's threshold
      // was crossed on the way DOWN: previous and current travel as state. A
      // fresh install (previous null) fires nothing: no crossing was seen.
      if (!Number.isFinite(previous) || value >= previous) continue;
      try {
        await this.homey.flow.getDeviceTriggerCard(triggerIds[capabilityId])
          .trigger(this, { days: value }, { previous, current: value });
      } catch (error) {
        this.error('AquaClean maintenance trigger failed', {
          capabilityId,
          message: error.message
        });
      }
    }
  }

  // What the repair screen shows: the current fault, read fresh where possible.
  // A failed read is reported as such rather than silently downgraded to the
  // cached value: "no error" and "could not ask" are different answers, and
  // only one of them means the toilet is fine.
  async getErrorStatus({ refresh = true } = {}) {
    let stale = false;
    if (refresh) {
      try {
        if (this._busy) await this.waitForIdle();
        await this.refreshStatus({ keepWarm: true });
      } catch (error) {
        stale = true;
        this.error('Could not refresh the AquaClean status for the repair view', error.message);
      }
    }

    const raw = this.hasCapability('aquaclean_error_code')
      ? this.getCapabilityValue('aquaclean_error_code')
      : null;
    const described = formatErrorCode(raw, this._language);

    return {
      known: described !== null,
      stale,
      code: described ? Number(raw) : null,
      hex: described ? described.hex : null,
      description: described ? described.description : null,
      updatedAt: this.hasCapability('aquaclean_last_status_update')
        ? this.getCapabilityValue('aquaclean_last_status_update')
        : null,
      // What Geberit asks for on the phone, and what tells you whether a
      // failed read was the toilet or the radio. Gathered here so the repair
      // screen never has to make a second round trip to look useful.
      signalStrength: this.hasCapability(SIGNAL_STRENGTH_CAPABILITY)
        ? this.getCapabilityValue(SIGNAL_STRENGTH_CAPABILITY)
        : null,
      model: this.getSetting('info_model') || null,
      serialNumber: this.getSetting('info_serial_number') || null,
      firmware: this.getSetting('info_firmware') || null
    };
  }

  async executeStatusRefresh() {
    this.log('Manual AquaClean status refresh requested');
    try {
      if (this._busy) await this.waitForIdle();
      await this.refreshStatus({ keepWarm: true });
    } catch (error) {
      this.error('Manual AquaClean status refresh failed', error);
      throw this.userFacingError(error);
    }
  }

  async pollStatus() {
    if (this._busy || this._deleted || this._controlRequestsWaiting > 0) return;
    const pollInterval = this.getStatusPollIntervalMilliseconds();
    if (
      Date.now() - this._lastBackgroundPollFinishedAt
      < pollInterval
    ) {
      return;
    }
    if (!this.isSessionReady() && Date.now() < this._nextReconnectAt) return;

    let ordinary = false;
    try {
      // Each of the two slower reads takes the place of one live poll, never
      // an extra connection, and only while nobody is using the toilet.
      if (this.isUsageStatisticsDue()) {
        await this.refreshUsageStatistics();
      } else {
        ordinary = true;
        const result = this.isFullStatusDue()
          ? await this.refreshStatus({ skipIfBusy: true })
          : await this.refreshLiveStatus();
        // null: skipped because something else held the connection, which says
        // nothing. Anything else: the link works, so an optional read that
        // threw before this was the toilet's doing.
        if (result !== null) await this.settleOptionalReadsThatThrew(true);
      }
    } catch (error) {
      if (!isRefreshPreemptedError(error)) {
        if (ordinary) await this.settleOptionalReadsThatThrew(false);
        await this.handleRefreshFailure('AquaClean status poll failed', error);
      }
    } finally {
      this._lastBackgroundPollFinishedAt = Date.now();
    }
  }

  getStatusPollIntervalMilliseconds() {
    const activityIsKnown = ACTIVE_STATUS_CAPABILITY_IDS.some(capabilityId =>
      Boolean(this.getCapabilityValue(capabilityId)));
    return activityIsKnown
      ? this.getPollIntervalSetting(ACTIVE_POLL_SETTING, ACTIVE_STATUS_POLL_INTERVAL_MS)
      : this.getPollIntervalSetting(IDLE_POLL_SETTING, IDLE_STATUS_POLL_INTERVAL_MS);
  }

  getPollIntervalSetting(settingId, fallbackMs) {
    const seconds = Number(this.getSetting(settingId));
    if (!Number.isFinite(seconds) || seconds <= 0) return fallbackMs;
    const milliseconds = seconds * 1000;
    if (milliseconds < POLL_SCHEDULER_INTERVAL_MS) return POLL_SCHEDULER_INTERVAL_MS;
    return Math.min(milliseconds, POLL_INTERVAL_MAX_MS);
  }

  async refreshStatus({ keepWarm = false, skipIfBusy = false } = {}) {
    return this.runProtocolOperation({
      parameterIds: SYSTEM_PARAMETER_IDS,
      stateScope: 'full',
      keepWarm,
      skipIfBusy
    });
  }

  // Someone seated or a shower running: the moments the live poll runs every
  // 2.5 seconds and nothing else should be asked.
  isToiletInUse() {
    return ACTIVE_STATUS_CAPABILITY_IDS.some(capabilityId =>
      Boolean(this.getCapabilityValue(capabilityId)));
  }

  // See FULL_STATUS_INTERVAL_MS. While a descaling run is under way every idle
  // poll is a full one, so the minutes left actually count down on the page.
  // "Under way" is every state but idle, "unknown" included: the firmware of the
  // bridge device type reads five steps for the Mera family (idle, descaling 2,
  // waiting for user 1, descaling 1, waiting for user 2) where this app names
  // four values, so a fifth value would show as "unknown" in the middle of a
  // run, which is exactly when the countdown is wanted (docs/PROTOCOL.md).
  isFullStatusDue() {
    if (this.isToiletInUse()) return false;
    const descaling = this.getCapabilityValue('aquaclean_descaling_state');
    if (descaling && descaling !== 'idle') return true;
    return Date.now() - this._lastFullStatusAt >= FULL_STATUS_INTERVAL_MS;
  }

  isUsageStatisticsDue() {
    if (this.isToiletInUse()) return false;
    if (!this.isOptionalReadEnabled('statistics')) return false;
    const now = Date.now();
    if (now - this._lastStatisticsAttemptAt < STATISTICS_RETRY_INTERVAL_MS) return false;
    return this._statisticsDue || now - this._lastStatisticsReadAt >= STATISTICS_INTERVAL_MS;
  }

  // Five single-frame requests and the usual live status, in one connection
  // that is not held open afterwards.
  async refreshUsageStatistics({ keepWarm = false } = {}) {
    this._lastStatisticsAttemptAt = Date.now();
    const result = await this.runProtocolOperation({
      keepWarm,
      taskLabel: 'read usage statistics',
      task: async protocol => {
        try {
          return await this.readUsageStatistics(protocol);
        } catch (error) {
          // Not a refusal, so it is thrown on and the poll fails as a
          // connection failure, as before. The next ordinary poll says whether
          // it was the request (see markOptionalReadThrew): a toilet that
          // drops the link on 0x49 is then left alone after three attempts,
          // not asked every five minutes for ever.
          if (!isRefreshPreemptedError(error)) this.markOptionalReadThrew('statistics', error);
          throw error;
        }
      }
    });
    if (!result) return null;

    // Answered, yes or no: whatever was thrown on an earlier attempt is moot.
    this.clearOptionalReadThrew('statistics');
    this._statisticsDue = false;
    this._lastStatisticsReadAt = Date.now();
    await this.noteOptionalRead('statistics', result.ok, result.error);
    if (!result.ok) return null;

    // The raw answers once per app start (and always with frame logging on):
    // this is what to compare against the toilet when checking the counters.
    if (!this._statisticsLogged || this.getSetting(DEBUG_FRAME_LOGGING_SETTING)) {
      this._statisticsLogged = true;
      this.log('AquaClean usage counters read from the toilet', {
        counters: result.counters,
        raw: result.raw
      });
    }
    const added = await this.applyUsageStatistics(result.counters);
    await this.applyLifetimeUsage(result.counters);
    return { counters: result.counters, added };
  }

  // All five or nothing: a counter the toilet refuses ends the read, both so
  // that a late answer cannot be taken for the next counter's (the answer does
  // not say which counter it is for) and so that nothing is topped up from
  // half a picture.
  async readUsageStatistics(protocol) {
    const counters = {};
    const raw = {};
    for (const [capabilityId, index] of Object.entries(USAGE_STATISTIC_COUNTERS)) {
      const read = await tryOptionalRead(protocol, async () => {
        const answer = await protocol.getStatisticCounter(
          index,
          { timeoutMs: OPTIONAL_READ_TIMEOUT_MS },
        );
        if (answer.value > STATISTICS_MAX_COUNTER) {
          throw unexpectedAnswer(
            `AquaClean statistics counter ${index} read ${answer.value} (${answer.hex}).`,
          );
        }
        return answer;
      });
      if (!read.ok) return { ok: false, error: read.error };
      counters[capabilityId] = read.value.value;
      raw[index] = read.value.hex;
    }
    return { ok: true, counters, raw };
  }

  // Works out what the toilet counted beyond the edges seen here since the
  // previous reading, and adds it when the top-up is switched on (it is not:
  // see STATISTICS_TOP_UP_ENABLED; then it is only logged). The new reading
  // becomes the baseline either way. The first reading is only a baseline.
  // Returns what was added.
  async applyUsageStatistics(counters, readAt = Date.now()) {
    if (typeof this.setStoreValue !== 'function') return {};
    // readUsageState() rolls the day over in the object it returns. If this
    // were the first thing to touch the counters after midnight, storing that
    // object would hide the rollover from the code that zeroes the today
    // tiles, so the rollover is done properly first.
    await this.refreshTodayCounters();
    const state = this.readUsageState();
    const previous = state.toilet;
    const next = { counters: {}, seen: {}, carry: {}, readAt };
    const elapsedDays = previous && previous.readAt
      ? Math.max(0, (readAt - previous.readAt) / DAY_MS)
      : 0;
    const maxTopUp = Math.ceil((elapsedDays + 1) * STATISTICS_MAX_TOP_UP_PER_DAY);
    const topUp = this.isStatisticsTopUpEnabled();
    const added = {};
    const wouldAdd = {};

    for (const [capabilityId, value] of Object.entries(counters)) {
      if (!USAGE_COUNTERS[capabilityId] || !Number.isFinite(value)) continue;
      next.counters[capabilityId] = value;
      const before = previous ? previous.counters[capabilityId] : undefined;
      if (!Number.isFinite(before)) continue;

      const delta = value - before;
      if (delta < 0) {
        // A replaced main board, or not a counter after all. Start over.
        this.log('An AquaClean usage counter went backwards; using it as a new baseline', {
          capabilityId, before, value
        });
        continue;
      }
      const seen = previous.seen[capabilityId] || 0;
      const carry = previous.carry[capabilityId] || 0;
      const missed = delta - seen - carry;
      if (missed > maxTopUp) {
        this.log('An AquaClean usage counter jumped implausibly; not counted', {
          capabilityId, before, value, seen, maxTopUp
        });
        continue;
      }
      if (missed > 0 && !topUp) {
        wouldAdd[capabilityId] = missed;
      } else if (missed > 0) {
        state.total[capabilityId] = (state.total[capabilityId] || 0) + missed;
        state.today[capabilityId] = (state.today[capabilityId] || 0) + missed;
        added[capabilityId] = missed;
      } else if (missed < 0) {
        next.carry[capabilityId] = Math.min(STATISTICS_MAX_CARRY, -missed);
      }
    }

    state.toilet = next;
    await this.setStoreValue(USAGE_STORE_KEY, state);
    for (const capabilityId of Object.keys(added)) {
      const caps = USAGE_COUNTERS[capabilityId];
      await this.setCounterCapability(caps.total, state.total[capabilityId]);
      await this.setCounterCapability(caps.today, state.today[capabilityId]);
    }
    if (Object.keys(added).length) {
      this.log('AquaClean uses the polling missed, added from the toilet counters', added);
    }
    if (Object.keys(wouldAdd).length) {
      // What to compare with real use before the top-up is switched on.
      this.log('AquaClean toilet counters moved further than the polling counted; would add, but the top-up is switched off', wouldAdd);
    }
    return added;
  }

  // See STATISTICS_TOP_UP_ENABLED. A method so the path that is switched off
  // stays under test.
  isStatisticsTopUpEnabled() {
    return STATISTICS_TOP_UP_ENABLED;
  }

  // The toilet's own lifetime figures, shown as they are under Device
  // information. The tiles on the device page keep counting from the day the
  // device was added to Homey, which is what their Insights history shows.
  async applyLifetimeUsage(counters) {
    if (typeof this.setSettings !== 'function') return;
    const text = translate(this.homey, 'state.lifetime_usage', {
      visits: counters.aquaclean_user_sitting,
      anal: counters.aquaclean_anal_shower_running,
      lady: counters.aquaclean_lady_shower_running,
      dryer: counters.aquaclean_dryer_running,
      odour: counters.aquaclean_odour_extraction_running
    });
    if (typeof this.getSetting === 'function' && this.getSetting('info_usage_counters') === text) {
      return;
    }
    await this.setSettings({ info_usage_counters: text }).catch(error => {
      this.error('Could not store the AquaClean lifetime counters', error.message);
    });
  }

  async refreshLiveStatus() {
    return this.runProtocolOperation({
      parameterIds: [0, 1, 2, 3],
      stateScope: 'live',
      skipIfBusy: true
    });
  }

  // task lets a caller run arbitrary protocol work inside the same session
  // machinery the commands and status reads already use: retries, keep-warm
  // and cleanup all behave identically. Used for settings and maintenance.
  async runProtocolOperation({
    command = null,
    task = null,
    taskLabel = 'settings',
    parameterIds = SYSTEM_PARAMETER_IDS,
    stateScope = 'full',
    // Anything you triggered yourself holds the session open afterwards.
    // Background polls ride along on a warm session but never extend it, so
    // the toilet is released once you stop touching it.
    keepWarm = Boolean(command || task),
    skipIfBusy = false
  } = {}) {
    if (this._deleted) {
      throw localized(new Error(this.homey.__('error.deleted')));
    }

    if (this._busy) {
      if (command && this._activeOperation === 'refresh') {
        this._refreshPreemptRequested = true;
        const disconnectPromise = this.preemptActiveRefresh(command);
        await this.waitForIdle();
        await disconnectPromise;
        this._refreshPreemptRequested = false;
        return this.runProtocolOperation({ command });
      }

      if (command && this._activeOperation === 'control') {
        // Most of these commands toggle, so pressing the same button again is
        // a deliberate second flip: turning odour extraction off and then on
        // is exactly that. Only a repeat arriving within a few hundred
        // milliseconds is treated as one press counted twice.
        const isImmediateRepeat = command.code === this._activeCommandCode
          && Date.now() - this._activeCommandStartedAt < DUPLICATE_COMMAND_WINDOW_MS;

        if (isImmediateRepeat) {
          this.log('Ignoring an immediate repeat of the same AquaClean command', {
            command: command.label
          });
          return null;
        }

        this.log('AquaClean control queued behind another in-flight command', {
          command: command.label
        });
        await this.waitForIdle();
        return this.runProtocolOperation({ command });
      }

      // A button pressed while a slider write or the maintenance read is in
      // flight used to fall straight through to the error below. Settings work
      // is short now that the handshake is gone, so the command waits it out
      // rather than failing in the user's face.
      if (command && this._activeOperation === 'settings') {
        this.log('AquaClean control queued behind settings work', { command: command.label });
        await this.waitForIdle();
        return this.runProtocolOperation({ command });
      }

      if (task) {
        this.log('AquaClean settings work queued behind another request', { taskLabel });
        await this.waitForIdle();
        return this.runProtocolOperation({ task, taskLabel });
      }

      // A background poll that arrives mid-operation has nothing to add: the
      // operation under way reads the state anyway. Reporting it as a Bluetooth
      // failure would put a bogus error on the device page.
      if (skipIfBusy) return null;

      const error = new Error('The AquaClean is already handling another Bluetooth request.');
      error.code = 'AQUACLEAN_BUSY';
      throw error;
    }

    this._busy = true;
    this._activeOperation = command ? 'control' : task ? 'settings' : 'refresh';
    this._activeCommandCode = command ? command.code : null;
    this._activeCommandStartedAt = Date.now();
    const startedAt = Date.now();
    let lastError;
    let commandAttempted = false;
    let operationSucceeded = false;
    // The toilet answered the task with a final no: the link did its work.
    let answeredNo = false;
    let taskResult;

    try {
      for (
        let sessionAttempt = 1;
        sessionAttempt <= PROTOCOL_SESSION_ATTEMPTS;
        sessionAttempt += 1
      ) {
        let session = null;
        try {
          session = await this.ensureProtocolSession();
          let commandResponse = null;
          let state = null;

          if (command) {
            commandAttempted = true;
            commandResponse = await session.protocol.executeCommand(command.code);
            try {
              await wait(this.homey, COMMAND_STATE_SETTLE_MS);
              ({ state } = await session.protocol.getSystemState([0, 1, 2, 3]));
              state = this.mapConfiguredShowerState(state);
              stateScope = 'live';
            } catch (statusError) {
              // The command was already acknowledged. Do not report it as
              // failed if Mera resets BLE before the follow-up state read.
              this.error('Post-command AquaClean live-status read failed', statusError);
              state = null;
            }
          } else if (task) {
            taskResult = await task(session.protocol);
            // A settings write only lands in the device's stored profile, so
            // the live state is read afterwards to keep the page consistent.
            try {
              ({ state } = await session.protocol.getSystemState([0, 1, 2, 3]));
              state = this.mapConfiguredShowerState(state);
              stateScope = 'live';
            } catch (statusError) {
              this.error('Post-settings AquaClean live-status read failed', statusError);
              state = null;
            }
          } else {
            ({ state } = await session.protocol.getSystemState(parameterIds));
            state = this.mapConfiguredShowerState(state);
          }

          await this.storeOperationResult({
            session,
            command,
            commandResponse,
            state,
            stateScope,
            startedAt
          });
          if (
            command
            && (
              !state
              || command.code === AQUACLEAN_COMMANDS.TOGGLE_ODOUR_EXTRACTION
              || command.code === AQUACLEAN_COMMANDS.ODOUR_EXTRACTION_RUN_ON
            )
          ) {
            await this.applyOptimisticCommandState(command);
          }
          this._reconnectFailures = 0;
          this._nextReconnectAt = 0;
          this._breakerStage = 0;
          await this.setConnectionState('connected');
          await this.setConnectionError(null);
          await this.setAvailable();
          operationSucceeded = true;
          return taskResult;
        } catch (error) {
          lastError = error;
          if (isRefreshPreemptedError(error)) {
            this.log('AquaClean status refresh stopped for a waiting control');
            break;
          }
          if (commandAttempted) {
            error.aquacleanCommandAttempted = true;
          }
          if (task && isDefinitiveAnswer(error)) {
            // A refusal, or a read-back that disagreed. The same request over a
            // new connection gets the same answer, and costs seconds in which
            // the toilet's own remote is locked out. The connection is not at
            // fault either, so it is marked the way a success marks it:
            // ensureProtocolSession set "reconnecting" when it had to open the
            // session, and with the session kept warm nothing else would take
            // that back until the next poll (the tile read "Reconnecting", "is
            // reachable" answered no, and an old error text stayed).
            answeredNo = true;
            this.log('The AquaClean answered and did not accept the request; not sent again', {
              taskLabel,
              message: error.message
            });
            this._reconnectFailures = 0;
            this._nextReconnectAt = 0;
            this._breakerStage = 0;
            for (const [what, mark] of [
              ['connection state', () => this.setConnectionState('connected')],
              ['connection error', () => this.setConnectionError(null)],
              ['availability', () => this.setAvailable()]
            ]) {
              await Promise.resolve().then(mark).catch(markError => {
                this.error(`Could not update the ${what} after a refused request`, markError);
              });
            }
            break;
          }
          this.error(
            `AquaClean operation attempt ${sessionAttempt}/${PROTOCOL_SESSION_ATTEMPTS} failed`,
            error,
          );

          if (commandAttempted || sessionAttempt === PROTOCOL_SESSION_ATTEMPTS) {
            break;
          }
          await wait(this.homey, sessionAttempt * 1000);
        } finally {
          if (
            session
            && (this._session === session || session.ready)
          ) {
            const sessionIsKeptWarm = session.ready
              && typeof session.keepWarmUntil === 'number'
              && Date.now() < session.keepWarmUntil;
            const keepWarmMs = this.getKeepWarmMilliseconds();
            const linkWorked = operationSucceeded || answeredNo;
            if (
              keepWarm
              && keepWarmMs > 0
              && linkWorked
              && session.ready
              && !this._deleted
            ) {
              session.keepWarmUntil = Date.now() + keepWarmMs;
            } else if (!(linkWorked && sessionIsKeptWarm)) {
              await this.closeProtocolSession(session).catch(error => {
                this.error('On-demand AquaClean BLE cleanup failed', error);
              });
              if (linkWorked && !this._deleted) {
                await this.setConnectionState('ready').catch(error => {
                  this.error('Could not mark on-demand Bluetooth as ready', error);
                });
              }
            }
          }
        }
      }

      throw lastError;
    } finally {
      this._busy = false;
      this._activeOperation = null;
      for (const waiter of this._idleWaiters.splice(0)) {
        this.homey.clearTimeout(waiter.timer);
        waiter.resolve();
      }
    }
  }

  async ensureProtocolSession() {
    if (this.isSessionReady()) return this._session;
    if (this._session) await this.closeProtocolSession();
    if (this.getCapabilityValue('aquaclean_connection_state') !== 'connected') {
      await this.setConnectionState('reconnecting');
    }

    let peripheralUuid = this.getStoreValue('peripheralUuid') || this.getData().id;
    const advertisement = await this.findFreshAdvertisement(
      peripheralUuid,
      { forceScan: this._forceFreshScan },
    );
    this._forceFreshScan = false;
    peripheralUuid = advertisement.uuid;

    // Our own capability rather than Homey's measure_signal_strength: a system
    // capability keeps its own definition, so the icon stays a WiFi symbol and
    // the unit stays "dB" no matter what capabilitiesOptions say.
    if (typeof advertisement.rssi === 'number'
      && this.hasCapability(SIGNAL_STRENGTH_CAPABILITY)) {
      await this.setCapabilityValue(SIGNAL_STRENGTH_CAPABILITY, advertisement.rssi);
    }

    const peripheral = await this.connectWithRetry(advertisement, peripheralUuid);
    await this.setStoreValue('peripheralUuid', peripheralUuid);

    try {
      const services = await this.discoverProtocolGatt(peripheral);
      return await this.openProtocolSession(peripheral, services);
    } catch (error) {
      if (isStaleBleObjectError(error)) {
        this._forceFreshScan = true;
      }
      await withTimeout(
        this.homey,
        () => peripheral.disconnect(),
        BLE_CLEANUP_TIMEOUT_MS,
        'BLE disconnect after setup failure',
      ).catch(disconnectError => {
        this.error('BLE disconnect after setup failure failed', disconnectError);
      });
      throw error;
    }
  }

  async discoverProtocolGatt(peripheral) {
    const startedAt = Date.now();
    const discoveredServices = await withTimeout(
      this.homey,
      () => peripheral.discoverServices([GEBERIT_GATT_SERVICE_UUID]),
      BLE_DISCOVERY_TIMEOUT_MS,
      'AquaClean GATT service discovery',
    );
    const service = discoveredServices.find(candidate =>
      normalizeUuid(candidate.uuid) === GEBERIT_GATT_SERVICE_UUID);
    if (!service) {
      throw new Error(this.homey.__('error.service_missing'));
    }

    this.log('AquaClean GATT service discovered', {
      milliseconds: Date.now() - startedAt
    });

    const requiredCharacteristicUuids = [
      ...WRITE_CHARACTERISTIC_UUIDS,
      ...READ_CHARACTERISTIC_UUIDS
    ];
    const characteristics = await withTimeout(
      this.homey,
      () => service.discoverCharacteristics(requiredCharacteristicUuids),
      BLE_DISCOVERY_TIMEOUT_MS,
      'AquaClean GATT characteristic discovery',
    );

    this.log('AquaClean GATT characteristics discovered', {
      milliseconds: Date.now() - startedAt,
      count: characteristics.length
    });

    return [{
      uuid: service.uuid,
      characteristics
    }];
  }

  async openProtocolSession(peripheral, services) {
    const service = services.find(candidate =>
      normalizeUuid(candidate.uuid) === GEBERIT_GATT_SERVICE_UUID);
    if (!service) {
      throw new Error(this.homey.__('error.service_missing'));
    }

    const characteristics = new Map(
      (service.characteristics || []).map(characteristic => [
        normalizeUuid(characteristic.uuid),
        characteristic
      ]),
    );
    const missing = [...WRITE_CHARACTERISTIC_UUIDS, ...READ_CHARACTERISTIC_UUIDS]
      .filter(uuid => !characteristics.has(uuid));
    if (missing.length > 0) {
      throw new Error(translate(this.homey, 'error.gatt_incomplete', { missing: missing.join(', ') }));
    }

    const writeCharacteristics = WRITE_CHARACTERISTIC_UUIDS
      .map(uuid => characteristics.get(uuid));
    const readCharacteristics = READ_CHARACTERISTIC_UUIDS
      .map(uuid => characteristics.get(uuid));
    const protocol = new AquaCleanProtocol({
      writePrimary: data => writeCharacteristics[0].write(data),
      writeContinuation: (data, index) => writeCharacteristics[index].write(data),
      // Every BLE frame in both directions used to be logged unconditionally:
      // 6-10 lines per poll, forever. Frame-level logging is now opt-in.
      log: (direction, value) => {
        if (this.getSetting(DEBUG_FRAME_LOGGING_SETTING)) {
          this.log(`AquaClean ${direction}`, value);
        }
      }
    });
    const session = {
      peripheral,
      protocol,
      readCharacteristics,
      ready: false,
      openedAt: new Date().toISOString()
    };
    this._session = session;

    peripheral.once('disconnect', () => {
      this.handlePeripheralDisconnect(session);
    });

    try {
      if (this._refreshPreemptRequested && this._activeOperation === 'refresh') {
        throw makeRefreshPreemptedError();
      }

      for (const characteristic of readCharacteristics) {
        const uuid = normalizeUuid(characteristic.uuid);
        await withTimeout(
          this.homey,
          () => characteristic.subscribeToNotifications(data => {
            protocol.queueNotification(uuid, data).catch(error => {
              this.error('AquaClean notification processing failed', error);
            });
          }),
          BLE_SUBSCRIBE_TIMEOUT_MS,
          `AquaClean notification subscribe (${uuid})`,
        );
      }

      // initializeSession() subscribes to parameter changes with 0x11/0x13 and
      // costs about 4.3 seconds. Those subscriptions only pay off on a session
      // that stays open to receive pushes; this one is torn down again, and
      // the app polls regardless. Measured against the toilet: status reads,
      // profile and common settings, statistics, filter status and commands
      // all work without it. Dropping it took a request from 6.3 s to 1.9 s,
      // which is what frees the physical remote between polls.
      await wait(this.homey, INFO_FRAME_SETTLE_MS);
      session.ready = true;
      this.log('On-demand AquaClean protocol session ready');
      return session;
    } catch (error) {
      await this.closeProtocolSession(session);
      throw error;
    }
  }

  isSessionReady() {
    const session = this._session;
    if (!session || !session.ready || !session.peripheral) return false;

    try {
      return Boolean(session.peripheral.isConnected);
    } catch (error) {
      session.ready = false;
      session.protocol.close(error);
      this._session = null;
      this._forceFreshScan = true;
      this.error('AquaClean BLE object became stale; forcing rediscovery', error);
      return false;
    }
  }

  handlePeripheralDisconnect(session) {
    if (this._session !== session) return;

    session.ready = false;
    session.protocol.close(new Error('The AquaClean BLE connection was lost.'));
    this._session = null;
    this._forceFreshScan = true;
    this._nextReconnectAt = Date.now() + DISCONNECT_RECONNECT_DELAY_MS;
    this.setConnectionState('reconnecting').catch(error => this.error(error));
    this.log('AquaClean disconnected; reconnect will be attempted automatically');
  }

  preemptActiveRefresh(command) {
    this.log(`Giving BLE priority to ${command.label}`);
    const session = this._session;
    if (!session || this._activeOperation !== 'refresh') {
      return Promise.resolve();
    }

    if (this._session === session) this._session = null;
    session.ready = false;
    // close() only rejects a request that is waiting for its answer. Whatever
    // the refresh still means to ask on this session finds it marked instead
    // (see readSessionOdourExtraction).
    session.preempted = true;
    session.protocol.close(makeRefreshPreemptedError());
    this._forceFreshScan = true;
    this._nextReconnectAt = 0;

    try {
      return withTimeout(
        this.homey,
        () => session.peripheral.disconnect(),
        BLE_CLEANUP_TIMEOUT_MS,
        'BLE disconnect while prioritizing control',
      ).catch(error => {
        this.error('BLE disconnect while prioritizing control failed', error);
      });
    } catch (error) {
      this.error('BLE disconnect while prioritizing control failed', error);
      return Promise.resolve();
    }
  }

  async closeExpiredKeepWarmSession() {
    const session = this._session;
    if (
      !session
      || this._busy
      || typeof session.keepWarmUntil !== 'number'
      || Date.now() < session.keepWarmUntil
    ) {
      return;
    }
    await this.closeProtocolSession(session).catch(error => {
      this.error('Keep-warm AquaClean BLE cleanup failed', error);
    });
    if (!this._deleted) {
      await this.setConnectionState('ready').catch(error => {
        this.error('Could not mark on-demand Bluetooth as ready', error);
      });
    }
  }

  async closeProtocolSession(targetSession = this._session) {
    if (!targetSession) return;
    if (this._session === targetSession) this._session = null;

    targetSession.ready = false;
    targetSession.protocol.close();

    if (targetSession.peripheral) {
      for (const characteristic of targetSession.readCharacteristics || []) {
        await withTimeout(
          this.homey,
          () => characteristic.unsubscribeFromNotifications(),
          BLE_CLEANUP_TIMEOUT_MS,
          `BLE notification unsubscribe ${normalizeUuid(characteristic.uuid)}`,
        ).catch(error => {
          this.error('BLE notification unsubscribe failed', {
            characteristicUuid: normalizeUuid(characteristic.uuid),
            message: error.message
          });
        });
      }
      await withTimeout(
        this.homey,
        () => targetSession.peripheral.disconnect(),
        BLE_CLEANUP_TIMEOUT_MS,
        'BLE disconnect',
      ).catch(error => {
        this.error('BLE disconnect failed', error);
      });
    }
  }

  async storeOperationResult({
    session,
    command,
    commandResponse,
    state,
    stateScope,
    startedAt
  }) {
    // A 20-25 KB `lastProtocolCapture` snapshot used to be persisted here on
    // every operation (every 2.5 s during activity) and was never read back.
    // On a Homey already under memory pressure that was the app's single
    // largest recurring cost. Only the two state snapshots that are actually
    // consumed elsewhere survive.
    const capturedAt = new Date().toISOString();
    // The first status that shows someone seated. The state is applied first,
    // so the tile and "User sat down" never wait; the toilet is asked about the
    // odour extraction of this visit afterwards (followSessionOdourExtraction).
    const satDown = Boolean(state)
      && state.userIsSitting === true
      && this.getCapabilityValue('aquaclean_user_sitting') !== true;
    // Only when that answer is acted on does the odour status wait for it. The
    // mark travels with the state for this one application: it is not part of
    // the snapshot that is stored and re-applied later.
    let applied = state;
    if (satDown && this.isSessionOdourActedOn() && this.canAskSessionOdour(session)) {
      applied = { ...state, sessionOdourDeferred: true };
    }
    if (state && stateScope === 'full') {
      this._lastFullStatusAt = Date.now();
      await this.setStoreValue('lastSystemState', state);
      await this.applySystemState(applied);
    } else if (state && stateScope === 'live') {
      await this.setStoreValue('lastLiveState', state);
      await this.applyLiveState(applied);
    }
    if (state) await this.updateLastStatusHeartbeat(capturedAt);
    if (state) await this.followSessionOdourExtraction(session, state, satDown);

    // Routine polls that saw nothing new stay quiet: at 30 s cadence the old
    // unconditional line was ~3 000 identical log entries a day. Commands and
    // changed state always log; the debug switch restores the full stream.
    // Compared per set of parameters: the full and the live read alternate
    // while idle, and one must not look like a change of the other.
    const stateFingerprint = state ? JSON.stringify(state.parameters) : null;
    const fingerprintKey = state ? Object.keys(state.parameters || {}).join(',') : 'none';
    if (!this._lastLoggedStateFingerprints) this._lastLoggedStateFingerprints = {};
    const stateChanged = stateFingerprint !== this._lastLoggedStateFingerprints[fingerprintKey];
    if (command || stateChanged || this.getSetting(DEBUG_FRAME_LOGGING_SETTING)) {
      this._lastLoggedStateFingerprints[fingerprintKey] = stateFingerprint;
      this.log('AquaClean operation complete', {
        command: command ? command.label : null,
        commandStatus: commandResponse ? commandResponse.status : undefined,
        durationMilliseconds: Date.now() - startedAt,
        stateScope,
        systemState: state
      });
    }
  }

  // See SESSION_ODOUR_SWITCH_ENABLED. A method so the path that is switched
  // off stays under test.
  isSessionOdourActedOn() {
    return SESSION_ODOUR_SWITCH_ENABLED;
  }

  canAskSessionOdour(session) {
    return Boolean(session && session.protocol)
      && this.hasCapability('aquaclean_odour_extraction_running')
      && this.isAutomaticOdourTrackingEnabled()
      && this.isOptionalReadEnabled('session_odour');
  }

  // Asks the toilet whether odour extraction is switched on for the visit in
  // progress, after the status that showed the visit has been applied: once
  // when someone is first seen seated, and once more on the first status read
  // at least SESSION_ODOUR_RECHECK_MS into the visit. At most two extra
  // requests per visit. Never throws.
  //
  // What is done with the answer depends on SESSION_ODOUR_SWITCH_ENABLED:
  //   off  nothing. It is logged, for comparing with the toilet.
  //   on   at sit-down the odour status waited for this (sessionOdourDeferred):
  //        a 1, or no answer, switches it on as the app always assumed; a 0
  //        leaves it as it is. A status that is on already (a manual toggle,
  //        the run-on of the previous visit) is therefore never switched off
  //        here. The later reading can only switch it on, and only when the
  //        first one said 0 (the profile was chosen after sitting down).
  async followSessionOdourExtraction(session, state, satDown) {
    try {
      if (!state || state.userIsSitting !== true) {
        if (state && state.userIsSitting === false) this._sessionOdourVisit = null;
        return;
      }
      let visit = this._sessionOdourVisit;
      if (satDown) {
        visit = { satAt: Date.now(), first: undefined, rechecked: false };
        this._sessionOdourVisit = visit;
      } else if (!visit || visit.rechecked || Date.now() - visit.satAt < SESSION_ODOUR_RECHECK_MS) {
        return;
      }
      const acts = this.isSessionOdourActedOn();
      const deferred = satDown && acts && this.canAskSessionOdour(session);
      if (!satDown) visit.rechecked = true;
      const enabled = this.canAskSessionOdour(session)
        ? await this.readSessionOdourExtraction(session, satDown ? 'at sit-down' : 'later in the visit')
        : undefined;
      // null: the toilet was not asked, or a control command took the connection
      // before it could answer. The later reading of this visit is then still to
      // be taken.
      if (enabled === null && !satDown) visit.rechecked = false;
      if (satDown) visit.first = enabled;
      if (!acts) return;

      // At sit-down the status was held back for this answer, and only then.
      const switchOn = satDown
        ? deferred && enabled !== false
        : enabled === true && visit.first === false;
      const current = this.getCapabilityValue('aquaclean_odour_extraction_running');
      if (!switchOn) {
        // Off for this visit. A status that has no value yet gets one; one that is
        // on is left alone.
        if (deferred && (current === null || current === undefined)) {
          await this.setStatusCapabilityValue('aquaclean_odour_extraction_running', false);
        }
        return;
      }
      if (current === true) return;
      await this.setStatusCapabilityValue('aquaclean_odour_extraction_running', true);
    } catch (error) {
      this.error('Could not follow the AquaClean odour extraction of this visit', error);
    }
  }

  // One reading of session setting 0: true, false, or undefined when the
  // toilet refused, stayed silent, answered something else, or the read failed.
  // Keeps score against the request (three in a row pause it for a week).
  // null when the read gave way to a control command: the read runs inside a
  // status refresh, which any command pre-empts, and a Flow of the most obvious
  // kind ("when a user is detected, then <a command>") fires exactly while this
  // is on the air. That is no word from the toilet and counts against nothing.
  // The same Flow can be quicker than that: the status is applied before the
  // question goes out (the store, the tiles, "User sat down"), and a command
  // that arrives meanwhile has closed the session with no request waiting. The
  // question is then not put at all: on the disconnected link it would fail as
  // "not connected", which is neither a refusal nor the pre-emption, and with
  // the next poll working it would count against the request at every visit.
  // The same goes for a session whose connection dropped in that moment.
  // Never throws.
  async readSessionOdourExtraction(session, reading = 'at sit-down') {
    const preempted = () => Boolean(session && session.preempted);
    const gaveWay = () => {
      this.log('The read of the AquaClean odour extraction switch of this visit gave way to a waiting control', { reading });
      return null;
    };
    try {
      if (preempted()) return gaveWay();
      if (session.ready === false) {
        this.log('The AquaClean odour extraction switch of this visit was not asked for: the connection was gone', { reading });
        return null;
      }
      const { protocol } = session;
      const read = await tryOptionalRead(protocol, async () => {
        const value = await protocol.getSessionSetting(
          SESSION_SETTINGS.ODOUR_EXTRACTION.id,
          { timeoutMs: OPTIONAL_READ_TIMEOUT_MS },
        );
        if (value !== 0 && value !== 1) {
          throw unexpectedAnswer(`AquaClean session odour extraction read ${value}.`);
        }
        return value;
      });
      await this.noteOptionalRead('session_odour', read.ok, read.error);
      if (!read.ok) return undefined;
      this.log('AquaClean odour extraction for this visit', {
        enabled: read.value === 1,
        reading,
        actedOn: this.isSessionOdourActedOn()
      });
      return read.value === 1;
    } catch (error) {
      // Whatever a request fails with on a session a command has taken is the
      // command's doing. A connection that was lost for another reason is not
      // waved through here: a toilet that drops the link on this request is
      // exactly what the count is for.
      if (isRefreshPreemptedError(error) || preempted()) return gaveWay();
      this.error('Could not read the AquaClean odour extraction switch of this visit', error);
      // Neither a refusal nor an answer. The next status poll says whether the
      // link is still there, and so whether this counts against the request.
      this.markOptionalReadThrew('session_odour', error);
      return undefined;
    }
  }

  getAnalStatusParameterId() {
    const configuredValue = typeof this.getSetting === 'function'
      ? String(this.getSetting('anal_status_parameter') || '1')
      : '1';
    return configuredValue === '3' ? 3 : 1;
  }

  mapConfiguredShowerState(state) {
    if (!state || !state.parameters) return state;

    const analStatusParameterId = this.getAnalStatusParameterId();
    const analStatusValue = state.parameters[analStatusParameterId];
    const ladyStatusValue = state.parameters[2];

    return {
      ...state,
      analShowerIsRunning: analStatusValue === undefined
        ? state.analShowerIsRunning
        : analStatusValue !== 0,
      ladyShowerIsRunning: ladyStatusValue === undefined
        ? state.ladyShowerIsRunning
        : ladyStatusValue !== 0
    };
  }

  formatRawLiveStatus(state) {
    const parameters = state && state.parameters ? state.parameters : {};
    const storedState = typeof this.getStoreValue === 'function'
      ? this.getStoreValue('lastSystemState')
      : null;
    const storedParameters = storedState && storedState.parameters
      ? storedState.parameters
      : {};
    return [0, 1, 2, 3, 4, 5, 6, 7]
      .map(parameterId => {
        const value = parameters[parameterId] === undefined
          ? storedParameters[parameterId]
          : parameters[parameterId];
        return `P${parameterId}=${value === undefined ? '?' : value}`;
      })
      .join(' ');
  }

  async applyRawLiveStatus(state) {
    const capabilityId = 'aquaclean_raw_status';
    if (!this.hasCapability(capabilityId)) return;
    await this.setStatusCapabilityValue(
      capabilityId,
      this.formatRawLiveStatus(state),
    );
  }

  async applyLiveState(state) {
    await this.applyRawLiveStatus(state);
    const previousUserSitting = this.getCapabilityValue('aquaclean_user_sitting');
    const values = {
      aquaclean_user_sitting: state.userIsSitting,
      aquaclean_anal_shower_running: state.analShowerIsRunning,
      aquaclean_lady_shower_running: state.ladyShowerIsRunning,
      aquaclean_dryer_running: state.dryerIsRunning
    };

    for (const [capabilityId, value] of Object.entries(values)) {
      if (
        value !== null
        && value !== undefined
        && this.hasCapability(capabilityId)
      ) {
        const normalizedValue = Boolean(value);
        const optimisticUntil = this._optimisticStateUntil.get(capabilityId) || 0;
        const currentValue = Boolean(this.getCapabilityValue(capabilityId));

        if (optimisticUntil > Date.now() && normalizedValue !== currentValue) {
          this.log('Ignoring stale function state during command transition', {
            capabilityId,
            normalizedValue,
            optimisticUntil
          });
          continue;
        }

        if (normalizedValue === currentValue) {
          this._optimisticStateUntil.delete(capabilityId);
        }
        await this.setStatusCapabilityValue(capabilityId, normalizedValue);
      }
    }
    await this.applyAutomaticOdourState(
      state.userIsSitting,
      previousUserSitting,
      state.sessionOdourDeferred === true,
    );
  }

  isAutomaticOdourTrackingEnabled() {
    if (typeof this.getSetting !== 'function') return true;
    return this.getSetting('odour_auto_tracking') !== false;
  }

  getOdourRunOnMilliseconds() {
    if (typeof this.getSetting !== 'function') {
      return DEFAULT_ODOUR_RUN_ON_SECONDS * 1000;
    }
    const configuredValue = this.getSetting('odour_run_on_seconds');
    if (configuredValue === null || configuredValue === undefined) {
      return DEFAULT_ODOUR_RUN_ON_SECONDS * 1000;
    }
    const seconds = Number(configuredValue);
    return Number.isFinite(seconds)
      ? Math.max(0, seconds) * 1000
      : DEFAULT_ODOUR_RUN_ON_SECONDS * 1000;
  }

  clearOdourRunOnTimer() {
    if (!this._odourRunOnTimer) return;
    this.homey.clearTimeout(this._odourRunOnTimer);
    this._odourRunOnTimer = null;
  }

  async scheduleOdourExtractionOff(delayMilliseconds) {
    this.clearOdourRunOnTimer();
    if (delayMilliseconds <= 0) {
      if (this.hasCapability('aquaclean_odour_extraction_running')) {
        await this.setStatusCapabilityValue(
          'aquaclean_odour_extraction_running',
          false,
        );
      }
      return;
    }

    this._odourRunOnTimer = this.homey.setTimeout(() => {
      this._odourRunOnTimer = null;
      if (
        this._deleted
        || Boolean(this.getCapabilityValue('aquaclean_user_sitting'))
        || !this.hasCapability('aquaclean_odour_extraction_running')
      ) {
        return;
      }
      this.setStatusCapabilityValue(
        'aquaclean_odour_extraction_running',
        false,
      ).catch(error => {
        this.error('Could not finish AquaClean odour run-on status', error);
      });
    }, delayMilliseconds);
  }

  // Sitting down starts the odour status: the assumption this has always made,
  // that the fan runs for every visit. deferred: the toilet is about to be
  // asked whether odour extraction is switched on for this visit, and the
  // answer decides (followSessionOdourExtraction; only when
  // SESSION_ODOUR_SWITCH_ENABLED is on). The status is then left as it is here,
  // so one that is on already stays on.
  async applyAutomaticOdourState(userIsSitting, previousUserIsSitting, deferred = false) {
    if (
      !this.isAutomaticOdourTrackingEnabled()
      || userIsSitting === null
      || userIsSitting === undefined
      || !this.hasCapability('aquaclean_odour_extraction_running')
    ) {
      return;
    }

    const isSitting = Boolean(userIsSitting);
    if (isSitting && previousUserIsSitting !== true) {
      this.clearOdourRunOnTimer();
      if (deferred === true) return;
      await this.setStatusCapabilityValue('aquaclean_odour_extraction_running', true);
      return;
    }

    if (!isSitting && previousUserIsSitting === true) {
      await this.scheduleOdourExtractionOff(this.getOdourRunOnMilliseconds());
      return;
    }

    if (
      !isSitting
      && this.getCapabilityValue('aquaclean_odour_extraction_running') === null
    ) {
      await this.setStatusCapabilityValue(
        'aquaclean_odour_extraction_running',
        false,
      );
    }
  }

  async applyOptimisticCommandState(command) {
    const toggleCapabilities = new Map([
      [AQUACLEAN_COMMANDS.TOGGLE_ANAL_SHOWER, 'aquaclean_anal_shower_running'],
      [AQUACLEAN_COMMANDS.TOGGLE_LADY_SHOWER, 'aquaclean_lady_shower_running'],
      [
        AQUACLEAN_COMMANDS.TOGGLE_ODOUR_EXTRACTION,
        'aquaclean_odour_extraction_running'
      ]
    ]);
    const capabilityId = toggleCapabilities.get(command.code);

    if (capabilityId && this.hasCapability(capabilityId)) {
      if (capabilityId === 'aquaclean_odour_extraction_running') {
        this.clearOdourRunOnTimer();
      }
      const currentValue = Boolean(this.getCapabilityValue(capabilityId));
      this._optimisticStateUntil.set(
        capabilityId,
        Date.now() + OPTIMISTIC_FUNCTION_STATE_HOLD_MS,
      );
      await this.setStatusCapabilityValue(capabilityId, !currentValue);
    }

    if (
      command.code === AQUACLEAN_COMMANDS.ODOUR_EXTRACTION_RUN_ON
      && this.hasCapability('aquaclean_odour_extraction_running')
    ) {
      await this.setStatusCapabilityValue(
        'aquaclean_odour_extraction_running',
        true,
      );
      await this.scheduleOdourExtractionOff(this.getOdourRunOnMilliseconds());
    }

    if (command.code === AQUACLEAN_COMMANDS.STOP) {
      for (const functionCapability of [
        'aquaclean_anal_shower_running',
        'aquaclean_lady_shower_running',
        'aquaclean_odour_extraction_running'
      ]) {
        if (this.hasCapability(functionCapability)) {
          this._optimisticStateUntil.delete(functionCapability);
          await this.setStatusCapabilityValue(functionCapability, false);
        }
      }
    }
  }

  async applySystemState(state) {
    await this.applyRawLiveStatus(state);
    const previousUserSitting = this.getCapabilityValue('aquaclean_user_sitting');
    const values = {
      aquaclean_user_sitting: Boolean(state.userIsSitting),
      aquaclean_anal_shower_running: Boolean(state.analShowerIsRunning),
      aquaclean_lady_shower_running: Boolean(state.ladyShowerIsRunning),
      // SPL parameter 3, confirmed live: it flips on Toggle dryer and back on Stop.
      ...(state.dryerIsRunning === null
        ? {}
        : { aquaclean_dryer_running: Boolean(state.dryerIsRunning) }),
      aquaclean_descaling_state: DESCALING_STATES[state.descalingState] || 'unknown',
      // SPL parameter 6, AC_STATUS_LAST_ERROR. Only a read that actually
      // carried the parameter may change this value: coercing a missing read
      // to 0 used to fabricate an "error cleared" transition out of thin air,
      // wiping the one clue a failing lid leaves behind. The Insights history
      // built on this capability is only as truthful as this guard.
      ...(Number.isFinite(state.lastErrorCode)
        ? {
          aquaclean_error_code: state.lastErrorCode,
          // The manual's own notation (040B) plus its description of what is
          // wrong, in the user's language. Same guard as the number: only a
          // read that carried the parameter may change it.
          aquaclean_error_text: formatErrorCode(state.lastErrorCode, this._language).text,
          // The same reading as Homey's own problem alarm, under the same
          // guard: a read without parameter 6 neither raises nor clears it.
          [PROBLEM_CAPABILITY]: state.lastErrorCode !== 0
        }
        : {}),
      // SPL parameters 5 and 7, decoded all along and never shown. Same rule
      // as the fault code: only a read that carried the parameter, and carried
      // something that can be a number of minutes, may change the value.
      ...(Number.isInteger(state.descalingDurationMinutes)
        && state.descalingDurationMinutes >= 0
        && state.descalingDurationMinutes <= DESCALING_TIME_LEFT_MAX_MINUTES
        ? { [DESCALING_TIME_LEFT_CAPABILITY]: state.descalingDurationMinutes }
        : {}),
      ...(Number.isFinite(state.serviceState)
        ? { [SERVICE_STATE_CAPABILITY]: SERVICE_STATES[state.serviceState] || 'unknown' }
        : {})
    };

    for (const [capabilityId, value] of Object.entries(values)) {
      if (this.hasCapability(capabilityId)) {
        await this.setStatusCapabilityValue(capabilityId, value);
      }
    }
    await this.applyAutomaticOdourState(
      state.userIsSitting,
      previousUserSitting,
      state.sessionOdourDeferred === true,
    );
  }

  async updateLastStatusHeartbeat(capturedAt = new Date().toISOString()) {
    const capabilityId = 'aquaclean_last_status_update';
    if (!this.hasCapability(capabilityId)) return;

    const capturedDate = new Date(capturedAt);
    const capturedMilliseconds = capturedDate.getTime();
    if (!Number.isFinite(capturedMilliseconds)) return;
    if (
      this._lastStatusHeartbeatAt
      && capturedMilliseconds - this._lastStatusHeartbeatAt
        < STATUS_HEARTBEAT_INTERVAL_MS
    ) {
      return;
    }
    this._lastStatusHeartbeatAt = capturedMilliseconds;

    // The timezone was resolved once at init; asking Homey again on every
    // heartbeat (an awaited IPC call plus a fresh Intl.DateTimeFormat) was
    // pure overhead on a code path that runs at least every 15 seconds.
    // No seconds: the full string was too wide for the sensor tile in the
    // mobile app and got truncated. The heartbeat is throttled to 15 s
    // anyway, so the second was never meaningful precision.
    // No year either: this reads "18. aug., 20:32". A status update is from
    // today or it is a sign something is wrong, so the year was four characters
    // spent on the one part of the date nobody reads. The dates in the settings
    // keep theirs -- a descaling really can be from another year.
    // Intl abbreviates the month with a trailing dot, which lands right against
    // the comma: "18. aug., 20:32". Only that pair is collapsed, so the dot
    // after the day number stays where it belongs.
    const formatted = this.formatLocalTime(capturedDate, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).replace('., ', ', ');
    await this.setCapabilityValue(capabilityId, formatted);
    await this.refreshTodayCounters();
  }

  // Only a complete visit is recorded: a session already running when the app
  // started has no start timestamp, and a guessed one would read as a real
  // measurement. Nothing is written in that case.
  async trackSittingDuration(previousValue, value) {
    if (value === true) {
      this._sittingSince = Date.now();
      return;
    }
    if (value !== false || previousValue !== true || !this._sittingSince) return;
    const seconds = Math.round((Date.now() - this._sittingSince) / 1000);
    this._sittingSince = null;

    if (this.hasCapability(SITTING_DURATION_CAPABILITY)) {
      await this.setCapabilityValue(SITTING_DURATION_CAPABILITY, seconds)
        .catch(error => this.error('Could not record the visit duration', error.message));
    }

    // The card carries the threshold; every completed visit is offered and the
    // Flow's own run listener decides. Minutes as a token too, since that is
    // the unit the threshold is written in.
    await this.homey.flow.getDeviceTriggerCard('aquaclean_visit_longer_than')
      .trigger(this, { seconds, minutes: Math.round(seconds / 60) }, { seconds })
      .catch(error => this.error('AquaClean visit trigger failed', error.message));
  }

  getLocalDateStamp() {
    const options = { year: 'numeric', month: '2-digit', day: '2-digit' };
    if (this._timeZone) options.timeZone = this._timeZone;
    // en-CA formats as YYYY-MM-DD, so string comparison is date comparison.
    try {
      return new Date().toLocaleDateString('en-CA', options);
    } catch (error) {
      return new Date().toLocaleDateString('en-CA');
    }
  }

  // Reads the stored counters, rolling the day over if the local date has
  // changed. Returns a fresh object; the caller persists it after any change.
  readUsageState() {
    const stored = (typeof this.getStoreValue === 'function'
      && this.getStoreValue(USAGE_STORE_KEY)) || {};
    const state = {
      total: { ...(stored.total || {}) },
      today: { ...(stored.today || {}) },
      todayDate: stored.todayDate || null,
      // The last reading of the toilet's own counters, the edges counted here
      // since then, and what is carried to the next reading. Null until the
      // toilet has answered once. See USAGE_STATISTIC_COUNTERS.
      toilet: stored.toilet
        ? {
          counters: { ...(stored.toilet.counters || {}) },
          seen: { ...(stored.toilet.seen || {}) },
          carry: { ...(stored.toilet.carry || {}) },
          readAt: stored.toilet.readAt || 0
        }
        : null
    };
    const localDate = this.getLocalDateStamp();
    if (state.todayDate !== localDate) {
      state.today = {};
      state.todayDate = localDate;
    }
    return state;
  }

  async setCounterCapability(capabilityId, value) {
    if (!this.hasCapability(capabilityId)) return;
    if (this.getCapabilityValue(capabilityId) === value) return;
    await this.setCapabilityValue(capabilityId, value)
      .catch(error => this.error('AquaClean counter update failed', {
        capabilityId, message: error.message
      }));
  }

  // Pushes every counter from the store onto its capability. Called at init
  // and when the day rolls over, so a device that was off past midnight shows
  // the right today value on the next start.
  async syncUsageCounters() {
    if (typeof this.setStoreValue !== 'function') return;
    const state = this.readUsageState();
    await this.setStoreValue(USAGE_STORE_KEY, state);
    for (const [statusCapabilityId, caps] of Object.entries(USAGE_COUNTERS)) {
      await this.setCounterCapability(caps.total, state.total[statusCapabilityId] || 0);
      await this.setCounterCapability(caps.today, state.today[statusCapabilityId] || 0);
    }
  }

  // Cheap to call on every heartbeat: it only writes when the local day has
  // actually changed, zeroing the today tiles at midnight.
  async refreshTodayCounters() {
    if (typeof this.getStoreValue !== 'function') return;
    const stored = this.getStoreValue(USAGE_STORE_KEY);
    if (stored && stored.todayDate === this.getLocalDateStamp()) return;
    await this.syncUsageCounters();
  }

  // One occurrence per activation, counted on the off->on edge.
  async recordUsage(statusCapabilityId, previousValue, value) {
    const caps = USAGE_COUNTERS[statusCapabilityId];
    if (!caps || value !== true || previousValue !== false) return;
    if (typeof this.setStoreValue !== 'function') return;
    const state = this.readUsageState();
    state.total[statusCapabilityId] = (state.total[statusCapabilityId] || 0) + 1;
    state.today[statusCapabilityId] = (state.today[statusCapabilityId] || 0) + 1;
    // Remembered against the toilet's own counter, so the next reading of it
    // does not add this use a second time.
    if (state.toilet) {
      state.toilet.seen[statusCapabilityId] = (state.toilet.seen[statusCapabilityId] || 0) + 1;
    }
    await this.setStoreValue(USAGE_STORE_KEY, state);
    await this.setCounterCapability(caps.total, state.total[statusCapabilityId]);
    await this.setCounterCapability(caps.today, state.today[statusCapabilityId]);
  }

  async setStatusCapabilityValue(capabilityId, value) {
    const previousValue = this.getCapabilityValue(capabilityId);
    if (previousValue === value) return;

    await this.setCapabilityValue(capabilityId, value);
    if (capabilityId === 'aquaclean_user_sitting') {
      await this.trackSittingDuration(previousValue, value);
    }
    await this.recordUsage(capabilityId, previousValue, value);
    if (previousValue === null || previousValue === undefined) return;

    // An error appearing and an error clearing are the two moments worth a
    // Flow; the raw code changing from one fault to another is not.
    if (capabilityId === 'aquaclean_error_code') {
      const had = Number(previousValue) > 0;
      const has = Number(value) > 0;
      if (had !== has) {
        const id = has ? 'aquaclean_error_occurred' : 'aquaclean_error_cleared';
        // "Cleared" describes the error that just went away, not the zero that
        // replaced it: that is the code worth putting in a notification.
        const described = formatErrorCode(has ? Number(value) : Number(previousValue), this._language);
        await this.homey.flow.getDeviceTriggerCard(id)
          .trigger(this, {
            code: Number(value) || 0,
            hex: described ? described.hex : '0000',
            description: described ? described.description : ''
          }, {})
          .catch(error => this.error('AquaClean error trigger failed', error.message));
      }
    }

    let triggerId = VALUE_STATUS_TRIGGER_IDS[capabilityId];
    const booleanTriggers = BOOLEAN_STATUS_TRIGGER_IDS[capabilityId];
    if (booleanTriggers) triggerId = booleanTriggers[String(Boolean(value))];
    if (!triggerId) return;

    try {
      await this.homey.flow.getDeviceTriggerCard(triggerId)
        .trigger(this, statusTriggerTokens(this.homey, capabilityId, value), {});
      this.log('AquaClean Flow trigger fired', {
        triggerId,
        capabilityId,
        previousValue,
        value
      });
    } catch (error) {
      this.error(`AquaClean Flow trigger failed: ${triggerId}`, error);
    }
  }

  async handleRefreshFailure(label, error) {
    this.error(label, error);
    this._reconnectFailures += 1;
    const reconnectDelay = Math.min(
      RECONNECT_DELAY_MIN_MS * (2 ** (this._reconnectFailures - 1)),
      RECONNECT_DELAY_MAX_MS,
    );
    this._nextReconnectAt = Date.now() + reconnectDelay;

    // The first couple of failures are ordinary: the remote or the phone app
    // may simply be holding the toilet. 'disconnected' (the state whose
    // transition fires the "connection lost" Flow trigger) is reserved for
    // the point where the app has genuinely given up getting through, which
    // is what the trigger's hint has promised all along.
    if (this._reconnectFailures >= CONNECTION_LOST_AFTER_FAILURES) {
      await this.setConnectionState('disconnected');
      // Homey's own availability, so the device is visibly greyed out rather
      // than silently showing values from an hour ago. Deliberately not on the
      // first failure: the remote or the phone app holding the toilet for a
      // moment is normal, and the existing backoff handles it.
      await this.setUnavailable(this.homey.__('unavailable.no_contact')).catch(err => {
        this.error('Could not mark the AquaClean unavailable', err.message);
      });
    } else {
      await this.setConnectionState('reconnecting');
    }
    await this.setConnectionError(error);

    // The physical remote can reset Mera's single BLE connection. Keep Homey's
    // controls and last confirmed states visible while the background poll
    // reconnects instead of presenting the whole device as unavailable.
    this.log('AquaClean connection recovery scheduled', {
      reconnectDelay,
      reconnectFailures: this._reconnectFailures
    });

    await this.runCircuitBreaker();
  }

  // The proxy can wedge in a state where the toilet advertises but every
  // connection is refused. Seen live: nine orphaned diagnostic sessions left
  // the ESP32's single slot hanging, and only its restart button cleared it.
  // After enough consecutive failures the app presses the proxy's own restart
  // button, then does a full transport reset if failures continue. A cooldown
  // keeps it from flapping, and none of it helps against weak signal: that is
  // placement, and the log says so.
  //
  // It deliberately never presses the factory-reset "Clear Bluetooth Cache"
  // button on its own: on browser-installed firmware the WiFi credentials live
  // in NVS (set over Improv), and factory_reset wipes them, which would strand
  // the proxy off the network until it is re-flashed over USB. Clearing the
  // cache stays a manual action the user takes knowingly.
  async runCircuitBreaker() {
    if (this._reconnectFailures < CIRCUIT_BREAKER_FAILURES) return;
    if (Date.now() - this._lastBreakerActionAt < CIRCUIT_BREAKER_COOLDOWN_MS) return;

    const stage = this._breakerStage;
    this._lastBreakerActionAt = Date.now();
    this._breakerStage = (stage + 1) % 2;
    this._reconnectFailures = 0;
    this._nextReconnectAt = Date.now() + RECONNECT_DELAY_MIN_MS;

    if (stage >= 1) {
      // The app-restart equivalent, done from the inside: a manual restart
      // once fixed a stuck app, and everything it actually did (dropping the
      // backoff, the session and the proxy TCP client) is reproduced here
      // without risking Homey flagging the app unstable over deliberate exits.
      await this.resetTransport();
      return;
    }

    this.log('AquaClean circuit breaker engaged', {
      action: 'restart_ble_proxy',
      note: 'helps a wedged proxy, not a weak signal'
    });
    await this.pressProxyButton('restart_ble_proxy').catch(error => {
      this.error('AquaClean circuit breaker failed', {
        action: 'restart_ble_proxy',
        message: error.message
      });
    });
  }

  async resetTransport() {
    this.log('AquaClean circuit breaker: full transport reset (the app-restart equivalent)');
    await this.closeProtocolSession().catch(() => {});
    this._forceFreshScan = true;
    this._reconnectFailures = 0;
    this._nextReconnectAt = 0;
    const app = this.homey.app;
    if (app && typeof app.resetBle === 'function') {
      const { host, port } = resolveDeviceProxyConfig(this, this.homey.settings);
      app.resetBle(host, port);
    }
  }

  async setConnectionState(state) {
    if (!this.hasCapability('aquaclean_connection_state')) return;
    const previous = this.getCapabilityValue('aquaclean_connection_state');
    if (previous === state) return;
    await this.setCapabilityValue('aquaclean_connection_state', state);

    // 'reconnecting' comes and goes on every hiccup and 'ready'/'connected'
    // alternate constantly during normal use. One outage is one notification:
    // the flag stays raised through every disconnected->reconnecting->
    // disconnected retry cycle, so 'lost' cannot fire again until the
    // connection has actually come back.
    const lost = state === 'disconnected' && !this._connectionLossNotified;
    const restored = this._connectionLossNotified
      && (state === 'ready' || state === 'connected');
    if (!lost && !restored) return;
    this._connectionLossNotified = lost;
    // Whatever happened at the toilet during the outage is in its counters.
    if (restored) this._statisticsDue = true;

    const triggerId = lost ? 'aquaclean_connection_lost' : 'aquaclean_connection_restored';
    try {
      await this.homey.flow.getDeviceTriggerCard(triggerId).trigger(this, {}, {});
      this.log('AquaClean Flow trigger fired', { triggerId, previous, state });
    } catch (error) {
      this.error(`AquaClean Flow trigger failed: ${triggerId}`, error);
    }
  }

  async setConnectionError(error) {
    const capabilityId = 'aquaclean_connection_error';
    if (!this.hasCapability(capabilityId)) return;
    const value = error
      ? String(error.message || error)
      : '-';
    if (this.getCapabilityValue(capabilityId) === value) return;
    await this.setCapabilityValue(capabilityId, value);
  }

  async waitForIdle() {
    if (!this._busy) return;

    return new Promise((resolve, reject) => {
      const waiter = {
        resolve,
        reject,
        timer: null
      };
      waiter.timer = this.homey.setTimeout(() => {
        const index = this._idleWaiters.indexOf(waiter);
        if (index >= 0) this._idleWaiters.splice(index, 1);
        const error = new Error(
          'The AquaClean Bluetooth operation did not finish in time. Try again shortly.',
        );
        error.code = 'AQUACLEAN_BUSY';
        reject(error);
      }, OPERATION_HANDOFF_TIMEOUT_MS);
      this._idleWaiters.push(waiter);
    });
  }

  // BLE går via ESPHome-proxyen, ikke Homeys radio. Flaten er den samme som
  // homey.ble, så all logikken under er uendret fra BLE-versjonen av appen.
  bleManager() {
    const { host, port } = resolveDeviceProxyConfig(this, this.homey.settings);
    return this.homey.app.getBle(host, port);
  }

  async findFreshAdvertisement(peripheralUuid, { forceScan = false } = {}) {
    if (!forceScan && peripheralUuid) {
      try {
        const cached = await this.bleManager().find(peripheralUuid);
        if (cached && typeof cached.rssi === 'number' && cached.rssi < 0) {
          this.log('Found cached AquaClean advertisement', {
            uuid: cached.uuid,
            rssi: cached.rssi
          });
          return cached;
        }
        if (cached) {
          this.log('Ignoring stale cached AquaClean advertisement', {
            uuid: cached.uuid,
            rssi: cached.rssi
          });
        }
      } catch (error) {
        if (!isBleInProgressError(error)) {
          this.error('Cached AquaClean advertisement lookup failed', error);
        }
      }
    }

    let lastCandidates = [];
    let lastScanError = null;
    for (
      let scanAttempt = 1;
      scanAttempt <= ADVERTISEMENT_SCAN_ATTEMPTS;
      scanAttempt += 1
    ) {
      this.log(
        `Scanning for a fresh AquaClean advertisement `
        + `${scanAttempt}/${ADVERTISEMENT_SCAN_ATTEMPTS}`,
      );
      try {
        const advertisements = await this.discoverWithBusyRetry(peripheralUuid);
        lastScanError = null;
        const hasFreshSignal = candidate =>
          typeof candidate.rssi === 'number' && candidate.rssi < 0;
        const exact = advertisements.find(candidate =>
          candidate.uuid === peripheralUuid && hasFreshSignal(candidate));
        lastCandidates = advertisements.filter(candidate =>
          hasFreshSignal(candidate) && isAquaCleanAdvertisement(candidate));
        const advertisement =
          exact || (lastCandidates.length === 1 ? lastCandidates[0] : null);

        if (advertisement) {
          this.log('Fresh AquaClean advertisement found', {
            uuid: advertisement.uuid,
            rssi: advertisement.rssi,
            connectable: advertisement.connectable
          });
          return advertisement;
        }
      } catch (error) {
        lastScanError = error;
        this.error(`AquaClean scan ${scanAttempt} failed`, error);
      }

      if (scanAttempt < ADVERTISEMENT_SCAN_ATTEMPTS) {
        await wait(this.homey, ADVERTISEMENT_RETRY_DELAY_MS * scanAttempt);
      }
    }

    if (lastScanError && lastCandidates.length === 0) throw lastScanError;
    if (lastCandidates.length > 1) {
      throw localized(new Error(this.homey.__('error.multiple_found')));
    }
    throw localized(new Error(this.homey.__('error.not_found')));
  }

  async discoverWithBusyRetry(targetUuid = null) {
    let lastError;

    for (let attempt = 1; attempt <= DISCOVERY_BUSY_ATTEMPTS; attempt += 1) {
      try {
        return await withTimeout(
          this.homey,
          // The scan ends as soon as the paired toilet is seen instead of
          // burning the full window: several seconds off every cold connect.
          () => this.bleManager().discover({ targetUuid }),
          BLE_SCAN_TIMEOUT_MS,
          'AquaClean BLE scan',
        );
      } catch (error) {
        lastError = error;
        if (!isBleInProgressError(error) || attempt === DISCOVERY_BUSY_ATTEMPTS) {
          throw error;
        }

        this.log(
          `Homey BLE manager is busy; retrying scan ${attempt}/${DISCOVERY_BUSY_ATTEMPTS}`,
        );
        await wait(this.homey, attempt * 1000);
      }
    }

    throw lastError;
  }

  async connectWithRetry(initialAdvertisement, peripheralUuid) {
    let advertisement = initialAdvertisement;
    let lastError;

    for (let attempt = 1; attempt <= CONNECT_ATTEMPTS; attempt += 1) {
      try {
        this.log(`BLE connection attempt ${attempt}/${CONNECT_ATTEMPTS}`, {
          rssi: advertisement.rssi
        });
        return await withTimeout(
          this.homey,
          () => advertisement.connect(),
          BLE_CONNECT_TIMEOUT_MS,
          'AquaClean BLE connect',
        );
      } catch (error) {
        lastError = error;
        this.error(`BLE connection attempt ${attempt}/${CONNECT_ATTEMPTS} failed`, error);

        if (attempt < CONNECT_ATTEMPTS) {
          // A timed-out connect is still pending inside Homey/BlueZ: the wait was
          // abandoned, the operation was not. Scanning immediately afterwards races
          // that pending connect and reports the peripheral as missing. Give the
          // adapter time to release it before asking for a fresh advertisement.
          const isTimeout = error && error.code === 'AQUACLEAN_TIMEOUT';
          await wait(
            this.homey,
            isTimeout ? BLE_CONNECT_TIMEOUT_COOLDOWN_MS : attempt * 750,
          );
          advertisement = await this.findFreshAdvertisement(
            peripheralUuid,
            { forceScan: true },
          );
        }
      }
    }

    throw lastError;
  }

  async cleanup() {
    if (this._deleted) return;
    this._deleted = true;
    if (this._interval) this.homey.clearInterval(this._interval);
    this.clearOdourRunOnTimer();
    await this.closeProtocolSession();

    for (const waiter of this._idleWaiters.splice(0)) {
      this.homey.clearTimeout(waiter.timer);
      waiter.reject(new Error('The AquaClean device has been deleted.'));
    }
  }

  async onUninit() {
    await this.cleanup();
  }

  async onSettings({ changedKeys = [], newSettings = {}, oldSettings = {} } = {}) {
    if (changedKeys.includes('proxy_host') || changedKeys.includes('proxy_port')) {
      const newHost = String(newSettings.proxy_host || '').trim();
      // Blank host is allowed and means "use the app-wide proxy". A non-empty
      // value must be a bare host or IP; throwing here rolls the page back.
      if (newHost && !isValidHost(newHost)) {
        throw new Error(translate(this.homey, 'error.proxy.invalid_address'));
      }

      // Resolve the endpoint this device used before and after the change, via
      // the same resolver it uses live (a tiny getSetting() shim over each
      // snapshot). Only act when the endpoint actually moved: a port edit on a
      // device that falls back to the app default is a no-op and must not
      // disturb the shared client every other fallback device is using.
      const appSettings = this.homey.settings;
      const oldEff = resolveDeviceProxyConfig({ getSetting: k => oldSettings[k] }, appSettings);
      const newEff = resolveDeviceProxyConfig({ getSetting: k => newSettings[k] }, appSettings);
      if (oldEff.host !== newEff.host || oldEff.port !== newEff.port) {
        // Runs after onSettings returns, so bleManager() then resolves the
        // just-saved value: getSetting() still reports the pre-save value here.
        this.homey.setTimeout(async () => {
          try {
            // Drop this device's current session so the next operation connects
            // through the new endpoint, then let the app garbage-collect any
            // client no device needs any more. Pruning (not resetTransport, and
            // not a blind drop) spares a client a sibling device or the app-wide
            // default still uses.
            await this.closeProtocolSession().catch(() => {});
            this._forceFreshScan = true;
            this._reconnectFailures = 0;
            this._nextReconnectAt = 0;
            const app = this.homey.app;
            if (app && typeof app.pruneBleClients === 'function') app.pruneBleClients();
            this.log('AquaClean per-device proxy changed; reconnecting', {
              from: oldEff.host || '(app default)',
              to: newEff.host || '(app default)'
            });
          } catch (error) {
            this.error('Reconnect after proxy change failed', error);
          }
        }, 0);
      }
    }

    if (changedKeys.includes('anal_status_parameter')) {
      const storedState = this.getStoreValue('lastLiveState')
        || this.getStoreValue('lastSystemState');
      if (storedState) {
        await this.applyLiveState(this.mapConfiguredShowerState(storedState));
      }

      this.log('AquaClean anal shower status mapping changed', {
        parameterId: this.getAnalStatusParameterId()
      });
    }

    if (
      changedKeys.includes('odour_auto_tracking')
      || changedKeys.includes('odour_run_on_seconds')
    ) {
      this.clearOdourRunOnTimer();
      const userIsSitting = Boolean(
        this.getCapabilityValue('aquaclean_user_sitting'),
      );
      if (this.isAutomaticOdourTrackingEnabled() && userIsSitting) {
        await this.setStatusCapabilityValue(
          'aquaclean_odour_extraction_running',
          true,
        );
      }
      this.log('AquaClean odour status tracking settings changed', {
        automatic: this.isAutomaticOdourTrackingEnabled(),
        runOnMilliseconds: this.getOdourRunOnMilliseconds()
      });
    }

    // Light and lid configuration is written straight to the toilet. A failed
    // write throws, which Homey shows to the user and which rolls the setting
    // back: better than a page that claims a value the device never took.
    // Switching profile and changing a value in the same save must write to the
    // profile just chosen, not the one being left.
    const switchedProfile = changedKeys.includes(EDIT_PROFILE_SETTING);
    const targetProfileId = switchedProfile
      ? Number(newSettings[EDIT_PROFILE_SETTING])
      : null;

    // "Not read yet" is the placeholder of a dropdown the toilet has not
    // answered for. Choosing it is not a value and writes nothing.
    const configChanges = changedKeys.filter(key => (
      configEntryFor(key) && !isUnreadPlaceholder(key, newSettings[key])
    ));
    const optionalTouched = changedKeys.some(key => CONFIG_SETTINGS[key] && CONFIG_SETTINGS[key].optional);
    if (optionalTouched) this._savingSettings = true;
    try {
      for (const settingId of configChanges) {
        await this.writeConfigSetting(settingId, newSettings[settingId], targetProfileId);
      }
    } catch (error) {
      // Homey rolls the whole page back when this throws, but the writes that
      // already reached the toilet stand. Re-read now so the page stops
      // disagreeing with the device, rather than waiting six hours for it.
      if (configChanges.length > 1) {
        this.homey.setTimeout(() => {
          this._lastSettingsRefreshAt = 0;
          this.refreshSettingsAndMaintenance().catch(refreshError => {
            this.error('Re-reading AquaClean settings after a failed write failed', refreshError);
          });
        }, 0);
      }
      throw error;
    } finally {
      if (optionalTouched) {
        // Nothing below this point waits, so the save is over a moment from
        // now, whether it was kept or rolled back: then the label of the
        // optional settings is written, and a placeholder chosen over a value
        // the toilet had answered gives way to that value again.
        this.homey.setTimeout(() => {
          this._savingSettings = false;
          this.showOptionalConfigState().catch(showError => {
            this.error('Could not show which optional AquaClean settings were read', showError);
          });
        }, AFTER_SETTINGS_SAVE_MS);
      }
    }

    // Switching profile changes what every slider means, so the values are
    // re-read from the newly selected profile before the page is trusted.
    if (changedKeys.includes(EDIT_PROFILE_SETTING)) {
      this.log('AquaClean edit profile changed', { profileId: newSettings[EDIT_PROFILE_SETTING] });
      const chosenProfileId = Number(newSettings[EDIT_PROFILE_SETTING]);
      this.homey.setTimeout(() => {
        this._lastSettingsRefreshAt = 0;
        // Say up front that the sliders still show the profile being left, so
        // a value dragged before the read lands is not mistaken for this one.
        this.setSettings({ profile_values_read: this.homey.__('state.reading') }).catch(() => {});
        this.refreshSettingsAndMaintenance().catch(error => {
          this.error('Reading the newly selected AquaClean profile failed', error);
          this.noteProfileValuesRead(chosenProfileId, false).catch(() => {});
        });
      }, 0);
    }

    // Both checkboxes act as buttons: they run once and clear themselves, so
    // the box never sits ticked describing something that already happened.
    // Homey rejects setSettings() from inside onSettings, hence the deferral.
    // The tick has to be read from newSettings: getSetting() still returns the
    // pre-save value here, which is exactly the false we are trying to leave.
    if (changedKeys.includes(RESET_FILTER_SETTING)
      && newSettings[RESET_FILTER_SETTING]) {
      this.homey.setTimeout(() => {
        this.executeFilterReset()
          .catch(error => this.error('AquaClean filter reset failed', error))
          .finally(() => {
            this.setSettings({ [RESET_FILTER_SETTING]: false }).catch(() => {});
          });
      }, 0);
    }

    for (const settingId of Object.keys(PROXY_BUTTON_SETTINGS)) {
      if (!changedKeys.includes(settingId) || !newSettings[settingId]) continue;
      this.homey.setTimeout(() => {
        this.pressProxyButton(settingId)
          .catch(error => this.error('AquaClean proxy button failed', {
            settingId,
            message: error.message
          }))
          .finally(() => {
            this.setSettings({ [settingId]: false }).catch(() => {});
          });
      }, 0);
    }

    if (changedKeys.includes(REFRESH_INFORMATION_SETTING)
      && newSettings[REFRESH_INFORMATION_SETTING]) {
      this.homey.setTimeout(() => {
        // The one path that bypasses the device-information cache: the user
        // asked for a fresh read, e.g. after a firmware update.
        this.refreshSettingsAndMaintenance({ forceInformation: true })
          .catch(error => this.error('AquaClean information refresh failed', error))
          .finally(() => {
            this.setSettings({ [REFRESH_INFORMATION_SETTING]: false }).catch(() => {});
          });
      }, 0);
    }
  }

  async onDeleted() {
    await this.cleanup();
  }
}

module.exports = MeraComfortDevice;
