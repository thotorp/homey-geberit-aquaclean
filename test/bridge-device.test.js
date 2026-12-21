'use strict';

// Unit tests for drivers/bridge/device.js pieces that need no live bridge:
// select-option translation, the text length check and Flow change tracking.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const originalLoad = Module._load;
Module._load = function loadWithHomeyMock(request, parent, isMain) {
  if (request === 'homey') return { Device: class Device {} };
  return originalLoad.call(this, request, parent, isMain);
};
const BridgeDevice = require('../drivers/bridge/device');
Module._load = originalLoad;

const { SPECS } = require('../lib/bridge-entities');

const spec = (cap) => SPECS.find((s) => s.cap === cap);
const NB_COLORS = ['Blå', 'Turkis', 'Magenta', 'Oransje', 'Gul', 'Varmhvit', 'Hvit'];

function device() {
  const dev = Object.create(BridgeDevice.prototype);
  dev._entityByCapability = new Map();
  dev._lastValue = new Map();
  dev._seen = new Set();
  dev.homey = { __: (key) => key, app: {} };
  dev.errors = [];
  dev.error = (...args) => dev.errors.push(args.join(' '));
  dev.values = {};
  dev.setCapabilityValue = async (cap, value) => { dev.values[cap] = value; };
  return dev;
}

function entity(config, sink) {
  return {
    config,
    setState(v) { sink.push(['setState', v]); },
    command(d) { sink.push(['command', d]); },
    push() { sink.push(['push']); },
  };
}

test('a Norwegian select option maps to the English capability id and back', () => {
  const dev = device();
  const sink = [];
  dev._entityByCapability.set('aqc_light_color', entity({ optionsList: NB_COLORS }, sink));
  const s = spec('aqc_light_color');
  assert.equal(dev._optionToId(s, 'Turkis'), 'Turquoise');
  assert.equal(dev._optionToId(s, 'Varmhvit'), 'Warm white');
  assert.equal(dev._idToOption(s, 'Turquoise'), 'Turkis');
});

test('an English firmware maps option to id by exact match', () => {
  const dev = device();
  const s = spec('aqc_light_color');
  dev._entityByCapability.set('aqc_light_color', entity({ optionsList: [...s.options].reverse() }, []));
  assert.equal(dev._optionToId(s, 'Blue'), 'Blue');
  assert.equal(dev._idToOption(s, 'Blue'), 'Blue');
});

test('a select list of another length is not translated by position', () => {
  const dev = device();
  const s = spec('aqc_auto_flush');
  dev._entityByCapability.set('aqc_auto_flush', entity({ optionsList: ['Av', 'På'] }, []));
  assert.equal(dev._idToOption(s, 'Pre-flush'), 'Pre-flush');
  assert.equal(dev._optionToId(s, 'På'), 'På');
  assert.equal(dev.errors.length, 1, 'an unmappable option is logged');
});

test('sendBridgeCommand sends the bridge-language option for an enum', async () => {
  const dev = device();
  const sink = [];
  dev._entityByCapability.set('aqc_light_color', entity({ optionsList: NB_COLORS }, sink));
  await dev.sendBridgeCommand('aqc_light_color', 'Magenta');
  await dev.sendBridgeCommand('aqc_light_color', 'Orange');
  assert.deepEqual(sink, [['setState', 'Magenta'], ['setState', 'Oransje']]);
});

test('a profile name is length-checked here and sent directly', async () => {
  const dev = device();
  const sink = [];
  dev._entityByCapability.set('aqc_profile_2_name', entity({ minLength: 0, maxLength: 63 }, sink));
  await dev.sendBridgeCommand('aqc_profile_2_name', '100'); // the library would reject this
  assert.deepEqual(sink, [['command', { state: '100' }]]);
  await assert.rejects(dev.sendBridgeCommand('aqc_profile_2_name', 'x'.repeat(64)), /error\.bridge\.command_failed/);
  assert.equal(sink.length, 1);
});

test('a read-only capability and an unbound entity refuse commands', async () => {
  const dev = device();
  dev._entityByCapability.set('aqc_firmware', entity({}, []));
  await assert.rejects(dev.sendBridgeCommand('aqc_firmware', 'x'), /error\.bridge\.command_failed/);
  await assert.rejects(dev.sendBridgeCommand('aqc_shower', true), /error\.bridge\.entity_unavailable/);
});

test('_applyState passes the previous value and the first-on-this-connection flag to Flow', () => {
  const dev = device();
  const calls = [];
  dev.homey.app.bridgeFlows = { onState: (d, cap, value, prev, fresh) => calls.push([cap, value, prev, fresh]) };
  const s = spec('aqc_user_present');
  dev._applyState(s, { state: true });   // device just started: no baseline
  dev._applyState(s, { state: false });
  dev._seen.clear();                      // the bridge reconnected
  dev._applyState(s, { state: false });
  dev._applyState(s, { state: true });
  assert.deepEqual(calls, [
    ['aqc_user_present', true, undefined, true],
    ['aqc_user_present', false, true, false],
    ['aqc_user_present', false, false, true],
    ['aqc_user_present', true, false, false],
  ]);
  assert.equal(dev.values.aqc_user_present, true);
});

test('_applyState stores the English id for a translated select state', () => {
  const dev = device();
  dev._entityByCapability.set('aqc_water_hardness', entity({ optionsList: ['Mykt', 'Middels', 'Hardt'] }, []));
  dev._applyState(spec('aqc_water_hardness'), { state: 'Hardt' });
  assert.equal(dev.values.aqc_water_hardness, 'Hard');
});
