'use strict';

// Shared by the bridge device tests: a bridge session built from the real SPECS and
// name table with real BridgeEntity objects, and a BridgeDevice running its real onInit
// on a recording Homey. Not a test file itself (the runner finds no tests in it).

const EventEmitter = require('node:events');
const Module = require('node:module');

const originalLoad = Module._load;
Module._load = function loadWithHomeyMock(request, parent, isMain) {
  if (request === 'homey') return { Device: class Device {}, Driver: class Driver {} };
  return originalLoad.call(this, request, parent, isMain);
};
const BridgeDevice = require('../drivers/bridge/device');
const BridgeDriver = require('../drivers/bridge/driver');
Module._load = originalLoad;

const { SPECS, ESP_CLASS_BY_KIND, DERIVED_KINDS, isCapability } = require('../lib/bridge-entities');
const optionTable = require('../lib/bridge-options');
const { TABLE, groupOfSpec } = require('../lib/entity-map');
const { BridgeEntity } = require('../lib/bridge-link');

// The specs an entity can back: not what the device works out itself (the day counters,
// the odor status).
const ENTITY_SPECS = SPECS.filter((s) => !DERIVED_KINDS.has(s.kind));
// The specs that are Homey capabilities (not the Flow-only ones).
const CAPABILITIES = SPECS.filter(isCapability).map((s) => s.cap);
const spec = (cap) => SPECS.find((s) => s.cap === cap);
// The option list an English firmware gives a select: the ids of the spec, which are
// the English options, or for an enum whose ids only number the positions the
// firmware's own list (`variant`: which of its lists, by option key).
const englishOptions = (s, variant) => (s.neutral ? [...optionTable.listIn(variant || s.optionKeys[0], 'en')] : [...s.options]);

// English sub-devices, with the ESPHome device ids of this fake firmware.
const DEVICE_NAMES = {
  session: 'Active session', toilet: 'AquaClean Toilet', maintenance: 'Physical maintenance',
};
for (let p = 1; p <= 6; p++) DEVICE_NAMES[`profile_${p}`] = `User profile ${p}`;
const DEVICES = TABLE.groups.slice(1).map((group, i) => ({ deviceId: 100 + i, name: DEVICE_NAMES[group], group }));
const deviceIdOf = (s) => {
  const group = TABLE.groups[groupOfSpec(s)];
  return group ? DEVICES.find((d) => d.group === group).deviceId : 0;
};

const INFO = {
  name: 'geberit-aquaclean',
  friendlyName: 'Geberit AquaClean Bridge',
  macAddress: 'AA:BB:CC:DD:EE:FF',
  projectName: 'geberit.aquaclean',
  projectVersion: '1.38.0',
  esphomeVersion: '2025.11.0',
  compilationTime: 'Dec 20 2026, 10:00:00',
  model: 'esp32-s3-devkitc-1',
};

/**
 * A session as BridgeLink emits it: one English entity for every spec except those in
 * `without`, plus `extra` ([type, name, deviceId]) entities. sent collects the commands.
 * config: { cap: fields } merged into the listing of that capability's entity (another
 * range, another option list).
 */
function session({ without = [], extra = [], info = INFO, devices = DEVICES, config: overrides = {} } = {}) {
  const sent = [];
  const link = { _command: (entity, fields) => sent.push({ entity, fields }) };
  const entities = [];
  let key = 1;
  for (const s of ENTITY_SPECS) {
    if (without.includes(s.cap)) continue;
    const config = { key: key++, name: s.name, deviceId: deviceIdOf(s) };
    if (s.kind === 'number') Object.assign(config, { minValue: s.min, maxValue: s.max });
    if (s.kind === 'enum') config.optionsList = englishOptions(s);
    Object.assign(config, overrides[s.cap] || {});
    entities.push(new BridgeEntity(link, ESP_CLASS_BY_KIND[s.kind], config));
  }
  for (const [type, name, deviceId] of extra) entities.push(new BridgeEntity(link, type, { key: key++, name, deviceId }));
  const byCap = (cap) => {
    const s = spec(cap);
    return entities.find((e) => e.name === s.name && e.deviceId === deviceIdOf(s) && e.type === ESP_CLASS_BY_KIND[s.kind]);
  };
  return {
    deviceInfo: info, devices: devices.map(({ deviceId, name }) => ({ deviceId, name })), entities, sent, byCap,
  };
}

/** Stands in for lib/bridge-link.js: records what the device asks of it, opens no socket. */
class FakeLink extends EventEmitter {

  constructor(options) {
    super();
    this.options = options;
    this.connects = 0;
    this.closed = false;
  }

  connect() { this.connects += 1; }

  disconnect() { this.closed = true; }

}

/**
 * A BridgeDevice on a recording Homey, after its real onInit. Without a host in
 * `settings` it starts no link. A link is always a FakeLink, collected in dev.links.
 * `before` runs on the device before onInit.
 */
async function device({
  caps = CAPABILITIES, store = {}, values = {}, settings = {}, id = 'aabbccddeeff', before = null, language = 'en',
} = {}) {
  const dev = Object.create(BridgeDevice.prototype);
  dev.caps = new Set(caps);
  dev.values = { ...values };
  dev.store = JSON.parse(JSON.stringify(store));
  dev.logs = [];
  dev.errors = [];
  dev.listeners = {};
  dev.added = [];
  dev.removed = [];
  dev.timers = [];
  dev.homey = {
    __: (key) => key,
    i18n: { getLanguage: () => language },
    app: {},
    setTimeout: (fn, ms) => { const t = { fn, ms, live: true }; dev.timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.live = false; },
    setInterval: () => ({}),
    clearInterval: () => {},
  };
  dev.log = (...args) => dev.logs.push(args.join(' '));
  dev.error = (...args) => dev.errors.push(args.join(' '));
  dev.settings = { ...settings };
  dev.getSettings = () => ({ ...dev.settings });
  dev.setSettings = async (changes) => { Object.assign(dev.settings, changes); };
  dev.getData = () => ({ id });
  dev.warnings = [];
  dev.warning = null;
  dev.setWarning = async (message) => { dev.warning = message; dev.warnings.push(message); };
  dev.unsetWarning = async () => { dev.warning = null; };
  dev.hasCapability = (cap) => dev.caps.has(cap);
  dev.addCapability = async (cap) => { dev.caps.add(cap); dev.added.push(cap); };
  // Homey drops the capability's listener with it (not documented either way, so the
  // harness takes the case the device has to survive).
  dev.removeCapability = async (cap) => { dev.caps.delete(cap); delete dev.values[cap]; delete dev.listeners[cap]; dev.removed.push(cap); };
  // Homey throws on a capability the device does not have.
  const known = (cap) => { if (!dev.caps.has(cap)) throw new Error(`Invalid Capability: ${cap}`); };
  dev.getCapabilityValue = (cap) => { known(cap); return cap in dev.values ? dev.values[cap] : null; };
  dev.setCapabilityValue = async (cap, value) => { known(cap); dev.values[cap] = value; };
  dev.registerCapabilityListener = (cap, fn) => { known(cap); dev.listeners[cap] = fn; };
  dev.options = {};
  dev.optionCalls = [];
  dev.getCapabilityOptions = (cap) => { known(cap); return dev.options[cap] || {}; };
  dev.setCapabilityOptions = async (cap, options) => { known(cap); dev.options[cap] = JSON.parse(JSON.stringify(options)); dev.optionCalls.push({ cap, options }); };
  dev.getStoreValue = (key) => dev.store[key];
  dev.setStoreValue = async (key, value) => { dev.store[key] = JSON.parse(JSON.stringify(value)); };
  dev.setAvailable = async () => { dev.available = true; };
  dev.unavailableLog = [];
  dev.setUnavailable = async (message) => { dev.available = false; dev.unavailable = message; dev.unavailableLog.push(message); };
  dev.links = [];
  dev._createLink = (options) => { const link = new FakeLink(options); dev.links.push(link); return link; };
  if (before) before(dev);
  await dev.onInit();
  // Runs the pending timers; with `ms`, only those set for that delay.
  dev.runTimers = async (ms) => {
    const due = dev.timers.filter((t) => t.live && (ms === undefined || t.ms === ms));
    dev.timers = dev.timers.filter((t) => !due.includes(t));
    for (const t of due) { t.live = false; t.fn(); }
    await new Promise((resolve) => setImmediate(resolve));
  };
  return dev;
}


const state = (value) => ({ state: value, missingState: false });

// The toilet's raw status text as the test bridge sent it for a Mera Comfort (first
// hardware run, 2026-12-22): twelve index:value pairs, 8 to 10 not reported (-1).
// values: { index: value } to set, e.g. { 0: 1 } for someone seated.
const rawStatus = (values = {}) => {
  const all = [0, 0, 0, 0, 0, 0, 0, 0, -1, -1, -1, 0];
  for (const [index, value] of Object.entries(values)) all[Number(index)] = value;
  return all.map((value, index) => `${index}:${value}`).join(' ');
};

/**
 * A change of the seat as the firmware reports it (hub.cpp handle_status_): the
 * "User detected" sensor first, then the raw status text, in the same moment. Each
 * only if the session lists it. status: further raw status values ({ 9: 0 }).
 */
function seat(s, seated, status = {}) {
  const sensor = s.byCap('aqc_user_present');
  const raw = s.byCap('aqc_raw_status');
  if (sensor) sensor.emit('state', state(seated));
  if (raw) raw.emit('state', state(rawStatus({ ...status, 0: seated ? 1 : 0 })));
}

module.exports = {
  BridgeDevice, BridgeDriver, FakeLink, ENTITY_SPECS, CAPABILITIES, DEVICES, INFO, spec, deviceIdOf, englishOptions, session, device, state,
  rawStatus, seat,
};
