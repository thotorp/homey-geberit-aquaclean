'use strict';

// Homey client for the Geberit AquaClean bridge by barloew:
// https://github.com/barloew/geberit-aquaclean-bridge-for-esp (MIT).
// The bridge firmware does the Bluetooth and Geberit-protocol work and exposes the
// toilet over the ESPHome native API; this device only consumes that API and maps the
// entities onto Homey capabilities (see lib/bridge-entities.js and lib/entity-map.js).

const Homey = require('homey');
const { Client } = require('@2colors/esphome-native-api');
const { patchEsphomeMessageIds } = require('../../lib/esphome-patch');
const { translate } = require('../../lib/i18n');
const {
  SPECS,
  CONTROL_KINDS,
  matchStandalone,
  profileFromRssi,
  matchProfileSibling,
  isProfileSiblingCandidate,
} = require('../../lib/entity-map');

const SPEC_BY_CAP = new Map(SPECS.map((s) => [s.cap, s]));

// Day counters (kind 'daycount'), keyed by the lifetime total they are derived from.
const DAY_COUNTERS = SPECS.filter((s) => s.kind === 'daycount');
const DAY_COUNTER_BY_SOURCE = new Map(DAY_COUNTERS.map((s) => [s.from, s]));
const DAY_STORE_KEY = 'dayCounts';
const DAY_CHECK_MS = 5 * 60 * 1000;
// The seat sensor that times a visit, for the "visit lasted longer than" card.
const VISIT_CAP = 'aqc_user_present';
// A visit timed live survives a reconnect only if the bridge was away this briefly.
const SHORT_DROP_MS = 60 * 1000;

class BridgeDevice extends Homey.Device {

  async onInit() {
    patchEsphomeMessageIds((message) => this.log(message));
    this._entityByCapability = new Map(); // cap -> ESPHome entity
    this._profileByDeviceId = new Map();  // ESPHome sub-device id -> profile number
    this._pendingProfileEntities = [];    // entities awaiting a known profile number
    this._lastValue = new Map();          // cap -> last value seen since this device connected (Flow change detection)
    this._seen = new Set();               // caps that got a value on the current bridge connection
    this._sittingSince = null;            // start of a visit seen live, for its duration
    await this._ensureCapabilities();
    await this._initDayCounters();
    this._registerCapabilityListeners();
    this._connect();
  }

  // A bridge paired on an older app version lacks the capabilities added since. Add
  // them, so an app update reaches devices that already exist.
  async _ensureCapabilities() {
    for (const spec of SPECS) {
      if (this.hasCapability(spec.cap)) continue;
      await this.addCapability(spec.cap)
        .catch((err) => this.error('addCapability', spec.cap, err.message));
    }
  }

  // ---- day counters ----------------------------------------------------------------
  //
  // "Today" is the toilet's lifetime total now minus the total at the start of the local
  // day. The toilet keeps the totals and the bridge reads them hourly and after every
  // visit, so a visit while Homey was off still counts. On a new day the baseline is the
  // last total seen the day before. A total first seen in the middle of a day counts from
  // there; one that goes down (the toilet was reset) restarts the baseline.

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
      const count = Number.isFinite(base) && Number.isFinite(last) ? Math.max(0, last - base) : null;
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

  _config() {
    const s = this.getSettings();
    return {
      host: s.host,
      port: Number(s.port) || 6053,
      encryptionKey: s.encryption_key || '',
    };
  }

  _connect() {
    const { host, port, encryptionKey } = this._config();
    if (!host) {
      this.setUnavailable(translate(this.homey, 'error.bridge.no_address')).catch(() => {});
      return;
    }

    this.log(`Connecting to bridge ${host}:${port}`);
    // Stay unavailable until the bridge initializes. Without this a device whose
    // bridge is offline on first connect would sit "available" with no entities,
    // because the library only emits 'disconnected' after a successful connect.
    this.setUnavailable(translate(this.homey, 'error.bridge.connecting')).catch(() => {});
    // A (re)started device has no baseline: its first values fire no Flow triggers.
    this._lastValue.clear();
    this._seen.clear();
    const client = new Client({
      host,
      port,
      encryptionKey,
      clientInfo: 'Homey AquaClean Bridge',
      reconnect: true,
      reconnectInterval: 15000,
      clearSession: true,
    });
    this._client = client;

    client.on('connected', () => this.log('bridge socket connected'));
    client.on('initialized', () => {
      this._resolvePendingProfiles();
      this.log('bridge initialized (entities listed, states subscribed)');
      this.setAvailable().catch(() => {});
    });
    client.on('disconnected', () => {
      // The library reconnects on its own and lists every entity again as a new object.
      // Keep _lastValue, so a change that happened while the bridge was away (say it
      // rebooted on a fault) still fires its trigger, but mark every capability unseen
      // so a value that merely comes back unchanged fires nothing. Entities still
      // waiting for their profile belong to the old session and are destroyed.
      this._seen.clear();
      this._pendingProfileEntities = [];
      this._droppedAt = Date.now();
      this.setUnavailable(translate(this.homey, 'error.bridge.disconnected')).catch(() => {});
    });
    client.on('error', (err) => this.error('bridge error:', (err && err.message) || err));
    client.on('newEntity', (entity) => this._onEntity(entity));

    try {
      client.connect();
    } catch (err) {
      this.error('connect() failed:', err.message);
      this.setUnavailable(translate(this.homey, 'error.bridge.connect_failed', { message: err.message })).catch(() => {});
    }
  }

  _onEntity(entity) {
    const cfg = entity.config || {};
    // Discovery log: every entity the bridge exposes. Use this to tune bridge-entities.js.
    this.log(
      `entity type=${entity.type} key=${cfg.key} objectId=${cfg.objectId || ''} `
      + `name=${JSON.stringify(cfg.name || '')} deviceId=${cfg.deviceId || 0}`,
    );

    // Learn the sub-device id -> profile number from each profile's RSSI entity.
    const rssiProfile = profileFromRssi(entity);
    if (rssiProfile != null && cfg.deviceId != null) {
      this._profileByDeviceId.set(cfg.deviceId, rssiProfile);
      this._resolvePendingProfiles();
    }

    // 1. Standalone entities (unique object_id / name), including the RSSI sensors.
    const spec = matchStandalone(entity);
    if (spec) {
      this._bind(spec, entity);
      return;
    }

    // 2. Colliding per-profile siblings: resolve now if we know the profile, else defer.
    if (isProfileSiblingCandidate(entity)) {
      if (cfg.deviceId != null && this._profileByDeviceId.has(cfg.deviceId)) {
        const sib = matchProfileSibling(this._profileByDeviceId.get(cfg.deviceId), entity);
        if (sib) this._bind(sib, entity);
      } else {
        this._pendingProfileEntities.push(entity);
      }
    }
  }

  _resolvePendingProfiles() {
    if (!this._pendingProfileEntities.length) return;
    const still = [];
    for (const entity of this._pendingProfileEntities) {
      const deviceId = (entity.config || {}).deviceId;
      const profile = deviceId != null ? this._profileByDeviceId.get(deviceId) : undefined;
      const sib = profile != null ? matchProfileSibling(profile, entity) : null;
      if (sib) this._bind(sib, entity);
      else still.push(entity);
    }
    this._pendingProfileEntities = still;
  }

  _bind(spec, entity) {
    if (!this.hasCapability(spec.cap)) return;
    this._entityByCapability.set(spec.cap, entity);
    if (entity.state !== undefined && entity.state !== null) this._applyState(spec, entity.state);
    entity.on('state', (state) => this._applyState(spec, state));
    this.log(`mapped ${(entity.config || {}).objectId || (entity.config || {}).name} -> ${spec.cap}`);
  }

  _applyState(spec, state) {
    if (spec.kind === 'button') return; // buttons carry no state
    const missing = state && state.missingState;
    let value = null;
    if (!missing) {
      if (spec.kind === 'switch' || spec.kind === 'binsensor') value = Boolean(state.state);
      else if (spec.kind === 'number' || spec.kind === 'numsensor') value = Number(state.state);
      else if (spec.kind === 'enum') value = this._optionToId(spec, String(state.state));
      else value = String(state.state); // textsensor / text
    }
    const prev = this._lastValue.get(spec.cap);
    const fresh = !this._seen.has(spec.cap);
    // The value Homey kept from before an app restart; the threshold cards compare with
    // it, like the proxy's, so a crossing during the restart is not lost.
    const stored = this.getCapabilityValue(spec.cap);
    this._lastValue.set(spec.cap, value);
    this._seen.add(spec.cap);
    this.setCapabilityValue(spec.cap, value)
      .catch((err) => this.error('setCapabilityValue', spec.cap, err.message));
    const flows = this.homey.app && this.homey.app.bridgeFlows;
    if (flows) flows.onState(this, spec.cap, value, prev, fresh, stored);
    this._trackVisit(spec.cap, value, prev, fresh);
    this._countToday(spec.cap, value);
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
    if (spec.options.includes(option)) return option;
    const list = this._optionsOf(spec.cap);
    const i = list ? list.indexOf(option) : -1;
    if (i >= 0 && list.length === spec.options.length) return spec.options[i];
    this.error(`no option id for "${option}" on ${spec.cap}`);
    return option;
  }

  _idToOption(spec, id) {
    const list = this._optionsOf(spec.cap);
    if (!list || list.includes(id)) return id;
    const i = spec.options.indexOf(id);
    if (i >= 0 && list.length === spec.options.length) return list[i];
    return id;
  }

  _registerCapabilityListeners() {
    for (const spec of SPECS) {
      if (!CONTROL_KINDS.has(spec.kind)) continue;
      if (!this.hasCapability(spec.cap)) continue;
      this.registerCapabilityListener(spec.cap, (value) => this.sendBridgeCommand(spec.cap, value));
    }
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
    if (!spec || !entity) throw new Error(translate(this.homey, 'error.bridge.entity_unavailable'));
    try {
      if (spec.kind === 'button') entity.push();
      else if (spec.kind === 'switch') entity.setState(Boolean(value));
      else if (spec.kind === 'number') entity.setState(Number(value));
      else if (spec.kind === 'enum') entity.setState(this._idToOption(spec, String(value)));
      else if (spec.kind === 'text') {
        // Text.setState compares the string itself with the length limits, so it rejects
        // a name like "100" and lets one that is too long through. Check the length here
        // and send the command directly.
        const text = String(value);
        const { minLength, maxLength } = entity.config || {};
        if (Number.isFinite(minLength) && text.length < minLength) throw new Error(`shorter than ${minLength} characters`);
        if (Number.isFinite(maxLength) && maxLength > 0 && text.length > maxLength) throw new Error(`longer than ${maxLength} characters`);
        entity.command({ state: text });
      } else throw new Error(`${cap} is read-only`);
    } catch (err) {
      // The library throws raw English ("Not connected", out-of-range, ...) when
      // the bridge drops mid-command. Surface a localized message instead.
      throw new Error(translate(this.homey, 'error.bridge.command_failed', { message: (err && err.message) || String(err) }));
    }
    return true;
  }

  async onSettings({ changedKeys }) {
    if (['host', 'port', 'encryption_key'].some((k) => changedKeys.includes(k))) {
      // Store the handle so _disconnect() can cancel it. Otherwise a delete or
      // unload within 500 ms of a settings change leaks a client that reconnects forever.
      if (this._reconnectTimer) this.homey.clearTimeout(this._reconnectTimer);
      this._reconnectTimer = this.homey.setTimeout(() => {
        this._reconnectTimer = null;
        this._reconnect();
      }, 500);
    }
  }

  _reconnect() {
    this._disconnect();
    this._entityByCapability.clear();
    this._profileByDeviceId.clear();
    this._pendingProfileEntities = [];
    this._sittingSince = null; // possibly another bridge now
    this._connect();
  }

  _disconnect() {
    if (this._reconnectTimer) {
      this.homey.clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    try {
      if (this._client) this._client.disconnect();
    } catch (err) {
      this.error('disconnect failed:', err.message);
    }
    this._client = null;
  }

  _stopDayTimer() {
    if (this._dayTimer) this.homey.clearInterval(this._dayTimer);
    this._dayTimer = null;
  }

  async onUninit() {
    this._stopDayTimer();
    this._disconnect();
  }

  async onDeleted() {
    this._stopDayTimer();
    this._disconnect();
  }

}

module.exports = BridgeDevice;
