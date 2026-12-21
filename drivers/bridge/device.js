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

class BridgeDevice extends Homey.Device {

  async onInit() {
    patchEsphomeMessageIds((message) => this.log(message));
    this._entityByCapability = new Map(); // cap -> ESPHome entity
    this._profileByDeviceId = new Map();  // ESPHome sub-device id -> profile number
    this._pendingProfileEntities = [];    // entities awaiting a known profile number
    this._lastValue = new Map();          // cap -> last value seen since this device connected (Flow change detection)
    this._seen = new Set();               // caps that got a value on the current bridge connection
    this._registerCapabilityListeners();
    this._connect();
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
    this._lastValue.set(spec.cap, value);
    this._seen.add(spec.cap);
    this.setCapabilityValue(spec.cap, value)
      .catch((err) => this.error('setCapabilityValue', spec.cap, err.message));
    const flows = this.homey.app && this.homey.app.bridgeFlows;
    if (flows) flows.onState(this, spec.cap, value, prev, fresh);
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

  async onUninit() {
    this._disconnect();
  }

  async onDeleted() {
    this._disconnect();
  }

}

module.exports = BridgeDevice;
