'use strict';

// Homey client for the Geberit AquaClean bridge by barloew:
// https://github.com/barloew/geberit-aquaclean-bridge-for-esp (MIT).
// The bridge firmware does the Bluetooth and Geberit-protocol work and exposes the
// toilet over the ESPHome native API; this device only consumes that API and maps the
// entities onto Homey capabilities (lib/bridge-entities.js, lib/entity-map.js). The
// connection itself is lib/bridge-link.js.

const crypto = require('node:crypto');
const Homey = require('homey');
const { BridgeLink } = require('../../lib/bridge-link');
const { patchEsphomeMessageIds } = require('../../lib/esphome-patch');
const { translate } = require('../../lib/i18n');
const { SPECS, CONTROL_KINDS, matchEntities, TABLE } = require('../../lib/entity-map');
const { isCapability, storedCap, DERIVED_KINDS } = require('../../lib/bridge-entities');
const {
  parseRawStatus, seatedOf, lightReported, statusValue, SEATED_INDEX,
} = require('../../lib/bridge-status');
const optionTable = require('../../lib/bridge-options');
const { faultOf, describeFault } = require('../../lib/bridge-faults');
const bridgeTexts = require('../../lib/bridge-texts');
const { sessionSummary } = require('../../lib/bridge-report');
const { commandGate } = require('../../lib/bridge-gates');
const users = require('../../lib/bridge-users');
const service = require('../../lib/bridge-service');
const {
  cleanEncryptionKey, isValidEncryptionKey, linkErrorCode, linkErrorMessage, invalidKeyMessage,
} = require('../../lib/bridge-errors');

const SPEC_BY_CAP = new Map(SPECS.map((s) => [s.cap, s]));
// The specs that are Homey capabilities; the Flow-only ones (the profile buttons, the
// remote control's button event) have an entity and Flow cards but no capability.
const CAPABILITY_SPECS = SPECS.filter(isCapability);
// The text sensor the toilet's fault is read from, and Homey's own alarm for it.
const FAULT_CAP = 'aqc_last_error';
const PROBLEM_CAP = 'alarm_problem';

// Why a command was not sent, when it is something the user can put right: the code of
// the error (set here and by lib/bridge-link.js) and the locale key that words it.
const COMMAND_CAUSE_KEYS = Object.freeze({
  text_too_short: 'error.bridge.text_too_short', // {{min}}
  text_too_long: 'error.bridge.text_too_long',   // {{max}}
  bad_time: 'error.bridge.bad_time',             // {{value}}
  no_option: 'error.bridge.no_option',           // {{option}}
  gone: 'error.bridge.entity_unavailable',
});

// Day counters (kind 'daycount'), keyed by the lifetime total they are derived from.
const DAY_COUNTERS = SPECS.filter((s) => s.kind === 'daycount');
const DAY_COUNTER_BY_SOURCE = new Map(DAY_COUNTERS.map((s) => [s.from, s]));
// What the device works out itself goes and comes with the capability it is derived from
// (`from`): a day counter with its lifetime total, the odor status with the odor button.
const DEPENDENTS = SPECS.filter((s) => DERIVED_KINDS.has(s.kind) && s.from);
const DEPENDENTS_BY_SOURCE = new Map();
for (const spec of DEPENDENTS) {
  if (!DEPENDENTS_BY_SOURCE.has(spec.from)) DEPENDENTS_BY_SOURCE.set(spec.from, []);
  DEPENDENTS_BY_SOURCE.get(spec.from).push(spec);
}
const DAY_STORE_KEY = 'dayCounts';
const DAY_CHECK_MS = 5 * 60 * 1000;
// The seat sensor that times a visit, for the "visit lasted longer than" card.
const VISIT_CAP = 'aqc_user_present';
// A visit timed live survives a reconnect only if the bridge was away this briefly.
const SHORT_DROP_MS = 60 * 1000;
// The toilet's raw status text, which says more reliably than the firmware's own sensor
// whether someone is seated (see "who is seated").
const STATUS_CAP = 'aqc_raw_status';
// The orientation light's switch and its activation mode, which the switch follows on a
// toilet that does not report whether the light is lit (see "the orientation light").
// The ids number the positions of the bridge's list: Off, On, then what differs per model.
const LIGHT_CAP = 'aqc_orientation_light';
const LIGHT_MODE_CAP = 'aqc_light_activation';
const LIGHT_MODE_OFF = 'mode_1';
const LIGHT_MODE_ON = 'mode_2';
// After the mode switched the light, how long a mode that says the opposite waits: a read
// that was already under way can report the old mode for a moment (3 s on 2026-12-23).
const LIGHT_SETTLE_MS = 5000;
// How long a value of the firmware's seat sensor waits for the raw status to speak,
// while the bridge lists a raw status that has not given a seat value: until the raw
// status has reported at all in a session (every entity does when a session starts,
// if only to say that it has no value), and after a change of the sensor later on.
const PRESENCE_START_WAIT_MS = 15 * 1000;
const PRESENCE_WAIT_MS = 5000;
// "Odor extraction running", which the device works out (see below), and what it is
// worked out from: the session's switch, the toilet's run-on setting and the button.
const ODOR_CAP = 'aqc_odor_running';
const ODOR_SWITCH_CAP = 'aqc_odor';
const ODOR_RUN_ON_CAP = 'aqc_odor_run_on';
const ODOR_BUTTON_CAP = 'aqc_odor_toggle';
const ODOR_TODAY_CAP = 'aqc_odour_today';
const ODOR_STORE_KEY = 'odorRunOn';
// The remote control's keys (an event entity), and the event of a short press of its
// odor extraction key, on a firmware that knows that key.
const REMOTE_CAP = 'aqc_remote_button';
const ODOR_KEY_EVENT = 'odor_extraction';
const ODOR_RUN_ON_SETTING = 'odor_run_on_seconds';
const DEFAULT_ODOR_RUN_ON_SECONDS = 120;
// Device store: the address and key this device last had a session with (the key as a
// fingerprint), so a bridge that hangs is not mistaken for a wrong key.
const LINK_PROOF_KEY = 'linkProof';
// The device setting that keeps the bridge's time zone equal to Homey's.
const TIME_ZONE_SETTING = 'sync_timezone';

// Capabilities the toilet has no entity for (see "capabilities per toilet" below).
const CAP_STORE_KEY = 'capabilities';
// The capability that tells the firmware has identified the toilet: only then does its
// list of entities say what this toilet has.
const MODEL_CAP = 'aqc_model';
// A session must have run this long, undisturbed, before capabilities are removed. The
// firmware restarts once after it first learns the model, with another list of entities.
const PRUNE_DELAY_MS = 3 * 60 * 1000;
// A listing with fewer matches than this is not trusted to remove anything.
const PRUNE_MIN_BOUND = 20;
// How long after a session starts the device logs which capabilities got a value, and
// notes whether the bridge knew the toilet model from the start of the session.
const VALUE_CHECK_MS = 30 * 1000;

// The bridge's own sensor for its Bluetooth link to the toilet.
const TOILET_CAP = 'aqc_toilet_connected';
// The switch that makes the next key capture look like a keyboard, for an Android device.
const ANDROID_CAP = 'aqc_capture_android';
// The switch that hides the maintenance functions again (it cannot show them).
const MAINTENANCE_CAP = 'aqc_maintenance_mode';
// The button of a firmware that has one for leaving maintenance (OWN_BUILD_SPECS).
const MAINTENANCE_EXIT_CAP = service.MAINTENANCE_EXIT_CAP;
// The bridge must have been without the toilet this long before the device shows a
// warning: after a restart of the bridge the link takes a few seconds to come up.
const TOILET_WARNING_DELAY_MS = 20 * 1000;
// Homey must have been without the bridge this long before the "connection lost" Flow
// trigger fires. The link retries every 15 s, and the firmware restarts on purpose now
// and then (after it has learned the toilet model, after an update), so a drop shorter
// than this is not news. The same limit as SHORT_DROP_MS, for the same reason.
const LINK_LOST_AFTER_MS = 60 * 1000;

// Homey's discovery sets a device available by itself once onDiscoveryAvailable has
// resolved. This long after a discovery callback the device says again what it is.
const AVAILABILITY_ASSERT_MS = 1000;
// An adjustment of the lid opening angle that was started and never saved is forgotten
// after this long: the firmware's maintenance window, after which the bridge accepts
// no "save" any more without a new long press at the toilet.
const LID_FORGET_MS = 60 * 60 * 1000;
// Device store: the host setting under which this device talks to another bridge than
// the one it was paired with (see "following the bridge's address").
const FOREIGN_STORE_KEY = 'foreignHost';

const macOf = (value) => String(value === null || value === undefined ? '' : value).replace(/[^0-9a-f]/gi, '').toLowerCase();
const isMac = (value) => /^[0-9a-f]{12}$/.test(String(value));
const isIpAddress = (value) => /^\d{1,3}(\.\d{1,3}){3}$/.test(value) || (value.includes(':') && /^[0-9a-f:.]+$/i.test(value));

class BridgeDevice extends Homey.Device {

  async onInit() {
    patchEsphomeMessageIds((message) => this.log(message));
    this._entityByCapability = new Map(); // cap -> bridge entity of the current session
    this._session = null;                 // the current bridge session, null while away
    this._report = null;                  // how its entities matched (lib/entity-map.js)
    this._listening = new Set();          // caps with a capability listener registered
    // Three things are kept apart per capability (see _applyState):
    this._lastValue = new Map();          // cap -> the last REAL value since this device connected: the baseline of the Flow triggers
    this._seen = new Set();               // caps that got a real value on the current bridge connection
    this._reported = new Map();           // cap -> what the bridge says now, in this session; null for "no value yet"
    this._keyEvents = new Map();          // key sensor cap -> states it reported in this session
    this._sittingSince = null;            // start of a visit seen live, for its duration
    this._linkCause = null;               // why the bridge cannot be reached: { code, message }, null when unknown
    this._awayText = null;                // the "unavailable" text that is showing; null with a session
    this._linkTarget = null;              // { host, port } the current link connects to
    this._linkLost = false;               // "connection lost" has fired and "restored" has not yet
    // { address } Homey's mDNS discovery last gave for this bridge. Homey may report it
    // before onInit has run, so one that is there already is kept.
    this._discovered = this._discovered || null;
    this._hostOverride = null;            // { for, address }: that address, used in place of the host setting `for`
    this._foreignHost = this.getStoreValue(FOREIGN_STORE_KEY) || null;
    this._toiletWarned = false;           // the "no connection to the toilet" warning is due
    this._warningKey = null;              // the locale key of the warning that is showing
    this._lidRoutine = null;              // the lid opening angle adjustment that is open: { since, abandoned }
    this._lastStateAt = null;             // when the bridge last reported a state
    this._timezoneEntity = null;          // the bridge's time zone select in this session, if it lists one
    this._status = null;                  // the toilet's raw status of this session, parsed (lib/bridge-status.js)
    this._presenceTimer = null;           // a value of the firmware's seat sensor is waiting for the raw status
    this._resetPresence();                // which of the two says who is seated: see "who is seated"
    this._linkProof = this.getStoreValue(LINK_PROOF_KEY) || null;
    // A warning from before an app restart has nothing to clear it otherwise.
    this.unsetWarning().catch(() => {});
    this._loadCapState();
    await this._ensureCapabilities();
    await this._initDayCounters();
    this._initOdor();
    this._registerCapabilityListeners();
    this._ready = true;
    this._connect();
    this._followDiscovery(); // an address mDNS gave while this was starting up
  }

  // A bridge paired on an older app version lacks the capabilities added since. Add
  // them, so an app update reaches devices that already exist. Not the ones this
  // device removed because the toilet has no entity for them: those come back when
  // their entity is listed.
  async _ensureCapabilities() {
    for (const spec of CAPABILITY_SPECS) {
      if (this.hasCapability(spec.cap) || this._capState.pruned.has(spec.cap)) continue;
      await this.addCapability(spec.cap)
        .catch((err) => this.error('addCapability', spec.cap, err.message));
    }
  }

  // ---- capabilities per toilet ---------------------------------------------------------
  //
  // The firmware lists only the entities the toilet model has (and the maintenance ones
  // only while maintenance is switched on), so on any one toilet some capabilities never
  // get an entity. They would sit in the device as empty tiles for ever.
  //
  // Removing a capability deletes its Insights history in Homey, so this is deliberately
  // conservative. A capability is removed only when all of this holds:
  //   - it never had an entity on this device (the 'seen' list in the device store) and
  //     holds no value;
  //   - the firmware had identified the toilet when the session started (the model
  //     sensor has a value from the first states on), so its list of entities is the
  //     toilet's. A fresh bridge lists only what every model has, learns the model after
  //     its first contact with the toilet and then restarts with the full list: a model
  //     that turns up later in a session says that this session's list is about to change;
  //   - the session listed a sane number of known entities and has been up, undisturbed,
  //     for PRUNE_DELAY_MS.
  // A capability that ever had an entity therefore stays for good, with its history. A
  // removed one is remembered in the store and added again the moment its entity is
  // listed. A day counter goes and comes with the lifetime total it is derived from, and
  // the odor status the device works out with the odor button.
  //
  // "For good" means: for the toilet the list was kept for. When the Pairing repair view
  // sends the bridge to another toilet, or has it find out the toilet's functions again,
  // the list starts again (_restartSeen), so what only the previous toilet had goes too.

  _loadCapState() {
    const stored = this.getStoreValue(CAP_STORE_KEY) || {};
    const list = (v) => new Set(Array.isArray(v) ? v.filter((cap) => SPEC_BY_CAP.has(cap)) : []);
    // restarted: the 'seen' list was started again and no session has begun since.
    this._capState = { seen: list(stored.seen), pruned: list(stored.pruned), restarted: stored.restarted === true };
  }

  _saveCapState() {
    const { seen, pruned, restarted } = this._capState;
    const state = { seen: [...seen], pruned: [...pruned] };
    if (restarted) state.restarted = true;
    return this.setStoreValue(CAP_STORE_KEY, state)
      .catch((err) => this.error('Could not store the capability list', err.message));
  }

  /**
   * Starts the 'seen' list again: what had an entity so far says nothing about the
   * toilet the bridge is on from now, or about the list it is about to work out. The
   * session that follows fills it from the entities it lists, and removes what is not
   * among them (_pruneCapabilities). Nothing is removed in the session that is running:
   * its list is still the one from before.
   */
  async _restartSeen() {
    this._cancelPrune();
    this._capState.seen.clear();
    this._capState.restarted = true;
    await this._saveCapState();
  }

  /**
   * Adds the capabilities whose entity is listed now but which this device lacks, and
   * binds them. entries: [{ spec, entity }] of the session.
   */
  async _restoreCapabilities(session, entries) {
    const restored = [];
    for (const { spec, entity } of entries) {
      if (this._session !== session) break; // the bridge went away meanwhile
      const dependents = (DEPENDENTS_BY_SOURCE.get(spec.cap) || []).map((d) => d.cap);
      for (const cap of [spec.cap, ...dependents]) {
        if (this.hasCapability(cap)) continue;
        try {
          await this.addCapability(cap);
          this._capState.pruned.delete(cap);
          restored.push(cap);
        } catch (err) {
          this.error('addCapability', cap, err.message);
        }
      }
      if (!this.hasCapability(spec.cap)) continue;
      this._listen(spec);
      if (this._session === session && !this._entityByCapability.has(spec.cap)) this._bind(spec, entity);
    }
    if (restored.length) {
      this.log(`added ${restored.length} capabilities whose entity the bridge lists now: ${restored.join(', ')}`);
      this._showDayCounts();
    }
    return restored;
  }

  /**
   * Remembers which capabilities have had an entity; those are never removed. With
   * byValue, one that has no entity now but still holds a value counts too: it had an
   * entity before this list was kept. Not after the list was started again
   * (_restartSeen): the value it holds then is the one from the list before, which is
   * exactly what is not to count.
   * Returns true when the list changed.
   */
  _rememberSeen(report, byValue = true) {
    const { seen, pruned } = this._capState;
    let changed = false;
    const see = (cap) => {
      if (!seen.has(cap)) { seen.add(cap); changed = true; }
      if (pruned.delete(cap)) changed = true;
    };
    for (const { spec } of report.bound) {
      if (this.hasCapability(spec.cap)) see(spec.cap);
    }
    if (!byValue || this._capState.restarted) return changed;
    for (const spec of report.missing) {
      if (!this.hasCapability(spec.cap)) continue;
      const value = this.getCapabilityValue(spec.cap);
      if (value !== null && value !== undefined) see(spec.cap);
    }
    return changed;
  }

  _schedulePrune(session) {
    this._cancelPrune();
    this._pruneTimer = this.homey.setTimeout(() => {
      this._pruneTimer = null;
      this._pruneCapabilities(session)
        .catch((err) => this.error('Could not remove unused capabilities', err.message));
    }, PRUNE_DELAY_MS);
  }

  _cancelPrune() {
    if (this._pruneTimer) this.homey.clearTimeout(this._pruneTimer);
    this._pruneTimer = null;
  }

  /** The capabilities to remove now, given the current session; [] when not sure. */
  _prunable(session) {
    const report = this._report;
    if (!session || this._session !== session || !report) return [];
    if (report.bound.length < PRUNE_MIN_BOUND) {
      this.log(`only ${report.bound.length} entities matched: not removing any capability`);
      return [];
    }
    if (this._identifiedSession !== session) {
      this.log('the bridge had not identified the toilet when this session started: not removing any capability');
      return [];
    }
    const empty = (cap) => {
      const value = this.getCapabilityValue(cap);
      return value === null || value === undefined;
    };
    const out = report.missing
      // Not one whose missing entity is itself a value (the maintenance switch).
      .filter((spec) => !spec.system && spec.absentValue === undefined && this.hasCapability(spec.cap))
      .filter((spec) => !this._capState.seen.has(spec.cap) && empty(spec.cap))
      .map((spec) => spec.cap);
    for (const dependent of DEPENDENTS) {
      const sourceGone = !this.hasCapability(dependent.from) || out.includes(dependent.from);
      if (sourceGone && this.hasCapability(dependent.cap) && empty(dependent.cap)) out.push(dependent.cap);
    }
    return out;
  }

  async _pruneCapabilities(session) {
    const caps = this._prunable(session);
    const removed = [];
    for (const cap of caps) {
      if (this._session !== session) break;
      try {
        await this.removeCapability(cap);
        this._capState.pruned.add(cap);
        this._lastValue.delete(cap);
        this._reported.delete(cap);
        // Its listener went with the capability: when the capability comes back
        // (_restoreCapabilities) it is registered again. Registering twice only
        // replaces it, a missing one makes the tile answer "Missing Capability Listener".
        this._listening.delete(cap);
        if (cap === ODOR_CAP) this._odorOn = null; // back without a value, if it comes back
        removed.push(cap);
      } catch (err) {
        this.error('removeCapability', cap, err.message);
      }
    }
    if (!removed.length) return;
    await this._saveCapState();
    this.log(`removed ${removed.length} capabilities this toilet has no entity for (they return when the bridge lists their entity): ${removed.join(', ')}`);
  }

  // ---- day counters ----------------------------------------------------------------
  //
  // "Today" is the toilet's lifetime total now minus the total at the start of the local
  // day. The toilet keeps the totals and the bridge reads them hourly and after every
  // visit, so a visit while Homey was off still counts. On a new day the baseline is the
  // last total seen the day before. A total first seen in the middle of a day counts from
  // there; one that goes down (the toilet was reset) restarts the baseline.
  //
  // The odor extraction's count has a second source, so that it agrees with the status
  // the device works out ("odor extraction running"): the bridge reads the toilet's
  // total only after a visit, so while the status says "running" the total still says
  // nothing of it. Today's count is therefore never less than the number of starts the
  // status showed today (odorStarts). The toilet's own count stays the base: it also
  // has the visits Homey did not see. A visit across midnight whose total is read after
  // it can so count on both days.

  async _initDayCounters() {
    try {
      const tz = this.homey.clock && typeof this.homey.clock.getTimezone === 'function'
        ? await this.homey.clock.getTimezone() : null;
      this._timeZone = typeof tz === 'string' ? tz : (tz && tz.timezone) || null;
    } catch (err) {
      this.error('Could not read the Homey timezone', err.message);
      this._timeZone = null;
    }
    const stored = this.getStoreValue(DAY_STORE_KEY) || {};
    this._day = { date: stored.date || null, base: { ...(stored.base || {}) }, last: { ...(stored.last || {}) } };
    this._day.odorStarts = Number.isInteger(stored.odorStarts) && stored.odorStarts > 0 ? stored.odorStarts : 0;
    // bridge: the MAC of the bridge the totals were read from. moved: the address was
    // changed by hand since, and it is not known yet whether that is another bridge.
    if (stored.bridge) this._day.bridge = String(stored.bridge);
    if (stored.moved) this._day.moved = true;
    this._rollDay();
    this._dayTimer = this.homey.setInterval(() => this._rollDay(), DAY_CHECK_MS);
  }

  _localDate() {
    const options = { year: 'numeric', month: '2-digit', day: '2-digit' };
    if (this._timeZone) options.timeZone = this._timeZone;
    try {
      return new Date().toLocaleDateString('en-CA', options); // YYYY-MM-DD
    } catch (err) {
      return new Date().toLocaleDateString('en-CA');
    }
  }

  /**
   * Starts a new day if the local date moved on; shows and stores the counts. Coming
   * from yesterday, the baseline is yesterday's last total, so visits after midnight
   * that were read later still count today. After a longer gap the totals hold several
   * days of use, so the day starts from its first reading instead.
   */
  _rollDay() {
    const today = this._localDate();
    if (this._day.date !== today) {
      const gap = BridgeDevice.daysBetween(this._day.date, today);
      this._day.base = gap === 1 ? { ...this._day.last } : {};
      this._day.drop = {};
      this._day.odorStarts = 0;
      this._day.date = today;
      this._saveDayCounts();
    }
    this._showDayCounts();
  }

  /** Whole days from one YYYY-MM-DD stamp to another; null if either is missing. */
  static daysBetween(from, to) {
    if (!from || !to) return null;
    const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
    return Number.isFinite(ms) ? Math.round(ms / 86400000) : null;
  }

  _countToday(cap, value) {
    if (!DAY_COUNTER_BY_SOURCE.has(cap) || !Number.isFinite(value)) return;
    if (this._day.date !== this._localDate()) this._rollDay();
    const day = this._day;
    day.drop = day.drop || {};
    const base = day.base[cap];
    const last = day.last[cap];
    if (!Number.isFinite(base) || !Number.isFinite(last)) {
      day.base[cap] = value; // first reading of this total today: count from here
    } else if (value === last) {
      return;
    } else if (value < last) {
      // A lower lifetime total: the toilet was reset, or one bad reading. Keep today's
      // count either way, and remember where it was in case the next reading is back up.
      if (!day.drop[cap]) day.drop[cap] = { base, last };
      day.base[cap] = value - (last - base);
    } else if (day.drop[cap] && value >= day.drop[cap].last) {
      // Back at or above the total from before the drop: the drop was a bad reading.
      day.base[cap] = day.drop[cap].base;
      delete day.drop[cap];
    } else {
      delete day.drop[cap]; // rising after a real reset
    }
    day.last[cap] = value;
    this._saveDayCounts();
    this._showDayCounts();
  }

  /**
   * The totals of another toilet say nothing about today on this one. Called at the
   * start of a session, before its states arrive: when the bridge is another one than
   * the totals came from, the day starts again from this bridge's first readings. A
   * bridge that only got a new address is the same bridge (same MAC) and keeps its
   * counts. If the MAC of either is unknown, a changed address setting decides.
   */
  _checkDayBridge(session) {
    const day = this._day;
    if (!day) return;
    const mac = macOf(session && session.deviceInfo && session.deviceInfo.macAddress);
    const other = day.bridge && mac ? day.bridge !== mac : Boolean(day.moved);
    const changed = other || Boolean(day.moved) || (Boolean(mac) && day.bridge !== mac);
    if (other) {
      this.log(`day counters: another bridge than before (${day.bridge || 'unknown'} -> ${mac || 'unknown'}), counting from its first readings`);
      day.base = {};
      day.last = {};
      day.drop = {};
      day.odorStarts = 0;
    }
    if (mac) day.bridge = mac;
    delete day.moved;
    if (!changed) return;
    this._saveDayCounts();
    this._showDayCounts();
  }

  /**
   * The bridge was told to let go of its toilet and take the nearest one (the Pairing
   * repair view). The board is the same, so _checkDayBridge sees nothing, but the
   * totals that come next may be another toilet's: the day starts again from its first
   * readings, as for another bridge. What the previous toilet last said is no baseline
   * for the Flow triggers either, and a visit that was being timed was on that toilet.
   * If the bridge finds the same toilet again, today's counts start again all the
   * same: from here that cannot be told apart.
   */
  _forgetToilet() {
    const day = this._day;
    if (day) {
      day.base = {};
      day.last = {};
      day.drop = {};
      day.odorStarts = 0;
      this._saveDayCounts();
      this._showDayCounts();
    }
    this._lastValue.clear();
    this._sittingSince = null;
  }

  _saveDayCounts() {
    this.setStoreValue(DAY_STORE_KEY, this._day)
      .catch((err) => this.error('Could not store the day counts', err.message));
  }

  _showDayCounts() {
    for (const counter of DAY_COUNTERS) {
      if (!this.hasCapability(counter.cap)) continue;
      const base = this._day.base[counter.from];
      const last = this._day.last[counter.from];
      // No reading of the total yet: show no value rather than a real-looking 0.
      let count = Number.isFinite(base) && Number.isFinite(last) ? Math.max(0, last - base) : null;
      // Never less than the starts the odor status showed today (see above).
      if (counter.cap === ODOR_TODAY_CAP && this._day.odorStarts > 0) count = Math.max(count || 0, this._day.odorStarts);
      if (this.getCapabilityValue(counter.cap) === count) continue;
      this.setCapabilityValue(counter.cap, count)
        .catch((err) => this.error('setCapabilityValue', counter.cap, err.message));
    }
  }

  // ---- visit duration ----------------------------------------------------------------
  //
  // Timed from the seat sensor, like the proxy. Only a visit whose start this device saw
  // live is timed: one already under way when Homey started has no trustworthy start, and
  // one that ended while the bridge was away has no trustworthy end. Neither fires.

  _trackVisit(cap, value, prev, fresh) {
    if (cap !== VISIT_CAP || value === null) return;
    if (fresh) {
      // First value on a (re)connection. A visit timed before a short drop may still run
      // on; after a longer one, someone may have got up and another sat down meanwhile.
      const shortDrop = this._droppedAt && Date.now() - this._droppedAt <= SHORT_DROP_MS;
      if (value !== true || !shortDrop) this._sittingSince = null;
      return;
    }
    if (value === true && prev === false) {
      this._sittingSince = Date.now();
      return;
    }
    if (value === false && prev === true && this._sittingSince) {
      const seconds = Math.round((Date.now() - this._sittingSince) / 1000);
      this._sittingSince = null;
      const flows = this.homey.app && this.homey.app.bridgeFlows;
      if (flows) flows.fireVisit(this, seconds);
    }
  }

  /**
   * The connection settings as they are used: the address without stray whitespace and
   * the key without the whitespace a paste drags along. host is where the link connects
   * to: the address setting, or the address mDNS gave for it when the setting is a host
   * name (see "following the bridge's address").
   */
  _config() {
    const s = this.getSettings() || {};
    const settingHost = String(s.host === null || s.host === undefined ? '' : s.host).trim();
    const override = this._hostOverride;
    return {
      settingHost,
      host: override && override.for === settingHost ? override.address : settingHost,
      port: Number(s.port) || 6053,
      encryptionKey: cleanEncryptionKey(s.encryption_key),
    };
  }

  /**
   * Starts the link. Never throws: it runs from onInit and from timers, where an
   * exception would take the whole app down, the proxy devices included.
   * sameBridge: the link is restarted towards the same bridge (it only got a new
   * address), so the values seen so far stay the baseline for the Flow triggers.
   */
  _connect({ sameBridge = false } = {}) {
    try {
      const { host, port, encryptionKey } = this._config();
      this._linkCause = null;
      this._linkTarget = { host, port };
      // A (re)started device has no baseline: its first values fire no Flow triggers.
      if (!sameBridge) this._lastValue.clear();
      this._seen.clear();
      this._reported.clear();
      if (!host) {
        this._showUnavailable(translate(this.homey, 'error.bridge.no_address'));
        return;
      }
      if (!isValidEncryptionKey(encryptionKey)) {
        // Saved by an older app version, which did not check it. The library would throw.
        this.error('the API encryption key in the settings is not 32 bytes of base64: not connecting');
        this._setLinkCause(Object.assign(new Error('invalid encryption key'), { code: 'key_invalid' }));
        return;
      }

      this.log(`Connecting to bridge ${host}:${port} (${encryptionKey ? 'encrypted' : 'plaintext'})`);
      // Stay unavailable until the bridge has listed its entities. Without this a device
      // whose bridge is offline on first connect would sit "available" with no entities.
      this._showUnavailable(translate(this.homey, 'error.bridge.connecting'));
      this._startLostTimer();
      const link = this._createLink({ host, port, encryptionKey });
      this._link = link;
      const current = () => this._link === link;
      link.on('session', (session) => {
        if (!current()) return;
        this._onSession(session)
          .catch((err) => this.error('bridge session setup failed:', (err && err.message) || err));
      });
      link.on('connected', () => this.log('bridge socket connected, waiting for its list of entities'));
      link.on('disconnected', () => { if (current()) this._onDisconnected(); });
      link.on('error', (err) => { if (current()) this._onLinkError(err); });
      link.connect();
    } catch (err) {
      this.error('connect() failed:', (err && err.message) || err);
      this._setLinkCause(err);
    }
  }

  /** The link to the bridge; replaced in tests. */
  _createLink(options) {
    return new BridgeLink(options);
  }

  /**
   * Shows why the bridge cannot be reached, as the device's "unavailable" message. On
   * every failed attempt, also when the cause is the same as 15 s ago: this device owns
   * its availability, and something else may have set it available meanwhile (Homey's
   * discovery does, see _assertUnavailableSoon).
   */
  _setLinkCause(err) {
    const code = linkErrorCode(err);
    const message = linkErrorMessage(this.homey, err, this._linkTarget || {}, { known: this._linkProven() });
    this._linkCause = { code, message };
    this._showUnavailable(message);
  }

  // ---- "it has worked with this key before" --------------------------------------------
  //
  // A bridge that hangs up before the handshake says nothing about why. For a device
  // that never had a session, the key is the likely cause and the message says so. On
  // the first hardware run the bridge hung after a Wi-Fi roam: its web server answered,
  // but the native API closed every connection, from Homey and from a PC alike, with
  // the right key. "Check the key" then blames the one thing that is known to be right.
  // So the device remembers the address and key it last had a session with (the key
  // only as a fingerprint), and lib/bridge-errors.js words that case as what it is: the
  // bridge has probably hung and wants a restart.

  /** The address and key of the settings as they are remembered: the key as a fingerprint. */
  _linkIdentity() {
    const { settingHost, port, encryptionKey } = this._config();
    return {
      host: settingHost.toLowerCase(),
      port,
      key: encryptionKey ? crypto.createHash('sha256').update(encryptionKey).digest('hex').slice(0, 16) : '',
    };
  }

  /** Whether this device has had a session with the address and key it has now. */
  _linkProven() {
    const proof = this._linkProof;
    if (!proof) return false;
    const now = this._linkIdentity();
    return proof.host === now.host && Number(proof.port) === now.port && proof.key === now.key;
  }

  _rememberLink() {
    if (this._linkProven()) return;
    this._linkProof = this._linkIdentity();
    this.setStoreValue(LINK_PROOF_KEY, this._linkProof)
      .catch((err) => this.error('Could not store that the bridge was reached', err.message));
  }

  // ---- who decides whether the device is available ------------------------------------
  //
  // Only this device: it is available while it has a session with the bridge, and
  // unavailable with a cause otherwise. Homey's discovery strategy has an opinion too:
  // per its documentation it "manages the Device's availability state automatically",
  // which in practice is setAvailable() once onDiscoveryAvailable has resolved. A bridge
  // with a wrong key, or one that was just unplugged (mDNS results live on for a while),
  // would then look available with old values and no cause, and the states that have
  // no retry (a malformed key, no address) would never say so again. So the text that
  // was last shown is kept, and said again a moment after every discovery callback.

  /** Makes the device unavailable with this text, and remembers the text. */
  _showUnavailable(message) {
    this._awayText = message;
    this.setUnavailable(message).catch(() => {});
  }

  /** Says once more that the device is unavailable, if it has no session. */
  _assertUnavailable() {
    if (this._deleted || this._session || !this._awayText) return;
    this.setUnavailable(this._awayText).catch(() => {});
  }

  _assertUnavailableSoon() {
    if (this._assertTimer || this._deleted) return;
    this._assertTimer = this.homey.setTimeout(() => {
      this._assertTimer = null;
      try {
        this._assertUnavailable();
      } catch (err) {
        this.error('could not restate that the bridge is away:', (err && err.message) || err);
      }
    }, AVAILABILITY_ASSERT_MS);
  }

  _cancelAssertTimer() {
    if (this._assertTimer) this.homey.clearTimeout(this._assertTimer);
    this._assertTimer = null;
  }

  /**
   * The link reports every failure here: a refused or unanswered connection, a wrong
   * key, a plaintext or encrypted mismatch, a timeout. Without a session that is the
   * reason the device is unavailable, so it is shown instead of "connecting" for ever.
   * With a session it is only logged: if the session is over, 'disconnected' follows.
   */
  _onLinkError(err) {
    try {
      this.error('bridge error:', (err && err.message) || err);
      if (this._session) return;
      this._setLinkCause(err);
      this._followDiscovery();
    } catch (e) {
      this.error('could not handle a bridge error:', (e && e.message) || e);
    }
  }

  // ---- "connection lost / restored" -------------------------------------------------

  _startLostTimer() {
    if (this._lostTimer || this._linkLost) return;
    this._lostTimer = this.homey.setTimeout(() => {
      this._lostTimer = null;
      if (this._session || this._linkLost) return;
      this._linkLost = true;
      this.log(`no connection to the bridge for ${LINK_LOST_AFTER_MS / 1000} s`);
      this._fireLink('lost');
    }, LINK_LOST_AFTER_MS);
  }

  _cancelLostTimer() {
    if (this._lostTimer) this.homey.clearTimeout(this._lostTimer);
    this._lostTimer = null;
  }

  _fireLink(what) {
    const flows = this.homey.app && this.homey.app.bridgeFlows;
    if (flows && typeof flows.fireLink === 'function') flows.fireLink(this, what);
  }

  /** Whether Homey has a session with the bridge right now (the "is reachable" Flow card). */
  isBridgeReachable() {
    return Boolean(this._session);
  }

  // ---- "bridge up, toilet not connected" --------------------------------------------
  //
  // The bridge is reachable but has lost its Bluetooth link to the toilet. That is shown
  // as a warning on the device, not by making the device unavailable: the bridge's own
  // values and functions still work (its problem and memory sensors, the reconnect
  // counter, Apple Home, the "toilet connected" sensor and its Flow cards), the last
  // values of the toilet stay readable, and "unavailable" already means that Homey
  // cannot reach the bridge at all. Commands that need the toilet fail with their own
  // message meanwhile (sendBridgeCommand).

  _onToiletLink(connected) {
    if (connected !== false) {
      this._clearToiletWarning();
      return;
    }
    if (this._toiletTimer || this._toiletWarned) return;
    this._toiletTimer = this.homey.setTimeout(() => {
      this._toiletTimer = null;
      if (!this._session || this._liveValue(TOILET_CAP) !== false) return;
      this._toiletWarned = true;
      this.log('the bridge has no connection to the toilet');
      this._refreshWarning();
    }, TOILET_WARNING_DELAY_MS);
  }

  _clearToiletWarning() {
    if (this._toiletTimer) this.homey.clearTimeout(this._toiletTimer);
    this._toiletTimer = null;
    if (!this._toiletWarned) return;
    this._toiletWarned = false;
    this._refreshWarning();
  }

  /**
   * Shows the one warning a device can carry. A lid adjustment that was left open
   * comes first: it asks for something to be done, at the toilet.
   */
  _refreshWarning() {
    let key = null;
    if (this._lidRoutine && this._lidRoutine.abandoned) key = 'warning.bridge.lid_unsaved';
    else if (this._toiletWarned) key = 'warning.bridge.toilet_not_connected';
    if (key === this._warningKey) return;
    this._warningKey = key;
    if (key) this.setWarning(translate(this.homey, key)).catch((err) => this.error('setWarning', err.message));
    else this.unsetWarning().catch((err) => this.error('unsetWarning', err.message));
  }

  /** The value a capability got from the bridge in the current session, else undefined. */
  _liveValue(cap) {
    return this._reported.has(cap) ? this._reported.get(cap) : undefined;
  }

  // ---- following the bridge's address (mDNS) ------------------------------------------
  //
  // The driver has Homey's mDNS discovery of ESPHome nodes (app.json, discovery
  // "esphome"), whose id is the node's MAC address: the same as this device's data id.
  // So when the bridge gets another IP address, Homey tells this device and it follows:
  //   - an IP address in the settings is replaced by the new one;
  //   - a host name in the settings stays as the user typed it, and the link uses the
  //     address mDNS gave instead (a ".local" name may not resolve inside Homey at all);
  //   - a working connection is never moved. The new address is remembered and used
  //     when the connection drops or an attempt fails.
  // Typing an address in the settings always works and always wins at first: what mDNS
  // said before the change is forgotten. A device that was pointed by hand at another
  // bridge than the one it was paired with (another MAC) is left where it is.

  onDiscoveryResult(discoveryResult) {
    try {
      const id = String((this.getData() || {}).id || '');
      return isMac(id) && macOf(discoveryResult && discoveryResult.id) === id;
    } catch (err) {
      return false;
    }
  }

  // Homey makes a device unavailable when this one rejects, so it never does. It makes
  // the device AVAILABLE when this one resolves, which is not kept pending either (the
  // address is wanted at once): _onDiscovery restates the real state a moment later.
  async onDiscoveryAvailable(discoveryResult) {
    this._onDiscovery(discoveryResult, 'found');
  }

  onDiscoveryAddressChanged(discoveryResult) {
    this._onDiscovery(discoveryResult, 'address changed');
  }

  onDiscoveryLastSeenChanged(discoveryResult) {
    this._onDiscovery(discoveryResult, 'seen');
  }

  _onDiscovery(discoveryResult, why) {
    try {
      this._assertUnavailableSoon();
      const address = String((discoveryResult && discoveryResult.address) || '').trim();
      if (!address) return;
      if (!this._discovered || this._discovered.address !== address) {
        this.log(`mDNS: the bridge is at ${address} (${why})`);
      }
      this._discovered = { address };
      this._followDiscovery();
    } catch (err) {
      this.error('could not handle the discovery result:', (err && err.message) || err);
    }
  }

  /** Moves the link to the address mDNS gave, if there is no connection and it differs. */
  _followDiscovery() {
    const found = this._discovered;
    if (!found || !this._ready || this._session || this._following) return;
    const { settingHost, host } = this._config();
    if (found.address === host) return;
    if (this._foreignHost && this._foreignHost === settingHost) return;
    this._following = true;
    this.log(`the bridge moved from ${host || '(no address)'} to ${found.address}: following it`);
    const override = { for: settingHost, address: found.address };
    let stored = Promise.resolve();
    if (settingHost && !isIpAddress(settingHost)) this._hostOverride = override;
    else {
      // The same bridge at another address: what was proven of it goes along.
      const proven = this._linkProven();
      stored = Promise.resolve().then(() => this.setSettings({ host: found.address })).then(() => {
        if (proven) this._rememberLink();
      });
    }
    // Reconnect once the setting is stored (storing it does not call onSettings).
    stored
      .catch((err) => {
        // Could not store it: use it for this run all the same.
        this.error('could not store the new bridge address:', (err && err.message) || err);
        this._hostOverride = override;
      })
      .then(() => {
        this._following = false;
        if (this._deleted) return;
        this._reconnect({ sameBridge: true });
      })
      .catch((err) => {
        this._following = false;
        this.error('could not follow the bridge to its new address:', (err && err.message) || err);
      });
  }

  /**
   * Notes whether the node of this session is the bridge this device was paired with.
   * If it is another one, the user pointed the device there by hand, and mDNS (which
   * follows the paired bridge) must not pull it back.
   */
  _checkPairedBridge(session) {
    const mac = macOf(session && session.deviceInfo && session.deviceInfo.macAddress);
    let id = '';
    try { id = String((this.getData() || {}).id || ''); } catch (err) { /* no data: nothing to compare */ }
    if (!mac || !isMac(id)) return;
    const { settingHost } = this._config();
    const foreign = mac !== id ? settingHost : null;
    if (foreign && this._foreignHost !== foreign) {
      this.log(`this is another bridge (MAC ${mac}) than the one this device was paired with (${id}): its address is not followed. Remove the device and add it again to follow the new bridge.`);
    }
    this._setForeignHost(foreign);
  }

  _setForeignHost(host) {
    const value = host || null;
    if (this._foreignHost === value) return;
    this._foreignHost = value;
    this.setStoreValue(FOREIGN_STORE_KEY, value)
      .catch((err) => this.error('Could not store the bridge check', err.message));
  }

  /**
   * A connection is up and the bridge has listed its entities. Every session starts
   * from nothing: the link lists the entities again as new objects, and the firmware
   * may list other ones than last time (it restarts when it learns the toilet model,
   * and shows the maintenance entities only while maintenance is switched on).
   */
  async _onSession(session) {
    this._cancelPrune();
    this._cancelLostTimer();
    this._session = session;
    this._linkCause = null;
    this._awayText = null;
    this._entityByCapability = new Map();
    this._keyEvents = new Map();
    this._resetPresence();
    try {
      this._rememberLink();
    } catch (err) {
      this.error('could not note that the bridge was reached:', (err && err.message) || err);
    }
    // Both before the first state of this session is applied.
    try {
      this._checkPairedBridge(session);
      this._checkDayBridge(session);
    } catch (err) {
      this.error('could not check which bridge this is:', (err && err.message) || err);
    }
    let report;
    try {
      report = matchEntities(session.entities, session.devices);
    } catch (err) {
      // Never leave the device dead over a matching bug: say so and stay connected.
      this.error('could not match the bridge entities:', err.stack || err.message);
      report = { flat: true, devices: [], bound: [], duplicates: [], unmatched: [], missing: [] };
    }
    this._report = report;
    // The time zone select is no entity of the firmware's component and has no spec:
    // it is found by its options (lib/bridge-service.js) and used by the Status view.
    try {
      this._timezoneEntity = service.timezoneEntity(session.entities);
    } catch (err) {
      this._timezoneEntity = null;
      this.error('could not look for the bridge time zone select:', (err && err.message) || err);
    }
    this._syncTimeZone(session);

    // Bind first, in one go: the states arrive right after this returns.
    const restore = [];
    for (const entry of report.bound) {
      if (entry.spec.flowOnly || this.hasCapability(entry.spec.cap)) this._bind(entry.spec, entry.entity);
      else restore.push(entry);
    }
    // A capability whose entity is not listed (any more) shows no value, not its last
    // one. Its last value is first taken as proof that it once had an entity. For the
    // maintenance switch "not listed" is itself the value: maintenance is off.
    let seenChanged = this._rememberSeen(report);
    for (const spec of report.missing) {
      if (spec.absentValue !== undefined && this.hasCapability(spec.cap)) this._applyState(spec, { state: spec.absentValue });
      else this._clearCapability(spec.cap);
    }
    // A list that was started again (_restartSeen) is in use from here: what is not
    // listed has just been emptied, so a value proves an entity again.
    if (this._capState.restarted) {
      this._capState.restarted = false;
      seenChanged = true;
    }

    try {
      const lines = sessionSummary(session, report, {
        has: (cap) => this._has(SPEC_BY_CAP.get(cap)),
        pruned: this._capState.pruned,
      });
      for (const line of lines) this.log(line);
      this.log(this._timezoneEntity
        ? `time zone: the bridge lists a time zone select ("${this._timezoneEntity.name}", among the entities without a capability above); the Status repair view shows it and can set it to Homey's (${this._timeZone || 'unknown'}), and the device setting that keeps the two equal is ${this._timeZoneSyncOn() ? 'on' : 'off'}`
        : 'time zone: the bridge lists no time zone select (a build without packages/timezone.yaml); set the zone in the bridge\'s own YAML or web page');
    } catch (err) {
      this.error('could not write the session summary:', err.message);
    }
    this.setAvailable().catch(() => {});
    if (this._linkLost) {
      this._linkLost = false;
      this._fireLink('restored');
    }

    this._scheduleValueCheck(session);
    const restored = await this._restoreCapabilities(session, restore);
    // Even if the bridge is gone again by now: what was seen and added stays true.
    // Only the entities count here: what is not listed was emptied above. If the list
    // was started again meanwhile (_restartSeen, from a repair view, while this was
    // waiting for Homey), this session's list is the old one: it is neither remembered
    // nor a reason to remove anything.
    if (restored.length && !this._capState.restarted) seenChanged = this._rememberSeen(report, false) || true;
    if (seenChanged) await this._saveCapState();
    if (this._session !== session) return;
    if (!this._capState.restarted) this._schedulePrune(session);
    // After the restoring, so a capability that just came back gets its options too.
    // Not awaited: Homey can take its time over capability options.
    this._applyEntityOptions(session, report.bound)
      .catch((err) => this.error('could not set the capability options:', (err && err.message) || err));
  }

  /**
   * Half a minute into a session, logs once which bound capabilities have a value. An
   * entity that is bound but never reports is the first thing to look for when a tile
   * stays empty on real hardware. Also notes whether the toilet model was known by then
   * (see "capabilities per toilet").
   */
  _scheduleValueCheck(session) {
    this._cancelValueCheck();
    this._valueTimer = this.homey.setTimeout(() => {
      this._valueTimer = null;
      if (this._session !== session || !this._report) return;
      this._comparePresenceSources();
      if (this._reported.get(MODEL_CAP)) this._identifiedSession = session;
      const stateful = this._report.bound
        .map((b) => b.spec)
        // Not the field a device key is typed into: it never shows anything.
        .filter((spec) => spec.kind !== 'button' && spec.kind !== 'event' && !(spec.secret && spec.kind === 'text'))
        .filter((spec) => this._entityByCapability.has(spec.cap));
      const readable = stateful.filter((spec) => !spec.flowOnly);
      // The Flow-only entities (the stored settings of every profile, mostly) are a
      // hundred more: counted, and only the first silent ones named.
      const flowOnly = stateful.filter((spec) => spec.flowOnly);
      const quiet = flowOnly.filter((spec) => !this._reported.has(spec.cap)).map((spec) => spec.bridgeKey);
      const silent = readable.filter((spec) => !this._reported.has(spec.cap)).map((spec) => spec.cap);
      const unknown = readable
        .filter((spec) => this._reported.has(spec.cap) && this._reported.get(spec.cap) === null)
        .map((spec) => spec.cap);
      this.log(`bridge values after ${VALUE_CHECK_MS / 1000} s: ${readable.length - silent.length} of ${readable.length} bound capabilities got a state`
        + `; no state at all (${silent.length}): ${silent.join(', ') || 'none'}`
        + `; state "unknown" on the bridge (${unknown.length}): ${unknown.join(', ') || 'none'}`
        + `; Flow-only entities with a state: ${flowOnly.length - quiet.length} of ${flowOnly.length}`
        + (quiet.length ? ` (without: ${quiet.slice(0, 8).join(', ')}${quiet.length > 8 ? `, and ${quiet.length - 8} more` : ''})` : '')
        + `; toilet model: ${this._identifiedSession === session ? JSON.stringify(this._reported.get(MODEL_CAP)) : 'not known yet'}`);
    }, VALUE_CHECK_MS);
  }

  _cancelValueCheck() {
    if (this._valueTimer) this.homey.clearTimeout(this._valueTimer);
    this._valueTimer = null;
    this._identifiedSession = null;
  }

  _onDisconnected() {
    // The link reconnects on its own and lists every entity again as a new object, so
    // nothing of this session is kept: a command meanwhile gets the localized "not
    // ready" error instead of an error from a dead entity. Keep _lastValue, so a change
    // that happened while the bridge was away (say it rebooted on a fault) still fires
    // its trigger, but mark every capability unseen so a value that merely comes back
    // unchanged fires nothing. What the bridge said in this session (_reported) is over.
    this.log('bridge disconnected');
    this._cancelPrune();
    this._cancelValueCheck();
    this._session = null;
    this._report = null;
    this._timezoneEntity = null;
    this._entityByCapability = new Map();
    this._keyEvents = new Map();
    this._resetPresence();
    this._seen.clear();
    this._reported.clear();
    this._droppedAt = Date.now();
    this._linkCause = null;
    this._clearToiletWarning(); // "unavailable" says more than the warning now
    this._showUnavailable(translate(this.homey, 'error.bridge.disconnected'));
    this._startLostTimer();
    // The bridge may have come back at another address while this session was dying.
    this._followDiscovery();
  }

  /** Whether this device has what a spec stands for: its capability, or for a Flow-only spec nothing but the spec. */
  _has(spec) {
    return Boolean(spec) && (Boolean(spec.flowOnly) || this.hasCapability(spec.cap));
  }

  _bind(spec, entity) {
    if (!this._has(spec)) return;
    this._entityByCapability.set(spec.cap, entity);
    if (spec.kind === 'event') {
      // An event is not a state: it is passed on to the Flow triggers and forgotten.
      entity.on('event', (type) => {
        if (this._entityByCapability.get(spec.cap) !== entity) return;
        const flows = this.homey.app && this.homey.app.bridgeFlows;
        if (flows && typeof flows.onEvent === 'function') flows.onEvent(this, spec.cap, type);
        if (spec.cap === REMOTE_CAP) this._onRemoteKey(type);
      });
      return;
    }
    // An entity of an earlier session, or one that lost its capability, is not heard.
    // What an entity about a device key said is not left on the entity either.
    const take = () => {
      const { state } = entity;
      if (spec.secret) entity.state = undefined;
      return state;
    };
    entity.on('state', (state) => {
      take();
      if (this._entityByCapability.get(spec.cap) === entity) this._applyState(spec, state);
    });
    const first = take();
    if (first !== undefined && first !== null) this._applyState(spec, first);
  }

  /** Empties a capability that has no entity in the current session. */
  _clearCapability(cap) {
    this._lastValue.delete(cap);
    this._seen.delete(cap);
    this._reported.delete(cap);
    if (!this.hasCapability(cap)) return;
    const value = this.getCapabilityValue(cap);
    if (value === null || value === undefined) return;
    this.setCapabilityValue(cap, null)
      .catch((err) => this.error('setCapabilityValue', cap, err.message));
  }

  // A Flow-only spec has no capability to hold its value. Its last value of this
  // session is kept here all the same, for the Flow conditions and the repair views
  // (bridgeValue). A spec about a device key is the exception: see _keyState.
  //
  // "No value" is a state too, and the normal first one after the bridge restarts: Homey
  // is back (15 s retry) before the bridge has read the toilet, and ESPHome's first dump
  // marks every entity it has not read yet as missing. A sensor can also say "not a
  // number" in the middle of a session (a profile's signal when its phone has left).
  // Both empty the tile and are what the bridge says now (_reported, _liveValue), but
  // they are not a value to compare with: the baseline of the Flow triggers (_lastValue)
  // and the "first value of this connection" mark (_seen) only move on a real value. So
  // a change across a restart of the bridge is still compared with the value from before
  // it, and a visit that was being timed is still reset by the first real seat state.
  _applyState(spec, state) {
    if (spec.kind === 'button' || spec.kind === 'event') return; // these carry no state
    const own = !spec.flowOnly; // a Homey capability shows the value
    if (own && !this.hasCapability(spec.cap)) return;
    const missing = state && state.missingState;
    let value = null;
    if (spec.secret) {
      if (spec.kind !== 'textsensor') return; // the field a key is typed into: nothing to read
      value = this._keyState(spec, state);
    } else if (!missing) {
      if (spec.kind === 'switch' || spec.kind === 'binsensor' || spec.kind === 'light') value = Boolean(state.state);
      else if (spec.kind === 'number' || spec.kind === 'numsensor') value = BridgeDevice.numberOf(state.state);
      else if (spec.kind === 'enum') value = this._optionToId(spec, String(state.state));
      else if (spec.kind === 'timestamp') value = this._localDateOf(Number(state.state));
      else if (spec.kind === 'time') value = BridgeDevice.timeOfDay(state);
      else value = String(state.state); // textsensor / text
    }
    this._lastStateAt = Date.now();
    // The firmware's seat sensor is one of two sources of "someone is seated", and not
    // the better one: see "who is seated".
    if (spec.cap === VISIT_CAP) {
      this._onFirmwarePresence(value);
      return;
    }
    if (spec.cap === LIGHT_CAP) {
      this._lightEntityValue = value;
      this._showLight();
      return;
    }
    this._applyValue(spec, value);
    if (spec.cap === STATUS_CAP) {
      this._onRawStatus(value);
      this._showLight({ onlyChanges: true });
    }
    if (spec.cap === LIGHT_MODE_CAP) this._showLight();
  }

  // ---- the orientation light -------------------------------------------------------------
  //
  // The bridge's light entity sends the toilet a toggle. A toilet that does not report
  // whether its light is lit (raw status 9 is -1: every Mera Comfort) did not react to it
  // (third and fourth hardware run, 2026-12-23), and what the entity says there is only
  // what it was last asked for. The activation mode does switch the light on such a
  // toilet. So there the switch in Homey, its Flow cards included, follows the mode: on
  // and off choose the modes On and Off, and it shows on only while the mode is On. In a
  // mode such as "On approach" the toilet decides by itself, and the switch shows off.

  /** Whether the bridge lists an entity for this capability in this session, bound yet or not. */
  _lists(cap) {
    const bound = this._report && this._report.bound;
    return Array.isArray(bound) && bound.some((entry) => entry.spec.cap === cap);
  }

  /** Whether the light's switch follows the activation mode on this toilet. */
  _lightFollowsMode() {
    return lightReported(this._status) === false && this._lists(LIGHT_MODE_CAP);
  }

  /**
   * Whether the bridge lists a raw status that has no value yet. It is then not known
   * whether the switch follows the mode, and the firmware drops the light's command.
   */
  _lightUndecided() {
    const status = this._liveValue(STATUS_CAP);
    return this._lists(STATUS_CAP) && (status === null || status === undefined);
  }

  /** What the light's switch shows: true, false, null for "no value", undefined while not known. */
  _lightValue() {
    // Taking the entity's word before the raw status has spoken would fire "turned on"
    // and "turned off" at every reconnect, so it waits for that. A raw status without a
    // value (the bridge has not read the toilet) empties the switch, which fires nothing.
    if (this._lightUndecided()) return this._lightEntityValue === null ? null : this._liveValue(STATUS_CAP);
    if (!this._lightFollowsMode()) return this._lightEntityValue;
    const mode = this._liveValue(LIGHT_MODE_CAP);
    return mode === null || mode === undefined ? mode : mode === LIGHT_MODE_ON;
  }

  _showLight({ onlyChanges = false } = {}) {
    if (!this._entityByCapability.has(LIGHT_CAP)) return;
    this._stopLightTimer();
    const value = this._lightValue();
    const shown = this._liveValue(LIGHT_CAP);
    if (value === undefined || (onlyChanges && shown === value)) return;
    if (typeof value === 'boolean' && typeof shown === 'boolean' && value !== shown && this._lightFollowsMode()) {
      const left = this._lightChangedAt + LIGHT_SETTLE_MS - Date.now();
      if (left > 0) {
        this._lightTimer = this.homey.setTimeout(() => {
          this._lightTimer = null;
          if (!this._deleted) this._showLight();
        }, left);
        return;
      }
      this._lightChangedAt = Date.now();
    }
    this._applyValue(SPEC_BY_CAP.get(LIGHT_CAP), value);
  }

  _stopLightTimer() {
    if (this._lightTimer) this.homey.clearTimeout(this._lightTimer);
    this._lightTimer = null;
  }

  /**
   * Takes a value for a spec: shows it, keeps it for the Flow conditions, fires the Flow
   * triggers and follows what depends on it. value: as the capability holds it, null
   * for "no value". Every state of an entity ends here (_applyState), and so does the
   * seat state the device settles on (_applyPresence).
   */
  _applyValue(spec, value) {
    const own = !spec.flowOnly; // a Homey capability shows the value
    if (own && !this.hasCapability(spec.cap)) return;
    const prev = this._lastValue.get(spec.cap);
    const fresh = !this._seen.has(spec.cap);
    // The value Homey kept from before an app restart; the threshold cards compare with
    // it, like the proxy's, so a crossing during the restart is not lost.
    const stored = own ? this.getCapabilityValue(spec.cap) : undefined;
    this._reported.set(spec.cap, value);
    if (value !== null) {
      this._lastValue.set(spec.cap, value);
      this._seen.add(spec.cap);
    }
    if (own) {
      // A text of the firmware is shown in Homey's language; everything else here keeps
      // to the text itself (lib/bridge-texts.js).
      this.setCapabilityValue(spec.cap, bridgeTexts.show(spec.cap, value, this._language()))
        .catch((err) => this.error('setCapabilityValue', spec.cap, err.message));
    }
    const flows = this.homey.app && this.homey.app.bridgeFlows;
    if (flows) flows.onState(this, spec.cap, value, prev, fresh, stored);
    if (spec.cap === TOILET_CAP) {
      this._onToiletLink(value);
      if (value === true) this._retryLidSave();
    }
    this._trackVisit(spec.cap, value, prev, fresh);
    this._trackOdor(spec.cap, value, prev, stored);
    this._trackFault(spec.cap, value, prev);
    this._countToday(spec.cap, value);
  }

  // ---- who is seated ---------------------------------------------------------------------
  //
  // "User detected" (aqc_user_present) has two sources on the bridge:
  //   - the toilet's raw status, index 0 (lib/bridge-status.js): what the toilet itself
  //     answers, passed on as text;
  //   - the firmware's binary sensor of that name.
  // They should agree and did not on the first hardware run (2026-12-22, Mera Comfort,
  // firmware 1.38.0-test3): the sensor was on once the bridge had connected to the
  // toilet and read it, while the raw status said 0 and the seat was empty (after a
  // restart of the bridge it stayed off for as long as the toilet was away), and it went
  // on once while keys were pressed on the remote control. So the raw status decides
  // whenever it has a value for index 0, and the sensor is only the fallback: for a
  // firmware without a raw status, and for as long as the raw status has no value (the
  // bridge has not read the toilet yet) or says -1 (the toilet does not report the seat).
  //
  // The two do not arrive together. When a session starts the bridge sends the state
  // of every entity, the sensor's somewhere before the raw status; and at a reconnect
  // of the toilet the sensor was seen to go on and off a second before the raw status
  // arrived. So while the bridge lists a raw status that has not given a seat value, a
  // value of the sensor waits before it is taken, and is dropped when the raw status
  // gives one meanwhile: PRESENCE_START_WAIT_MS at most until the raw status has
  // reported at all in the session, PRESENCE_WAIT_MS after that. ("No value" from the
  // sensor waits for nothing: it empties the tile.)
  //
  // Nothing that depends on the seat (the visit timer, the odor status, the Flow cards
  // about the user, the commands that need someone seated) ever sees the sensor's value
  // directly: they all get the one settled on here.

  _resetPresence() {
    this._stopPresenceWait();
    this._status = null;
    // What the light entity itself last said, and when the mode last switched the light:
    // see "the orientation light".
    this._lightEntityValue = undefined;
    this._lightChangedAt = 0;
    this._stopLightTimer();
    // firmware: what the sensor last said (undefined: nothing yet); spoke: the raw
    // status has reported in this session, with or without a value; source: where the
    // seat state comes from, once logged; mismatch: the two were seen to disagree.
    this._presence = {
      firmware: undefined, spoke: false, source: null, mismatch: false,
    };
  }

  /** Has the sensor's value wait for the raw status, then takes it if that gave no seat value. */
  _waitForStatus() {
    this._stopPresenceWait();
    this._presenceTimer = this.homey.setTimeout(() => {
      this._presenceTimer = null;
      if (this._deleted || seatedOf(this._status) !== null || this._presence.firmware === undefined) return;
      this._applyPresence(this._presence.firmware, 'sensor');
    }, this._presence.spoke ? PRESENCE_WAIT_MS : PRESENCE_START_WAIT_MS);
  }

  _stopPresenceWait() {
    if (this._presenceTimer) this.homey.clearTimeout(this._presenceTimer);
    this._presenceTimer = null;
  }

  /** The firmware's seat sensor reported: true, false, or null for "no value". */
  _onFirmwarePresence(value) {
    const presence = this._presence;
    const changed = presence.firmware !== value;
    presence.firmware = value;
    if (seatedOf(this._status) !== null) return; // the raw status decides
    // Nothing to wait for: "no value", a firmware without a raw status, and a raw status
    // that has spoken and says the toilet does not report the seat (-1).
    const noSeatInStatus = statusValue(this._status, SEATED_INDEX) !== undefined;
    if (value === null || noSeatInStatus || !this._entityByCapability.has(STATUS_CAP)) {
      this._stopPresenceWait();
      this._applyPresence(value, 'sensor');
      return;
    }
    if (!changed && !this._presenceTimer) {
      this._applyPresence(value, 'sensor'); // waited for already
      return;
    }
    this._waitForStatus();
  }

  /** The raw status reported: its text, or null for "no value". */
  _onRawStatus(text) {
    const first = !this._presence.spoke;
    this._presence.spoke = true;
    this._status = text === null ? null : parseRawStatus(text);
    if (text !== null && !this._status && this._statusTextLogged !== text) {
      // Seen once per text: the first thing to look at if presence falls back to the sensor.
      this._statusTextLogged = text;
      this.log(`the "Raw status" text ${JSON.stringify(text)} is not a list of index:value pairs: it is ignored`);
    }
    const seated = seatedOf(this._status);
    if (seated !== null) {
      this._stopPresenceWait();
      this._applyPresence(seated, 'status');
      this._comparePresenceSources();
      return;
    }
    // No seat value in it (any more): back to the sensor, if it has spoken. A value of
    // it that was waiting for the raw status to report at all now waits the short time,
    // in which a seat value may still follow.
    if (this._presence.firmware === undefined) return;
    if (!this._presenceTimer) this._applyPresence(this._presence.firmware, 'sensor');
    else if (first) this._waitForStatus();
  }

  /**
   * Logs, once per session, that the firmware's seat sensor contradicts the raw status.
   * Looked at when the raw status arrives (the firmware publishes the sensor first, then
   * the text, so by then both have spoken about the same change) and at the value check
   * half a minute into a session: never when the sensor reports, which would catch it
   * in the moment between the two.
   */
  _comparePresenceSources() {
    const presence = this._presence;
    const seated = seatedOf(this._status);
    if (presence.mismatch || seated === null || (presence.firmware !== true && presence.firmware !== false)) return;
    if (presence.firmware === seated) return;
    presence.mismatch = true;
    this.log(`presence: the firmware's seat sensor says ${presence.firmware ? 'on' : 'off'} while the toilet's raw status says ${seated ? 'someone is seated' : 'nobody is seated'}; following the raw status`);
  }

  /** Takes the seat state that was settled on; source: 'status' or 'sensor'. */
  _applyPresence(value, source) {
    const spec = SPEC_BY_CAP.get(VISIT_CAP);
    if (!this.hasCapability(VISIT_CAP)) return;
    if (value !== null && this._presence.source !== source) {
      this._presence.source = source;
      this.log(source === 'status'
        ? 'presence: taken from the toilet\'s raw status (index 0) in this session'
        : 'presence: the bridge gives no raw status with a seat value; taken from the firmware\'s seat sensor');
    }
    // The raw status is published when any of its values changes: the same seat state
    // again is nothing new, once it has been taken on this connection.
    const same = this._reported.has(VISIT_CAP) && this._reported.get(VISIT_CAP) === value;
    if (same && (value === null || this._seen.has(VISIT_CAP))) return;
    this._applyValue(spec, value);
  }

  // ---- odor extraction running -----------------------------------------------------------
  //
  // The toilet does not report whether its odor extraction fan runs, and the firmware has
  // no entity for it. The proxy device type has worked it out for months
  // (drivers/mera_comfort/device.js); this is the same reasoning with what the bridge
  // offers (aqc_odor_running, kind 'appstate'). It has not been compared with a fan
  // through the bridge yet:
  //   - on when someone sits down, unless the session's switch "Odor extraction" says it
  //     is off for this visit. The firmware reads that switch anew when a visit starts,
  //     so its value at the moment of sitting down may be the previous visit's: while
  //     someone is seated the status follows a change of the switch;
  //   - when they get up: off at once if the toilet's run-on is switched off, else after
  //     the run-on time (a device setting, 120 s by default: the toilet's own run-on is
  //     about two minutes and it does not tell when it is over);
  //   - a press of the odor button from Homey or a Flow flips it. Switched on with nobody
  //     seated, it is kept on for the run-on time: the firmware's README says the odor
  //     extraction can be started at any time, and that it runs on for about two minutes
  //     after use;
  //   - a short press of the odor extraction key of the remote control flips it in the
  //     same way, when the firmware reports that key (event "odor_extraction" of the
  //     "Remote control button" entity; _onRemoteKey);
  //   - never while the session lists neither the button nor the switch: the toilet has
  //     no odor extraction then, and the capability stays empty until it is removed.
  // What it cannot see: the odor key of a remote control whose keys the firmware does
  // not report (barloew's 1.38.0 does not know that key).
  //
  // A change the device sees happen fires the Flow cards "started" and "stopped" and
  // counts as a start today (see "day counters"). Bringing the status in line with what
  // is found at the first seat state after the device (re)started does neither. The end
  // of a run-on is kept in the device store, so it survives a restart of the app.

  _initOdor() {
    this._odorTimer = null;
    const stored = this.getStoreValue(ODOR_STORE_KEY) || {};
    this._odorUntil = Number.isFinite(stored.until) ? stored.until : null;
    this._odorOn = null;
    if (!this.hasCapability(ODOR_CAP)) return;
    const value = this.getCapabilityValue(ODOR_CAP);
    this._odorOn = value === true || value === false ? value : null;
    if (this._odorOn !== true) {
      this._forgetOdorRunOn();
      return;
    }
    // On, with no run-on pending: someone was seated when the app stopped. The first
    // seat state of the next session decides (_odorOnPresence).
    if (this._odorUntil === null) return;
    const left = this._odorUntil - Date.now();
    if (left > 0) this._scheduleOdorOff(left);
    else {
      // The run-on ended while the app was not running.
      this._forgetOdorRunOn();
      this._setOdor(false, { silent: true });
    }
  }

  /** Whether the toilet has odor extraction, as far as this session lists it. */
  _hasOdor() {
    return this.hasCapability(ODOR_CAP)
      && (this._entityByCapability.has(ODOR_BUTTON_CAP) || this._entityByCapability.has(ODOR_SWITCH_CAP));
  }

  _odorRunOnMs() {
    const setting = (this.getSettings() || {})[ODOR_RUN_ON_SETTING];
    const seconds = setting === null || setting === undefined || setting === '' ? NaN : Number(setting);
    return (Number.isFinite(seconds) ? Math.max(0, seconds) : DEFAULT_ODOR_RUN_ON_SECONDS) * 1000;
  }

  /**
   * Sets the status. silent: the status is only brought in line with what was found
   * (no Flow trigger, not a start); otherwise it is a change that was seen to happen.
   */
  _setOdor(value, { silent = false } = {}) {
    if (!this.hasCapability(ODOR_CAP) || this._odorOn === value) return;
    const was = this._odorOn;
    this._odorOn = value;
    this.setCapabilityValue(ODOR_CAP, value)
      .catch((err) => this.error('setCapabilityValue', ODOR_CAP, err.message));
    // What never ran did not stop: a status without a value only gets one.
    if (silent || (value === false && was !== true)) return;
    if (value === true && this._day) {
      this._day.odorStarts = (this._day.odorStarts || 0) + 1;
      this._saveDayCounts();
      this._showDayCounts();
    }
    const flows = this.homey.app && this.homey.app.bridgeFlows;
    if (flows) flows.onState(this, ODOR_CAP, value, !value, false);
  }

  _forgetOdorRunOn() {
    if (this._odorTimer) this.homey.clearTimeout(this._odorTimer);
    this._odorTimer = null;
    if (this._odorUntil === null) return;
    this._odorUntil = null;
    this.setStoreValue(ODOR_STORE_KEY, {})
      .catch((err) => this.error('Could not store the odor run-on', err.message));
  }

  /**
   * Switches the status off after ms. Sitting down with odor extraction enabled, a
   * change of the session's switch and the button all cancel it, so one that runs out
   * during a visit is the run-on of the visit before, with odor extraction off for
   * this one.
   */
  _scheduleOdorOff(ms) {
    if (this._odorTimer) this.homey.clearTimeout(this._odorTimer);
    this._odorTimer = null;
    if (!(ms > 0)) {
      this._forgetOdorRunOn();
      this._setOdor(false);
      return;
    }
    const until = Date.now() + ms;
    if (this._odorUntil === null || Math.abs(this._odorUntil - until) > 1000) {
      this._odorUntil = until;
      this.setStoreValue(ODOR_STORE_KEY, { until })
        .catch((err) => this.error('Could not store the odor run-on', err.message));
    }
    this._odorTimer = this.homey.setTimeout(() => {
      this._odorTimer = null;
      this._forgetOdorRunOn();
      if (this._deleted) return;
      this._setOdor(false);
    }, ms);
  }

  /** The toilet's run-on setting: false when it is known to be switched off. */
  _odorRunOnOff() {
    const live = this._liveValue(ODOR_RUN_ON_CAP);
    if (live === true || live === false) return live === false;
    return this.hasCapability(ODOR_RUN_ON_CAP) && this.getCapabilityValue(ODOR_RUN_ON_CAP) === false;
  }

  /**
   * Follows the seat state and the session's odor switch. prev: the value before, since
   * the device connected (undefined without one). stored: the value the capability held
   * before this one, possibly from before a restart of the app.
   */
  _trackOdor(cap, value, prev, stored) {
    if (value === null || (cap !== VISIT_CAP && cap !== ODOR_SWITCH_CAP) || !this._hasOdor()) return;
    try {
      if (cap === VISIT_CAP) this._odorOnPresence(value, prev, stored);
      else this._odorOnSwitch(value, prev);
    } catch (err) {
      this.error('could not follow the odor extraction:', (err && err.message) || err);
    }
  }

  _odorOnPresence(seated, prev, stored) {
    const sessionOff = this._liveValue(ODOR_SWITCH_CAP) === false;
    if (prev === undefined || prev === null) {
      // The first seat state since this device (re)started: nothing was seen to happen.
      if (seated) {
        if (this._odorOn === true) this._forgetOdorRunOn(); // a visit, not a run-on any more
        // Seated before the restart too: the same visit, and the status is as it was
        // left (possibly switched off by hand). Otherwise someone sat down meanwhile.
        else if (stored !== true && !sessionOff) this._setOdor(true, { silent: true });
        else if (this._odorOn === null) this._setOdor(false, { silent: true });
      } else if (this._odorOn === null) {
        this._setOdor(false, { silent: true });
      } else if (this._odorOn === true && !this._odorTimer) {
        // They got up while this device was not looking: the run-on starts from now.
        if (this._odorRunOnOff()) this._setOdor(false, { silent: true });
        else this._scheduleOdorOff(this._odorRunOnMs());
      }
      return;
    }
    if (seated === prev) return;
    if (seated) {
      // Off for this visit: a status that is on already (the run-on of the visit
      // before, a press of the button) is left to run out.
      if (sessionOff) return;
      this._forgetOdorRunOn();
      this._setOdor(true);
      return;
    }
    if (this._odorOn !== true) return;
    if (this._odorRunOnOff()) {
      this._forgetOdorRunOn();
      this._setOdor(false);
    } else this._scheduleOdorOff(this._odorRunOnMs());
  }

  _odorOnSwitch(enabled, prev) {
    if (prev === undefined || prev === null || enabled === prev) return;
    if (this._liveValue(VISIT_CAP) !== true) return; // between visits it only says what the next one starts with
    this._forgetOdorRunOn();
    this._setOdor(enabled);
  }

  /** The odor button was pressed from Homey or a Flow, and the bridge took the command. */
  _odorOnButton() {
    if (!this.hasCapability(ODOR_CAP)) return;
    if (this._odorOn === true) {
      this._forgetOdorRunOn();
      this._setOdor(false);
      return;
    }
    this._setOdor(true);
    // With nobody seated the toilet stops it by itself after its run-on time.
    if (this._liveValue(VISIT_CAP) !== true) this._scheduleOdorOff(this._odorRunOnMs());
  }

  /**
   * A key of the remote control, as the bridge's event entity reports it. A short press
   * of the odor extraction key starts or stops the fan (second hardware run, 2026-12-23,
   * a Mera Comfort with the owner's firmware build 1.38.0-mera2: the bridge carried the
   * key out as its odor command, log 01:16:01), so the status follows it exactly as it
   * follows the odor button in Homey. Not when the bridge is known to have no
   * connection to the toilet: it carries no key out then. A long press
   * ("odor_extraction_long") is another event and changes nothing. Never throws.
   */
  _onRemoteKey(type) {
    if (String(type) !== ODOR_KEY_EVENT) return;
    try {
      if (!this._hasOdor() || this._liveValue(TOILET_CAP) === false) return;
      this._odorOnButton();
    } catch (err) {
      this.error('could not follow the odor key of the remote control:', (err && err.message) || err);
    }
  }

  /**
   * The state of a number entity or a numeric sensor; null for "not a number", which is
   * how the firmware says "unknown" on an entity that does have a state (users.cpp
   * publishes NAN on a profile's signal sensor when its phone has not been seen for a
   * minute). As a value it would go into Insights and into the "changed" card's token.
   */
  static numberOf(state) {
    const n = Number(state);
    return Number.isFinite(n) ? n : null;
  }

  /**
   * The state of a profile's "IRK" sensor, reduced to whether a device key is stored.
   * The firmware shows dots and the last four digits of the key there. Even that is
   * not kept: it is part of a credential. What is counted is how often the sensor
   * reported in this session. The firmware publishes it only when it changes, so a
   * report after the first one says that a key was stored, replaced or removed, which
   * is how the repair view knows that a capture has succeeded.
   */
  _keyState(spec, state) {
    this._keyEvents.set(spec.cap, (this._keyEvents.get(spec.cap) || 0) + 1);
    if (!state || state.missingState) return null;
    return String(state.state === null || state.state === undefined ? '' : state.state).trim() !== '';
  }

  /**
   * The value of a capability id as the Flow conditions read it: for a Flow-only spec
   * the value its entity reported in this session, else what the capability holds.
   * null when there is none.
   */
  bridgeValue(cap) {
    const spec = SPEC_BY_CAP.get(cap);
    if (spec && spec.flowOnly) {
      const value = this._liveValue(cap);
      return value === undefined ? null : value;
    }
    if (!this.hasCapability(cap)) return null;
    const value = this.getCapabilityValue(cap);
    return value === undefined ? null : value;
  }

  /**
   * A moment in time from the toilet as the local date YYYY-MM-DD; null for "never"
   * (0, which the firmware sends as not-a-number) or no number.
   *
   * No timezone is applied, on purpose. The toilet's clock keeps LOCAL time: the
   * Geberit app and the bridge both set it to local seconds since 1970 (hub.cpp
   * sync_clock_), and the toilet stamps its descalings with that clock. The firmware
   * passes the number on as it is, so reading it as if it were UTC gives the date on
   * the wall at the toilet, which is the one wanted. (The firmware's own Homey app reads
   * it the same way.) The bridge sends it as a 32-bit float, exact to about two minutes.
   */
  _localDateOf(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return null;
    const date = new Date(seconds * 1000);
    return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
  }

  /** The state of an ESPHome time entity as "HH:MM"; null when it is not a time of day. */
  static timeOfDay(state) {
    const hour = Number(state && state.hour);
    const minute = Number(state && state.minute);
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  }

  // ---- the toilet's fault ---------------------------------------------------------------
  //
  // The firmware reports a fault twice: as the on/off "Toilet fault" sensor (Homey's
  // alarm_problem here) and as the "Last error" text, which holds the code (see
  // lib/bridge-faults.js). The Flow cards "the toilet reports a fault" and "the fault is
  // gone" need the code, so they follow the text: a fault that comes or goes between
  // two texts this device saw. Like every other trigger they do not fire on the first
  // value after the device (re)starts, and they do on a change while the bridge was away.

  _trackFault(cap, value, prev) {
    if (cap !== FAULT_CAP) return;
    const now = faultOf(value);
    const before = faultOf(prev);
    if (value !== null && value !== undefined && !now && this._faultTextLogged !== value) {
      // Seen once per text: the first thing to look at if the fault cards never fire.
      this._faultTextLogged = value;
      this.log(`the "Last error" text ${JSON.stringify(value)} is neither a fault code nor a known "no error": the fault cards ignore it`);
    }
    if (!now || !before || now.present === before.present) return;
    const flows = this.homey.app && this.homey.app.bridgeFlows;
    if (!flows || typeof flows.fireFault !== 'function') return;
    // "Cleared" describes the fault that went away, like the proxy's card: that is the
    // code worth putting in a notification. Its number is the current one, 0.
    const about = now.present ? { code: now.code, text: value } : { code: before.code, text: prev };
    const { hex, description } = describeFault(about.code, bridgeTexts.show(FAULT_CAP, about.text, this._language()), this._language());
    flows.fireFault(this, now.present ? 'occurred' : 'cleared', { code: now.code, hex, description });
  }

  /**
   * Whether the toilet reports a fault right now (the "an error is present" Flow card):
   * the bridge's own fault sensor when it has a value in this session, else what the
   * "Last error" text says; null when neither is known.
   */
  hasFault() {
    const problem = this._liveValue(PROBLEM_CAP);
    if (problem === true || problem === false) return problem;
    const fault = faultOf(this._liveValue(FAULT_CAP));
    return fault ? fault.present : null;
  }

  /**
   * Whether a status sensor shows anything but the idle text of its option list (the
   * "descaling is active" Flow card). The firmware sends the text in its own language,
   * so the position is looked up in the lists of every language; null when the sensor
   * has no value in this session or shows a text that is in none of them.
   */
  isBusy(cap) {
    const spec = SPEC_BY_CAP.get(cap);
    const value = this._liveValue(cap);
    if (!spec || !spec.optionKeys || value === null || value === undefined) return null;
    const positions = optionTable.positionsOf(spec.optionKeys, value);
    if (positions.size) return !positions.has(0);
    // Past the end of its list the firmware shows the bare number of the state.
    const text = String(value).trim();
    return /^\d+$/.test(text) ? Number(text) !== 0 : null;
  }

  _language() {
    try {
      return this.homey.i18n.getLanguage();
    } catch (err) {
      return 'en';
    }
  }

  // ---- options and ranges from the entity ----------------------------------------------
  //
  // What a select offers and how far a number goes is the toilet's to say, and the
  // firmware passes it on in the entity: the orientation light of a Sela has the modes
  // Off, On, Automatic and Time-controlled, that of a Mera Comfort Off, On, On approach
  // and In the dark; the spray of a Cama has three levels, not five. So after every
  // listing the capability gets the options or the range of its entity. Homey stores
  // capability options per device, so this is only done when they differ.

  async _applyEntityOptions(session, entries) {
    for (const { spec, entity } of entries) {
      if (this._session !== session) return;
      if (spec.flowOnly || !this.hasCapability(spec.cap)) continue;
      let wanted = null;
      if (spec.kind === 'number') wanted = this._numberOptions(spec, entity);
      else if (spec.kind === 'enum' && spec.neutral) wanted = this._enumOptions(spec, entity);
      if (!wanted) continue;
      if (typeof this.setCapabilityOptions !== 'function') return;
      let current = {};
      try {
        current = (typeof this.getCapabilityOptions === 'function' && this.getCapabilityOptions(spec.cap)) || {};
      } catch (err) {
        current = {}; // no options set yet
      }
      const effective = { ...BridgeDevice.defaultOptions(spec), ...current };
      if (Object.keys(wanted).every((key) => JSON.stringify(effective[key]) === JSON.stringify(wanted[key]))) continue;
      try {
        await this.setCapabilityOptions(spec.cap, { ...current, ...wanted });
        this.log(`${spec.cap}: options from the entity: ${JSON.stringify(spec.kind === 'number' ? wanted : wanted.values.map((v) => v.title.en))}`);
      } catch (err) {
        // The capability keeps what app.json says, which names every model's meaning.
        this.error('setCapabilityOptions', spec.cap, (err && err.message) || err);
      }
    }
  }

  /** What app.json gives a capability, in the terms of the options set here. */
  static defaultOptions(spec) {
    if (spec.kind === 'number') return { min: spec.min, max: spec.max, step: spec.step || 1 };
    return {};
  }

  /** { min, max, step } of a number entity, or null when it does not give a usable range. */
  _numberOptions(spec, entity) {
    const { minValue, maxValue, step } = entity.config || {};
    if (!Number.isFinite(minValue) || !Number.isFinite(maxValue) || maxValue <= minValue) return null;
    return { min: minValue, max: maxValue, step: Number.isFinite(step) && step > 0 ? step : spec.step || 1 };
  }

  /**
   * { values } of an enum whose ids only number the positions: one value per option
   * of the entity, titled in Homey's languages when the list is one the firmware is
   * known to have, else with the firmware's own texts.
   */
  _enumOptions(spec, entity) {
    const list = (entity.config || {}).optionsList;
    if (!Array.isArray(list) || !list.length) return null;
    if (list.length > spec.options.length) {
      this.error(`${spec.cap}: the entity has ${list.length} options, this app knows ${spec.options.length} positions`);
    }
    const titles = optionTable.titlesFor(spec.optionKeys, list.slice(0, spec.options.length));
    return { values: titles.map((title, i) => ({ id: spec.options[i], title })) };
  }

  /**
   * The options of a capability for the autocomplete of its Flow cards, as
   * [{ id, name }], or null when this device cannot say (no entity in this session):
   *   - an enum: the options its entity has, by id; for one whose ids only number the
   *     positions the name is the option in the user's language;
   *   - a status sensor: the texts it can show, in the user's language (the id is the
   *     text; the condition knows it in every language, see lib/bridge-texts.js).
   */
  bridgeOptions(cap) {
    const spec = SPEC_BY_CAP.get(cap);
    if (!spec) return null;
    if (spec.kind === 'enum') {
      const list = this._optionsOf(cap);
      if (!list) return null;
      if (spec.neutral) {
        const language = this._language();
        return optionTable.titlesFor(spec.optionKeys, list.slice(0, spec.options.length))
          .map((title, i) => ({ id: spec.options[i], name: title[language] || title.en }));
      }
      // The ids are the English options; the valid ones are those the entity has.
      const valid = list.length === spec.options.length ? spec.options : spec.options.filter((id) => list.includes(id));
      // Named in the user's language when the firmware's list is a known one
      // (spec.optionKeys: the same words the tile's picker shows), else by the id.
      const language = this._language();
      const titles = spec.optionKeys ? optionTable.titlesFor(spec.optionKeys, spec.options) : [];
      return valid.map((id) => {
        const title = titles[spec.options.indexOf(id)];
        return { id, name: (title && (title[language] || title.en)) || id };
      });
    }
    if (!this._session || !this.hasCapability(cap)) return null;
    const current = this._liveValue(cap);
    const langs = this._firmwareLanguages();
    let names = null;
    if (spec.optionKeys) names = optionTable.candidates(spec.optionKeys, current, this._language(), { langs });
    else if (spec.faultText) names = optionTable.candidates(['last_error_text'], current, this._language(), { first: 1, langs });
    if (!names) return null;
    const language = this._language();
    return [...new Set(names.map((name) => bridgeTexts.show(cap, name, language)))].map((name) => ({ id: name, name }));
  }

  /**
   * The languages the firmware of this session may be built in, told by the names of
   * its sub-devices ("Aktiv økt" is a Norwegian build); [] when they do not tell.
   */
  _firmwareLanguages() {
    const devices = (this._report && this._report.devices) || [];
    const names = {};
    for (const d of devices) if (d.group === 'session' || d.group === 'toilet') names[d.group] = d.name;
    return optionTable.languagesOf(names);
  }

  /**
   * How a capability value reads in a Flow token: for an enum whose options this app can
   * name (ids that only number the positions, or the firmware's English option texts
   * with a known list) and for a text of the firmware, as the tile shows it; null
   * for everything else (the value says it itself). The "is" condition of the same
   * capability compares the id, whatever the language.
   */
  bridgeLabel(cap, value) {
    const spec = SPEC_BY_CAP.get(cap);
    if (spec && spec.kind === 'textsensor') {
      const shown = bridgeTexts.show(cap, value, this._language());
      return shown === value ? null : shown;
    }
    if (!spec || spec.kind !== 'enum' || !(spec.neutral || spec.optionKeys)) return null;
    const hit = (this.bridgeOptions(cap) || []).find((o) => o.id === value);
    return hit ? hit.name : null;
  }

  // The bridge sends select options in its own language (Norwegian firmware says "Blå"),
  // while the enum capabilities and Flow cards use the English options as stable ids.
  // The firmware's option lists keep the same order in every language, so translate by
  // position when the lists line up; an exact match (English firmware) wins first.
  _optionsOf(cap) {
    const entity = this._entityByCapability.get(cap);
    const list = entity && entity.config && entity.config.optionsList;
    return Array.isArray(list) ? list : null;
  }

  _optionToId(spec, option) {
    const list = this._optionsOf(spec.cap);
    if (spec.neutral) {
      // The ids only number the positions (the options differ per model).
      const at = list ? list.indexOf(option) : -1;
      if (at >= 0 && at < spec.options.length) return spec.options[at];
      this.error(`no option id for "${option}" on ${spec.cap}`);
      return null;
    }
    if (spec.options.includes(option)) return option;
    const i = list ? list.indexOf(option) : -1;
    if (i >= 0 && list.length === spec.options.length) return spec.options[i];
    this.error(`no option id for "${option}" on ${spec.cap}`);
    return option;
  }

  _idToOption(spec, id) {
    const list = this._optionsOf(spec.cap);
    if (spec.neutral) {
      const at = spec.options.indexOf(id);
      if (!list || at < 0 || at >= list.length) {
        throw Object.assign(new Error(`this toilet has no option "${id}"`), { code: 'no_option', tokens: { option: this.bridgeLabel(spec.cap, id) || id } });
      }
      return list[at];
    }
    if (!list || list.includes(id)) return id;
    const i = spec.options.indexOf(id);
    if (i >= 0 && list.length === spec.options.length) return list[i];
    return id;
  }

  _registerCapabilityListeners() {
    for (const spec of CAPABILITY_SPECS) {
      if (this.hasCapability(spec.cap)) this._listen(spec);
    }
  }

  _listen(spec) {
    if (spec.flowOnly || !CONTROL_KINDS.has(spec.kind) || this._listening.has(spec.cap)) return;
    this._listening.add(spec.cap);
    this.registerCapabilityListener(spec.cap, (value) => this.sendBridgeCommand(spec.cap, value));
  }

  /**
   * Why a capability cannot be used right now, as a localized Error: Homey has no
   * connection to the bridge (with the cause, when the link gave one), or it has but
   * the bridge lists no entity for this capability. For a maintenance function that
   * means physical maintenance is switched off, for anything else that this toilet
   * does not have it. An entity that is listed but has not reported a value yet is
   * neither: the bridge is simply not ready with it.
   */
  bridgeUnavailableError(cap) {
    if (!this._session) {
      const cause = this._linkCause && this._linkCause.message;
      return new Error(cause || translate(this.homey, 'error.bridge.entity_unavailable'));
    }
    const spec = SPEC_BY_CAP.get(cap);
    if (!spec || this._entityByCapability.has(cap)) return new Error(translate(this.homey, 'error.bridge.entity_unavailable'));
    if (commandGate(spec).maintenance) return new Error(translate(this.homey, 'error.bridge.maintenance_off'));
    return new Error(translate(this.homey, 'error.bridge.not_on_toilet'));
  }

  /**
   * Throws, localized, when the firmware would drop a command to this capability
   * without telling anyone (lib/bridge-gates.js has the rules and their source). Only
   * on what the bridge reported in this session: an unknown state blocks nothing.
   */
  _checkCommandGate(spec) {
    const gate = commandGate(spec);
    if (gate.toilet && this._liveValue(TOILET_CAP) === false) {
      throw new Error(translate(this.homey, 'error.bridge.toilet_not_connected'));
    }
    if (gate.seated && this._liveValue(VISIT_CAP) === false) {
      throw new Error(translate(this.homey, 'error.bridge.not_seated'));
    }
    if (gate.lightState && this._lightUndecided()) {
      throw new Error(translate(this.homey, 'error.bridge.entity_unavailable'));
    }
    // The raw status of this session says the toilet does not report its light, and there
    // is no activation mode to switch it with instead (sendBridgeCommand).
    if (gate.lightState && lightReported(this._status) === false) {
      throw new Error(translate(this.homey, 'error.bridge.light_not_reported'));
    }
  }

  /**
   * Throws, localized, on a number outside the range its entity gives. The firmware
   * drops such a value without a word (hub.cpp write_setting republishes the old one),
   * and the range differs per toilet: three spray levels on some models, not five.
   */
  _checkRange(spec, entity, value) {
    if (spec.kind !== 'number') return;
    const { minValue, maxValue } = entity.config || {};
    const number = Number(value);
    if (!Number.isFinite(number) || !Number.isFinite(minValue) || !Number.isFinite(maxValue) || maxValue <= minValue) return;
    if (number >= minValue && number <= maxValue) return;
    throw new Error(translate(this.homey, 'error.bridge.out_of_range', { value: number, min: minValue, max: maxValue }));
  }

  // ---- users, stored profiles and pairing ----------------------------------------------
  //
  // Set up from the device's repair views (drivers/bridge/repair), which lib/bridge-users.js
  // describes: who is recognized by which phone, what each profile stores, and the
  // pairing of the bridge with the toilet and the remote control. The Flow cards use
  // the same methods. A device key (IRK) passes through setDeviceKey and nowhere else,
  // and is never logged or kept.

  /** What the repair views show (lib/bridge-users.js overview). */
  setupOverview() {
    return users.overview({
      reachable: this.isBridgeReachable(),
      entity: (cap) => this._entityByCapability.get(cap),
      value: (cap) => this._liveValue(cap),
      keyEvents: (cap) => this._keyEvents.get(cap) || 0,
      language: this._language(),
      target: this._linkTarget,
    });
  }

  /**
   * Makes the bridge wait two minutes for a phone or watch to pair with it and hand
   * over its key, which the bridge stores in the profile. kind: 'android' for an
   * Android device (the bridge then shows up as a keyboard), anything else for an
   * Apple device (a heart rate sensor). The firmware reads that choice at the moment
   * the capture starts, so the switch is set first, on the same connection.
   */
  async startDeviceLink(profile, kind) {
    const capture = `aqc_profile_${profile}_capture`;
    if (!SPEC_BY_CAP.has(capture)) throw new Error(`Unknown profile ${profile}`);
    if (!this._entityByCapability.has(capture)) throw this.bridgeUnavailableError(capture);
    const android = kind === 'android';
    if (this._entityByCapability.has(ANDROID_CAP)) {
      if (this._liveValue(ANDROID_CAP) !== android) await this.sendBridgeCommand(ANDROID_CAP, android);
    } else if (android) {
      throw this.bridgeUnavailableError(ANDROID_CAP);
    }
    await this.sendBridgeCommand(capture, true);
    this.log(`device link: the bridge waits ${users.CAPTURE_SECONDS} s for ${android ? 'an Android' : 'an Apple'} device to pair, for profile ${profile}`);
    return true;
  }

  /**
   * Stores a device key that is known already in a profile; '' removes the stored key.
   * The key is checked for its form here, because the firmware refuses a malformed one
   * with nothing but a line in its own log. It is passed on and not kept or logged.
   */
  async setDeviceKey(profile, key) {
    const cap = `aqc_profile_${profile}_key`;
    if (!SPEC_BY_CAP.has(cap)) throw new Error(`Unknown profile ${profile}`);
    const clean = users.cleanDeviceKey(key);
    if (clean === null) throw new Error(translate(this.homey, 'error.bridge.key_format'));
    await this.sendBridgeCommand(cap, clean);
    this.log(`device link: ${clean ? 'a key was entered for' : 'the key was removed from'} profile ${profile}`);
    return true;
  }

  /**
   * One change asked for by a repair view: { action, profile, setting, value, kind }.
   * Every action ends in sendBridgeCommand, so the same checks and messages apply as
   * for a Flow card. `value` may be a device key (action 'key'): it is not logged here
   * or by anything this calls.
   */
  async setupCommand({
    action, profile, setting, value, kind,
  } = {}) {
    const p = Number(profile);
    const of = (name) => {
      const cap = `aqc_profile_${p}_${name}`;
      if (!SPEC_BY_CAP.has(cap)) throw new Error(`Unknown profile ${profile}`);
      return cap;
    };
    switch (action) {
      case 'name':
        return this.sendBridgeCommand(of('name'), String(value === null || value === undefined ? '' : value).trim());
      case 'welcome':
        return this.sendBridgeCommand(of('welcome_light'), String(value));
      case 'threshold':
        return this.sendBridgeCommand('aqc_recognition_threshold', Number(value));
      case 'stored': {
        const cap = storedCap(String(setting), p);
        const spec = SPEC_BY_CAP.get(cap);
        if (!spec || !spec.stored) throw new Error(translate(this.homey, 'error.bridge.setting_not_in_profile'));
        return this.sendBridgeCommand(cap, spec.kind === 'number' ? Number(value) : Boolean(value));
      }
      case 'link':
        return this.startDeviceLink(p, kind);
      case 'key':
        return this.setDeviceKey(p, value);
      case 'unlink':
        return this.setDeviceKey(p, '');
      case 'clear':
        return this.sendBridgeCommand(of('clear'), true);
      case 'store':
        return this.sendBridgeCommand(of('store'), true);
      case 'pair_toilet':
        return this.sendBridgeCommand('aqc_pair_toilet', true);
      case 'pair_remote':
        return this.sendBridgeCommand('aqc_remote_pairing', Boolean(value));
      case 'unpair_remote':
        return this.sendBridgeCommand('aqc_remote_unpair', true);
      // Opens the window in which the Geberit Home app can add the toilet through the
      // bridge. Only a firmware with a button for it lists the entity; with any other
      // this fails with the device's own "not available" message.
      case 'add_app':
        await this.sendBridgeCommand('aqc_app_pairing', true);
        this.log('pairing: the bridge was told to open the window for adding the toilet in the Geberit Home app');
        return true;
      // Apple Home on the bridge. Switching it off makes the firmware restart the
      // bridge (hub.cpp SW_HOMEKIT), so the connection drops and comes back by itself.
      case 'homekit':
        await this.sendBridgeCommand('aqc_homekit', Boolean(value));
        this.log(`pairing: Apple Home on the bridge was switched ${value ? 'on' : 'off; the bridge restarts'}`);
        return true;
      // For a bridge that was moved or holds on to the wrong toilet: forget the toilet
      // and search again, and find out anew which functions the toilet has.
      // What this device keeps per toilet starts again with it, and only once the
      // bridge has taken the command: the day counters and the baseline of the Flow
      // triggers when the toilet may be another one (_forgetToilet), and with either
      // button the list of capabilities that have had an entity (_restartSeen), so the
      // tiles only the previous toilet had go after the bridge has listed the new set.
      // Both buttons, because a session may begin between the two with the old list.
      case 'search_toilet':
        await this.sendBridgeCommand('aqc_search_toilet', true);
        this.log('pairing: the bridge was told to forget its toilet and search for a nearby one; the day counters and the list of functions seen so far start again');
        this._forgetToilet();
        await this._restartSeen();
        return true;
      case 'rediscover':
        await this.sendBridgeCommand('aqc_rediscover', true);
        this.log('pairing: the bridge was told to discover the toilet\'s functions again; it may list other entities afterwards, and the list of functions seen so far starts again');
        await this._restartSeen();
        return true;
      default:
        throw new Error(`Unknown setup action ${action}`);
    }
  }

  // ---- status and the lid routines ------------------------------------------------------
  //
  // The repair views "Status" and "Calibrate lid" (drivers/bridge/repair), which
  // lib/bridge-service.js describes. The lid routines are deliberately neither tiles nor
  // Flow cards: they move the lid and store a position.
  //
  // The adjustment of the opening angle is a sequence the toilet has to be led out of:
  // after "start" it is in a service state (normal operation stops, its remote control
  // is locked) until "save". The toilet reports nothing about it, so this device
  // remembers that it sent "start" and not yet "save" (_lidRoutine), and:
  //   - saves when the repair view is closed with the adjustment open (finishLidRoutine);
  //   - if that cannot be sent (the bridge or the toilet is away, maintenance has been
  //     switched off), shows a warning on the device and saves as soon as it can
  //     (_retryLidSave), for as long as the firmware's maintenance window can last.
  // The note is kept in memory only: after an app restart the device no longer knows.

  /** Where the values of the repair views come from. */
  _serviceSource() {
    const zone = this._timezoneEntity;
    let match = null;
    if (this._session && this._report) {
      // The time zone select counts as recognized: the Status view uses it.
      const extra = zone && this._report.unmatched.some((u) => u.entity === zone) ? 1 : 0;
      match = {
        listed: (this._session.entities || []).length,
        matched: this._report.bound.length + extra,
        unmatched: this._report.unmatched.length - extra,
        duplicates: this._report.duplicates.length,
        table: TABLE.firmware ? TABLE.firmware.version : null,
      };
    }
    return {
      match,
      timezone: zone ? { value: zone.state ? zone.state.state : null, options: (zone.config && zone.config.optionsList) || [] } : null,
      reachable: this.isBridgeReachable(),
      cause: this._linkCause ? this._linkCause.message : null,
      value: (cap) => this._liveValue(cap),
      kept: (cap) => (this.hasCapability(cap) ? this.getCapabilityValue(cap) : null),
      listed: (cap) => this._entityByCapability.has(cap),
      language: this._language(),
      info: this._session ? this._session.deviceInfo : null,
      target: this._linkTarget,
      updatedAt: this._lastStateAt,
      timeZone: this._timeZone,
      routine: this._lidRoutine,
    };
  }

  /** What the "Status" repair view shows (lib/bridge-service.js statusOverview). */
  serviceStatus() {
    return service.statusOverview(this._serviceSource());
  }

  /**
   * Something the Status repair view asks the bridge to do: 'restart' (ESPHome's restart
   * button on the ESP), 'refresh' (read every setting from the toilet again),
   * 'timezone' (set the bridge's time zone to Homey's) or 'exit_maintenance' (hide
   * physical maintenance again). All but the time zone end in sendBridgeCommand, with
   * its checks and messages.
   */
  async serviceCommand(action) {
    const name = String(action);
    if (name === 'timezone') return this.useHomeyTimeZone();
    if (name === 'exit_maintenance') return this.endMaintenance();
    const cap = Object.prototype.hasOwnProperty.call(service.SERVICE_ACTIONS, name) ? service.SERVICE_ACTIONS[name] : null;
    if (!cap) throw new Error(`Unknown service action ${action}`);
    await this.sendBridgeCommand(cap, true);
    this.log(name === 'restart'
      ? 'the bridge was told to restart; the connection drops and comes back by itself'
      : 'the bridge was told to read every setting from the toilet again');
    return true;
  }

  _timeZoneSyncOn() {
    return (this.getSettings() || {})[TIME_ZONE_SETTING] !== false;
  }

  /**
   * Keeps the bridge's time zone equal to Homey's, when the device setting for it is on
   * (the default). The bridge sets the toilet's clock from its own time zone after
   * every session of the Geberit app, and the firmware's default is not Homey's: on the
   * first hardware run the bridge was on Europe/London in Norway, which sets the
   * toilet's clock an hour off. Once per session, when the select has said where it
   * is: set if Homey's zone is one of its options, logged once and left alone if not.
   * Never throws.
   */
  _syncTimeZone(session) {
    try {
      const entity = this._timezoneEntity;
      if (!entity || !session || typeof entity.on !== 'function' || !this._timeZoneSyncOn()) return;
      let done = false;
      const check = () => {
        try {
          if (done || this._session !== session || this._timezoneEntity !== entity || !this._timeZoneSyncOn()) return;
          const state = entity.state;
          const current = state && !state.missingState ? String(state.state || '').trim() : '';
          if (!current) return; // the select has not reported yet
          done = true;
          const zone = this._timeZone;
          if (!zone || current === zone) return;
          const options = (entity.config && entity.config.optionsList) || [];
          if (!options.includes(zone)) {
            if (this._zoneNotOffered !== zone) {
              this._zoneNotOffered = zone;
              this.log(`time zone: the bridge is on ${current} and does not offer Homey's ${zone}; left as it is (choose the nearest one on the bridge's own web page)`);
            }
            return;
          }
          entity.setState(zone);
          this.log(`time zone: the bridge was on ${current}; set to Homey's ${zone}, as the device setting asks`);
        } catch (err) {
          this.error('time zone: could not set the bridge to Homey\'s:', (err && err.message) || err);
        }
      };
      entity.on('state', check);
      check();
    } catch (err) {
      this.error('time zone: could not compare the bridge with Homey:', (err && err.message) || err);
    }
  }

  /**
   * Sets the bridge's time zone select to Homey's time zone, on request (the Status
   * view's button, for when the device setting that does it by itself is off): the
   * bridge sets the toilet's clock from it. Fails, localized, when the bridge is away,
   * lists no such select, or does not offer Homey's zone.
   */
  async useHomeyTimeZone() {
    const entity = this._timezoneEntity;
    if (!this._session || !entity || !entity.live) throw this.bridgeUnavailableError(null);
    const zone = this._timeZone;
    const options = (entity.config && entity.config.optionsList) || [];
    if (!zone || !options.includes(zone)) {
      throw new Error(translate(this.homey, 'error.bridge.timezone_not_offered', { zone: zone || '?' }));
    }
    const before = entity.state ? entity.state.state : null;
    try {
      entity.setState(zone);
    } catch (err) {
      const key = err && COMMAND_CAUSE_KEYS[err.code];
      if (key) throw new Error(translate(this.homey, key, err.tokens || {}));
      throw new Error(translate(this.homey, 'error.bridge.command_failed', { message: (err && err.message) || String(err) }));
    }
    this.log(`time zone: the bridge was set from ${before || 'unknown'} to Homey's ${zone}`);
    return true;
  }

  /** What the "Calibrate lid" repair view shows (lib/bridge-service.js lidOverview). */
  lidOverview() {
    return service.lidOverview(this._serviceSource());
  }

  /**
   * Closes the connection to the bridge and opens it again, which makes the bridge
   * list its entities and send every state anew (the "Reconnect" of the status view).
   * The bridge is the same one, so the values seen so far stay the baseline of the
   * Flow triggers and a visit that is being timed runs on.
   */
  reconnectBridge() {
    this.log('reconnect requested from the repair view');
    this._droppedAt = Date.now();
    this._reconnect({ sameBridge: true });
    return true;
  }

  /**
   * One step of a lid routine, asked for by the repair view: 'calibrate', or 'start',
   * 'up', 'down', 'save' of the opening angle. Each ends in sendBridgeCommand, so a
   * step the bridge would drop fails here with its reason: no connection to the
   * bridge or to the toilet, or physical maintenance switched off (the buttons are
   * then not listed). Added to that, in this order of the steps:
   *   - nothing that moves the lid is started while someone is seated;
   *   - "larger" and "smaller" only after "start", so a stray press changes nothing;
   *   - no calibration while the opening angle is open.
   * "save" is always let through: it is the way out.
   */
  async lidCommand(step) {
    const cap = Object.prototype.hasOwnProperty.call(service.LID_STEPS, String(step)) ? service.LID_STEPS[step] : null;
    if (!cap) throw new Error(`Unknown lid step ${step}`);
    const routine = this._lidRoutine;
    if ((step === 'up' || step === 'down') && !routine) throw new Error(translate(this.homey, 'error.bridge.lid_not_started'));
    if (step === 'calibrate' && routine) throw new Error(translate(this.homey, 'error.bridge.lid_angle_open'));
    if ((step === 'calibrate' || step === 'start') && this._liveValue(VISIT_CAP) === true) {
      throw new Error(translate(this.homey, 'error.bridge.lid_seated'));
    }
    await this.sendBridgeCommand(cap, true);
    this.log(`lid: sent "${step}" (${SPEC_BY_CAP.get(cap).bridgeKey}); the toilet does not confirm it`);
    if (step === 'start') this._openLidRoutine();
    else if (step === 'save') this._closeLidRoutine();
    else if (routine && routine.abandoned) {
      // Someone is at it again: no more saving behind their back.
      routine.abandoned = false;
      this._refreshWarning();
    }
    return true;
  }

  _openLidRoutine() {
    this._stopLidTimer();
    this._lidRoutine = { since: Date.now(), abandoned: false };
    this._lidTimer = this.homey.setTimeout(() => {
      this._lidTimer = null;
      if (!this._lidRoutine) return;
      this.error('lid: the opening angle was started and not saved within the maintenance window; no longer waiting to save it');
      this._lidRoutine = null;
      this._refreshWarning();
    }, LID_FORGET_MS);
    this._refreshWarning();
  }

  _closeLidRoutine() {
    this._stopLidTimer();
    this._lidRoutine = null;
    this._refreshWarning();
  }

  _stopLidTimer() {
    if (this._lidTimer) this.homey.clearTimeout(this._lidTimer);
    this._lidTimer = null;
  }

  /**
   * The repair view was closed. An opening angle that is still open is saved, which
   * keeps the position the lid has now and lets the toilet out of its service state.
   * Never throws. Returns whether nothing is left open.
   */
  async finishLidRoutine() {
    const routine = this._lidRoutine;
    if (!routine) return true;
    try {
      await this.lidCommand('save');
      this.log('lid: the repair view was closed with the opening angle open: saved the position');
      return true;
    } catch (err) {
      this.error('lid: the repair view was closed with the opening angle open, and it could not be saved:', (err && err.message) || err);
      if (this._lidRoutine === routine) {
        routine.abandoned = true;
        this._refreshWarning();
      }
      return false;
    }
  }

  /** Saves an opening angle nobody is looking after any more, once the toilet is reachable again. */
  _retryLidSave() {
    const routine = this._lidRoutine;
    if (!routine || !routine.abandoned || routine.saving) return;
    if (!this._entityByCapability.has(service.LID_STEPS.save)) return;
    routine.saving = true;
    this.lidCommand('save')
      .then(() => this.log('lid: saved the opening angle that was left open'))
      .catch((err) => this.error('lid: could not save the opening angle that was left open:', (err && err.message) || err))
      .then(() => { routine.saving = false; });
  }

  /**
   * Leaves physical maintenance (the firmware allows that much from here), which hides
   * the maintenance functions again: the "Exit maintenance" of the repair views. A
   * bridge that lists a button for it gets that button pressed; any other gets its
   * maintenance switch switched off. An opening angle that is open is saved first:
   * without maintenance the bridge would refuse the "save".
   */
  async endMaintenance() {
    if (this._lidRoutine) await this.lidCommand('save');
    if (this._entityByCapability.has(MAINTENANCE_EXIT_CAP)) {
      await this.sendBridgeCommand(MAINTENANCE_EXIT_CAP, true);
      this.log('maintenance: pressed the bridge\'s "Exit maintenance" button');
      return true;
    }
    const listed = this._entityByCapability.has(MAINTENANCE_CAP);
    await this.sendBridgeCommand(MAINTENANCE_CAP, false);
    if (listed) this.log('maintenance: switched the bridge\'s maintenance switch off');
    return true;
  }

  /**
   * Sends a command to the bridge entity behind a capability. Used by the capability
   * listeners and by the Flow action cards (lib/bridge-flows.js), so both take the same
   * path. A text entity (the profile user names) is writable from Flow even though its
   * capability is read-only in Homey.
   */
  async sendBridgeCommand(cap, value) {
    const spec = SPEC_BY_CAP.get(cap);
    const entity = this._entityByCapability.get(cap);
    if (spec && spec.remoteOnly && this._session && !entity) {
      // The maintenance switch. The firmware lists it only while maintenance is on and
      // lets it only switch maintenance off, so without an entity it is off already,
      // and on is not something the bridge can be asked for.
      if (value) throw new Error(translate(this.homey, 'error.bridge.maintenance_remote_only'));
      return true;
    }
    if (!spec || !entity) throw this.bridgeUnavailableError(cap);
    if (cap === LIGHT_CAP && this._lightFollowsMode()) {
      return this.sendBridgeCommand(LIGHT_MODE_CAP, value ? LIGHT_MODE_ON : LIGHT_MODE_OFF);
    }
    this._checkCommandGate(spec);
    this._checkRange(spec, entity, value);
    try {
      if (spec.kind === 'button') entity.push();
      else if (spec.kind === 'switch' || spec.kind === 'light') entity.setState(Boolean(value));
      else if (spec.kind === 'time') entity.setState(String(value));
      else if (spec.kind === 'number') entity.setState(Number(value));
      else if (spec.kind === 'enum') entity.setState(this._idToOption(spec, String(value)));
      else if (spec.kind === 'text') {
        // Checked here, as numbers of characters: a name like "100" is a valid name.
        const text = String(value);
        const { minLength, maxLength } = entity.config || {};
        if (Number.isFinite(minLength) && text.length < minLength) {
          throw Object.assign(new Error(`shorter than ${minLength} characters`), { code: 'text_too_short', tokens: { min: minLength } });
        }
        if (Number.isFinite(maxLength) && maxLength > 0 && text.length > maxLength) {
          throw Object.assign(new Error(`longer than ${maxLength} characters`), { code: 'text_too_long', tokens: { max: maxLength } });
        }
        entity.command({ state: text });
      } else throw new Error(`${cap} is read-only`);
    } catch (err) {
      // A cause the user can do something about is worded in their language.
      const key = err && COMMAND_CAUSE_KEYS[err.code];
      if (key) throw new Error(translate(this.homey, key, err.tokens || {}));
      // Anything else is the link's own English ("Not connected", ...), thrown when
      // the bridge drops mid-command: it stays as the detail of a localized message.
      throw new Error(translate(this.homey, 'error.bridge.command_failed', { message: (err && err.message) || String(err) }));
    }
    if (cap === ODOR_BUTTON_CAP) {
      try {
        this._odorOnButton();
      } catch (err) {
        this.error('could not follow the odor button:', (err && err.message) || err);
      }
    }
    return true;
  }

  async onSettings({ newSettings = {}, changedKeys = [] }) {
    // Refused here, with a message in the settings screen, rather than accepted and
    // left to fail in the background. Whitespace from a paste is fine: _config drops it.
    if (changedKeys.includes('encryption_key') && !isValidEncryptionKey(cleanEncryptionKey(newSettings.encryption_key))) {
      throw new Error(invalidKeyMessage(this.homey));
    }
    if (changedKeys.includes(TIME_ZONE_SETTING) && newSettings[TIME_ZONE_SETTING] !== false && this._session) {
      // Switched on with a session running: do now what the next session would do. The
      // new value is not in getSettings() until this returns.
      const session = this._session;
      this.homey.setTimeout(() => this._syncTimeZone(session), 0);
    }
    if (!['host', 'port', 'encryption_key'].some((k) => changedKeys.includes(k))) return;
    if (changedKeys.includes('host') || changedKeys.includes('port')) {
      // The address typed here wins: forget what mDNS said about the old one.
      this._discovered = null;
      this._hostOverride = null;
      this._setForeignHost(null);
      // Possibly another bridge, on another toilet: the session that follows decides
      // whether the day counters start again (_checkDayBridge).
      if (this._day) {
        this._day.moved = true;
        this._saveDayCounts();
      }
    }
    // Store the handle so _disconnect() can cancel it. Otherwise a delete or
    // unload within 500 ms of a settings change leaks a client that reconnects forever.
    if (this._reconnectTimer) this.homey.clearTimeout(this._reconnectTimer);
    this._reconnectTimer = this.homey.setTimeout(() => {
      this._reconnectTimer = null;
      this._reconnect();
    }, 500);
  }

  /** sameBridge: only the address changed (mDNS), so the bridge and its toilet are the same. */
  _reconnect({ sameBridge = false } = {}) {
    try {
      this._disconnect();
      if (!sameBridge) this._sittingSince = null; // possibly another bridge now
    } catch (err) {
      this.error('reconnect: could not close the old link:', (err && err.message) || err);
    }
    this._connect({ sameBridge });
  }

  _disconnect() {
    if (this._reconnectTimer) {
      this.homey.clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this._cancelPrune();
    this._cancelValueCheck();
    this._cancelLostTimer();
    this._clearToiletWarning();
    try {
      if (this._link) this._link.disconnect();
    } catch (err) {
      this.error('disconnect failed:', err.message);
    }
    this._link = null;
    this._session = null;
    this._report = null;
    this._timezoneEntity = null;
    this._entityByCapability = new Map();
    this._resetPresence();
  }

  _stopDayTimer() {
    if (this._dayTimer) this.homey.clearInterval(this._dayTimer);
    this._dayTimer = null;
  }

  /** Stops the run-on timer; what it was waiting for stays in the store for the next start. */
  _stopOdorTimer() {
    if (this._odorTimer) this.homey.clearTimeout(this._odorTimer);
    this._odorTimer = null;
  }

  async onUninit() {
    this._deleted = true;
    this._cancelAssertTimer();
    this._stopDayTimer();
    this._stopLidTimer();
    this._stopOdorTimer();
    this._disconnect();
  }

  async onDeleted() {
    this._deleted = true;
    this._cancelAssertTimer();
    this._stopDayTimer();
    this._stopLidTimer();
    this._stopOdorTimer();
    this._disconnect();
  }

}

module.exports = BridgeDevice;
