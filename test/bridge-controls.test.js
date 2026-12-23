'use strict';

// The controls and entities of the bridge that are not plain values: the command
// buttons behind "dryer" and "odor extraction", start and stop on top of the firmware's
// toggles, the orientation light and its modes per toilet model, the maintenance gate,
// the toilet's fault with its code, dates, times of day, the remote control's button
// event and the Flow-only profile buttons. Everything runs the real device
// (drivers/bridge/device.js), the real Flow runtime (lib/bridge-flows.js) and the
// generated card map, on sessions built from the real SPECS.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  ENTITY_SPECS, CAPABILITIES, DEVICES, spec, deviceIdOf, session, device, state, seat, rawStatus,
} = require('./bridge-harness');
const { SPECS, isCapability, ESP_CLASS_BY_KIND, CONTROL_KINDS } = require('../lib/bridge-entities');
const { BridgeEntity } = require('../lib/bridge-link');
const { BridgeFlows } = require('../lib/bridge-flows');
const optionTable = require('../lib/bridge-options');
const bridgeTexts = require('../lib/bridge-texts');
const { faultOf, describeFault, NO_ERROR } = require('../lib/bridge-faults');
const { CODES } = require('../lib/aquaclean-error-codes');
const CARDS = require('../lib/bridge-flow.json');
const app = require('../app.json');

const LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];
const ROOT = path.join(__dirname, '..');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const card = (id) => CARDS.find((c) => c.id === id);
const appCard = (id) => [...app.flow.triggers, ...app.flow.conditions, ...app.flow.actions].find((c) => c.id === id);
const bridgeDriver = app.drivers.find((d) => d.id === 'bridge');
const proxyDriver = app.drivers.find((d) => d.id === 'mera_comfort');
const list = (key, lang) => optionTable.listIn(key, lang);

/** A homey.flow that records what is registered and fired, for the real BridgeFlows. */
function flowHomey(language = 'en') {
  const cards = new Map();
  const fired = [];
  const get = (id) => {
    if (!cards.has(id)) {
      cards.set(id, {
        id,
        run: null,
        autocomplete: null,
        registerRunListener(fn) { this.run = fn; return this; },
        registerArgumentAutocompleteListener(name, fn) { this.autocomplete = fn; return this; },
        async trigger(dev, tokens, st) { fired.push({ id, tokens, state: st }); },
      });
    }
    return cards.get(id);
  };
  return {
    cards,
    fired,
    i18n: { getLanguage: () => language },
    flow: { getDeviceTriggerCard: get, getConditionCard: get, getActionCard: get },
  };
}

/**
 * A device in a session, with the real Flow runtime wired in. Returns { dev, s, homey };
 * `seated` and `toilet` are reported right away (null: not reported).
 */
async function live({ options = {}, sessionOptions = {}, seated = true, toilet = true, language = 'en' } = {}) {
  const homey = flowHomey(language);
  const dev = await device({ language, ...options });
  dev.homey.app.bridgeFlows = new BridgeFlows(homey);
  const s = session(sessionOptions);
  await dev._onSession(s);
  if (toilet !== null) s.byCap('aqc_toilet_connected').emit('state', state(toilet));
  if (seated !== null) seat(s, seated);
  await tick();
  return { dev, s, homey };
}

const sentBy = (s, cap) => s.sent.filter((c) => c.entity === s.byCap(cap)).map((c) => c.fields);

// --- the specs --------------------------------------------------------------------------

test('a Flow-only spec is no capability of the driver, and every other spec is', () => {
  const flowOnly = SPECS.filter((x) => x.flowOnly).map((x) => x.cap);
  // The remote control's button event and activate/store for the six profiles (13), the
  // stored settings of the base settings and the six profiles (98), and what sets up
  // user recognition and pairing (5, and 5 per profile), and the lid routines of the
  // repair view with the lid offset (6), and restarting the bridge with the three
  // buttons for a bridge on the wrong toilet (4), and the toilet's raw status, which
  // only the device reads (1), and the two buttons of the owner's own firmware builds
  // that the repair views press (2).
  assert.equal(flowOnly.length, 13 + 98 + 35 + 6 + 4 + 1 + 2);
  assert.deepEqual(bridgeDriver.capabilities, SPECS.filter(isCapability).map((x) => x.cap));
  for (const cap of flowOnly) {
    assert.ok(!(cap in app.capabilities), `${cap} must not be defined as a capability`);
    const inCard = (c) => c.cap === cap || (c.profiles && Object.values(c.profiles).includes(cap))
      || (c.settings && Object.values(c.settings).some((perProfile) => Object.values(perProfile).includes(cap)));
    // Pairing, the device key and the lid routines: from the repair views only.
    assert.equal(CARDS.some(inCard), !SPECS.find((x) => x.cap === cap).noCards, `${cap}: Flow cards`);
  }
  assert.deepEqual(CAPABILITIES, bridgeDriver.capabilities);
});

test('the new kinds have their ESPHome class and their Homey shape', () => {
  assert.deepEqual(
    ['light', 'timestamp', 'time', 'event'].map((kind) => ESP_CLASS_BY_KIND[kind]),
    ['Light', 'Sensor', 'Time', 'Event'],
  );
  assert.ok(CONTROL_KINDS.has('light'));
  assert.ok(!CONTROL_KINDS.has('time') && !CONTROL_KINDS.has('timestamp') && !CONTROL_KINDS.has('event'));
  const light = app.capabilities.aqc_orientation_light;
  assert.deepEqual([light.type, light.getable, light.setable, light.uiComponent], ['boolean', true, true, 'toggle']);
  for (const cap of ['aqc_last_descaling', 'aqc_descaling_requested', 'aqc_light_window_1_start']) {
    const c = app.capabilities[cap];
    assert.deepEqual([c.type, c.setable, c.uiComponent], ['string', false, 'sensor'], cap);
  }
});

test('every bridge capability has a title, units and enum titles in all 13 languages, without dashes', () => {
  for (const s of SPECS.filter((x) => isCapability(x) && !x.system)) {
    const c = app.capabilities[s.cap];
    const texts = [c.title, c.units, ...(c.values || []).map((v) => v.title)].filter(Boolean);
    for (const text of texts) {
      for (const lang of LANGS) {
        assert.ok(typeof text[lang] === 'string' && text[lang], `${s.cap} lacks ${lang}`);
        assert.ok(!/\u2014| \u2013 /.test(text[lang]), `${s.cap}.${lang} has a dash`);
      }
    }
  }
});

// --- rank 3: the command buttons, and the switches that are session settings ---------------

test('the dryer and odor toggles are the firmware command buttons, on the right sub-device', () => {
  const group = (cap) => DEVICES.find((d) => d.deviceId === deviceIdOf(spec(cap))).group;
  assert.deepEqual(
    ['aqc_dryer_toggle', 'aqc_odor_toggle', 'aqc_odor_run_on_toggle'].map((cap) => [spec(cap).kind, spec(cap).bridgeKey, group(cap)]),
    [['button', 'dryer_toggle', 'session'], ['button', 'odor_toggle', 'toilet'], ['button', 'odor_run_on_toggle', 'toilet']],
  );
  for (const id of ['bridge_dryer_toggle_press', 'bridge_odor_toggle_press', 'bridge_odor_run_on_toggle_press']) {
    assert.equal(card(id).kind, 'press', id);
    assert.ok(appCard(id), id);
  }
});

test('pressing the dryer button sends the toggle command; the "dryer" switch writes the session setting', async () => {
  const { dev, s } = await live();
  await dev.listeners.aqc_dryer_toggle(true);
  await dev.listeners.aqc_odor_toggle(true);
  await dev.listeners.aqc_dryer(true);
  assert.deepEqual(sentBy(s, 'aqc_dryer_toggle'), [{}], 'a button command carries no state');
  assert.deepEqual(sentBy(s, 'aqc_odor_toggle'), [{}]);
  assert.deepEqual(sentBy(s, 'aqc_dryer'), [{ state: true }]);
  assert.equal(s.byCap('aqc_dryer_toggle').type, 'Button');
  assert.equal(s.byCap('aqc_dryer').type, 'Switch');
});

test('the dryer toggle is refused while nobody is seated, the odor toggle is not', async () => {
  const { dev, s } = await live({ seated: false });
  await assert.rejects(() => dev.sendBridgeCommand('aqc_dryer_toggle', true), /error\.bridge\.not_seated/);
  // The one message serves the two showers and the dryer, so it names none of them:
  // "The shower only starts while someone is seated" was the answer to a dryer press.
  for (const lang of LANGS) {
    const message = require(`../locales/${lang}.json`).error.bridge.not_seated;
    for (const cap of ['aqc_shower', 'aqc_lady_shower']) {
      const word = app.capabilities[cap].title[lang].toLowerCase();
      assert.ok(!message.toLowerCase().includes(word), `${lang}: "${message}" names "${word}"`);
    }
  }
  assert.ok(!/shower|dryer/i.test(require('../locales/en.json').error.bridge.not_seated));
  assert.ok(!/dusj|tørker/i.test(require('../locales/no.json').error.bridge.not_seated));
  await dev.sendBridgeCommand('aqc_odor_toggle', true);
  await dev.sendBridgeCommand('aqc_dryer', false); // the session setting may be written any time
  assert.deepEqual(sentBy(s, 'aqc_dryer_toggle'), []);
  assert.equal(sentBy(s, 'aqc_odor_toggle').length, 1);
});

test('the two session-setting switches say so in their title and on their Flow cards', () => {
  for (const [cap, item] of [['aqc_dryer', 'dryer'], ['aqc_odor', 'odor_extraction']]) {
    const { title } = app.capabilities[cap];
    assert.match(title.en, /this session/);
    assert.match(title.no, /denne økten/);
    assert.equal(new Set(LANGS.map((l) => title[l])).size, LANGS.length, `${cap}: one title per language`);
    for (const kind of ['on', 'off', 'is_on', 'turn_on', 'turn_off', 'toggle']) {
      const c = appCard(`bridge_${item}_${kind}`);
      for (const lang of LANGS) assert.ok(c.hint && c.hint[lang], `bridge_${item}_${kind} hint ${lang}`);
      assert.match(c.hint.en, /setting of the current session/);
    }
  }
  // The buttons that do run the functions have no such hint.
  assert.equal(appCard('bridge_dryer_toggle_press').hint, undefined);
});

// --- rank 8: start and stop on top of a toggle ---------------------------------------------

const START_STOP = [
  ['shower', 'aqc_shower', 'aqc_shower_active'],
  ['lady_shower', 'aqc_lady_shower', 'aqc_lady_shower_active'],
  ['dryer', 'aqc_dryer_toggle', 'aqc_dryer_active'],
];

test('start and stop cards exist for both showers and the dryer, cloned from the proxy in 13 languages', () => {
  for (const [name, cap, active] of START_STOP) {
    for (const kind of ['start', 'stop']) {
      const entry = card(`bridge_${name}_${kind}`);
      assert.deepEqual([entry.kind, entry.cap, entry.active], [kind, cap, active]);
      const c = appCard(entry.id);
      const proxy = appCard(`aquaclean_action_${name === 'shower' ? 'anal_shower' : name}_${kind}`);
      // The proxy's cards word for word: the anal shower is called that on both device types.
      assert.deepEqual(c.title, proxy.title);
      assert.deepEqual(c.hint, proxy.hint);
      if (name === 'shower') {
        assert.equal(c.title.en, kind === 'start' ? 'Start the anal shower' : 'Stop the anal shower');
        assert.equal(c.title.no, kind === 'start' ? 'Start analdusjen' : 'Stopp analdusjen');
        assert.equal(c.hint.en, kind === 'start' ? 'Does nothing if the anal shower is already running.' : 'Stops only the anal shower. Other functions keep running.');
      } else if (name === 'lady_shower') {
        assert.equal(c.title.no, kind === 'start' ? 'Start damedusjen' : 'Stopp damedusjen');
      }
      assert.deepEqual(c.args, [{ name: 'device', type: 'device', filter: 'driver_id=bridge' }]);
      for (const lang of LANGS) assert.ok(c.title[lang] && c.hint[lang], `${entry.id} ${lang}`);
    }
  }
});

test('start presses the toggle only when the function is not running, stop only when it is', async () => {
  for (const [name, cap, active] of START_STOP) {
    const { dev, s } = await live();
    const run = (kind) => BridgeFlows.action(card(`bridge_${name}_${kind}`), { device: dev });
    s.byCap(active).emit('state', state(false));
    assert.equal(await run('stop'), true, 'stopping what is not running does nothing');
    assert.equal(sentBy(s, cap).length, 0);
    await run('start');
    assert.equal(sentBy(s, cap).length, 1, `${name}: start presses the toggle`);
    s.byCap(active).emit('state', state(true));
    assert.equal(await run('start'), true, 'starting what runs does nothing');
    assert.equal(sentBy(s, cap).length, 1, `${name}: a second start must not toggle it off`);
    await run('stop');
    assert.equal(sentBy(s, cap).length, 2, `${name}: stop presses the toggle`);
    assert.ok(s.sent.every((c) => c.entity === s.byCap(cap)), 'nothing else was pressed');
  }
});

test('start fails instead of toggling blind: no running state, nobody seated, or no bridge', async () => {
  const { dev, s } = await live({ seated: true });
  const start = () => BridgeFlows.action(card('bridge_shower_start'), { device: dev });
  // The "shower active" sensor has not reported yet: someone is seated, but whether a
  // press would start or stop the shower is not known.
  await assert.rejects(async () => start(), /error\.bridge\.entity_unavailable/);
  assert.deepEqual(s.sent, []);
  s.byCap('aqc_shower_active').emit('state', state(false));
  seat(s, false);
  await assert.rejects(async () => start(), /error\.bridge\.not_seated/);
  seat(s, true);
  await start();
  assert.equal(sentBy(s, 'aqc_shower').length, 1);
  // Away from the bridge the last "running" value is old: neither "already running"
  // (which would report success) nor a reason to press.
  s.byCap('aqc_shower_active').emit('state', state(true));
  dev._onDisconnected();
  assert.equal(dev.values.aqc_shower_active, true);
  await assert.rejects(async () => start(), /error\.bridge\.entity_unavailable/);
  await assert.rejects(async () => BridgeFlows.action(card('bridge_shower_stop'), { device: dev }), /error\.bridge\.entity_unavailable/);
  assert.equal(sentBy(s, 'aqc_shower').length, 1);
});

// --- rank 14: the orientation light ---------------------------------------------------------

test('the orientation light is an ESPHome light: its state is on or off, and switching it sends only that', async () => {
  const { dev, s } = await live();
  // A toilet that reports whether its light is lit (status 9), unlike a Mera Comfort.
  s.byCap('aqc_raw_status').emit('state', state(rawStatus({ 0: 1, 9: 0 })));
  const light = s.byCap('aqc_orientation_light');
  assert.equal(light.type, 'Light');
  // A light state carries more than on/off; only that is used.
  light.emit('state', { key: light.key, state: true, brightness: 0.6, red: 0, green: 0, blue: 1 });
  assert.equal(dev.values.aqc_orientation_light, true);
  await dev.listeners.aqc_orientation_light(false);
  await BridgeFlows.action(card('bridge_orientation_light_turn_on'), { device: dev });
  await BridgeFlows.action(card('bridge_orientation_light_toggle'), { device: dev });
  assert.deepEqual(sentBy(s, 'aqc_orientation_light'), [{ state: false }, { state: true }, { state: false }]);
  assert.equal(BridgeFlows.condition(card('bridge_orientation_light_is_on'), { device: dev }), true);
  for (const kind of ['on', 'off', 'is_on', 'turn_on', 'turn_off', 'toggle']) assert.ok(card(`bridge_orientation_light_${kind}`), kind);
});

// A Mera Comfort never reports whether its light is lit (status 9 is -1), and on the runs
// of 2026-12-23 it did not react to the light's own command, while the activation mode did
// switch the light. So there the tile and its Flow cards follow that mode.
const lightAndMode = (s) => s.sent.map((c) => [c.entity === s.byCap('aqc_light_activation') ? 'mode' : 'other', c.fields.state]);
// A mode reported within 5 s of the last switch waits; this lets that time pass.
const settled = (dev) => { dev._lightChangedAt = 0; };
const MERA = { config: { aqc_light_activation: { optionsList: ['Off', 'On', 'On approach', 'In the dark'] } } };

test('a toilet that does not report its light: the tile and its Flow cards switch the activation mode', async () => {
  const { dev, s } = await live({ sessionOptions: MERA }); // its raw status says 9:-1
  const mode = s.byCap('aqc_light_activation');
  const shown = () => dev.values.aqc_orientation_light;
  mode.emit('state', state('Off'));
  assert.equal(shown(), false);
  await dev.listeners.aqc_orientation_light(true);
  mode.emit('state', state('On'));
  assert.equal(shown(), true);
  assert.equal(BridgeFlows.condition(card('bridge_orientation_light_is_on'), { device: dev }), true);
  await dev.listeners.aqc_orientation_light(false);
  settled(dev);
  const before = s.sent.length;
  await BridgeFlows.action(card('bridge_orientation_light_turn_on'), { device: dev });
  await BridgeFlows.action(card('bridge_orientation_light_turn_off'), { device: dev });
  await BridgeFlows.action(card('bridge_orientation_light_toggle'), { device: dev }); // shown as on: so off
  assert.equal(before, 2);
  assert.deepEqual(lightAndMode(s), [['mode', 'On'], ['mode', 'Off'], ['mode', 'On'], ['mode', 'Off'], ['mode', 'Off']]);
  assert.deepEqual(sentBy(s, 'aqc_orientation_light'), [], 'the light entity is left alone');
  // The other modes leave it to the toilet when the light is lit: not "on".
  mode.emit('state', state('On approach'));
  assert.equal(shown(), false);
  // What the light entity says is only what it was last asked for: it is not shown.
  s.byCap('aqc_orientation_light').emit('state', { state: true });
  assert.equal(shown(), false);
  mode.emit('state', { missingState: true });
  assert.equal(shown(), null, 'no mode: no value');
  // The link to the toilet is needed, as for any other setting.
  s.byCap('aqc_toilet_connected').emit('state', state(false));
  await assert.rejects(dev.listeners.aqc_orientation_light(true), /error\.bridge\.toilet_not_connected/);
});

test('a toilet that reports its light, or has no raw status, is switched with the light entity', async () => {
  const { dev, s } = await live();
  s.byCap('aqc_light_activation').emit('state', state('Off'));
  s.byCap('aqc_orientation_light').emit('state', { state: true });
  assert.equal(dev.values.aqc_orientation_light, false);
  s.byCap('aqc_raw_status').emit('state', state(rawStatus({ 9: 1 })));
  assert.equal(dev.values.aqc_orientation_light, true, 'the light entity counts from here');
  await dev.listeners.aqc_orientation_light(false);
  assert.deepEqual(sentBy(s, 'aqc_orientation_light'), [{ state: false }]);
  const without = await live({ sessionOptions: { without: ['aqc_raw_status'] } });
  without.s.byCap('aqc_orientation_light').emit('state', { state: true });
  assert.equal(without.dev.values.aqc_orientation_light, true);
  await without.dev.listeners.aqc_orientation_light(true);
  assert.deepEqual(sentBy(without.s, 'aqc_orientation_light'), [{ state: true }]);
});

test('a reconnect does not fire the light\'s triggers, in whichever order the states arrive', async () => {
  const { dev, s, homey } = await live({ sessionOptions: MERA });
  s.byCap('aqc_light_activation').emit('state', state('On approach'));
  assert.equal(dev.values.aqc_orientation_light, false);
  const ORDERS = [
    ['aqc_orientation_light', 'aqc_light_activation', 'aqc_raw_status'],
    ['aqc_light_activation', 'aqc_raw_status', 'aqc_orientation_light'],
    ['aqc_raw_status', 'aqc_orientation_light', 'aqc_light_activation'],
  ];
  const SAYS = { aqc_orientation_light: { state: true }, aqc_light_activation: state('On approach'), aqc_raw_status: state(rawStatus()) };
  for (const order of ORDERS) {
    dev._onDisconnected();
    const again = session(MERA);
    await dev._onSession(again);
    for (const cap of order) again.byCap(cap).emit('state', SAYS[cap]);
    assert.equal(dev.values.aqc_orientation_light, false, order.join(', '));
  }
  assert.deepEqual(homey.fired.filter((f) => /orientation_light_(on|off)$/.test(f.id)), []);
});

test('the old mode reported for a moment after a switch does not fire the light\'s triggers', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { dev, s, homey } = await live({ sessionOptions: MERA });
  const mode = s.byCap('aqc_light_activation');
  const fired = () => homey.fired.map((f) => f.id).filter((id) => /orientation_light_(on|off)$/.test(id));
  mode.emit('state', state('On approach'));
  mode.emit('state', state('On'));
  mode.emit('state', state('On approach')); // as recorded on 2026-12-23 at 21:31:04
  const waiting = dev._lightTimer;
  assert.equal(waiting.ms, 5000);
  t.mock.timers.tick(3000);
  mode.emit('state', state('On'));
  assert.equal(dev._lightTimer, null, 'the wait is over');
  assert.equal(waiting.live, false);
  t.mock.timers.tick(10000);
  assert.equal(dev.values.aqc_orientation_light, true);
  assert.deepEqual(fired(), ['bridge_orientation_light_on']);
  // A real change that soon is taken too, a moment later.
  mode.emit('state', state('Off'));
  mode.emit('state', state('On'));
  assert.equal(dev.values.aqc_orientation_light, false);
  t.mock.timers.tick(5000);
  dev._lightTimer.fn();
  assert.equal(dev.values.aqc_orientation_light, true);
});

test('a bridge that restarts while the toilet is away empties the light, and a command says it is not ready', async () => {
  const { dev, s, homey } = await live({ sessionOptions: MERA });
  s.byCap('aqc_light_activation').emit('state', state('On'));
  assert.equal(dev.values.aqc_orientation_light, true);
  dev._onDisconnected();
  const again = session(MERA);
  await dev._onSession(again);
  again.byCap('aqc_orientation_light').emit('state', { state: false });
  again.byCap('aqc_raw_status').emit('state', { missingState: true });
  assert.equal(dev.values.aqc_orientation_light, null);
  // Connected again, but not read yet: the firmware would drop the command.
  again.byCap('aqc_toilet_connected').emit('state', state(true));
  await assert.rejects(dev.listeners.aqc_orientation_light(false), /error\.bridge\.entity_unavailable/);
  assert.deepEqual(again.sent, []);
  again.byCap('aqc_raw_status').emit('state', state(rawStatus()));
  again.byCap('aqc_light_activation').emit('state', state('On'));
  assert.equal(dev.values.aqc_orientation_light, true);
  assert.deepEqual(homey.fired.filter((f) => /orientation_light_(on|off)$/.test(f.id)), []);
});

test('without an activation mode to use instead, switching such a light fails with the reason', async () => {
  const { dev, s } = await live({ sessionOptions: { without: ['aqc_light_activation'] } });
  await assert.rejects(dev.listeners.aqc_orientation_light(true), /^Error: error\.bridge\.light_not_reported$/);
  assert.deepEqual(s.sent, []);
});

test('the message about the light names the tile to use instead by its title, in every language', () => {
  for (const lang of LANGS) {
    const message = require(`../locales/${lang}.json`).error.bridge.light_not_reported;
    const title = app.capabilities.aqc_light_activation.title[lang];
    assert.ok(message.includes(title), `${lang}: "${message}" does not name "${title}"`);
    assert.ok(!/\{\{|\u2014| \u2013 /.test(message), `${lang}: a token or a dash`);
    if (lang !== 'en') assert.notEqual(message, require('../locales/en.json').error.bridge.light_not_reported, `${lang} is English`);
  }
  assert.equal(require('../locales/en.json').error.bridge.light_not_reported,
    'This toilet does not report whether the orientation light is on, so the bridge cannot switch it. Use "Light activation" instead.');
  assert.match(require('../locales/no.json').error.bridge.light_not_reported, /Bruk «Aktivering av orienteringslys» i stedet\.$/);
});

test('switching the light on and off fires its triggers, also when it follows the mode', async () => {
  const silent = await live({ sessionOptions: MERA });
  for (const mode of ['Off', 'On', 'On approach']) {
    settled(silent.dev);
    silent.s.byCap('aqc_light_activation').emit('state', state(mode));
  }
  assert.deepEqual(silent.homey.fired.map((f) => f.id).filter((id) => /orientation_light_(on|off)$/.test(id)),
    ['bridge_orientation_light_on', 'bridge_orientation_light_off']);

  const { s, homey } = await live();
  s.byCap('aqc_raw_status').emit('state', state(rawStatus({ 0: 1, 9: 0 })));
  const light = s.byCap('aqc_orientation_light');
  light.emit('state', { state: false });
  light.emit('state', { state: true });
  light.emit('state', { state: false });
  assert.deepEqual(homey.fired.map((f) => f.id), ['bridge_orientation_light_on', 'bridge_orientation_light_off']);
});

// --- rank 5: light modes per model, ranges per model ----------------------------------------

const MODES = spec('aqc_light_activation');

test('the light modes have ids that only number the positions, with every model named in the static titles', () => {
  assert.deepEqual(MODES.options, ['mode_1', 'mode_2', 'mode_3', 'mode_4']);
  assert.equal(MODES.neutral, true);
  const { values } = app.capabilities.aqc_light_activation;
  assert.deepEqual(values.map((v) => v.id), MODES.options);
  assert.deepEqual(values.map((v) => v.title.en), ['Off', 'On', 'Automatic / On approach', 'Time-controlled / In the dark']);
  assert.deepEqual(values.map((v) => v.title.no), ['Av', 'På', 'Automatisk / Ved tilnærming', 'Tidsstyrt / I mørket']);
  for (const v of values) for (const lang of LANGS) assert.ok(v.title[lang], `${v.id} ${lang}`);
});

test('a Mera Comfort shows its own light modes, in the language of Homey, and sets them by position', async () => {
  const approach = list('light_activation_approach', 'en');
  const { dev, s } = await live({ sessionOptions: { config: { aqc_light_activation: { optionsList: [...approach] } } } });
  assert.deepEqual(dev.optionCalls.filter((c) => c.cap === 'aqc_light_activation').map((c) => c.options.values.map((v) => v.title.en)), [approach]);
  const { values } = dev.options.aqc_light_activation;
  assert.deepEqual(values.map((v) => v.id), MODES.options);
  assert.deepEqual(values.map((v) => v.title.no), list('light_activation_approach', 'no'));
  assert.deepEqual(values.map((v) => v.title.ko), list('light_activation_approach', 'ko'));
  // "On approach" is the third option: it must not read "Automatic".
  s.byCap('aqc_light_activation').emit('state', state('On approach'));
  assert.equal(dev.values.aqc_light_activation, 'mode_3');
  assert.equal(dev.bridgeLabel('aqc_light_activation', 'mode_3'), 'On approach');
  await dev.sendBridgeCommand('aqc_light_activation', 'mode_4');
  assert.deepEqual(sentBy(s, 'aqc_light_activation'), [{ state: 'In the dark' }]);
  assert.deepEqual(dev.bridgeOptions('aqc_light_activation'), MODES.options.map((id, i) => ({ id, name: approach[i] })));
  assert.deepEqual(dev.errors, []);
});

test('a Sela on a Norwegian firmware: the same ids, the Sela modes, labelled for a Norwegian Homey', async () => {
  const nb = list('light_activation', 'no');
  const { dev, s } = await live({ language: 'no', sessionOptions: { config: { aqc_light_activation: { optionsList: [...nb] } } } });
  assert.deepEqual(dev.options.aqc_light_activation.values.map((v) => v.title.en), list('light_activation', 'en'));
  s.byCap('aqc_light_activation').emit('state', state('Tidsstyrt'));
  assert.equal(dev.values.aqc_light_activation, 'mode_4');
  assert.deepEqual(dev.bridgeOptions('aqc_light_activation').map((o) => o.name), nb);
  await dev.sendBridgeCommand('aqc_light_activation', 'mode_3');
  assert.deepEqual(sentBy(s, 'aqc_light_activation'), [{ state: 'Automatisk' }]);
});

test('a light mode list this app does not know keeps the firmware texts, and a missing option fails clearly', async () => {
  const own = ['Aus', 'Ein', 'Disko'];
  const { dev, s } = await live({ sessionOptions: { config: { aqc_light_activation: { optionsList: own } } } });
  assert.deepEqual(dev.options.aqc_light_activation.values.map((v) => [v.id, v.title.en, v.title.ar]), [
    ['mode_1', 'Aus', 'Aus'], ['mode_2', 'Ein', 'Ein'], ['mode_3', 'Disko', 'Disko'],
  ]);
  s.byCap('aqc_light_activation').emit('state', state('Disko'));
  assert.equal(dev.values.aqc_light_activation, 'mode_3');
  dev.homey.__ = (key) => (key === 'error.bridge.no_option' ? 'no option {{option}}' : key);
  await assert.rejects(() => dev.sendBridgeCommand('aqc_light_activation', 'mode_4'), /^Error: no option mode_4$/);
  assert.deepEqual(s.sent, []);
  // A state that is not in the entity's own list is not guessed at.
  s.byCap('aqc_light_activation').emit('state', state('Automatic'));
  assert.equal(dev.values.aqc_light_activation, null);
  assert.ok(dev.errors.some((e) => e.includes('no option id for "Automatic"')));
});

test('the light mode options are set once, not at every reconnection', async () => {
  const approach = [...list('light_activation_approach', 'en')];
  const { dev } = await live({ sessionOptions: { config: { aqc_light_activation: { optionsList: approach } } } });
  dev._onDisconnected();
  await dev._onSession(session({ config: { aqc_light_activation: { optionsList: approach } } }));
  await tick();
  assert.equal(dev.optionCalls.filter((c) => c.cap === 'aqc_light_activation').length, 1);
  // Another toilet (a Sela) behind the same bridge address: the options follow.
  dev._onDisconnected();
  await dev._onSession(session());
  await tick();
  assert.deepEqual(dev.options.aqc_light_activation.values.map((v) => v.title.en), list('light_activation', 'en'));
});

test('a light mode capability that comes back with its entity gets the options of that entity', async () => {
  // Removed earlier, on a toilet without an orientation light; now the bridge lists it.
  const caps = CAPABILITIES.filter((cap) => cap !== 'aqc_light_activation');
  const dev = await device({ caps, store: { capabilities: { seen: [], pruned: ['aqc_light_activation'] } } });
  const approach = [...list('light_activation_approach', 'en')];
  const s = session({ config: { aqc_light_activation: { optionsList: approach } } });
  await dev._onSession(s);
  await tick();
  assert.deepEqual(dev.added, ['aqc_light_activation']);
  assert.deepEqual(dev.options.aqc_light_activation.values.map((v) => v.title.en), approach);
  s.byCap('aqc_light_activation').emit('state', state('In the dark'));
  assert.equal(dev.values.aqc_light_activation, 'mode_4');
});

test('the autocomplete of the light mode cards asks the device, and falls back to the static list', async () => {
  const approach = [...list('light_activation_approach', 'en')];
  const { dev, homey } = await live({ sessionOptions: { config: { aqc_light_activation: { optionsList: approach } } } });
  const { autocomplete } = homey.cards.get('bridge_light_activation_set');
  const run = (query, args) => autocomplete.call(homey.cards.get('bridge_light_activation_set'), query, args);
  assert.deepEqual(await run('', { device: dev }), MODES.options.map((id, i) => ({ id, name: approach[i] })));
  assert.deepEqual(await run('dark', { device: dev }), [{ id: 'mode_4', name: 'In the dark' }]);
  assert.deepEqual((await run('disco', { device: dev })), [], 'a select takes no free text');
  dev._onDisconnected();
  assert.deepEqual((await run('', { device: dev })).map((o) => o.name), ['Off', 'On', 'Automatic / On approach', 'Time-controlled / In the dark']);
  // The chosen option arrives as { id, name }.
  await dev._onSession(session({ config: { aqc_light_activation: { optionsList: approach } } }));
  const s = dev._session;
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  await BridgeFlows.action(card('bridge_light_activation_set'), { device: dev, value: { id: 'mode_3', name: 'On approach' } });
  assert.deepEqual(sentBy(s, 'aqc_light_activation'), [{ state: 'On approach' }]);
  s.byCap('aqc_light_activation').emit('state', state('On approach'));
  assert.equal(BridgeFlows.condition(card('bridge_light_activation_equals'), { device: dev, value: { id: 'mode_3' } }), true);
  assert.equal(BridgeFlows.condition(card('bridge_light_activation_equals'), { device: dev, value: { id: 'mode_2' } }), false);
});

test('the "changed" trigger of the light mode carries the label, not the position id', async () => {
  const { s, homey } = await live({ sessionOptions: { config: { aqc_light_activation: { optionsList: [...list('light_activation_approach', 'en')] } } } });
  s.byCap('aqc_light_activation').emit('state', state('Off'));
  s.byCap('aqc_light_activation').emit('state', state('In the dark'));
  assert.deepEqual(homey.fired.filter((f) => f.id === 'bridge_light_activation_changed').map((f) => f.tokens), [{ value: 'In the dark' }]);
  // Other enums keep sending their (English) id.
  s.byCap('aqc_light_color').emit('state', state('Blue'));
  s.byCap('aqc_light_color').emit('state', state('White'));
  assert.deepEqual(homey.fired.filter((f) => f.id === 'bridge_light_color_changed').map((f) => f.tokens), [{ value: 'White' }]);
});

test('a number takes its range from the entity when the toilet has fewer levels', async () => {
  // A Cama has three spray levels (init.py RANGE_VARIANTS pressure_3).
  const { dev } = await live({ sessionOptions: { config: { aqc_spray_intensity: { minValue: 1, maxValue: 3, step: 1 } } } });
  assert.deepEqual(dev.optionCalls.filter((c) => c.cap !== 'aqc_light_activation'), [
    { cap: 'aqc_spray_intensity', options: { min: 1, max: 3, step: 1 } },
  ], 'only the number whose range differs from app.json is touched');
  // Refused here, with the range: the firmware would drop it without a word.
  await assert.rejects(() => dev.sendBridgeCommand('aqc_spray_intensity', 5), /error\.bridge\.out_of_range/);
  // The full range again (another toilet): back to what app.json says.
  dev._onDisconnected();
  await dev._onSession(session());
  await tick();
  assert.deepEqual(dev.options.aqc_spray_intensity, { min: 1, max: 5, step: 1 });
  // An entity without a usable range changes nothing.
  const odd = await live({ sessionOptions: { config: { aqc_spray_intensity: { minValue: 0, maxValue: 0 } } } });
  assert.deepEqual(odd.dev.optionCalls.filter((c) => c.cap === 'aqc_spray_intensity'), []);
});

test('a Homey that refuses capability options leaves the device working', async () => {
  const dev = await device();
  dev.setCapabilityOptions = async () => { throw new Error('not supported'); };
  const s = session({ config: { aqc_light_activation: { optionsList: [...list('light_activation_approach', 'en')] } } });
  await dev._onSession(s);
  await tick();
  assert.ok(dev.errors.some((e) => e.includes('setCapabilityOptions aqc_light_activation')));
  s.byCap('aqc_light_activation').emit('state', state('On approach'));
  assert.equal(dev.values.aqc_light_activation, 'mode_3');
  assert.equal(dev.available, true);
});

// --- rank 12: the maintenance gate ------------------------------------------------------------

test('the maintenance switch reads off while the firmware does not list it, and is never removed', async () => {
  const { dev, s } = await live({ sessionOptions: { without: ['aqc_maintenance_mode'] } });
  assert.equal(dev.values.aqc_maintenance_mode, false);
  s.byCap('aqc_model').emit('state', state('Mera Comfort'));
  // Even should its value have been lost: its missing entity is no reason to remove it.
  dev.values.aqc_maintenance_mode = null;
  await dev.runTimers();
  assert.ok(!dev.removed.includes('aqc_maintenance_mode'));
  assert.ok(dev.hasCapability('aqc_maintenance_mode'));
  dev.values.aqc_maintenance_mode = false;
  assert.equal(BridgeFlows.condition(card('bridge_maintenance_mode_is_on'), { device: dev }), false);
});

test('maintenance can only be switched off from Homey, with a message that says where to switch it on', async () => {
  const { dev } = await live({ sessionOptions: { without: ['aqc_maintenance_mode'] } });
  await assert.rejects(() => dev.listeners.aqc_maintenance_mode(true), /error\.bridge\.maintenance_remote_only/);
  assert.equal(await dev.listeners.aqc_maintenance_mode(false), true, 'off while it is off is fine');
  assert.equal(await BridgeFlows.action(card('bridge_maintenance_mode_turn_off'), { device: dev }), true);
  // While it is on the firmware lists the switch, and off is a real command.
  dev._onDisconnected();
  const on = session();
  await dev._onSession(on);
  on.byCap('aqc_maintenance_mode').emit('state', state(true));
  assert.equal(dev.values.aqc_maintenance_mode, true);
  await dev.listeners.aqc_maintenance_mode(false);
  assert.deepEqual(sentBy(on, 'aqc_maintenance_mode'), [{ state: false }]);
  // The source's "turn on" and "toggle" cards cannot work and are left out.
  assert.equal(card('bridge_maintenance_mode_turn_on'), undefined);
  assert.equal(card('bridge_maintenance_mode_toggle'), undefined);
  assert.equal(appCard('bridge_maintenance_mode_turn_on'), undefined);
});

test('maintenance going on and off (a new listing each time) fires its triggers', async () => {
  const { dev, homey } = await live({ sessionOptions: { without: ['aqc_maintenance_mode'] } });
  // A long press on the remote control: the firmware drops the connection and lists
  // the maintenance entities, the switch among them.
  dev._onDisconnected();
  const on = session();
  await dev._onSession(on);
  on.byCap('aqc_maintenance_mode').emit('state', state(true));
  assert.deepEqual(homey.fired.map((f) => f.id), ['bridge_maintenance_mode_on']);
  // 60 minutes later it hides them again.
  dev._onDisconnected();
  await dev._onSession(session({ without: ['aqc_maintenance_mode'] }));
  assert.deepEqual(homey.fired.map((f) => f.id), ['bridge_maintenance_mode_on', 'bridge_maintenance_mode_off']);
  assert.equal(dev.values.aqc_maintenance_mode, false);
});

test('a maintenance function without its entity fails with the maintenance message; its cards carry the hint', async () => {
  const gated = ['aqc_descaling_start', 'aqc_filter_reset', 'aqc_arm_cleaning_start', 'aqc_shower_unlock'];
  const { dev } = await live({ sessionOptions: { without: [...gated, 'aqc_maintenance_mode', 'aqc_descaling_status'] } });
  for (const cap of gated) {
    await assert.rejects(() => dev.sendBridgeCommand(cap, true), /error\.bridge\.maintenance_off/, cap);
  }
  for (const id of ['bridge_descaling_start_press', 'bridge_filter_reset_press', 'bridge_arm_cleaning_next_press',
    'bridge_descaling_state_changed', 'bridge_descaling_state_equals', 'bridge_descaling_time_left_above', 'bridge_spray_calibration_is_on']) {
    const c = appCard(id);
    for (const lang of LANGS) assert.ok(c.hint && c.hint[lang], `${id} hint ${lang}`);
    assert.match(c.hint.en, /physical maintenance is switched on/);
  }
  // Not a maintenance function: no such hint.
  assert.equal(appCard('bridge_shower_toggle_press').hint, undefined);
  assert.equal(appCard('bridge_days_until_descaling_changed').hint, undefined);
});

test('the pairing guide explains the maintenance gate, in all 13 languages', () => {
  const html = fs.readFileSync(path.join(ROOT, 'drivers', 'bridge', 'pair', 'guide.html'), 'utf8');
  assert.match(html, /data-i18n="pair\.bridge_guide\.step_maintenance">[^<]*maintenance key on the remote control/);
  const texts = LANGS.map((lang) => JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', `${lang}.json`), 'utf8')));
  for (const [i, json] of texts.entries()) {
    assert.match(json.pair.bridge_guide.step_maintenance, /\/maintenance/, LANGS[i]);
    assert.ok(json.error.bridge.maintenance_remote_only, LANGS[i]);
  }
  assert.equal(new Set(texts.map((j) => j.pair.bridge_guide.step_maintenance)).size, LANGS.length, 'translated, not copied');
  assert.equal(new Set(texts.map((j) => j.error.bridge.maintenance_remote_only)).size, LANGS.length);
});

// --- rank 16: the toilet's fault ---------------------------------------------------------------

// The text the firmware builds in hub.cpp publish_status_enum_ for a code, per language.
function errorText(code, lang) {
  const texts = optionTable.TABLE.lists.last_error_text[optionTable.TABLE.langs.indexOf(lang)];
  if (code === 0) return texts[0];
  const hex = code.toString(16).toUpperCase().padStart(4, '0');
  const module = texts[2 + (code >> 8)] || '';
  return module ? `${texts[1]} ${hex} (${module})` : `${texts[1]} ${hex}`;
}

test('the fault code is read from the firmware text in each of its 29 languages', () => {
  assert.equal(optionTable.TABLE.langs.length, 29);
  for (const lang of optionTable.TABLE.langs) {
    assert.deepEqual(faultOf(errorText(0, lang)), { present: false, code: 0 }, `${lang} no error`);
    // 0x040B has a module name, 0x0211 has none (an empty text in the firmware's list).
    for (const code of [0x040B, 0x0211, 0x0F0E, 0x00A1]) {
      assert.deepEqual(faultOf(errorText(code, lang)), { present: true, code }, `${lang} ${errorText(code, lang)}`);
    }
  }
  assert.equal(errorText(0x040B, 'en'), 'Error code 040B (Shower unit)');
  assert.equal(errorText(0x0211, 'en'), 'Error code 0211');
  assert.ok(NO_ERROR.has('No error') && NO_ERROR.has('Ingen feil') && NO_ERROR.has('OK'));
  // Nothing to read: no guess.
  for (const text of [null, undefined, '', '   ', 'Something else', 'Error code 40B', 'error code 040b']) {
    assert.equal(faultOf(text), null, JSON.stringify(text));
  }
});

test('a fault is described by the service manual when the code is known, else by the firmware text', () => {
  assert.ok(CODES[0x040B]);
  assert.deepEqual(describeFault(0x040B, 'Error code 040B (Shower unit)', 'en'), { hex: '040B', description: CODES[0x040B].en });
  assert.deepEqual(describeFault(0x040B, 'Feilkode 040B (Dusjenhet)', 'no'), { hex: '040B', description: CODES[0x040B].no });
  // Like the proxy: the language of the Homey when lib/error-codes has it, else English.
  assert.equal(describeFault(0x040B, 'x', 'de').description, CODES[0x040B].de || CODES[0x040B].en);
  assert.equal(describeFault(0x040B, 'x', 'xx').description, CODES[0x040B].en, 'a language Homey does not have');
  assert.equal(describeFault(0x040B, 'x', 'nb-NO').description, CODES[0x040B].no, 'however the language is spelled');
  assert.ok(!CODES[0x04FF]);
  assert.deepEqual(describeFault(0x04FF, 'Error code 04FF (Shower unit)', 'en'), { hex: '04FF', description: 'Error code 04FF (Shower unit)' });
});

test('a fault that comes and goes fires the two cards with code, hex and description', async () => {
  const { s, homey } = await live();
  const error = s.byCap('aqc_last_error');
  error.emit('state', state('No error'));
  assert.deepEqual(homey.fired, [], 'the first text is no event');
  error.emit('state', state('Error code 040B (Shower unit)'));
  error.emit('state', state('Error code 040C (Shower unit)')); // another code, still a fault
  error.emit('state', state('No error'));
  const faults = homey.fired.filter((f) => f.id.startsWith('bridge_fault_'));
  assert.deepEqual(faults, [
    { id: 'bridge_fault_occurred', tokens: { code: 0x040B, hex: '040B', description: CODES[0x040B].en }, state: {} },
    // "Cleared" names the fault that went away; its number is the current one, 0.
    { id: 'bridge_fault_cleared', tokens: { code: 0, hex: '040C', description: describeFault(0x040C, 'Error code 040C (Shower unit)', 'en').description }, state: {} },
  ]);
  // The tokens are those of the cards in app.json.
  for (const id of ['bridge_fault_occurred', 'bridge_fault_cleared']) {
    assert.deepEqual(appCard(id).tokens.map((t) => [t.name, t.type]), [['code', 'number'], ['hex', 'string'], ['description', 'string']]);
  }
});

test('a fault that came while the bridge was away fires on the reconnection; a restart of the device fires nothing', async () => {
  const { dev, s, homey } = await live({ language: 'no' });
  s.byCap('aqc_last_error').emit('state', state('Ingen feil'));
  dev._onDisconnected();
  const next = session();
  await dev._onSession(next);
  next.byCap('aqc_last_error').emit('state', state('Feilkode 0F0E (Vannvarmer)'));
  assert.deepEqual(homey.fired.filter((f) => f.id === 'bridge_fault_occurred').map((f) => f.tokens), [
    { code: 0x0F0E, hex: '0F0E', description: CODES[0x0F0E].no },
  ]);
  // A device that (re)starts has no baseline: a fault that is simply there is not news.
  const fresh = await live();
  fresh.s.byCap('aqc_last_error').emit('state', state('Error code 040B (Shower unit)'));
  assert.deepEqual(fresh.homey.fired, []);
});

test('a text that is neither a code nor "no error" fires nothing and is logged once', async () => {
  const { dev, s, homey } = await live();
  const error = s.byCap('aqc_last_error');
  error.emit('state', state('No error'));
  error.emit('state', state('Something new'));
  error.emit('state', state('Something new'));
  error.emit('state', state('No error'));
  assert.deepEqual(homey.fired.filter((f) => f.id.startsWith('bridge_fault_')), []);
  assert.equal(dev.logs.filter((l) => l.includes('neither a fault code nor a known "no error"')).length, 1);
});

test('"an error is present" answers from the fault sensor, else from the text, and fails when neither is known', async () => {
  const { dev, s } = await live();
  const has = () => BridgeFlows.condition(card('bridge_has_fault'), { device: dev });
  // Listed but silent so far: not ready, which is not the same as not on this toilet.
  assert.throws(has, /error\.bridge\.entity_unavailable/);
  assert.throws(() => BridgeFlows.condition(card('bridge_orientation_light_is_on'), { device: dev }), /error\.bridge\.entity_unavailable/);
  s.byCap('aqc_last_error').emit('state', state('Error code 040B (Shower unit)'));
  assert.equal(has(), true);
  s.byCap('alarm_problem').emit('state', state(false));
  assert.equal(has(), false, 'the on/off fault sensor of the bridge wins');
  s.byCap('alarm_problem').emit('state', state(true));
  assert.equal(has(), true);
  dev._onDisconnected();
  assert.throws(has, /error\.bridge\.entity_unavailable/);
});

// --- ranks 22, 28, 29: dates and the other sensors ----------------------------------------------

test('a moment in time from the toilet is shown as the date on its own clock, which keeps local time', async () => {
  const { dev, s } = await live();
  // The toilet's clock holds local seconds since 1970 (hub.cpp sync_clock_), so 23:30 on
  // 30 June at the toilet arrives as this number, whatever the timezone.
  const late = Date.UTC(2026, 5, 30, 23, 30) / 1000;
  for (const zone of ['Europe/Oslo', 'America/New_York', 'Pacific/Auckland', null]) {
    dev._timeZone = zone;
    s.byCap('aqc_last_descaling').emit('state', state(late));
    assert.equal(dev.values.aqc_last_descaling, '2026-06-30', `Homey in ${zone} must not move the date`);
  }
  s.byCap('aqc_descaling_requested').emit('state', state(Date.UTC(2026, 0, 1, 0, 10) / 1000));
  assert.equal(dev.values.aqc_descaling_requested, '2026-01-01');
  // "Never": 0 on the toilet, which the firmware sends as not-a-number. No date in 1970.
  s.byCap('aqc_descaling_requested').emit('state', state(NaN));
  assert.equal(dev.values.aqc_descaling_requested, null);
  s.byCap('aqc_descaling_requested').emit('state', state(0));
  assert.equal(dev.values.aqc_descaling_requested, null);
  s.byCap('aqc_last_descaling').emit('state', { state: 0, missingState: true });
  assert.equal(dev.values.aqc_last_descaling, null);
  assert.equal(dev._localDateOf(-5), null);
  assert.equal(dev._localDateOf(8.7e15), null, 'past what a date can hold');
});

test('a new date fires the "changed" card with the date as its text', async () => {
  const { s, homey } = await live();
  s.byCap('aqc_last_descaling').emit('state', state(Date.UTC(2026, 0, 5, 12) / 1000));
  s.byCap('aqc_last_descaling').emit('state', state(Date.UTC(2026, 10, 24, 12) / 1000));
  assert.deepEqual(homey.fired.filter((f) => f.id === 'bridge_last_descaling_changed').map((f) => f.tokens), [{ value: '2026-11-24' }]);
  assert.equal(card('bridge_last_descaling_changed').token, 'string');
});

test('the days until the shower is locked have a threshold trigger like the other counters', async () => {
  const entry = card('bridge_shower_restricted_in_below');
  assert.deepEqual([entry.kind, entry.cap], ['below', 'aqc_shower_restricted_in']);
  const c = appCard(entry.id);
  for (const lang of LANGS) {
    assert.ok(c.title[lang] && c.hint[lang], lang);
    assert.ok(c.titleFormatted[lang].includes('[[days]]'), lang);
  }
  assert.notDeepEqual(c.title, appCard('bridge_days_until_descaling_below').title);
  const { s, homey } = await live();
  const days = s.byCap('aqc_shower_restricted_in');
  days.emit('state', state(31));
  days.emit('state', state(29));
  const fired = homey.fired.filter((f) => f.id === entry.id);
  assert.deepEqual(fired.map((f) => [f.tokens, f.state]), [[{ days: 29 }, { previous: 31, current: 29 }]]);
  const { run } = homey.cards.get(entry.id);
  assert.equal(await run({ days: 30 }, fired[0].state), true);
  assert.equal(await run({ days: 20 }, fired[0].state), false);
  for (const kind of ['changed', 'above']) assert.match(appCard(`bridge_shower_restricted_in_${kind}`).title.en, /^Days until shower lock/);
});

test('the other new sensors arrive as plain values and have cards', async () => {
  const { dev, s } = await live();
  const values = {
    aqc_production_date: '14.03.2021',
    aqc_commissioning_date: '02.06.2021',
    aqc_homekit_code: '123-45-678',
    aqc_bridge_health: 'Degraded',
    aqc_stat_last_lady: 42,
    aqc_stat_avg_lady: 37,
    aqc_stat_lid: 1890,
    aqc_stat_profile_2: 77,
  };
  for (const [cap, value] of Object.entries(values)) s.byCap(cap).emit('state', state(value));
  for (const [cap, value] of Object.entries(values)) assert.equal(dev.values[cap], value, cap);
  assert.equal(BridgeFlows.condition(card('bridge_stat_profile_above'), { device: dev, profile: '2', value: 50 }), true);
  for (const id of ['bridge_homekit_code_changed', 'bridge_bridge_health_changed', 'bridge_stat_lid_above', 'bridge_stat_last_lady_changed',
    'bridge_stat_avg_lady_above', 'bridge_production_date_changed', 'bridge_commissioning_date_equals', 'bridge_descaling_requested_changed']) {
    assert.ok(card(id) && appCard(id), id);
  }
  assert.deepEqual(Object.keys(card('bridge_stat_profile_changed').profiles), ['1', '2', '3', '4']);
});

// --- rank 39: the light time windows ---------------------------------------------------------

test('a light time window is shown as HH:MM and set from Flow as a time of day', async () => {
  const { dev, s } = await live();
  const start = s.byCap('aqc_light_window_1_start');
  assert.equal(start.type, 'Time');
  start.emit('state', { key: start.key, hour: 6, minute: 5, second: 0, missingState: false });
  assert.equal(dev.values.aqc_light_window_1_start, '06:05');
  start.emit('state', { hour: 0, minute: 0, second: 0, missingState: true });
  assert.equal(dev.values.aqc_light_window_1_start, null, 'a window that is off has no time');
  await BridgeFlows.action(card('bridge_light_window_1_start_set'), { device: dev, value: '22:30' });
  assert.deepEqual(sentBy(s, 'aqc_light_window_1_start'), [{ hour: 22, minute: 30, second: 0 }]);
  await assert.rejects(() => dev.sendBridgeCommand('aqc_light_window_1_start', '25:00'), /^Error: error\.bridge\.bad_time$/);
  assert.equal(sentBy(s, 'aqc_light_window_1_start').length, 1);
  assert.equal(appCard('bridge_light_window_1_start_set').args[1].type, 'time');
  assert.equal(dev.listeners.aqc_light_window_1_start, undefined, 'read-only in the Homey UI');
});

// --- the remote control's button event ----------------------------------------------------------

test('a remote control button fires "any button" with its label and the card of that button', async () => {
  const { dev, s, homey } = await live({ language: 'no' });
  const button = s.byCap('aqc_remote_button');
  assert.equal(button.type, 'Event');
  assert.ok(!dev.hasCapability('aqc_remote_button'));
  button.emit('event', 'shower');
  button.emit('event', 'profile_2_long');
  button.emit('event', 'unknown'); // a code the firmware cannot name
  const any = homey.fired.filter((f) => f.id === 'bridge_remote_button_any');
  assert.deepEqual(any.map((f) => f.tokens), [{ button: 'Analdusj', long: false }, { button: card('bridge_remote_button_any').labels.profile_2_long.no, long: true }]);
  assert.match(any[1].tokens.button, /2/);
  const one = homey.fired.filter((f) => f.id === 'bridge_remote_button_one');
  assert.equal(one.length, 2);
  const { run } = homey.cards.get('bridge_remote_button_one');
  assert.equal(await run({ button: 'shower' }, one[0].state), true);
  assert.equal(await run({ button: 'shower_long' }, one[0].state), false);
  assert.equal(await run({ button: 'profile_2_long' }, one[1].state), true);
  // Every button of the dropdown has a label for the token, in every language.
  const { labels } = card('bridge_remote_button_any');
  for (const v of appCard('bridge_remote_button_one').args[1].values) {
    for (const lang of LANGS) assert.ok(labels[v.id] && labels[v.id][lang], `${v.id} ${lang}`);
  }
  assert.deepEqual(appCard('bridge_remote_button_any').tokens.map((t) => [t.name, t.type]), [['button', 'string'], ['long', 'boolean']]);
});

test('an event of an earlier session is not heard, and an event entity has no state to wait for', async () => {
  const { dev, s, homey } = await live();
  const old = s.byCap('aqc_remote_button');
  dev._onDisconnected();
  await dev._onSession(session());
  old.emit('event', 'shower');
  assert.deepEqual(homey.fired, []);
  dev.timers.find((t) => t.ms === 30 * 1000 && t.live).fn();
  const line = dev.logs.filter((l) => l.startsWith('bridge values after 30 s')).pop();
  assert.ok(!line.includes('aqc_remote_button'), line);
});

// --- rank 13: activating and storing a profile, from Flow only -----------------------------------

test('activate and store are Flow actions with a profile argument, not twelve tiles', async () => {
  const { dev, s } = await live();
  for (const p of [1, 2, 3, 4, 5, 6]) {
    for (const what of ['activate', 'store']) {
      const cap = `aqc_profile_${p}_${what}`;
      assert.ok(!dev.hasCapability(cap), `${cap} must not be a capability`);
      assert.equal(dev.listeners[cap], undefined);
      // On the "Active session" sub-device, where the firmware puts these buttons.
      assert.equal(s.byCap(cap).deviceId, DEVICES.find((d) => d.group === 'session').deviceId, cap);
    }
  }
  assert.deepEqual(dev.added, [], 'no capability is added for a Flow-only entity');
  await BridgeFlows.action(card('bridge_profile_activate_press'), { device: dev, profile: '2' });
  await BridgeFlows.action(card('bridge_profile_store_press'), { device: dev, profile: '5' });
  assert.deepEqual(s.sent.map((c) => [c.entity.name, c.fields]), [
    ['Activate profile 2 settings', {}], ['Store settings in profile 5', {}],
  ]);
  assert.throws(() => BridgeFlows.action(card('bridge_profile_activate_press'), { device: dev, profile: '9' }), /Unknown profile/);
  assert.deepEqual(appCard('bridge_profile_activate_press').args[1].values.map((v) => v.id), ['1', '2', '3', '4', '5', '6']);
});

test('a profile the toilet does not have fails its action clearly, and needs the toilet link', async () => {
  const { dev, s } = await live({ sessionOptions: { without: ['aqc_profile_5_activate'] } });
  await assert.rejects(async () => BridgeFlows.action(card('bridge_profile_activate_press'), { device: dev, profile: '5' }), /error\.bridge\.not_on_toilet/);
  s.byCap('aqc_toilet_connected').emit('state', state(false));
  await assert.rejects(async () => BridgeFlows.action(card('bridge_profile_activate_press'), { device: dev, profile: '2' }), /error\.bridge\.toilet_not_connected/);
  assert.deepEqual(s.sent, []);
  // The summary names the Flow-only functions apart from the empty tiles.
  const line = dev.logs.findIndex((l) => l.startsWith('Flow-only functions without an entity (1)'));
  assert.ok(line >= 0 && dev.logs[line + 1].includes('profile_5_activate'));
  assert.ok(dev.logs.includes('capabilities without an entity (0): none'), 'it is not counted among the empty tiles');
});

// --- rank 27: status texts without typing the firmware's language -----------------------------------

test('"descaling is active" knows the idle text of every firmware language and model variant', async () => {
  const { dev, s } = await live();
  const busy = () => BridgeFlows.condition(card('bridge_descaling_active'), { device: dev });
  const status = s.byCap('aqc_descaling_status');
  for (const key of ['descaling_state', 'descaling_state_v2', 'descaling_state_v3']) {
    for (const [i, texts] of optionTable.TABLE.lists[key].entries()) {
      status.emit('state', state(texts[0]));
      assert.equal(busy(), false, `${key} ${optionTable.TABLE.langs[i]} idle`);
      for (const text of texts.slice(1)) {
        status.emit('state', state(text));
        assert.equal(busy(), true, `${key} ${optionTable.TABLE.langs[i]} ${text}`);
      }
    }
  }
  // Past the end of its list the firmware shows the number of the state.
  status.emit('state', state('7'));
  assert.equal(busy(), true);
  status.emit('state', state('0'));
  assert.equal(busy(), false);
  status.emit('state', state('Etwas ganz anderes'));
  assert.throws(busy, /error\.bridge\./, 'an unknown text is not guessed at');
});

test('"descaling is active" fails with the maintenance message while the status is not listed', async () => {
  const { dev } = await live({ sessionOptions: { without: ['aqc_descaling_status'] } });
  assert.throws(() => BridgeFlows.condition(card('bridge_descaling_active'), { device: dev }), /error\.bridge\.maintenance_off/);
  const c = appCard('bridge_descaling_active');
  assert.deepEqual(c.title, appCard('aquaclean_condition_descaling').title);
  for (const lang of LANGS) assert.ok(c.hint[lang], lang);
  assert.match(c.hint.en, /physical maintenance/);
});

test('the "is ..." cards of the status sensors offer the texts of the firmware instead of a free text field', async () => {
  for (const id of ['bridge_descaling_state_equals', 'bridge_service_state_equals', 'bridge_bridge_health_equals',
    'bridge_registration_equals', 'bridge_last_error_text_equals']) {
    assert.equal(appCard(id).args[1].type, 'autocomplete', id);
    assert.equal(card(id).free, true, id);
    assert.ok(card(id).options.length, id);
  }
  // A plain text sensor keeps its text field.
  assert.equal(appCard('bridge_model_equals').args[1].type, 'text');

  // A Norwegian firmware, told by the names of its sub-devices.
  const nbName = (group) => ({ session: 'Aktiv økt', toilet: 'AquaClean Toalett', maintenance: 'Fysisk vedlikehold' }[group]
    || `Brukerprofil ${group.split('_')[1]}`);
  const nbDevices = DEVICES.map((d) => ({ ...d, name: nbName(d.group) }));
  const { dev, s, homey } = await live({ language: 'no', sessionOptions: { devices: nbDevices } });
  assert.equal(dev._report.bound.length, ENTITY_SPECS.length, 'the Norwegian sub-devices are recognized');
  const options = (id, query = '') => {
    const c = homey.cards.get(id);
    return c.autocomplete.call(c, query, { device: dev });
  };
  // Before the sensor has a value.
  assert.deepEqual((await options('bridge_bridge_health_equals')).map((o) => o.name), list('bridge_health', 'no'));
  // With a value: that first, then the Norwegian texts of every model variant of the list.
  s.byCap('aqc_descaling_status').emit('state', state('Inaktiv'));
  const descaling = (await options('bridge_descaling_state_equals')).map((o) => o.name);
  assert.equal(descaling[0], 'Inaktiv');
  for (const text of ['Venter på bruker', 'Avkalking 2', 'Avkalking eller spyling']) assert.ok(descaling.includes(text), text);
  assert.ok(!descaling.includes('Idle'));
  // The matching texts, and last what was typed (a text of its own stays possible).
  assert.deepEqual(await options('bridge_descaling_state_equals', 'spyl'), [
    { id: 'Spyling', name: 'Spyling' }, { id: 'Avkalking eller spyling', name: 'Avkalking eller spyling' }, { id: 'spyl', name: 'spyl' },
  ]);
  assert.deepEqual(await options('bridge_descaling_state_equals', 'spyling'), [
    { id: 'Spyling', name: 'Spyling' }, { id: 'Avkalking eller spyling', name: 'Avkalking eller spyling' },
  ], 'a text that is an option is not offered twice');
  // What is picked is what the condition compares with.
  assert.equal(BridgeFlows.condition(card('bridge_descaling_state_equals'), { device: dev, value: { id: 'Inaktiv', name: 'Inaktiv' } }), true);
  // A text the list does not have can still be typed.
  assert.deepEqual(await options('bridge_descaling_state_equals', 'Noe nytt'), [{ id: 'Noe nytt', name: 'Noe nytt' }]);
  // "OK" is the same in many languages; the sub-device names keep it to Norwegian.
  s.byCap('aqc_arm_cleaning_status').emit('state', state('OK'));
  assert.deepEqual((await options('bridge_service_state_equals')).map((o) => o.name), list('service_state', 'no'));
  // The last error: the current text and "no error", not the module names.
  s.byCap('aqc_last_error').emit('state', state('Feilkode 040B (Dusjenhet)'));
  assert.deepEqual((await options('bridge_last_error_text_equals')).map((o) => o.name), ['Feilkode 040B (Dusjenhet)', 'Ingen feil']);
  // Away from the bridge: the static list, in Homey's language too.
  dev._onDisconnected();
  assert.deepEqual((await options('bridge_service_state_equals')).map((o) => o.name), list('service_state', 'no'));
});

// --- the option table -------------------------------------------------------------------------

test('the option table has every list of the specs in all 29 languages, the 13 of Homey among them', () => {
  const { TABLE } = optionTable;
  const wanted = new Set(['last_error_text', 'nobody', 'user_profiles', 'buttons', 'button_dryer', 'button_states', ...SPECS.flatMap((s) => s.optionKeys || [])]);
  assert.deepEqual(Object.keys(TABLE.lists).sort(), [...wanted].sort());
  for (const [key, perLang] of Object.entries(TABLE.lists)) {
    assert.equal(perLang.length, TABLE.langs.length, key);
    assert.equal(new Set(perLang.map((l) => l.length)).size, 1, `${key}: one length in every language`);
    for (const texts of perLang) for (const text of texts) assert.ok(!text.includes('\u2014'), key);
  }
  for (const lang of LANGS) assert.ok(TABLE.langs.includes(lang === 'no' ? 'nb' : lang), lang);
  assert.deepEqual(list('light_activation_approach', 'no'), ['Av', 'På', 'Ved tilnærming', 'I mørket']);
  assert.deepEqual(list('light_activation', 'xx'), list('light_activation', 'en'), 'an unknown language reads English');
});

test('identify, titlesFor, positionsOf and candidates work by position across languages', () => {
  const keys = ['light_activation', 'light_activation_approach'];
  for (const [i, lang] of optionTable.TABLE.langs.entries()) {
    for (const key of keys) {
      const hit = optionTable.identify(keys, optionTable.TABLE.lists[key][i]);
      assert.equal(hit && hit.key, key, `${lang} ${key}`);
    }
  }
  assert.equal(optionTable.identify(keys, ['Off', 'On']), null);
  assert.equal(optionTable.identify(keys, null), null);
  assert.deepEqual(optionTable.titlesFor(keys, list('light_activation_approach', 'de')).map((t) => t.en), list('light_activation_approach', 'en'));
  assert.deepEqual([...optionTable.positionsOf(['descaling_state'], 'Flushing')], [4]);
  assert.deepEqual([...optionTable.positionsOf(['descaling_state'], 'nothing')], []);
  assert.deepEqual(optionTable.candidates(['last_error_text'], null, 'en', { first: 1 }), ['No error']);
  // Which language a bridge speaks: told by its sub-device names when it has them.
  const code = (indexes) => indexes.map((i) => optionTable.TABLE.langs[i]);
  assert.deepEqual(code(optionTable.languagesOf({ session: 'Active session', toilet: 'AquaClean Toilet' })), ['en']);
  assert.deepEqual(code(optionTable.languagesOf({ session: 'Aktiv økt' })), ['nb']);
  assert.deepEqual(code(optionTable.languagesOf({ session: 'Aktiv session' })), ['da', 'sv'], 'two languages share this name');
  assert.deepEqual(optionTable.languagesOf({}), []);
  assert.deepEqual(optionTable.languagesOf({ session: 'Something else' }), []);
  const en = optionTable.languagesOf({ session: 'Active session' });
  assert.deepEqual(optionTable.candidates(['service_state'], 'OK', 'no', { langs: en }), list('service_state', 'en'));
  // Without that knowledge: the languages that have the value, or Homey's and English.
  assert.deepEqual(optionTable.candidates(['descaling_state'], 'Spyling', 'en'), ['Spyling', 'Inaktiv', 'Forberedelse', 'Venter på bruker', 'Avkalking']);
  assert.deepEqual(optionTable.candidates(['registration'], null, 'no'), [...list('registration', 'no'), ...list('registration', 'en')]);
  assert.deepEqual(optionTable.candidates(['registration'], 'Etwas', 'en'), ['Etwas', ...list('registration', 'en')]);
});

// --- rank 23: the driver's name and picture -------------------------------------------------------

test('the bridge driver does not claim to be a Mera Comfort, in any language', () => {
  for (const lang of LANGS) {
    const name = bridgeDriver.name[lang];
    assert.ok(name && name.startsWith('AquaClean'), lang);
    assert.ok(!/mera/i.test(name), `${lang}: ${name}`);
    assert.match(name, /ESP32-S3/, lang);
    assert.notEqual(name, proxyDriver.name[lang]);
  }
  assert.deepEqual(Object.keys(bridgeDriver.name).sort(), [...LANGS].sort());
});

test('the bridge driver has its own images, of the sizes Homey asks for, and the icon of the proxy driver', () => {
  const read = (driver, file) => fs.readFileSync(path.join(ROOT, 'drivers', driver, 'assets', file));
  for (const [file, side] of [['images/small.png', 75], ['images/large.png', 500], ['images/xlarge.png', 1000]]) {
    const png = read('bridge', file);
    assert.ok(!png.equals(read('mera_comfort', file)), `${file} is the proxy's picture`);
    // PNG: width and height are the two big-endian words after the IHDR tag.
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [side, side], file);
    assert.equal(bridgeDriver.images[file.split('/')[1].split('.')[0]], `/drivers/bridge/assets/${file}`);
  }
  const icon = read('bridge', 'icon.svg').toString('utf8');
  assert.equal(icon, read('mera_comfort', 'icon.svg').toString('utf8'), 'the two device tiles look the same');
  assert.match(icon, /<svg[^>]*viewBox="0 0 960 960"/);
  assert.ok(!/<(image|text|mask|filter|linearGradient)\b/.test(icon), 'plain shapes only');
});

test('the model is shown without the product name, and an older Flow that names it still matches', async () => {
  const { dev, s } = await live();
  s.byCap('aqc_model').emit('state', state('AquaClean Mera Comfort'));
  assert.equal(dev.values.aqc_model, 'Mera Comfort');
  s.byCap('aqc_model').emit('state', state('AquaClean'));
  assert.equal(dev.values.aqc_model, 'AquaClean', 'nothing but the product name is left alone');
});

test('a text of the firmware is shown in the language of Homey, and compared in any language', async () => {
  const { dev, s, homey } = await live({ language: 'no' });
  const shown = {
    aqc_last_error: ['No error', 'Ingen feil', 'Error code 040B (Shower unit)', 'Feilkode 040B (Dusjenhet)'],
    aqc_registration: ['Private', 'Privat'],
    aqc_bridge_health: ['Recovering', 'Gjenoppretter'],
    aqc_descaling_status: ['Waiting for user 1', 'Venter på bruker 1'],
    aqc_active_user: ['Nobody', 'Ingen', 'User profile 1', 'Brukerprofil 1', 'Kari', 'Kari'],
    // The showers are named as everywhere in the app; the firmware has two names for the dryer.
    aqc_remote_last_button: ['Shower (pressed)', 'Analdusj (trykket)', 'Dryer (released)', 'Tørker (sluppet)',
      'Warm-air dryer (long press)', 'Tørker (langt trykk)', 'New key (pressed)', 'New key (pressed)'],
  };
  for (const [cap, texts] of Object.entries(shown)) {
    for (let i = 0; i < texts.length; i += 2) {
      s.byCap(cap).emit('state', state(texts[i]));
      assert.equal(dev.values[cap], texts[i + 1]);
      assert.equal(dev._lastValue.get(cap), texts[i], 'the triggers compare what the firmware said');
      for (const lang of LANGS) {
        assert.ok(bridgeTexts.same(cap, texts[i], bridgeTexts.show(cap, texts[i], lang)), `${cap} ${lang}`);
      }
    }
  }
  const is = (id, value) => { const c = homey.cards.get(id); return c.run.call(c, { device: dev, value }); };
  s.byCap('aqc_last_error').emit('state', state('No error'));
  for (const text of ['No error', 'Ingen feil', 'kein fehler', { id: 'No error', name: 'No error' }]) {
    assert.equal(await is('bridge_last_error_text_equals', text), true, JSON.stringify(text));
  }
  assert.equal(await is('bridge_last_error_text_equals', 'Error code 040B'), false);
  assert.ok(bridgeTexts.same('aqc_last_error', 'Error code 040B (Shower unit)', 'feilkode 040b'));
  assert.ok(!bridgeTexts.same('aqc_last_error', 'Error code 040B (Shower unit)', 'Error code 040C (Shower unit)'));
  s.byCap('aqc_active_user').emit('state', state('User profile 1'));
  assert.equal(await is('bridge_active_user_equals', 'User profile 1'), true);
  assert.equal(await is('bridge_active_user_equals', 'User profile 2'), false);
});

test('what the bridge has in common with the proxy has the icon of the proxy, and the buttons its names', () => {
  const pairs = {
    aqc_shower: 'aquaclean_button_anal_shower', aqc_lady_shower: 'aquaclean_button_lady_shower', aqc_dryer_toggle: 'aquaclean_button_dryer',
    aqc_stop: 'aquaclean_button_stop', aqc_lid_toggle: 'aquaclean_button_lid', aqc_odor_toggle: 'aquaclean_button_odour_extraction',
    aqc_odor_run_on_toggle: 'aquaclean_button_odour_run_on',
  };
  for (const [own, proxy] of Object.entries(pairs)) {
    for (const lang of LANGS) assert.equal(app.capabilities[own].title[lang].replace('Odor', 'Odour'), app.capabilities[proxy].title[lang], `${own} ${lang}`);
  }
  Object.assign(pairs, {
    aqc_user_present: 'aquaclean_user_sitting', aqc_odor_running: 'aquaclean_odour_extraction_running', aqc_dryer_active: 'aquaclean_dryer_running',
    aqc_descaling_status: 'aquaclean_descaling_state', aqc_descaling_days: 'aquaclean_days_until_descaling', aqc_filter_days: 'aquaclean_days_until_filter',
    aqc_signal: 'aquaclean_signal_strength', aqc_toilet_connected: 'aquaclean_connection_state', aqc_last_error: 'aquaclean_error_text',
    aqc_visits_today: 'aquaclean_visits_today', aqc_shower_restricted_in: 'aquaclean_days_until_shower_lock',
    aqc_descaling_time_left: 'aquaclean_descaling_time_left', aqc_arm_cleaning_status: 'aquaclean_service_state',
  });
  for (const [own, proxy] of Object.entries(pairs)) assert.equal(app.capabilities[own].icon, app.capabilities[proxy].icon, own);
  const used = new Set(Object.values(app.capabilities).map((c) => c.icon).filter(Boolean));
  for (const dir of ['capabilities', 'capability-icons']) {
    for (const file of fs.readdirSync(path.join(__dirname, '..', 'assets', dir))) {
      if (dir === 'capabilities') assert.ok(used.has(`/assets/${dir}/${file}`), `${file} is not used`);
    }
  }
  for (const icon of used) assert.ok(fs.existsSync(path.join(__dirname, '..', icon)), icon);
});

test('the titles of the sensor tiles fit the two columns of the Homey app', () => {
  const borrowed = new Set(SPECS.filter((x) => x.i18nFrom).map((x) => x.cap));
  for (const [cap, def] of Object.entries(app.capabilities)) {
    if (!cap.startsWith('aqc_') || def.uiComponent !== 'sensor' || borrowed.has(cap)) continue;
    // The shower lock and "odor extraction running" carry the words of the proxy device type.
    if (['aqc_shower_restricted_in', 'aqc_odor_running'].includes(cap)) continue;
    for (const lang of LANGS.filter((l) => l !== 'ar')) assert.ok(def.title[lang].length <= 23, `${cap} ${lang}: ${def.title[lang]}`);
  }
});

// --- the entities really are what the device thinks they are ----------------------------------------

test('the harness lists the new entities under their firmware classes', () => {
  const s = session();
  const classes = (kind) => new Set(ENTITY_SPECS.filter((x) => x.kind === kind).map((x) => s.byCap(x.cap).type));
  assert.deepEqual([...classes('light')], ['Light']);
  assert.deepEqual([...classes('time')], ['Time']);
  assert.deepEqual([...classes('event')], ['Event']);
  assert.deepEqual([...classes('timestamp')], ['Sensor']);
  assert.ok(s.entities.every((e) => e instanceof BridgeEntity));
});

// --- the options of a select, named in Homey's language everywhere ------------------------------

const ENUM_SPECS = SPECS.filter((x) => x.kind === 'enum' && isCapability(x));

test('every select of the device has an option list of the firmware, so its options have a name in every language', () => {
  assert.deepEqual(ENUM_SPECS.map((x) => x.cap).sort(),
    ['aqc_auto_flush', 'aqc_light_activation', 'aqc_light_color', 'aqc_light_run_on', 'aqc_water_hardness']);
  for (const x of ENUM_SPECS) {
    assert.ok(Array.isArray(x.optionKeys) && x.optionKeys.length, `${x.cap}: optionKeys`);
    const values = app.capabilities[x.cap].values;
    assert.deepEqual(values.map((v) => v.id), x.options);
    for (const v of values) assert.deepEqual(Object.keys(v.title).sort(), [...LANGS].sort(), `${x.cap} ${v.id}`);
    if (x.neutral) continue;
    // The ids are the firmware's English texts; the titles its texts in each language.
    for (const l of LANGS) assert.deepEqual(values.map((v) => v.title[l]), list(x.optionKeys[0], l), `${x.cap} ${l}`);
    assert.deepEqual(values.map((v) => v.title.no), x.optionsNo, `${x.cap}: optionsNo agrees with the firmware`);
  }
});

test('the autocomplete of a select card shows the words of the tile\'s picker, with and without the bridge', async () => {
  const enumCards = CARDS.filter((c) => (c.kind === 'set' || c.kind === 'equals') && c.cap && ENUM_SPECS.some((x) => x.cap === c.cap));
  assert.equal(enumCards.length, ENUM_SPECS.length * 2);
  for (const language of ['no', 'de', 'ko']) {
    const { dev, homey } = await live({ language });
    for (const entry of enumCards) {
      const flowCard = homey.cards.get(entry.id);
      const picker = app.capabilities[entry.cap].values.map((v) => ({ id: v.id, name: v.title[language] }));
      const x = spec(entry.cap);
      if (!x.neutral) {
        // From the device, which knows the entity of this session.
        assert.deepEqual(await flowCard.autocomplete.call(flowCard, '', { device: dev }), picker, `${entry.id} ${language}`);
      }
      // Without a device that can say: the card's own list, in Homey's language too.
      assert.deepEqual(await flowCard.autocomplete.call(flowCard, '', {}), picker, `${entry.id} ${language} (static)`);
    }
    dev._onDisconnected();
    const away = homey.cards.get('bridge_water_hardness_set');
    assert.deepEqual((await away.autocomplete.call(away, '', { device: dev })).map((o) => o.name),
      app.capabilities.aqc_water_hardness.values.map((v) => v.title[language]));
  }
  // The query matches the shown name, the id stays the English option.
  const { dev, homey } = await live({ language: 'no' });
  const color = homey.cards.get('bridge_light_color_equals');
  assert.deepEqual(await color.autocomplete.call(color, 'varm', { device: dev }), [{ id: 'Warm white', name: 'Varmhvit' }]);
});

test('the "changed" token of a select is the option in Homey\'s language; the condition still compares the id', async () => {
  const { dev, s, homey } = await live({ language: 'no' });
  s.byCap('aqc_light_color').emit('state', state('Blue'));
  s.byCap('aqc_auto_flush').emit('state', state('Off'));
  s.byCap('aqc_water_hardness').emit('state', state('Soft'));
  homey.fired.length = 0;
  s.byCap('aqc_light_color').emit('state', state('Warm white'));
  s.byCap('aqc_auto_flush').emit('state', state('Pre-flush'));
  s.byCap('aqc_water_hardness').emit('state', state('Hard'));
  assert.deepEqual(homey.fired.map((f) => [f.id, f.tokens.value]), [
    ['bridge_light_color_changed', 'Varmhvit'],
    ['bridge_auto_flush_changed', 'Forspyling'],
    ['bridge_water_hardness_changed', 'Hardt'],
  ]);
  assert.equal(dev.values.aqc_light_color, 'Warm white', 'the capability keeps the id');
  assert.equal(dev.bridgeLabel('aqc_light_color', 'Warm white'), 'Varmhvit');
  assert.equal(dev.bridgeLabel('aqc_model', 'Mera Comfort'), null, 'a text says it itself');
  assert.equal(BridgeFlows.condition(card('bridge_light_color_equals'), { device: dev, value: { id: 'Warm white', name: 'Varmhvit' } }), true);
  assert.equal(BridgeFlows.condition(card('bridge_light_color_equals'), { device: dev, value: { id: 'Blue', name: 'Blå' } }), false);

  // A firmware built in Norwegian sends "Hvit"; the id and the token do not depend on it.
  const nbColors = [...list('light_color', 'no')];
  const nb = await live({ language: 'de', sessionOptions: { config: { aqc_light_color: { optionsList: nbColors } } } });
  nb.s.byCap('aqc_light_color').emit('state', state('Blå'));
  nb.homey.fired.length = 0;
  nb.s.byCap('aqc_light_color').emit('state', state('Hvit'));
  assert.equal(nb.dev.values.aqc_light_color, 'White');
  assert.deepEqual(nb.homey.fired.map((f) => [f.id, f.tokens.value]), [['bridge_light_color_changed', 'Weiss']]);
});

// --- Insights titles of the booleans ------------------------------------------------------------

test('every boolean bridge capability that is logged in Insights says what its two states are, in 13 languages', () => {
  const booleans = Object.entries(app.capabilities)
    .filter(([cap, def]) => cap.startsWith('aqc_') && def.type === 'boolean' && def.insights);
  assert.ok(booleans.length >= 30, `${booleans.length} booleans`);
  for (const [cap, def] of booleans) {
    for (const field of ['insightsTitleTrue', 'insightsTitleFalse']) {
      assert.ok(def[field], `${cap}.${field}`);
      assert.deepEqual(Object.keys(def[field]).sort(), [...LANGS].sort(), `${cap}.${field}`);
      for (const l of LANGS) {
        assert.ok(def[field][l].startsWith(def.title[l]), `${cap}.${field}.${l}: ${def[field][l]}`);
        assert.ok(!/\u2014| \u2013 /.test(def[field][l]), `${cap}.${field}.${l}`);
      }
    }
    for (const l of LANGS) assert.notEqual(def.insightsTitleTrue[l], def.insightsTitleFalse[l], `${cap} ${l}`);
  }
  assert.equal(app.capabilities.aqc_user_present.insightsTitleTrue.en, 'User detected: yes');
  assert.equal(app.capabilities.aqc_user_present.insightsTitleFalse.no, 'Bruker registrert: nei');
  assert.equal(app.capabilities.aqc_oscillation.insightsTitleTrue.de, `${app.capabilities.aqc_oscillation.title.de}: an`);
  assert.equal(app.capabilities.aqc_toilet_connected.insightsTitleFalse.fr, `${app.capabilities.aqc_toilet_connected.title.fr} : non`);
  // A button is not logged, and has none.
  assert.equal(app.capabilities.aqc_shower.insightsTitleTrue, undefined);
});

// --- 1.16.2: the keys only some firmware builds report ------------------------------------------

// Second hardware run (2026-12-23, a Mera Comfort, the owner's own firmware build
// 1.38.0-mera2): the Mera's remote control has a dryer key, an odor extraction key and a
// fourth profile key, and that firmware reports them as the events "dryer",
// "odor_extraction" and "profile_4" (and "..._long"). barloew's 1.38.0 lists none of them.
const { REMOTE_KEYS } = require('../tools/bridge-flow-texts');

test('the remote control\'s cards know the dryer, odor extraction and fourth profile keys, in 13 languages', async () => {
  const dropdown = appCard('bridge_remote_button_one').args.find((a) => a.name === 'button');
  const ids = dropdown.values.map((v) => v.id);
  const added = ['dryer', 'odor_extraction', 'profile_4'];
  // The source's keys keep their ids and their order; the new ones follow the short
  // presses, their long presses the long ones.
  const firstLong = ids.findIndex((id) => id.endsWith('_long'));
  assert.deepEqual(ids.slice(firstLong - 3, firstLong), added);
  assert.deepEqual(ids.slice(-3), added.map((id) => `${id}_long`));
  assert.deepEqual(ids.slice(0, 6), ['shower', 'spray_minus', 'spray_plus', 'arm_back', 'arm_forward', 'lady_shower']);
  assert.equal(ids.length, 44);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.slice(0, firstLong).every((id) => ids.includes(`${id}_long`)), 'every key has its long press');

  const { labels } = card('bridge_remote_button_any');
  assert.deepEqual(Object.keys(labels).sort(), [...ids].sort(), 'the token names every button the dropdown lists');
  for (const v of dropdown.values) assert.deepEqual(v.label, labels[v.id], v.id);
  for (const id of ids) {
    for (const lang of LANGS) {
      assert.ok(labels[id][lang], `${id} ${lang}`);
      assert.ok(!/\u2014| \u2013 /.test(labels[id][lang]), `${id} ${lang}: a dash`);
    }
  }
  assert.deepEqual([labels.dryer.en, labels.dryer.no, labels.odor_extraction.en, labels.odor_extraction.no], ['Dryer', 'Tørker', 'Odor extraction', 'Luktavsug']);
  assert.deepEqual([labels.profile_4.en, labels.profile_4.no, labels.profile_4.de], ['User profile 4', 'Brukerprofil 4', 'Benutzerprofil 4']);
  assert.equal(labels.profile_4_long.en, 'User profile 4 (long press)');
  assert.equal(labels.odor_extraction_long.no, 'Luktavsug (langt trykk)');
  for (const lang of LANGS) {
    // Named like the keys the source has: the fourth profile as the third, a long press
    // as the source's long presses, and translated.
    assert.equal(labels.profile_4[lang], labels.profile_3[lang].replace('3', '4'), lang);
    const suffix = labels.profile_3_long[lang].slice(labels.profile_3[lang].length);
    for (const id of added) assert.equal(labels[`${id}_long`][lang], labels[id][lang] + suffix, `${id}_long ${lang}`);
    if (lang !== 'en') {
      assert.notEqual(labels.dryer[lang], labels.dryer.en, `dryer ${lang}`);
      assert.notEqual(labels.odor_extraction[lang], labels.odor_extraction.en, `odor_extraction ${lang}`);
    }
    // The two shower keys are called what their tiles are called.
    assert.equal(labels.shower[lang], app.capabilities.aqc_shower.title[lang], lang);
    assert.equal(labels.lady_shower[lang], app.capabilities.aqc_lady_shower.title[lang], lang);
  }
  assert.deepEqual(REMOTE_KEYS.tiles, { shower: 'aqc_shower', lady_shower: 'aqc_lady_shower' });
  assert.equal(appCard('bridge_remote_button_any').tokens.find((t) => t.name === 'button').example, 'Anal shower');
});

test('a key only the newer firmware reports fires both cards with its name; a firmware that never sends it changes nothing', async () => {
  const { s, homey } = await live({ language: 'no' });
  const button = s.byCap('aqc_remote_button');
  button.emit('event', 'dryer');
  button.emit('event', 'odor_extraction_long');
  button.emit('event', 'profile_4');
  const any = homey.fired.filter((f) => f.id === 'bridge_remote_button_any');
  assert.deepEqual(any.map((f) => f.tokens), [
    { button: 'Tørker', long: false }, { button: 'Luktavsug (langt trykk)', long: true }, { button: 'Brukerprofil 4', long: false },
  ]);
  const one = homey.fired.filter((f) => f.id === 'bridge_remote_button_one');
  const { run } = homey.cards.get('bridge_remote_button_one');
  assert.equal(await run({ button: 'dryer' }, one[0].state), true);
  assert.equal(await run({ button: 'dryer_long' }, one[0].state), false);
  assert.equal(await run({ button: 'odor_extraction_long' }, one[1].state), true);
  assert.equal(await run({ button: 'odor_extraction' }, one[1].state), false);
  assert.equal(await run({ button: 'profile_4' }, one[2].state), true);
  assert.equal(await run({ button: 'profile_3' }, one[2].state), false);
  // An older firmware: the keys it knows fire as before, and a Flow on a new key just never runs.
  const old = await live();
  old.s.byCap('aqc_remote_button').emit('event', 'shower');
  const fired = old.homey.fired.filter((f) => f.id === 'bridge_remote_button_one');
  assert.equal(fired.length, 1);
  const older = old.homey.cards.get('bridge_remote_button_one').run;
  assert.equal(await older({ button: 'shower' }, fired[0].state), true);
  for (const id of ['dryer', 'odor_extraction', 'profile_4']) assert.equal(await older({ button: id }, fired[0].state), false, id);
  assert.deepEqual(old.dev.errors, []);
});
