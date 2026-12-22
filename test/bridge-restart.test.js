'use strict';

// What the bridge device makes of the states around a restart of the bridge, with the
// real device (drivers/bridge/device.js), the real Flow runtime (lib/bridge-flows.js)
// and the generated card map.
//
// After a restart Homey is back (15 s retry) before the bridge has read the toilet, and
// ESPHome's first dump reports every entity it has not read yet as "missing". That is
// not a value: it empties the tile, but the baseline of the Flow triggers stays the
// last real value from before the restart. The same holds for a sensor that says "not a
// number" in the middle of a session.

const test = require('node:test');
const assert = require('node:assert/strict');

const { session, device, state } = require('./bridge-harness');
const { BridgeFlows } = require('../lib/bridge-flows');

const MISSING = { state: false, missingState: true };
const NO_TEXT = { state: '', missingState: true };
const NO_NUMBER = { state: 0, missingState: true };
const FAULT = 'Error code 040B (Shower unit)';

/** A device with the real BridgeFlows on a homey.flow that records what fires. */
async function flowDevice(options) {
  const dev = await device(options);
  const fired = [];
  const cards = new Map();
  const get = (id) => {
    if (!cards.has(id)) {
      cards.set(id, {
        registerRunListener() { return this; },
        registerArgumentAutocompleteListener() { return this; },
        async trigger(d, tokens, st) { fired.push([id, tokens, st]); },
      });
    }
    return cards.get(id);
  };
  dev.homey.flow = { getDeviceTriggerCard: get, getConditionCard: get, getActionCard: get };
  dev.homey.app.bridgeFlows = new BridgeFlows(dev.homey);
  dev.fired = fired;
  dev.ids = () => fired.map(([id]) => id);
  return dev;
}

test('missing first after a restart: a change across it still fires, and a stale visit start gives no visit card', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  const dev = await flowDevice();
  const first = session();
  await dev._onSession(first);
  first.byCap('aqc_user_present').emit('state', state(false));
  first.byCap('alarm_problem').emit('state', state(false));
  first.byCap('aqc_last_error').emit('state', state('No error'));
  first.byCap('aqc_user_present').emit('state', state(true)); // a visit starts, seen live
  assert.deepEqual(dev.ids(), ['bridge_seated_on']);
  dev.fired.length = 0;

  // The bridge restarts and is away for three hours.
  dev._onDisconnected();
  t.mock.timers.tick(3 * 60 * 60 * 1000);
  const second = session();
  await dev._onSession(second);
  // Its first dump: nothing read from the toilet yet.
  second.byCap('aqc_user_present').emit('state', MISSING);
  second.byCap('alarm_problem').emit('state', MISSING);
  second.byCap('aqc_last_error').emit('state', NO_TEXT);
  assert.deepEqual(dev.fired, [], 'no value fires nothing');
  assert.equal(dev.values.aqc_user_present, null, 'the tiles are emptied');
  assert.equal(dev.values.alarm_problem, null);
  assert.equal(dev.values.aqc_last_error, null);
  assert.equal(dev.bridgeValue('aqc_user_present'), null);
  assert.equal(dev.hasFault(), null, 'what the bridge says now is "unknown"');
  assert.equal(dev._lastValue.get('aqc_user_present'), true, 'the baseline is the value from before the restart');

  // Then the real values: still seated (possibly someone else), and a fault since.
  second.byCap('aqc_user_present').emit('state', state(true));
  second.byCap('alarm_problem').emit('state', state(true));
  second.byCap('aqc_last_error').emit('state', state(FAULT));
  const cards = Object.fromEntries(dev.fired.map(([id, tokens]) => [id, tokens]));
  // (Homey's own alarm_problem has Homey's cards, not this app's.)
  assert.deepEqual(Object.keys(cards).sort(), ['bridge_fault_occurred', 'bridge_last_error_text_changed']);
  assert.equal(dev.values.alarm_problem, true);
  assert.equal(cards.bridge_fault_occurred.code, 0x040B);
  assert.equal(dev.hasFault(), true);
  dev.fired.length = 0;

  // The visit ends: its start was three hours and one restart ago, so it is not timed.
  t.mock.timers.tick(90 * 1000);
  second.byCap('aqc_user_present').emit('state', state(false));
  assert.deepEqual(dev.ids(), ['bridge_seated_off']);
});

test('a value that comes back unchanged after "missing" fires nothing', async () => {
  const dev = await flowDevice();
  const first = session();
  await dev._onSession(first);
  first.byCap('aqc_user_present').emit('state', state(false));
  first.byCap('alarm_problem').emit('state', state(false));
  first.byCap('aqc_last_error').emit('state', state('No error'));
  dev._onDisconnected();
  const second = session();
  await dev._onSession(second);
  for (const [cap, none] of [['aqc_user_present', MISSING], ['alarm_problem', MISSING], ['aqc_last_error', NO_TEXT]]) {
    second.byCap(cap).emit('state', none);
  }
  second.byCap('aqc_user_present').emit('state', state(false));
  second.byCap('alarm_problem').emit('state', state(false));
  second.byCap('aqc_last_error').emit('state', state('No error'));
  assert.deepEqual(dev.fired, []);
});

test('the half-minute check tells "no value yet" from a value, and the model must be a real one', async () => {
  const dev = await flowDevice();
  const s = session();
  await dev._onSession(s);
  s.byCap('aqc_model').emit('state', state('AquaClean Mera Comfort'));
  s.byCap('aqc_dryer').emit('state', MISSING);
  await dev.runTimers(30 * 1000);
  const line = dev.logs.find((l) => l.startsWith('bridge values after 30 s'));
  assert.match(line, /state "unknown" on the bridge \(1\): aqc_dryer; /);
  assert.match(line, /toilet model: "AquaClean Mera Comfort"$/);
  assert.ok(!/no state at all[^;]*aqc_dryer\b/.test(line), line);

  // A model that is only "missing" does not identify the toilet.
  const other = await flowDevice();
  const o = session();
  await other._onSession(o);
  o.byCap('aqc_model').emit('state', state('AquaClean Mera Comfort'));
  other._onDisconnected();
  const again = session();
  await other._onSession(again);
  again.byCap('aqc_model').emit('state', NO_TEXT);
  await other.runTimers(30 * 1000);
  assert.match(other.logs.filter((l) => l.startsWith('bridge values after 30 s')).pop(), /toilet model: not known yet$/);
});

test('a switch without a state is no "off": nothing fires around a restart, and its condition fails as not ready', async () => {
  const dev = await flowDevice();
  const first = session();
  await dev._onSession(first);
  first.byCap('aqc_odor').emit('state', state(true));
  first.byCap('aqc_oscillation').emit('state', state(true));
  first.byCap('aqc_profile_1_dryer').emit('state', state(true));
  dev._onDisconnected();
  const second = session();
  await dev._onSession(second);
  // What lib/esphome-patch.js makes of a SwitchStateResponse with missing_state set.
  for (const cap of ['aqc_odor', 'aqc_oscillation', 'aqc_profile_1_dryer']) second.byCap(cap).emit('state', MISSING);
  assert.equal(dev.values.aqc_odor, null);
  assert.equal(dev.bridgeValue('aqc_profile_1_dryer'), null, 'a stored setting that is not read yet has no value');
  for (const cap of ['aqc_odor', 'aqc_oscillation', 'aqc_profile_1_dryer']) second.byCap(cap).emit('state', state(true));
  assert.deepEqual(dev.fired, []);
  assert.equal(dev.values.aqc_odor, true);
  // And a switch that really was switched off meanwhile does fire.
  second.byCap('aqc_oscillation').emit('state', state(false));
  assert.deepEqual(dev.ids(), ['bridge_oscillating_spray_off']);
});

test('"not a number" on a signal sensor empties the tile and fires nothing; the next real value is compared with the last real one', async () => {
  const dev = await flowDevice();
  const s = session();
  await dev._onSession(s);
  const rssi = s.byCap('aqc_profile_1_rssi');
  rssi.emit('state', state(-60));
  rssi.emit('state', state(-62));
  assert.deepEqual(dev.fired, [['bridge_profile_user_rssi_changed', { value: -62 }, { profile: '1' }]]);
  dev.fired.length = 0;

  rssi.emit('state', state(NaN)); // the phone has not been seen for a minute
  rssi.emit('state', state(NaN));
  assert.deepEqual(dev.fired, []);
  assert.equal(dev.values.aqc_profile_1_rssi, null);
  assert.equal(dev.bridgeValue('aqc_profile_1_rssi'), null);

  rssi.emit('state', state(-62)); // back where it was: not a change
  assert.deepEqual(dev.fired, []);
  rssi.emit('state', NO_NUMBER);
  rssi.emit('state', state(-70));
  assert.deepEqual(dev.fired, [['bridge_profile_user_rssi_changed', { value: -70 }, { profile: '1' }]]);
  assert.equal(dev.values.aqc_profile_1_rssi, -70);

  // A number entity (a setting) the bridge has not read is no number either.
  s.byCap('aqc_spray_intensity').emit('state', state(NaN));
  assert.equal(dev.values.aqc_spray_intensity, null);
});

test('a control that was removed and comes back in the same app run gets its listener again', async () => {
  const dev = await flowDevice();
  // Day one: the toilet is identified, maintenance is off, so the maintenance buttons
  // have no entity and are removed three minutes into the session.
  const maintenance = ['aqc_descaling_start', 'aqc_filter_reset'];
  const off = session({ without: maintenance });
  await dev._onSession(off);
  off.byCap('aqc_model').emit('state', state('AquaClean Mera Comfort'));
  assert.equal(typeof dev.listeners.aqc_descaling_start, 'function', 'registered at start');
  await dev.runTimers(30 * 1000);
  await dev.runTimers(3 * 60 * 1000);
  assert.ok(maintenance.every((cap) => dev.removed.includes(cap)), dev.removed.join(', '));
  assert.equal(dev.listeners.aqc_descaling_start, undefined, 'gone with the capability');

  // Maintenance is switched on at the toilet: the bridge drops the connection and
  // lists the buttons.
  dev._onDisconnected();
  const on = session();
  await dev._onSession(on);
  assert.ok(maintenance.every((cap) => dev.added.includes(cap)));
  assert.equal(typeof dev.listeners.aqc_descaling_start, 'function', 'registered again with the capability');
  on.byCap('aqc_toilet_connected').emit('state', state(true));
  await dev.listeners.aqc_descaling_start(true);
  assert.deepEqual(on.sent.map((c) => c.entity.name), ['Start descaling']);
});
