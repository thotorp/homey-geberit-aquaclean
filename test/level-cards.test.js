'use strict';

// The level cards count as the remote control does: five bars are 1 to 5, and the three
// temperatures have an "off" before them, which is 0. The cards they replace count from 0
// and stay for the Flows that have them.

const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');

const originalLoad = Module._load;
Module._load = function loadWithHomeyMock(request, parent, isMain) {
  if (request === 'homey') return { App: class App {}, Device: class Device {} };
  return originalLoad.call(this, request, parent, isMain);
};
const App = require('../app');
const Device = require('../drivers/mera_comfort/device');
Module._load = originalLoad;

const app = require('../app.json');
const { BUTTON_ORDER, CAPABILITY_ICON_VERSION, pairingOrder, shownLevel, wireLevel } = require('../drivers/mera_comfort/tiles');

const LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];
const PAIRS = {
  aquaclean_action_set_profile_level: 'aquaclean_action_set_profile_step',
  aquaclean_action_set_session_level: 'aquaclean_action_set_session_step',
  aquaclean_action_set_light_brightness: 'aquaclean_action_set_light_step',
  aquaclean_action_set_lid_sensor_range: 'aquaclean_action_set_lid_range_step'
};
const card = id => app.flow.actions.find(item => item.id === id);
const FROM_ONE = ['profile_anal_pressure', 'profile_anal_position', 'profile_lady_pressure', 'profile_lady_position', 'profile_dryer_fan_power'];
const FROM_ZERO = ['profile_seat_heat', 'profile_water_temperature', 'profile_dryer_temperature'];

function run() {
  const listeners = {};
  const flowCard = id => ({
    registerRunListener(listener) { listeners[id] = listener; return this; },
    registerArgumentAutocompleteListener() { return this; }
  });
  const instance = new App();
  instance.homey = { flow: { getActionCard: flowCard, getConditionCard: flowCard, getTriggerCard: flowCard, getDeviceTriggerCard: flowCard } };
  instance.registerSettingFlowCards();
  const calls = [];
  const device = {
    writeConfigSetting: async (...args) => { calls.push(['config', ...args]); },
    writeSessionSetting: async (...args) => { calls.push(['session', ...args]); }
  };
  return { listeners, device, calls };
}

test('every old level card is hidden and has a successor with the same choices', () => {
  for (const [old, now] of Object.entries(PAIRS)) {
    assert.equal(card(old).deprecated, true, old);
    assert.equal(card(now).deprecated, undefined, now);
    assert.deepEqual(card(now).title, card(old).title);
    const rest = item => item.args.filter(arg => arg.name !== 'value');
    assert.deepEqual(rest(card(now)), rest(card(old)));
  }
  const range = id => { const { min, max } = card(id).args.find(arg => arg.name === 'value'); return [min, max]; };
  assert.deepEqual(range(PAIRS.aquaclean_action_set_light_brightness), [1, 5]);
  assert.deepEqual(range(PAIRS.aquaclean_action_set_lid_sensor_range), [1, 5]);
  assert.deepEqual(range('aquaclean_action_set_light_brightness'), [0, 4], 'the old one is as it was');
  for (const id of [PAIRS.aquaclean_action_set_profile_level, PAIRS.aquaclean_action_set_session_level]) {
    for (const lang of LANGS) assert.match(card(id).hint[lang], /1.{1,8}5.*0.{1,8}5.*\(0/s, `${id} ${lang}`);
    assert.equal(new Set(LANGS.map(lang => card(id).hint[lang])).size, LANGS.length);
  }
});

test('the new cards count as the remote control, the old ones write what they always wrote', async () => {
  const { listeners, device, calls } = run();
  const last = () => calls.pop();
  for (const setting of [...FROM_ONE, ...FROM_ZERO]) {
    const less = FROM_ONE.includes(setting) ? 1 : 0;
    await listeners.aquaclean_action_set_profile_step({ device, setting, value: 3, profile: '2' });
    assert.deepEqual(last(), ['config', setting, 3 - less, 2]);
    await listeners.aquaclean_action_set_session_step({ device, setting, value: 5 });
    assert.deepEqual(last(), ['session', setting, 5 - less]);
    await listeners.aquaclean_action_set_profile_level({ device, setting, value: 3, profile: '2' });
    assert.deepEqual(last(), ['config', setting, 3, 2, { fromZero: true }]);
    await listeners.aquaclean_action_set_session_level({ device, setting, value: 4 });
    assert.deepEqual(last(), ['session', setting, 4, { fromZero: true }]);
  }
  await listeners.aquaclean_action_set_light_step({ device, value: 5 });
  assert.deepEqual(last(), ['config', 'light_brightness', 4]);
  await listeners.aquaclean_action_set_lid_range_step({ device, value: 1 });
  assert.deepEqual(last(), ['config', 'lid_sensor_range', 0]);
  await listeners.aquaclean_action_set_light_brightness({ device, value: 4 });
  assert.deepEqual(last(), ['config', 'light_brightness', 4, null, { fromZero: true }]);
  await listeners.aquaclean_action_set_lid_sensor_range({ device, value: 0 });
  assert.deepEqual(last(), ['config', 'lid_sensor_range', 0, null, { fromZero: true }]);
});

test('a message names the level as the card or slider it came from counts it', async () => {
  const device = Object.create(Device.prototype);
  device.homey = { __: key => (key.startsWith('error.') ? '{{min}}|{{max}}|{{value}}' : key) };
  device.log = () => {};
  device.error = () => {};
  const refused = async (method, ...args) => {
    let message = '';
    await assert.rejects(() => device[method](...args), error => { message = error.message; return true; });
    return message.split('|').map(Number);
  };
  // Step 0 on a card that starts at 1.
  assert.deepEqual(await refused('writeSessionSetting', 'profile_anal_pressure', wireLevel('profile_anal_pressure', 0)), [1, 5, 0]);
  assert.deepEqual(await refused('writeSessionSetting', 'profile_anal_pressure', 5, { fromZero: true }), [0, 4, 5]);
  assert.deepEqual(await refused('writeConfigSetting', 'profile_anal_pressure', -1, 1), [1, 5, 0]);
  assert.deepEqual(await refused('writeConfigSetting', 'light_brightness', 5, null, { fromZero: true }), [0, 4, 5]);
  assert.deepEqual(await refused('writeConfigSetting', 'profile_seat_heat', 6, 1), [0, 5, 6]);

  // The receipt of what was saved.
  const store = {};
  device.hasCapability = () => true;
  device.formatShortTime = () => '12:00';
  device.setCapabilityValue = async () => {};
  device.setStoreValue = async (key, value) => { store.last = value; };
  await device.noteSettingSaved('light_brightness', 4);
  assert.match(store.last, /: 5, 12:00$/);
  await device.noteSettingSaved('profile_water_temperature', 4, 1);
  assert.match(store.last, /: 4 \(/);
  assert.equal(shownLevel('light_mode', '2'), '2', 'a choice is not a level');
});

test('the first start of a new device moves nothing', async () => {
  const { capabilities } = app.drivers.find(driver => driver.id === 'mera_comfort');
  const caps = pairingOrder(capabilities);
  assert.deepEqual([...caps].sort(), [...capabilities].sort());
  assert.deepEqual(caps.filter(cap => BUTTON_ORDER.includes(cap)), BUTTON_ORDER.filter(cap => capabilities.includes(cap)));
  const device = Object.create(Device.prototype);
  const store = { capabilityIconVersion: CAPABILITY_ICON_VERSION };
  const moved = [];
  Object.assign(device, {
    driver: { manifest: { capabilities } },
    log() {}, error() {},
    getCapabilities: () => [...caps],
    hasCapability: cap => caps.includes(cap),
    getStoreValue: key => (key in store ? store[key] : null),
    setStoreValue: async (key, value) => { store[key] = value; },
    addCapability: async cap => { moved.push(`+${cap}`); },
    removeCapability: async cap => { moved.push(`-${cap}`); }
  });
  await device.refreshCapabilityDefinitions();
  await device.alignCapabilityOrderToManifest();
  await device.orderButtons();
  assert.deepEqual(moved, []);
  // Without the version, as a device paired before this one: the connection tile once.
  delete store.capabilityIconVersion;
  await device.refreshCapabilityDefinitions();
  assert.deepEqual(moved, ['-aquaclean_connection_state', '+aquaclean_connection_state']);
});
