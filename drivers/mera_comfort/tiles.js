'use strict';

// The tiles aqc_*: the switches, sliders and pickers of the visit in progress and of the
// toilet itself, the toilet's own counters, and what it says about itself.
//
// The device connects when it has something to ask, so the values here are read:
//   - of the toilet itself: with the settings, every few hours, and after a write;
//   - of the visit: when someone sits down, shortly after that (a profile chosen on the
//     remote control loads other values), once a minute while they are seated, and once
//     after they have left, since the toilet then has the next visit's values ready;
//   - counters: once an hour, and after a visit.
// Every reading stops at once when a command or a write is waiting for the connection.
//
// A tile whose request the toilet has refused three times in a row is taken off the
// device, and comes back when the toilet answers for it.

const { translate } = require('../../lib/i18n');
const { PROFILE_SETTINGS, STATISTIC_COUNTERS } = require('../../lib/aquaclean-protocol');

const LADY_BUTTON = 'aqc_lady_shower_oscillating';
const ANAL_BUTTON = 'aqc_shower_oscillating';
const PLAIN_ANAL_BUTTON = 'aquaclean_button_anal_shower';
const LADY_SESSION = 'aqc_lady_oscillation_session';
const LADY_ALWAYS = 'aqc_lady_oscillation';
const LADY_OSCILLATES = 'aqc_lady_oscillation_active';
const ANAL_OSCILLATES = 'aqc_anal_oscillation_active';
// The same wish per profile (0: the base settings), kept by this app: { [profile]: true }.
// The toilet does not say which profile is in use, but it counts how often each key of
// the remote control's profiles was pressed, also with nobody seated (read on
// a Mera Comfort in December 2026: every press that chose another profile was counted
// once). See noteProfiles.
const LADY_PROFILES_STORE_KEY = 'ladyOscillationProfiles';
const PROFILE_COUNTERS = { 20: 1, 21: 2, 22: 3, 23: 4 };
const ALL_PROFILES = [0, 1, 2, 3, 4];
const OSCILLATION = 'aqc_oscillation';
const LIGHT = 'aqc_orientation_light';

const FLUSH = 'aqc_flush';

// What only some models have. A toilet can answer for a function it does not have, so the
// article number decides, by the firmware project's table of models (docs/models.md of the
// project barloew/geberit-aquaclean-bridge-for-esp). A flush also needs the interface
// module that is connected to the toilet, which the toilet is asked about.
const TUMA_COMFORT = ['146.27', '146.29', '146.31'];
const TUMA_CLASSIC = ['146.07', '146.09', '146.32'];
// Seat heating with a level and no switch of its own. The tile is there all the same: off
// is level 0, and on is the last level that was not 0.
const SEAT_SWITCH = 'aqc_seat_heating_on';
const SEAT_LEVEL = 'aqc_seat_heating';
const SEAT_BY_LEVEL = ['146.21'];
const SEAT_LEVEL_STORE_KEY = 'seatLevel';
const SEAT_ALWAYS = 'aqc_seat_heating_always';
const WATER_ALWAYS = 'aqc_wc_water_heating_always';
const { TILE: LOG_FAULT } = require('../../lib/fault-watch');
const ODOUR = 'aqc_odor';
const SEAT_LEVEL_UNKNOWN = 3;
const MODEL_TILES = Object.freeze({
  [FLUSH]: { models: ['146.20', '146.21', '146.22', '146.24', '146.29'], module: true },
  [SEAT_SWITCH]: { models: [...TUMA_COMFORT, ...SEAT_BY_LEVEL] },
  [SEAT_ALWAYS]: { models: [...TUMA_COMFORT, ...SEAT_BY_LEVEL] },
  aqc_wc_water_heating: { models: [...TUMA_COMFORT, ...TUMA_CLASSIC] },
  [WATER_ALWAYS]: { models: [...TUMA_COMFORT, ...TUMA_CLASSIC] },
  aqc_accessibility: { models: ['146.24'] }
});
const FLUSH_MODULE_STORE_KEY = 'flushModule';
const DRYER_ALWAYS = 'aqc_dryer_always';
const OSCILLATION_ALWAYS = 'aqc_oscillation_always';

// Common setting 3: 0 off, 1 on, 2 when someone approaches.
const LIGHT_MODE_OFF = 0;
const LIGHT_MODE_ON = 1;

// Values of the visit in progress. `offset`: the toilet counts these levels from 0, the
// tiles from 1.
const SESSION_TILES = Object.freeze({
  aqc_dryer: { id: 'profile_dryer_state', setting: PROFILE_SETTINGS.DRYER_STATE, on: true },
  aqc_odor: { id: 'profile_odour_extraction', setting: PROFILE_SETTINGS.ODOUR_EXTRACTION, on: true },
  aqc_oscillation: { id: 'profile_oscillation', setting: PROFILE_SETTINGS.OSCILLATOR_STATE, on: true },
  aqc_preflush: { id: 'profile_system_flush', setting: PROFILE_SETTINGS.SYSTEM_FLUSH, on: true },
  aqc_spray_intensity: { id: 'profile_anal_pressure', setting: PROFILE_SETTINGS.ANAL_SHOWER_PRESSURE, offset: 1 },
  aqc_spray_arm_position: { id: 'profile_anal_position', setting: PROFILE_SETTINGS.ANAL_SHOWER_POSITION, offset: 1 },
  aqc_lady_spray_intensity: { id: 'profile_lady_pressure', setting: PROFILE_SETTINGS.LADY_SHOWER_PRESSURE, offset: 1 },
  aqc_lady_spray_arm_position: { id: 'profile_lady_position', setting: PROFILE_SETTINGS.LADY_SHOWER_POSITION, offset: 1 },
  aqc_water_temperature: { id: 'profile_water_temperature', setting: PROFILE_SETTINGS.WATER_TEMPERATURE, offset: 0 },
  aqc_seat_heating: { id: 'profile_seat_heat', setting: PROFILE_SETTINGS.WC_SEAT_HEAT, offset: 0 },
  aqc_dryer_temperature: { id: 'profile_dryer_temperature', setting: PROFILE_SETTINGS.DRYER_TEMPERATURE, offset: 0 },
  aqc_dryer_intensity: { id: 'profile_dryer_fan_power', setting: PROFILE_SETTINGS.DRYER_FAN_POWER, offset: 1 },
  aqc_seat_heating_on: { id: 'profile_seat_heating_on', setting: PROFILE_SETTINGS.SEAT_HEATING, on: true },
  aqc_wc_water_heating: { id: 'profile_wc_water_heating', setting: PROFILE_SETTINGS.WC_WATER_HEATING, on: true }
});

// Settings of the toilet itself.
const CONFIG_TILES = Object.freeze({
  aqc_odor_run_on: { id: 'odour_run_on', on: true },
  aqc_lid_auto_open: { id: 'lid_auto_open', on: true },
  aqc_lid_auto_close: { id: 'lid_auto_close', on: true },
  aqc_lid_sensor_range: { id: 'lid_sensor_range', offset: 1 },
  aqc_light_brightness: { id: 'light_brightness', offset: 1 },
  aqc_light_activation: { id: 'light_mode', values: ['mode_1', 'mode_2', 'mode_3'] },
  aqc_light_color: {
    id: 'light_colour',
    values: ['Blue', 'Turquoise', 'Magenta', 'Orange', 'Yellow', 'Warm white', 'White']
  },
  aqc_water_hardness: { id: 'water_hardness', values: ['Soft', 'Medium', 'Hard'] },
  aqc_accessibility: { id: 'accessibility_mode', on: true }
});

// "Always": the toilet has no switch for it. The tile shows the base settings, which the
// toilet goes back to after every visit, and writes every profile and the visit as well.
// `level`: what stands for the switch on a toilet with a level and no switch (seatByLevel).
const ALWAYS_TILES = Object.freeze({
  aquaclean_odour_always: { id: 'profile_odour_extraction', setting: PROFILE_SETTINGS.ODOUR_EXTRACTION },
  aqc_preflush_always: { id: 'profile_system_flush', setting: PROFILE_SETTINGS.SYSTEM_FLUSH },
  [DRYER_ALWAYS]: { id: 'profile_dryer_state', setting: PROFILE_SETTINGS.DRYER_STATE },
  [OSCILLATION_ALWAYS]: { id: 'profile_oscillation', setting: PROFILE_SETTINGS.OSCILLATOR_STATE },
  [SEAT_ALWAYS]: { id: 'profile_seat_heating_on', setting: PROFILE_SETTINGS.SEAT_HEATING, level: PROFILE_SETTINGS.WC_SEAT_HEAT },
  [WATER_ALWAYS]: { id: 'profile_wc_water_heating', setting: PROFILE_SETTINGS.WC_WATER_HEATING }
});

// The toilet's own counters (procedure 0x49). The five the app already reads come first
// in the reading; `seconds` are shown as hours.
const COUNTER_TILES = Object.freeze({
  aqc_stat_profile_1: { index: 20 },
  aqc_stat_profile_2: { index: 21 },
  aqc_stat_profile_3: { index: 22 },
  aqc_stat_profile_4: { index: 23 },
  aqc_stat_users: { index: STATISTIC_COUNTERS.USERS },
  aqc_stat_showers: { index: STATISTIC_COUNTERS.SHOWER },
  aqc_stat_lady_showers: { index: STATISTIC_COUNTERS.LADY_SHOWER },
  aqc_stat_oscillation: { index: 10 },
  aqc_stat_lady_oscillation: { index: 11 },
  aqc_stat_dryer: { index: STATISTIC_COUNTERS.DRYER },
  aqc_stat_odor: { index: STATISTIC_COUNTERS.ODOUR_EXTRACTION },
  aqc_stat_seat_heating: { index: 14 },
  aqc_stat_lid: { index: 15 },
  aqc_stat_cleaning: { index: STATISTIC_COUNTERS.ARM_CLEANINGS },
  aqc_stat_uptime: { index: 0, seconds: true },
  aqc_stat_run_time: { index: 1, seconds: true }
});

// How long the uses lasted (procedure 0x4B): one list per function, one entry per use.
const DURATION_TILES = Object.freeze({
  aqc_stat_last_shower: { timer: 0, what: 'last' },
  aqc_stat_avg_shower: { timer: 0, what: 'average' },
  aqc_stat_last_lady: { timer: 1, what: 'last' },
  aqc_stat_avg_lady: { timer: 1, what: 'average' },
  aqc_stat_avg_sitting: { timer: 4, what: 'average' }
});
const DURATION_COUNTERS = Object.freeze({
  0: STATISTIC_COUNTERS.SHOWER,
  1: STATISTIC_COUNTERS.LADY_SHOWER,
  4: STATISTIC_COUNTERS.USERS
});

// Every capability of this file, in the order of the manifest, where they follow the
// ones the device type had before. Anything new goes at the end, there and here.
const SHARED_CAPABILITIES = Object.freeze([
  LADY_BUTTON,
  'aqc_dryer', 'aqc_odor', 'aquaclean_odour_always', 'aqc_odor_run_on',
  OSCILLATION, LADY_SESSION, LADY_ALWAYS,
  'aqc_preflush', 'aqc_preflush_always', LIGHT, 'aqc_lid_auto_open', 'aqc_lid_auto_close',
  'aqc_spray_intensity', 'aqc_spray_arm_position', 'aqc_lady_spray_intensity', 'aqc_lady_spray_arm_position',
  'aqc_water_temperature', 'aqc_seat_heating', 'aqc_dryer_temperature', 'aqc_dryer_intensity',
  'aqc_lid_sensor_range', 'aqc_light_brightness',
  'aqc_light_activation', 'aqc_light_color', 'aqc_water_hardness',
  'aqc_stat_profile_1', 'aqc_stat_profile_2', 'aqc_stat_profile_3', 'aqc_stat_profile_4',
  'aqc_stat_users', 'aqc_stat_showers', 'aqc_stat_lady_showers', 'aqc_stat_oscillation', 'aqc_stat_lady_oscillation',
  'aqc_stat_dryer', 'aqc_stat_odor', 'aqc_stat_seat_heating', 'aqc_stat_lid', 'aqc_stat_cleaning',
  'aqc_stat_last_shower', 'aqc_stat_avg_shower', 'aqc_stat_last_lady', 'aqc_stat_avg_lady', 'aqc_stat_avg_sitting',
  'aqc_stat_uptime', 'aqc_stat_run_time',
  'aqc_descaling_count', 'aqc_last_descaling', 'aqc_showers_until_unlock',
  'aqc_model', 'aqc_firmware', 'aqc_serial', 'aqc_article', 'aqc_production_date', 'aqc_commissioning_date',
  ...Object.keys(MODEL_TILES).filter(cap => cap !== SEAT_ALWAYS && cap !== WATER_ALWAYS),
  LADY_OSCILLATES, ANAL_OSCILLATES,
  ANAL_BUTTON, DRYER_ALWAYS, OSCILLATION_ALWAYS, SEAT_ALWAYS, WATER_ALWAYS,
  LOG_FAULT
]);

// The sensors on the device page, two to a row: what happens now, today, the connection, what
// needs doing, how long, how often, and the toilet itself last. A new device gets them in this
// order. The manifest keeps its own, since another order there would take every tile
// off each device that has the app, and put it back.
const TILE_ORDER = Object.freeze([
  'aquaclean_user_sitting', 'aquaclean_odour_extraction_running',
  'aquaclean_anal_shower_running', 'aquaclean_lady_shower_running',
  ANAL_OSCILLATES, LADY_OSCILLATES,
  'aquaclean_dryer_running', 'aquaclean_visits_today',
  'aquaclean_anal_today', 'aquaclean_lady_today',
  'aquaclean_dryer_today', 'aquaclean_odour_today',
  'aquaclean_connection_state', 'aquaclean_signal_strength',
  'alarm_problem', 'aquaclean_error_text',
  'aquaclean_error_code', 'aquaclean_descaling_state',
  'aquaclean_days_until_descaling', 'aquaclean_descaling_time_left',
  'aquaclean_days_until_shower_lock', 'aqc_showers_until_unlock',
  'aquaclean_days_until_filter', 'aquaclean_service_state',
  'aqc_last_descaling', 'aquaclean_last_arm_cleaning',
  'aqc_descaling_count', 'aqc_stat_cleaning',
  'measure_aquaclean_sitting_duration', 'aqc_stat_avg_sitting',
  'aqc_stat_last_shower', 'aqc_stat_avg_shower',
  'aqc_stat_last_lady', 'aqc_stat_avg_lady',
  'aquaclean_visits_total', 'aqc_stat_users',
  'aquaclean_anal_total', 'aqc_stat_showers',
  'aquaclean_lady_total', 'aqc_stat_lady_showers',
  'aquaclean_dryer_total', 'aqc_stat_dryer',
  'aquaclean_odour_total', 'aqc_stat_odor',
  'aqc_stat_oscillation', 'aqc_stat_lady_oscillation',
  'aqc_stat_seat_heating', 'aqc_stat_lid',
  'aqc_stat_profile_1', 'aqc_stat_profile_2',
  'aqc_stat_profile_3', 'aqc_stat_profile_4',
  'aqc_stat_uptime', 'aqc_stat_run_time',
  'aqc_model', 'aqc_article',
  'aqc_serial', 'aqc_firmware',
  'aqc_production_date', 'aqc_commissioning_date',
  'aquaclean_last_status_update', 'aquaclean_last_setting_write',
  'aquaclean_connection_error', LOG_FAULT,
  'aquaclean_chip_temperature'
]);

/** Capabilities in the order of the manifest, as the order a device is to show them in. */
function displayOrder(capabilities) {
  const tiles = TILE_ORDER.filter(cap => capabilities.includes(cap));
  const first = capabilities.findIndex(cap => tiles.includes(cap));
  if (first < 0) return [...capabilities];
  const rest = cap => !tiles.includes(cap);
  return [...capabilities.slice(0, first), ...tiles, ...capabilities.slice(first).filter(rest)];
}

// The buttons on the device page, two to a row: the two showers, the same two oscillating,
// Dryer and Stop, the lid and Refresh. Not the order of the manifest, which has to stay as
// it is: a new order there would rebuild every tile.
const BUTTON_ORDER = Object.freeze([
  PLAIN_ANAL_BUTTON, 'aquaclean_button_lady_shower',
  ANAL_BUTTON, LADY_BUTTON,
  'aquaclean_button_dryer', 'aquaclean_button_stop',
  'aquaclean_button_lid', 'aquaclean_button_refresh_status',
  'aqc_flush'
]);

// The switches, in the list Homey has of them: each "this session" with its "always", and
// then the toilet's own.
const SWITCH_ORDER = Object.freeze([
  'aqc_dryer', DRYER_ALWAYS,
  ODOUR, 'aquaclean_odour_always',
  LIGHT, 'aqc_odor_run_on',
  OSCILLATION, OSCILLATION_ALWAYS,
  LADY_SESSION, LADY_ALWAYS,
  SEAT_SWITCH, SEAT_ALWAYS,
  'aqc_wc_water_heating', WATER_ALWAYS,
  'aqc_preflush', 'aqc_preflush_always',
  'aqc_lid_auto_open', 'aqc_lid_auto_close', 'aqc_accessibility'
]);

// Capabilities whose definition changed after devices were already paired. Bump the version
// to have them re-created once on the next start; a new device is born with it.
const CAPABILITY_ICON_VERSION = 2;

/** The order a new device gets its capabilities in, so that its first start moves nothing. */
function pairingOrder(capabilities) {
  return [BUTTON_ORDER, SWITCH_ORDER].reduce((list, order) => {
    const own = order.filter(cap => capabilities.includes(cap));
    return list.map(cap => (order.includes(cap) ? own.shift() : cap));
  }, displayOrder(capabilities));
}

// What the toilet counts from 0 and the remote control, the tiles and the Flow cards from 1.
const LEVEL_OFFSETS = Object.freeze(Object.fromEntries(
  [...Object.values(SESSION_TILES), ...Object.values(CONFIG_TILES)]
    .filter(({ offset }) => offset).map(({ id, offset }) => [id, offset])
));
const levelOffset = settingId => LEVEL_OFFSETS[settingId] || 0;
/** A level as the user counts it, as the toilet stores it. */
const wireLevel = (settingId, level) => Number(level) - levelOffset(settingId);
/** The other way, for texts. Anything but a number stays what it is. */
const shownLevel = (settingId, wire) => (typeof wire === 'number' ? wire + levelOffset(settingId) : wire);

// The request behind a tile, by the name the device keeps score under (noteOptionalRead).
const READ_NAMES = Object.freeze({
  ...Object.fromEntries(Object.entries(SESSION_TILES).map(([cap, { setting }]) => [cap, `session_${setting.id}`])),
  [LADY_OSCILLATES]: `session_${SESSION_TILES[OSCILLATION].setting.id}`,
  [ANAL_OSCILLATES]: `session_${SESSION_TILES[OSCILLATION].setting.id}`,
  ...Object.fromEntries(Object.entries(CONFIG_TILES).map(([cap, { id }]) => [cap, `config_${id}`])),
  [LIGHT]: 'config_light_mode',
  ...Object.fromEntries(Object.entries(ALWAYS_TILES).map(([cap, { setting }]) => [cap, `base_${setting.id}`])),
  ...Object.fromEntries(Object.entries(COUNTER_TILES).map(([cap, { index }]) => [cap, `stat_${index}`])),
  ...Object.fromEntries(Object.entries(DURATION_TILES).map(([cap, { timer }]) => [cap, `duration_${timer}`]))
});

const SESSION_RECHECK_MS = 10 * 1000;
const SESSION_INTERVAL_MS = 60 * 1000;
const SESSION_AFTER_VISIT_MS = 15 * 1000;

// The oscillating Lady shower. The toilet has one oscillation switch for both showers and
// sets it to off within a second of the start of the Lady shower, so what was chosen
// before the start is lost. Written while the shower runs, it stays and the arm moves (Mera
// Comfort). So it is written a moment after the start was
// seen, and looked at once more soon after: later than that, an oscillation that is off is
// someone's choice, on the remote control or in Homey.
const LADY_DELAY_MS = 1500;
const LADY_CHECK_MS = 1500;
const LADY_TRIES = 2;
// How often the toilet is asked whether the shower that runs oscillates.
const OSCILLATION_READ_MS = 5000;
// The button "Oscillating Lady shower": the start it asked for is seen within this time.
const LADY_ONCE_MS = 15 * 1000;
// The same for the two buttons of the anal shower: after this the toilet is asked whether it
// runs, and the oscillation is put back if it does not.
const ANAL_START_MS = 15 * 1000;
// Homey shows a warning again each time the device is opened, and does not tell the app that
// it was swiped away: long enough to read, and no longer.
const WARNING_MS = 20 * 1000;

const errorText = error => (error && error.message) || String(error);

/**
 * The newest entry and the average of the 25 newest ones, in seconds, from the first page
 * of the toilet's list of how long each use lasted; null when there are none. The newest
 * is first: a Mera Comfort put the visit of a moment ago in front and moved the others one
 * place on. A 0 is a use that was stopped right away, and the empty places at the end.
 */
function newestDurations(entries) {
  const uses = (entries || []).filter(value => value > 0);
  if (!uses.length) return null;
  return { last: uses[0], average: Math.round(uses.reduce((sum, value) => sum + value, 0) / uses.length) };
}

class ProxyTiles {
  /**
   * @param device the proxy device
   * @param tools { tryOptionalRead, timeoutMs }: how the device asks what a toilet may not know
   */
  constructor(device, { tryOptionalRead, timeoutMs }) {
    this.device = device;
    this.tryOptionalRead = tryOptionalRead;
    this.timeoutMs = timeoutMs;
    this.listening = new Set();
    this.seated = null;
    this.visitAt = 0;
    this.sessionDueAt = Infinity;
    this.ladyRunning = null;
    this.ladyAt = 0; // when the Lady shower was first seen running
    this.analRunning = null;
    this.oscillationReadAt = 0; // when the toilet was last asked whether the shower oscillates
    this.ladyOnceAt = 0;
    this.lady = null; // { before, tries, written, timer, ask } while a Lady shower is followed
    // { before, on, started, check, ended, timer } while a shower started with one of the two
    // buttons for the anal shower is followed, and whether one of them is stopping it
    this.anal = null;
    this.analStopping = false;
    this.profileCounts = null; // how often each profile was chosen, as last read
    this.profilesInUse = ALL_PROFILES; // those it can be: one when it is known
    this.visitEnded = false; // the counts have not been read since
    this.warningTimer = null;
    this.durationCounts = {};
    this.stopped = false;
    this.article = null;
    this.flushModule = null;
  }

  // ---- the device's capabilities ----------------------------------------------------------

  /** Those to add to the device: not the ones the toilet has declined to answer for. */
  wantedCapabilities() {
    return SHARED_CAPABILITIES.filter(cap => this.modelHas(cap)
      && (!READ_NAMES[cap] || this.device.isOptionalReadEnabled(READ_NAMES[cap])));
  }

  /** The article number of the toilet, as the device information has it. */
  knowModel(article) {
    const text = String(article || '').trim();
    if (text && text !== '-') this.article = text;
  }

  isModel(models) {
    const article = this.article || this.value('aqc_article') || '';
    return models.some(prefix => article.startsWith(prefix));
  }

  /** Whether this toilet has a function that only some models have. True for all others. */
  modelHas(cap) {
    const only = MODEL_TILES[cap];
    if (!only) return true;
    if (!this.isModel(only.models)) return false;
    if (!only.module) return true;
    return (this.flushModule === null ? this.device.getStoreValue(FLUSH_MODULE_STORE_KEY) : this.flushModule) === true;
  }

  seatByLevel() {
    return this.isModel(SEAT_BY_LEVEL);
  }

  /** The switch that follows the level, and the level it goes back to. */
  async showSeat(level) {
    if (!this.seatByLevel() || !Number.isInteger(level)) return;
    const { device } = this;
    if (level > 0 && device.getStoreValue(SEAT_LEVEL_STORE_KEY) !== level) {
      await device.setStoreValue(SEAT_LEVEL_STORE_KEY, level)
        .catch(error => device.error('Could not store the seat heating level', errorText(error)));
    }
    await this.show(SEAT_SWITCH, level > 0);
  }

  switchSeat(on) {
    const last = this.device.getStoreValue(SEAT_LEVEL_STORE_KEY) || SEAT_LEVEL_UNKNOWN;
    return this.device.writeSessionSetting(SESSION_TILES[SEAT_LEVEL].id, on ? last : 0);
  }

  /** Whether to ask the toilet for one of its own settings. */
  hasConfig(settingId) {
    const tile = Object.entries(CONFIG_TILES).find(([, { id }]) => id === settingId);
    return !tile || this.modelHas(tile[0]);
  }

  /** Asks for the interface module of a flush, on a model that can have one. Never throws. */
  async readModule(protocol) {
    if (!this.isModel(MODEL_TILES[FLUSH].models)) return;
    await this.ask(protocol, [{
      name: 'flush_module',
      ask: () => protocol.hasFlushModule({ timeoutMs: this.timeoutMs }),
      take: connected => { this.flushModule = connected; }
    }], { yields: false });
  }

  /** Puts on the tiles only some models have where the toilet has them, and takes off the rest. */
  async fitToModel() {
    const { device } = this;
    if (this.flushModule !== null && device.getStoreValue(FLUSH_MODULE_STORE_KEY) !== this.flushModule) {
      await device.setStoreValue(FLUSH_MODULE_STORE_KEY, this.flushModule)
        .catch(error => device.error('Could not store whether the toilet has a flush module', errorText(error)));
    }
    const wanted = this.wantedCapabilities();
    for (const cap of Object.keys(MODEL_TILES)) {
      if (this.stopped) return;
      try {
        if (!device.hasCapability(cap) && wanted.includes(cap)) {
          await device.addCapability(cap);
          this.listen(cap);
        } else if (device.hasCapability(cap) && !this.modelHas(cap)) {
          await device.removeCapability(cap);
          this.listening.delete(cap);
        }
      } catch (error) {
        device.error('Could not fit a tile to the toilet model', { capabilityId: cap, message: errorText(error) });
      }
    }
  }

  /** Buttons, switches and sliders work from here on; the app's own switches get a value. */
  async start() {
    this.sessionDueAt = Date.now();
    // A warning from before a restart of the app has nothing else to clear it.
    if (typeof this.device.unsetWarning === 'function') await this.device.unsetWarning().catch(() => {});
    await this.fitToModel();
    for (const cap of SHARED_CAPABILITIES) this.listen(cap);
    await this.showSeat(this.value(SEAT_LEVEL));
    // A visit may have ended while the app was not running: see followState. A switch that could
    // not get its value back when it was moved has it waiting in the store (lib/capability-order.js).
    const waiting = (typeof this.device.getStoreValue === 'function' && this.device.getStoreValue('movingSwitches')) || {};
    for (const cap of [LADY_SESSION, LADY_ALWAYS]) {
      const value = this.value(cap);
      if (value === null || value === undefined) await this.show(cap, waiting[cap] === true);
    }
  }

  stop() {
    this.stopped = true;
    this.dropLady();
    this.dropAnal();
    if (this.warningTimer) this.device.homey.clearTimeout(this.warningTimer);
    this.warningTimer = null;
  }

  listen(cap) {
    if (this.listening.has(cap) || !this.device.hasCapability(cap)) return;
    const set = this.setterOf(cap);
    if (!set) return;
    this.device.registerCapabilityListener(cap, set);
    this.listening.add(cap);
  }

  setterOf(cap) {
    if (cap === LADY_BUTTON) return () => this.pressLady();
    if (cap === ANAL_BUTTON) return () => this.pressAnal(true);
    if (cap === FLUSH) return () => this.device.executeControlCapability(FLUSH);
    if (cap === LADY_SESSION || cap === LADY_ALWAYS) return on => this.switchLady(cap, on);
    if (cap === LIGHT) return on => this.device.writeConfigSetting('light_mode', on ? LIGHT_MODE_ON : LIGHT_MODE_OFF);
    if (ALWAYS_TILES[cap]) {
      return on => {
        if (cap === OSCILLATION_ALWAYS) this.dropAnal();
        if (cap === SEAT_ALWAYS && this.seatByLevel()) return this.device.writeSeatHeatingEverywhere(on, SEAT_LEVEL_STORE_KEY, SEAT_LEVEL_UNKNOWN);
        return this.device.writeProfileSwitchEverywhere(ALWAYS_TILES[cap].id, on);
      };
    }
    const session = SESSION_TILES[cap];
    if (session) {
      return value => {
        // Switched off by hand while a Lady shower has it: left off.
        if (cap === OSCILLATION && !value) this.dropLady();
        // Chosen by hand: nothing to put back after the anal shower.
        if (cap === OSCILLATION) this.dropAnal();
        if (cap === SEAT_SWITCH && this.seatByLevel()) return this.switchSeat(value);
        const written = this.device.writeSessionSetting(session.id, this.toWire(session, value));
        return cap === OSCILLATION ? written.then(() => this.showOscillates(value)) : written;
      };
    }
    const config = CONFIG_TILES[cap];
    if (config) return value => this.device.writeConfigSetting(config.id, this.toWire(config, value));
    return null;
  }

  toWire(tile, value) {
    if (tile.on) return value ? 1 : 0;
    // A choice this toilet does not have becomes -1, which the write turns down as out of range.
    if (tile.values) return tile.values.indexOf(value);
    return Math.round(Number(value)) - tile.offset;
  }

  fromWire(tile, wire) {
    if (tile.on) return wire !== 0;
    if (tile.values) return tile.values[wire] === undefined ? null : tile.values[wire];
    return wire + tile.offset;
  }

  value(cap) {
    return this.device.hasCapability(cap) ? this.device.getCapabilityValue(cap) : undefined;
  }

  /** Shows a value the toilet (or this app) has given. Never throws. */
  async show(cap, value) {
    if (value === null || value === undefined || this.stopped) return;
    const { device } = this;
    try {
      if (!device.hasCapability(cap)) {
        // Taken off when the toilet did not answer for it, and now it has.
        if (!READ_NAMES[cap]) return;
        await device.addCapability(cap);
        this.listen(cap);
      }
      if (device.getCapabilityValue(cap) !== value) await device.setCapabilityValue(cap, value);
    } catch (error) {
      device.error('Could not show an AquaClean value', { capabilityId: cap, message: errorText(error) });
    }
  }

  /** Takes off the tiles this toilet has not answered for, three times in a row, ever. */
  async hideUnanswered() {
    for (const [cap, name] of Object.entries(READ_NAMES)) {
      if (this.stopped) return;
      const value = this.value(cap);
      if (value !== null || this.device.isOptionalReadEnabled(name)) continue;
      this.device.log('This toilet does not have it: taking the tile off', { capabilityId: cap, request: name });
      await this.device.removeCapability(cap).then(() => this.listening.delete(cap)).catch(error => {
        this.device.error('Could not take off a tile this toilet does not have', { capabilityId: cap, message: errorText(error) });
      });
    }
  }

  // ---- reading ----------------------------------------------------------------------------

  /** A command, a write or anything else is waiting for the connection. */
  mustYield() {
    const { device } = this;
    return this.stopped || device._controlRequestsWaiting > 0 || device._idleWaiters.length > 0;
  }

  /**
   * Asks a row of questions a toilet may not know: [{ name, ask, take }]. Refusals are
   * counted against the question. False when the row was cut short. Never throws: what a
   * lost connection means is for the status read that follows to say.
   */
  async ask(protocol, questions, { yields = true } = {}) {
    const { device } = this;
    for (const { name, ask, take } of questions) {
      if (!device.isOptionalReadEnabled(name)) continue;
      if (yields && this.mustYield()) return false;
      try {
        const read = await this.tryOptionalRead(protocol, ask);
        device.clearOptionalReadThrew(name);
        await device.noteOptionalRead(name, read.ok, read.error);
        if (read.ok) take(read.value);
      } catch (error) {
        device.log('Reading a row of AquaClean values stopped', { request: name, message: errorText(error) });
        if (error && error.code !== 'AQUACLEAN_REFRESH_PREEMPTED') device.markOptionalReadThrew(name, error);
        return false;
      }
    }
    return true;
  }

  within(setting, value) {
    if (Number.isInteger(value) && value >= setting.min && value <= setting.max) return value;
    const error = new Error(`AquaClean setting ${setting.id} read ${value}, outside ${setting.min} to ${setting.max}.`);
    error.code = 'AQUACLEAN_UNEXPECTED_ANSWER';
    throw error;
  }

  /** The values of the visit: { complete, values: { [setting id]: wire value } }. */
  async readSession(protocol) {
    const values = {};
    const complete = await this.ask(protocol, Object.entries(SESSION_TILES).filter(([cap]) => (
      this.modelHas(cap) && !(cap === SEAT_SWITCH && this.seatByLevel())
    )).map(([, { setting }]) => ({
      name: `session_${setting.id}`,
      ask: async () => this.within(setting, await protocol.getSessionSetting(setting.id, { timeoutMs: this.timeoutMs })),
      take: value => { values[setting.id] = value; }
    })));
    if (complete && this.ladyDependsOnProfile()) await this.readProfileInUse(protocol);
    return { complete, values };
  }

  // ---- which profile is in use ------------------------------------------------------------------

  /** Asks how often each profile was chosen. Never throws. */
  async readProfileInUse(protocol) {
    const counters = {};
    await this.ask(protocol, Object.keys(PROFILE_COUNTERS).map(index => ({
      name: `stat_${index}`,
      ask: async () => (await protocol.getStatisticCounter(Number(index), { timeoutMs: this.timeoutMs })).value,
      take: value => { counters[index] = value; }
    })));
    this.noteProfiles(counters);
  }

  /**
   * The profile that was chosen since the last time is the one in use, until the visit is
   * over: then the toilet goes back to its base settings. Two chosen between two readings
   * leaves it open which came last, so both are kept.
   */
  noteProfiles(counters) {
    const indexes = Object.keys(PROFILE_COUNTERS);
    if (!indexes.every(index => Number.isInteger(counters[index]))) return;
    const before = this.profileCounts;
    this.profileCounts = Object.fromEntries(indexes.map(index => [index, counters[index]]));
    // What was chosen after the last reading of a visit that is over was for that visit.
    const over = this.visitEnded && this.seated !== true;
    this.visitEnded = false;
    if (!before || over) {
      if (this.seated !== true) this.profilesInUse = [0];
      return;
    }
    const chosen = indexes.filter(index => counters[index] > before[index]).map(index => PROFILE_COUNTERS[index]);
    if (chosen.length) this.profilesInUse = chosen;
  }

  ladyProfiles() {
    return this.device.getStoreValue(LADY_PROFILES_STORE_KEY) || {};
  }

  /** Whether some profiles want the oscillation and others do not. */
  ladyDependsOnProfile() {
    const wanted = ALL_PROFILES.filter(profile => this.ladyInProfile(profile)).length;
    return wanted > 0 && wanted < ALL_PROFILES.length;
  }

  ladyInProfile(profile) {
    return this.ladyProfiles()[profile] === true;
  }

  /** Counts from the next Lady shower on, like the other settings of a profile. */
  async setLadyInProfile(profile, on) {
    if (on) this.warn(); else this.clearWarning();
    await this.device.setStoreValue(LADY_PROFILES_STORE_KEY, { ...this.ladyProfiles(), [profile]: on });
  }

  /** The base setting an "Always" tile shows, and what is asked of the toilet for it. */
  baseSettingOf({ setting, level }) {
    return level && this.seatByLevel() ? level : setting;
  }

  /** What the "Always" tiles show: { [setting id]: wire value } of the base settings. */
  async readBase(protocol) {
    const values = {};
    const settings = Object.entries(ALWAYS_TILES).filter(([cap]) => this.modelHas(cap)).map(([, tile]) => this.baseSettingOf(tile));
    await this.ask(protocol, settings.map(setting => ({
      name: `base_${setting.id}`,
      ask: async () => this.within(setting, await protocol.getProfileSetting(setting.id, 0)),
      take: value => { values[setting.id] = value; }
    // Part of the settings read, which is hours from the next one: a few short questions.
    })), { yields: false });
    return values;
  }

  isSessionReadDue(now = Date.now()) {
    return !this.stopped && !this.lady && now >= this.sessionDueAt;
  }

  /** After a write to a profile the next visit's values may be others. */
  sessionChanged() {
    if (this.sessionDueAt === Infinity) this.sessionDueAt = Date.now() + 1000;
  }

  /** One reading of the visit's values, in a connection of its own or the one that is open. */
  async refreshSession() {
    const now = Date.now();
    this.sessionDueAt = this.seated ? now + SESSION_INTERVAL_MS : Infinity;
    if (this.seated && now < this.visitAt + SESSION_RECHECK_MS) this.sessionDueAt = this.visitAt + SESSION_RECHECK_MS;
    let result;
    try {
      result = await this.device.runProtocolOperation({
        keepWarm: false,
        taskLabel: 'read the values of this visit',
        task: protocol => this.readSession(protocol)
      });
    } catch (error) {
      this.sessionDueAt = Date.now() + SESSION_INTERVAL_MS;
      throw error;
    }
    if (!result.complete) this.sessionDueAt = Math.min(this.sessionDueAt, Date.now() + 5000);
    await this.showSession(result.values);
    await this.hideUnanswered();
  }

  async showSession(values) {
    const odourBefore = this.value(ODOUR);
    for (const [cap, tile] of Object.entries(SESSION_TILES)) {
      const wire = values[tile.setting.id];
      if (wire === undefined) continue;
      // While a Lady shower runs the oscillation is what this app is working on.
      if (cap === OSCILLATION && this.ladyRunning) continue;
      await this.show(cap, this.fromWire(tile, wire));
      if (cap === OSCILLATION) await this.showOscillates(wire !== 0);
    }
    await this.showSeat(values[SESSION_TILES[SEAT_LEVEL].setting.id]);
    const odour = values[SESSION_TILES[ODOUR].setting.id];
    if (odour === undefined || this.stopped) return;
    await this.device.followOdourSwitch(odour !== 0, odourBefore).catch(error => {
      this.device.error('Could not follow the odour extraction switch', errorText(error));
    });
  }

  async showBase(values) {
    for (const [cap, tile] of Object.entries(ALWAYS_TILES)) {
      const { id } = this.baseSettingOf(tile);
      if (values[id] !== undefined) await this.show(cap, values[id] !== 0);
    }
  }

  /** Settings of the toilet itself: { [setting id]: wire value }. */
  async showConfig(config) {
    for (const [cap, tile] of Object.entries(CONFIG_TILES)) {
      const wire = config[tile.id];
      if (Number.isInteger(wire)) await this.show(cap, this.fromWire(tile, wire));
    }
    if (Number.isInteger(config.light_mode)) await this.show(LIGHT, config.light_mode === LIGHT_MODE_ON);
  }

  // ---- counters and facts -------------------------------------------------------------------

  /**
   * The toilet's own counters, after the ones the device has read already
   * ({ [index]: value }), and how long the uses lasted where a counter has moved:
   * { complete, values: { [capability]: value } }.
   */
  async readStatistics(protocol, known) {
    const counters = { ...known };
    const values = {};
    const complete = await this.ask(protocol, Object.values(COUNTER_TILES)
      .filter(({ index }) => counters[index] === undefined)
      .map(({ index }) => ({
        name: `stat_${index}`,
        ask: async () => (await protocol.getStatisticCounter(index, { timeoutMs: this.timeoutMs })).value,
        take: value => { counters[index] = value; }
      })));
    for (const [cap, { index, seconds }] of Object.entries(COUNTER_TILES)) {
      if (counters[index] !== undefined) values[cap] = seconds ? Math.round(counters[index] / 3600) : counters[index];
    }
    this.noteProfiles(counters);
    if (!complete) return { complete, values };

    const all = await this.ask(protocol, Object.entries(DURATION_COUNTERS)
      .filter(([timer, index]) => counters[index] !== undefined && this.durationCounts[timer] !== counters[index])
      .map(([timer, index]) => ({
        name: `duration_${timer}`,
        ask: async () => newestDurations(
          await protocol.getStatisticDurations(Number(timer), 0, { timeoutMs: this.timeoutMs }),
        ),
        take: result => {
          this.durationCounts[timer] = counters[index];
          if (!result) return;
          for (const [cap, tile] of Object.entries(DURATION_TILES)) {
            if (tile.timer === Number(timer)) values[cap] = result[tile.what];
          }
        }
      })));
    return { complete: all, values };
  }

  async showStatistics(values) {
    for (const [cap, value] of Object.entries(values)) await this.show(cap, value);
    await this.hideUnanswered();
  }

  /** What the toilet says about itself, as the texts of the settings page ('-' is unknown). */
  async showInformation({ descale, labels }) {
    const text = value => (value && value !== '-' ? value : null);
    const facts = {
      aqc_descaling_count: descale ? descale.numberOfDescaleCycles : null,
      aqc_last_descaling: text(labels.info_last_descale),
      aqc_showers_until_unlock: descale ? descale.showerCyclesUntilConfirmation : null,
      aqc_model: text(labels.info_model),
      aqc_firmware: text(labels.info_firmware),
      aqc_serial: text(labels.info_serial_number),
      aqc_article: text(labels.info_sap_number),
      aqc_production_date: text(labels.info_production_date),
      aqc_commissioning_date: text(labels.info_initial_operation_date)
    };
    for (const [cap, value] of Object.entries(facts)) await this.show(cap, value);
  }

  // ---- what the toilet is doing -------------------------------------------------------------

  /** Every status the toilet gives, live or full. Never throws and waits for nothing. */
  followState(state) {
    if (!state || this.stopped) return;
    if (state.userIsSitting === true && this.seated !== true) {
      this.seated = true;
      this.visitAt = Date.now();
      this.sessionDueAt = Date.now();
    } else if (state.userIsSitting === false && this.seated !== false) {
      if (this.seated === true) {
        this.sessionDueAt = Date.now() + SESSION_AFTER_VISIT_MS;
        this.device._statisticsDue = true;
        this.visitEnded = true;
        this.profilesInUse = [0];
      }
      this.seated = false;
      // The visit is over, or ended while the app was not running.
      if (this.value(LADY_SESSION) === true) this.show(LADY_SESSION, false);
    }
    if (state.ladyShowerIsRunning === true || state.ladyShowerIsRunning === false) {
      const before = this.ladyRunning;
      this.ladyRunning = state.ladyShowerIsRunning;
      if (this.ladyRunning && before !== true) this.ladyAt = Date.now();
      // Not on a toilet that has not answered for the oscillation: there the tile goes.
      if (!this.ladyRunning && typeof this.value(OSCILLATION) === 'boolean') this.show(LADY_OSCILLATES, false);
      if (this.ladyRunning && before !== true) this.ladyStarted();
      else if (!this.ladyRunning && before === true) this.ladyEnded();
    }
    if (state.analShowerIsRunning === true || state.analShowerIsRunning === false) {
      const started = state.analShowerIsRunning && this.analRunning !== true;
      this.analRunning = state.analShowerIsRunning;
      const oscillates = this.value(OSCILLATION);
      // The toilet leaves the oscillation as it is when this shower starts.
      if (typeof oscillates === 'boolean' && (started || !this.analRunning)) this.show(ANAL_OSCILLATES, started && oscillates);
      if (started) this.analStarted();
      else if (!this.analRunning) this.analEnded();
    }
  }

  // ---- whether the shower that runs oscillates --------------------------------------------------

  /**
   * One oscillation for both showers, and a tile for each. When the Lady shower starts the
   * toilet switches it off within a second, so what was on before does not count until then.
   */
  async showOscillates(on) {
    if (this.analRunning) await this.show(ANAL_OSCILLATES, on);
    if (!this.ladyRunning || (on && Date.now() - this.ladyAt < LADY_DELAY_MS)) return;
    await this.show(LADY_OSCILLATES, on);
  }

  /**
   * One question in the connection of a status read, while a shower runs: the arrow keys
   * of the remote control switch the oscillation as well. Never throws.
   */
  async readOscillates(session) {
    if (this.stopped || !(this.ladyRunning || this.analRunning) || this.value(OSCILLATION) === undefined) return;
    if (!session || !session.protocol || session.preempted || session.ready === false) return;
    const now = Date.now();
    if ((this.ladyRunning && now - this.ladyAt < LADY_DELAY_MS) || now - this.oscillationReadAt < OSCILLATION_READ_MS) return;
    this.oscillationReadAt = now;
    const { setting } = SESSION_TILES[OSCILLATION];
    let on;
    await this.ask(session.protocol, [{
      name: READ_NAMES[OSCILLATION],
      ask: async () => this.within(setting, await session.protocol.getSessionSetting(setting.id, { timeoutMs: this.timeoutMs })),
      take: value => { on = value !== 0; }
    }]);
    if (on === undefined) return;
    if (!this.ladyRunning) await this.show(OSCILLATION, on);
    await this.showOscillates(on);
  }

  // ---- the oscillating Lady shower ------------------------------------------------------------

  wantsLady() {
    return Date.now() - this.ladyOnceAt < LADY_ONCE_MS
      || this.value(LADY_SESSION) === true || this.value(LADY_ALWAYS) === true;
  }

  ladyStarted() {
    const wanted = this.wantsLady() || ALL_PROFILES.every(profile => this.ladyInProfile(profile));
    if (wanted || this.ladyDependsOnProfile()) this.followLady(LADY_DELAY_MS, !wanted);
  }

  ladyEnded() {
    const { lady } = this;
    this.dropLady();
    this.ladyOnceAt = 0;
    // The toilet puts its own value back; one that was off before is switched off again,
    // so the next shower does not oscillate for someone who has it off.
    if (lady && lady.written && lady.before === false) this.writeOscillation(false);
    else if (lady && lady.written) this.sessionChanged();
    if (this.anal && this.anal.ended) this.restoreAnal();
  }

  /** ask: only if the profile in use wants it, which the toilet is asked when it is time. */
  followLady(delay, ask = false) {
    this.dropLady();
    this.lady = { before: this.value(OSCILLATION), tries: 0, written: false, timer: null, ask };
    this.lady.timer = this.device.homey.setTimeout(() => this.oscillateLady(), delay);
  }

  dropLady() {
    if (this.lady && this.lady.timer) this.device.homey.clearTimeout(this.lady.timer);
    this.lady = null;
  }

  async oscillateLady() {
    const { lady } = this;
    if (!lady || !this.ladyRunning) return;
    lady.timer = null;
    lady.tries += 1;
    const still = () => this.lady === lady && this.ladyRunning;
    const on = await this.writeOscillation(true, still, !lady.ask ? undefined : async protocol => {
      await this.readProfileInUse(protocol);
      lady.ask = false;
      lady.unwanted = !this.profilesInUse.every(profile => this.ladyInProfile(profile));
      return !lady.unwanted;
    });
    if (on) lady.written = true;
    if (lady.unwanted) {
      if (this.lady === lady) this.dropLady();
      return;
    }
    // The shower may have ended meanwhile, before it was known that this app had written.
    if (this.lady !== lady) {
      if (on && !this.ladyRunning && lady.before === false) this.writeOscillation(false);
      return;
    }
    if (lady.tries < LADY_TRIES) lady.timer = this.device.homey.setTimeout(() => this.oscillateLady(), LADY_CHECK_MS);
  }

  /** Switches the oscillation of the visit, if it is not so already. True when it was done. */
  async writeOscillation(on, still = () => true, wanted = null) {
    const { setting } = SESSION_TILES[OSCILLATION];
    const { device } = this;
    try {
      const written = await device.runProtocolOperation({
        // Not what someone just pressed in Homey: the remote control gets the toilet back.
        keepWarm: false,
        taskLabel: `oscillation ${on ? 'on' : 'off'}`,
        task: async protocol => {
          if (!still() || (wanted && !(await wanted(protocol)))) return false;
          const now = await this.tryOptionalRead(protocol,
            () => protocol.getSessionSetting(setting.id, { timeoutMs: this.timeoutMs }));
          if (now.ok && now.value === (on ? 1 : 0)) return true;
          if (!still()) return false;
          await protocol.setSessionSetting(setting.id, on ? 1 : 0);
          return true;
        }
      });
      if (written) {
        await this.show(OSCILLATION, on);
        await this.showOscillates(on);
      }
      return written === true;
    } catch (error) {
      device.error('Could not switch the oscillation', { on, message: errorText(error) });
      return false;
    }
  }

  /** The button: a start and stop button like "Lady shower"; one that runs without gets it. */
  async pressLady() {
    if (this.ladyRunning && (!this.lady || this.lady.ask)) {
      this.followLady(0);
      return;
    }
    if (!this.ladyRunning) this.ladyOnceAt = Date.now();
    try {
      await this.device.executeControlCapability('aquaclean_button_lady_shower');
      if (this.ladyOnceAt) this.ladyOnceAt = Date.now();
    } catch (error) {
      this.ladyOnceAt = 0;
      throw error;
    }
  }

  // ---- the two buttons of the anal shower ----------------------------------------------------
  //
  // "Anal shower" starts it without the oscillation and "Oscillating anal shower" with it,
  // whatever the switch says. The toilet leaves the oscillation as it is when this shower
  // starts, so it is written just before, and put back when the shower has ended. The remote
  // control and the Flow cards start it as the switch says.

  /** Start and stop buttons, both. One that runs without the oscillation gets it from the second. */
  async pressAnal(on) {
    const { device } = this;
    if (this.analRunning && !this.analStopping) {
      if (on && this.value(OSCILLATION) === false) {
        this.followAnal(true, false);
        await this.writeOscillation(true, () => this.analRunning === true);
        return;
      }
      await device.executeControlCapability(PLAIN_ANAL_BUTTON);
      this.analStopping = this.analRunning === true;
      return;
    }
    this.analStopping = false;
    if (!device.isOptionalReadEnabled(READ_NAMES[OSCILLATION])) {
      await device.executeControlCapability(PLAIN_ANAL_BUTTON); // a toilet without the oscillation
      return;
    }
    if (this.ladyRunning) {
      // The toilet has its own hands on the oscillation until the Lady shower has ended.
      this.followAnal(on, undefined, true);
      await device.executeControlCapability(PLAIN_ANAL_BUTTON);
      return;
    }
    await device.executeControlCapability(PLAIN_ANAL_BUTTON, protocol => this.prepareAnal(protocol, on));
  }

  /** In the connection of the command, before it. A toilet that declines gets the command all the same. */
  async prepareAnal(protocol, on) {
    const { setting } = SESSION_TILES[OSCILLATION];
    const now = await this.tryOptionalRead(protocol,
      () => protocol.getSessionSetting(setting.id, { timeoutMs: this.timeoutMs }));
    if (!now.ok || (now.value !== 0 && now.value !== 1)) return;
    this.followAnal(on, now.value === 1);
    if ((now.value === 1) !== on) {
      const written = await this.tryOptionalRead(protocol, () => protocol.setSessionSetting(setting.id, on ? 1 : 0));
      if (!written.ok) return;
    }
    await this.show(OSCILLATION, on);
  }

  /** The Stop button: the shower is reported until the arm is in, and a press before that starts a new one. */
  stopPressed() {
    this.analStopping = this.analRunning === true;
  }

  /** check: what the oscillation was is not known yet, and it is written once the shower runs. */
  followAnal(on, before, check = false) {
    const { anal } = this;
    this.dropAnal();
    this.anal = {
      on, check, before: anal && !anal.check ? anal.before : before, started: this.analRunning === true, ended: false, timer: null
    };
    if (!this.anal.started) this.anal.timer = this.device.homey.setTimeout(() => this.analNotSeen(), ANAL_START_MS);
  }

  dropAnal() {
    if (this.anal && this.anal.timer) this.device.homey.clearTimeout(this.anal.timer);
    this.anal = null;
  }

  analStarted() {
    const { anal } = this;
    if (!anal) return;
    anal.started = true;
    if (anal.timer) this.device.homey.clearTimeout(anal.timer);
    anal.timer = anal.check ? this.device.homey.setTimeout(() => this.checkAnal(), LADY_DELAY_MS) : null;
  }

  async checkAnal() {
    const { anal } = this;
    if (!anal) return;
    anal.timer = null;
    const { setting } = SESSION_TILES[OSCILLATION];
    await this.writeOscillation(anal.on, () => this.anal === anal && this.analRunning === true, async protocol => {
      const now = await this.tryOptionalRead(protocol,
        () => protocol.getSessionSetting(setting.id, { timeoutMs: this.timeoutMs }));
      if (now.ok) Object.assign(anal, { before: now.value === 1, check: false });
      return now.ok;
    });
  }

  analEnded() {
    this.analStopping = false;
    const { anal } = this;
    if (!anal || !anal.started) return;
    // Whoever it was has left: the toilet has the next visit's own values ready.
    if (this.seated === false) this.dropAnal();
    // Written during a Lady shower it would oscillate: when that has ended (ladyEnded).
    else if (this.ladyRunning) anal.ended = true;
    else this.restoreAnal();
  }

  /** Nobody was seated, or the toilet did not start for another reason. */
  async analNotSeen() {
    const { anal } = this;
    if (!anal) return;
    anal.timer = null;
    try {
      await this.device.refreshStatus();
    } catch (error) {
      this.device.log('Could not ask whether the shower started', errorText(error));
    }
    if (this.anal === anal && !anal.started) this.restoreAnal();
  }

  restoreAnal() {
    const { anal } = this;
    this.dropAnal();
    if (anal && typeof anal.before === 'boolean' && anal.before !== anal.on) {
      this.writeOscillation(anal.before, () => !this.anal && !this.ladyRunning);
    }
  }

  async switchLady(cap, on) {
    if (cap === LADY_ALWAYS) { if (on) this.warn(); else this.clearWarning(); }
    if (!this.ladyRunning) return;
    if (on) {
      if (!this.lady || this.lady.ask) this.followLady(0);
      return;
    }
    const other = cap === LADY_ALWAYS ? LADY_SESSION : LADY_ALWAYS;
    if (!this.lady || this.value(other) === true) return;
    this.dropLady();
    await this.writeOscillation(false);
  }

  /** Geberit's warning about germs, on the device page until it has been read or the switch is off. */
  warn() {
    const { device } = this;
    if (typeof device.setWarning !== 'function') return;
    const failed = error => device.error('Could not show the warning', errorText(error));
    const text = ['warning.lady_oscillation', 'warning.lady_oscillation_keys'].map(key => translate(device.homey, key)).join('\n\n');
    Promise.resolve(device.setWarning(text)).catch(failed);
    if (this.warningTimer) device.homey.clearTimeout(this.warningTimer);
    this.warningTimer = device.homey.setTimeout(() => this.clearWarning(), WARNING_MS);
  }

  clearWarning() {
    if (!this.warningTimer) return;
    const { device } = this;
    device.homey.clearTimeout(this.warningTimer);
    this.warningTimer = null;
    Promise.resolve(device.unsetWarning()).catch(error => device.error('Could not clear the warning', errorText(error)));
  }
}

module.exports = {
  ProxyTiles,
  SHARED_CAPABILITIES,
  TILE_ORDER,
  displayOrder,
  pairingOrder,
  BUTTON_ORDER,
  SWITCH_ORDER,
  CAPABILITY_ICON_VERSION,
  wireLevel,
  shownLevel,
  SESSION_TILES,
  CONFIG_TILES,
  ALWAYS_TILES,
  MODEL_TILES,
  COUNTER_TILES,
  DURATION_TILES,
  READ_NAMES,
  newestDurations
};
