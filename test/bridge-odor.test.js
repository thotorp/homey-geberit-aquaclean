'use strict';

// "Odor extraction running" on a bridge device (aqc_odor_running): the toilet does not
// report it and the firmware has no entity for it, so the device works it out, as the
// proxy device type does (drivers/bridge/device.js "odor extraction running"). Covered
// here: what switches it on and off, that nothing fires when a session starts, what
// survives a restart of the app and a reconnect of the bridge, the day counter, the
// capability's life on a toilet without odor extraction, and its Flow cards.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  session, device, state, rawStatus, seat, CAPABILITIES,
} = require('./bridge-harness');
const { BridgeFlows } = require('../lib/bridge-flows');
const CARDS = require('../lib/bridge-flow.json');
const app = require('../app.json');
const { ODOR_RUNNING_TEXT } = require('../tools/bridge-flow-texts');

const LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];
const CAP = 'aqc_odor_running';
const RUN_ON_MS = 120 * 1000;
const NOW = Date.parse('2026-12-22T19:26:00Z');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const card = (id) => CARDS.find((c) => c.id === id);
const appCard = (id) => [...app.flow.triggers, ...app.flow.conditions, ...app.flow.actions].find((c) => c.id === id);

/** Puts the real BridgeFlows on a device, on a homey.flow that records what fires. */
function withFlows(dev) {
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
  // The two cards of the odor status, by what they say.
  dev.odor = () => fired.map(([id]) => id).filter((id) => id.startsWith('bridge_odor_running')).map((id) => id.replace('bridge_odor_running_', ''));
  return dev;
}

/**
 * A session on a device: the toilet connected, the session's odor switch and the
 * toilet's run-on as given (null: not reported), and nobody seated unless `seated`.
 */
async function start(dev, { sessionOptions = {}, odor = true, runOn = true, seated = false } = {}) {
  const s = session(sessionOptions);
  await dev._onSession(s);
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  if (odor !== null && s.byCap('aqc_odor')) s.byCap('aqc_odor').emit('state', state(odor));
  if (runOn !== null && s.byCap('aqc_odor_run_on')) s.byCap('aqc_odor_run_on').emit('state', state(runOn));
  if (seated !== null) seat(s, seated);
  await tick();
  return s;
}

async function live({ options = {}, ...rest } = {}) {
  const dev = withFlows(await device(options));
  const s = await start(dev, rest);
  return { dev, s };
}

const runOnTimers = (dev, ms = RUN_ON_MS) => dev.timers.filter((t) => t.live && t.ms === ms).length;

test('a visit: on when someone sits down, on for the run-on time after they get up, then off', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { dev, s } = await live();
  assert.equal(dev.values[CAP], false, 'nobody seated: said, not left empty');
  assert.deepEqual(dev.fired, [], 'and nothing fired at the start of the session');

  seat(s, true);
  assert.equal(dev.values[CAP], true);
  assert.deepEqual(dev.odor(), ['on']);
  assert.equal(runOnTimers(dev), 0);
  assert.equal(BridgeFlows.condition(card('bridge_odor_running_is_on'), { device: dev }), true);

  t.mock.timers.tick(33 * 1000);
  seat(s, false);
  assert.equal(dev.values[CAP], true, 'the fan runs on');
  assert.deepEqual(dev.odor(), ['on']);
  assert.equal(runOnTimers(dev), 1);
  assert.deepEqual(dev.store.odorRunOn, { until: NOW + 33 * 1000 + RUN_ON_MS });

  await dev.runTimers(RUN_ON_MS);
  assert.equal(dev.values[CAP], false);
  assert.deepEqual(dev.odor(), ['on', 'off']);
  assert.deepEqual(dev.store.odorRunOn, {});
  assert.equal(BridgeFlows.condition(card('bridge_odor_running_is_on'), { device: dev }), false);
  assert.deepEqual(dev.errors, []);
});

test('the run-on time is a device setting: 120 s by default, and 0 ends it with the visit', async () => {
  const short = await live({ options: { settings: { odor_run_on_seconds: 40 } } });
  seat(short.s, true);
  seat(short.s, false);
  assert.equal(runOnTimers(short.dev, 40 * 1000), 1);
  assert.equal(runOnTimers(short.dev), 0);

  const none = await live({ options: { settings: { odor_run_on_seconds: 0 } } });
  seat(none.s, true);
  seat(none.s, false);
  assert.equal(none.dev.values[CAP], false);
  assert.deepEqual(none.dev.odor(), ['on', 'off']);
  assert.equal(none.dev.timers.filter((x) => x.live && x.ms === 0).length, 0);

  // Anything that is no number of seconds is the default.
  for (const odd of [undefined, null, '', 'soon', NaN]) {
    const { dev, s } = await live({ options: { settings: { odor_run_on_seconds: odd } } });
    seat(s, true);
    seat(s, false);
    assert.equal(runOnTimers(dev), 1, String(odd));
  }
  // The setting, in every language, with the default of the proxy's.
  const setting = app.drivers.find((d) => d.id === 'bridge').settings.flatMap((g) => g.children || []).find((c) => c.id === 'odor_run_on_seconds');
  assert.deepEqual([setting.type, setting.value, setting.min, setting.max], ['number', 120, 0, 600]);
  for (const l of LANGS) {
    assert.ok(setting.label[l] && setting.hint[l] && setting.units[l], l);
    if (l !== 'en') assert.notEqual(setting.hint[l], setting.hint.en, l);
  }
  assert.match(setting.hint.en, /This does not change the toilet/);
});

test('with the toilet\'s run-on switched off the status ends when they get up', async () => {
  const { dev, s } = await live({ runOn: false });
  seat(s, true);
  seat(s, false);
  assert.equal(dev.values[CAP], false);
  assert.deepEqual(dev.odor(), ['on', 'off']);
  assert.equal(runOnTimers(dev), 0);
  // Not reported in this session: the value the tile kept says it.
  const kept = withFlows(await device({ values: { aqc_odor_run_on: false } }));
  const again = await start(kept, { runOn: null });
  seat(again, true);
  seat(again, false);
  assert.equal(kept.values[CAP], false);
  // Unknown altogether: it runs on.
  const unknown = await live({ runOn: null });
  seat(unknown.s, true);
  seat(unknown.s, false);
  assert.equal(unknown.dev.values[CAP], true);
  assert.equal(runOnTimers(unknown.dev), 1);
});

test('odor extraction off for this visit: sitting down starts nothing, and the session switch is followed while seated', async () => {
  const { dev, s } = await live({ odor: false });
  seat(s, true);
  assert.equal(dev.values[CAP], false);
  assert.deepEqual(dev.odor(), []);
  // The firmware reads the session anew when a visit starts: the switch turns out to be on.
  s.byCap('aqc_odor').emit('state', state(true));
  assert.equal(dev.values[CAP], true);
  assert.deepEqual(dev.odor(), ['on']);
  // Switched off during the visit.
  s.byCap('aqc_odor').emit('state', state(false));
  assert.equal(dev.values[CAP], false);
  assert.deepEqual(dev.odor(), ['on', 'off']);
  seat(s, false);
  assert.equal(runOnTimers(dev), 0, 'nothing was running when they got up');
  // With nobody seated the switch only says what the next visit starts with.
  s.byCap('aqc_odor').emit('state', state(true));
  assert.equal(dev.values[CAP], false);
  s.byCap('aqc_odor').emit('state', state(false));
  assert.deepEqual(dev.odor(), ['on', 'off']);
  // The same value again is no change.
  seat(s, true);
  s.byCap('aqc_odor').emit('state', state(false));
  assert.deepEqual(dev.odor(), ['on', 'off']);
});

test('the run-on of the visit before is left to run out when the next visitor has odor extraction off', async () => {
  const { dev, s } = await live();
  seat(s, true);
  seat(s, false);
  assert.equal(runOnTimers(dev), 1);
  s.byCap('aqc_odor').emit('state', state(false));
  seat(s, true);
  assert.equal(dev.values[CAP], true, 'still the run-on');
  assert.equal(runOnTimers(dev), 1);
  await dev.runTimers(RUN_ON_MS);
  assert.equal(dev.values[CAP], false, 'over, with someone seated who has it off');
  assert.deepEqual(dev.odor(), ['on', 'off']);
});

test('sitting down again during the run-on keeps it on: one start, no timer left behind', async () => {
  const { dev, s } = await live();
  seat(s, true);
  seat(s, false);
  seat(s, true);
  assert.equal(dev.values[CAP], true);
  assert.equal(runOnTimers(dev), 0);
  assert.deepEqual(dev.store.odorRunOn, {});
  assert.deepEqual(dev.odor(), ['on']);
  await dev.runTimers(RUN_ON_MS);
  assert.equal(dev.values[CAP], true);
});

test('the odor button flips it, from the tile and from a Flow; with nobody seated it runs for the run-on time', async () => {
  const { dev, s } = await live();
  // Nobody seated.
  await dev.listeners.aqc_odor_toggle(true);
  assert.equal(dev.values[CAP], true);
  assert.deepEqual(dev.odor(), ['on']);
  assert.equal(runOnTimers(dev), 1);
  await dev.runTimers(RUN_ON_MS);
  assert.deepEqual(dev.odor(), ['on', 'off']);
  // Pressed again before it runs out: off, and no timer left.
  await BridgeFlows.action(card('bridge_odor_toggle_press'), { device: dev });
  await BridgeFlows.action(card('bridge_odor_toggle_press'), { device: dev });
  assert.equal(dev.values[CAP], false);
  assert.equal(runOnTimers(dev), 0);
  assert.deepEqual(dev.odor(), ['on', 'off', 'on', 'off']);
  assert.equal(s.sent.filter((c) => c.entity === s.byCap('aqc_odor_toggle')).length, 3);

  // During a visit: switched off by hand, it stays off when they get up.
  seat(s, true);
  await dev.sendBridgeCommand('aqc_odor_toggle', true);
  assert.equal(dev.values[CAP], false);
  seat(s, false);
  assert.equal(runOnTimers(dev), 0);
  // And switched on by hand during a visit, it has no timer until they get up.
  seat(s, true);
  await dev.sendBridgeCommand('aqc_odor_toggle', true);
  await dev.sendBridgeCommand('aqc_odor_toggle', true);
  assert.equal(dev.values[CAP], true);
  assert.equal(runOnTimers(dev), 0);
  seat(s, false);
  assert.equal(runOnTimers(dev), 1);
});

test('a press the bridge did not take changes nothing', async () => {
  const { dev, s } = await live();
  s.byCap('aqc_toilet_connected').emit('state', state(false));
  await assert.rejects(dev.sendBridgeCommand('aqc_odor_toggle', true), /error\.bridge\.toilet_not_connected/);
  assert.equal(dev.values[CAP], false);
  assert.deepEqual(dev.odor(), []);
  dev._onDisconnected();
  await assert.rejects(dev.listeners.aqc_odor_toggle(true), /error\.bridge\./);
  assert.equal(dev.values[CAP], false);
  // The other odor controls are settings and do not flip it.
  const again = await start(dev);
  await dev.sendBridgeCommand('aqc_odor_run_on_toggle', true);
  await dev.sendBridgeCommand('aqc_odor_run_on', false);
  assert.equal(dev.values[CAP], false);
  assert.equal(again.sent.length, 2);
});

test('nothing starts when a session does: the sensor on, the raw status nobody, as on the first hardware run', async () => {
  const dev = withFlows(await device());
  assert.equal(dev.values[CAP], undefined, 'a new capability has no value');
  const s = session();
  await dev._onSession(s);
  s.byCap('aqc_user_present').emit('state', state(true)); // 18:26:08
  s.byCap('aqc_odor').emit('state', state(true));          // 18:26:12
  s.byCap('aqc_raw_status').emit('state', state(rawStatus())); // 18:26:18
  await dev.runTimers(5000);
  assert.equal(dev.values[CAP], false);
  assert.deepEqual(dev.fired, []);
  assert.equal(runOnTimers(dev), 0);
  assert.equal(dev.store.dayCounts.odorStarts, 0);

  // Someone already seated when the device first sees the toilet: on, without a card.
  const seated = withFlows(await device());
  await start(seated, { seated: true });
  assert.equal(seated.values[CAP], true);
  assert.deepEqual(seated.fired, []);
  assert.equal(seated.store.dayCounts.odorStarts, 0, 'not a start this device saw');
  // With odor extraction off for the session: off.
  const off = withFlows(await device());
  await start(off, { seated: true, odor: false });
  assert.equal(off.values[CAP], false);
  assert.deepEqual(off.fired, []);
});

test('a restart of the app: a run-on that is still running is resumed, one that is over is ended without a card', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const resumed = withFlows(await device({ values: { [CAP]: true, aqc_user_present: false }, store: { odorRunOn: { until: NOW + 45 * 1000 } } }));
  assert.equal(runOnTimers(resumed, 45 * 1000), 1, 'what was left of it');
  assert.equal(resumed.values[CAP], true);
  // The bridge is back before it runs out, with nobody seated: it runs out as planned.
  await start(resumed);
  assert.equal(runOnTimers(resumed, 45 * 1000), 1);
  assert.equal(runOnTimers(resumed), 0);
  await resumed.runTimers(45 * 1000);
  assert.equal(resumed.values[CAP], false);
  assert.deepEqual(resumed.odor(), ['off']);

  const over = await device({ values: { [CAP]: true, aqc_user_present: false }, store: { odorRunOn: { until: NOW - 1000 } } });
  assert.equal(over.values[CAP], false);
  assert.deepEqual(over.store.odorRunOn, {});
  assert.equal(over.timers.filter((x) => x.live && x.ms > 0 && x.ms <= RUN_ON_MS).length, 0);
  withFlows(over);
  await start(over);
  assert.deepEqual(over.fired, [], 'it ended while nobody was looking');

  // Off before the restart: a stale end of a run-on in the store means nothing.
  const stale = await device({ values: { [CAP]: false }, store: { odorRunOn: { until: NOW + 60 * 1000 } } });
  assert.deepEqual(stale.store.odorRunOn, {});
  assert.equal(stale.timers.filter((x) => x.live && x.ms === 60 * 1000).length, 0);
});

test('a restart of the app during a visit: the status is as it was left, and a visit that ended meanwhile runs on from now', async () => {
  // Still seated: nothing changes, nothing fires.
  const same = withFlows(await device({ values: { [CAP]: true, aqc_user_present: true } }));
  await start(same, { seated: true });
  assert.equal(same.values[CAP], true);
  assert.deepEqual(same.fired, []);
  assert.equal(runOnTimers(same), 0);

  // Seated before and after, switched off by hand before the restart: stays off.
  const byHand = withFlows(await device({ values: { [CAP]: false, aqc_user_present: true } }));
  await start(byHand, { seated: true });
  assert.equal(byHand.values[CAP], false);

  // Nobody before, someone now: they sat down while the app was away.
  const satDown = withFlows(await device({ values: { [CAP]: false, aqc_user_present: false } }));
  await start(satDown, { seated: true });
  assert.equal(satDown.values[CAP], true);
  assert.deepEqual(satDown.fired, []);

  // Seated before, nobody now: the run-on starts from now, and its end fires.
  const left = withFlows(await device({ values: { [CAP]: true, aqc_user_present: true } }));
  await start(left, { seated: false });
  assert.equal(left.values[CAP], true);
  assert.equal(runOnTimers(left), 1);
  await left.runTimers(RUN_ON_MS);
  assert.deepEqual(left.odor(), ['off']);
  // The same with the toilet's run-on off: ended at once, quietly.
  const ended = withFlows(await device({ values: { [CAP]: true, aqc_user_present: true } }));
  await start(ended, { seated: false, runOn: false });
  assert.equal(ended.values[CAP], false);
  assert.deepEqual(ended.fired, []);
});

test('a reconnect of the bridge: what changed while it was away is taken as it is found', async () => {
  const { dev, s } = await live();
  seat(s, true);
  assert.deepEqual(dev.odor(), ['on']);
  // Away and back, still seated: nothing.
  dev._onDisconnected();
  const second = await start(dev, { seated: true });
  assert.equal(dev.values[CAP], true);
  assert.deepEqual(dev.odor(), ['on']);
  assert.equal(runOnTimers(dev), 0);
  // Away and back, and they have left meanwhile: the run-on, then off.
  dev._onDisconnected();
  await start(dev, { seated: false });
  assert.equal(dev.values[CAP], true);
  assert.equal(runOnTimers(dev), 1);
  // The run-on is the app's own clock: it ends with the bridge away too.
  dev._onDisconnected();
  await dev.runTimers(RUN_ON_MS);
  assert.equal(dev.values[CAP], false);
  assert.deepEqual(dev.odor(), ['on', 'off']);
  // Back with someone seated who was not before: a start, like the "user sat down" card.
  await start(dev, { seated: true });
  assert.equal(dev.values[CAP], true);
  assert.deepEqual(dev.odor(), ['on', 'off', 'on']);
  assert.equal(second.sent.length, 0);
});

test('today\'s count is the toilet\'s own, and never less than the starts the status showed today', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { dev, s } = await live();
  const total = s.byCap('aqc_stat_odor');
  total.emit('state', state(431)); // the first reading of the day
  assert.equal(dev.values.aqc_odour_today, 0);
  seat(s, true);
  assert.equal(dev.values.aqc_odour_today, 1, 'counted when it starts, not when the bridge has read the total');
  seat(s, false);
  total.emit('state', state(432)); // the bridge reads the total after the visit
  assert.equal(dev.values.aqc_odour_today, 1, 'the same use, not one more');
  // A visit Homey did not see (the total is the toilet's own).
  total.emit('state', state(433));
  assert.equal(dev.values.aqc_odour_today, 2);
  // A second start today is within what the toilet has counted.
  await dev.runTimers(RUN_ON_MS);
  seat(s, true);
  assert.equal(dev.values.aqc_odour_today, 2);
  assert.equal(dev.store.dayCounts.odorStarts, 2);
  // A third is ahead of it again.
  seat(s, false);
  await dev.runTimers(RUN_ON_MS);
  await dev.sendBridgeCommand('aqc_odor_toggle', true);
  assert.equal(dev.values.aqc_odour_today, 3);
  // The other counters are the toilet's alone.
  s.byCap('aqc_stat_users').emit('state', state(437));
  assert.equal(dev.values.aqc_visits_today, 0);

  // A new day starts from nothing.
  t.mock.timers.tick(24 * 60 * 60 * 1000);
  dev._rollDay();
  assert.equal(dev.store.dayCounts.odorStarts, 0);
  assert.equal(dev.values.aqc_odour_today, 0);
  // Before any reading of the total, a start is all there is to count.
  const fresh = await live();
  assert.equal(fresh.dev.values.aqc_odour_today, undefined);
  seat(fresh.s, true);
  assert.equal(fresh.dev.values.aqc_odour_today, 1);
  // The count of today survives a restart of the app.
  const again = await device({ store: { dayCounts: fresh.dev.store.dayCounts } });
  assert.equal(again.values.aqc_odour_today, 1);
  // Another toilet starts from nothing (the Pairing repair view).
  fresh.dev._forgetToilet();
  assert.equal(fresh.dev.store.dayCounts.odorStarts, 0);
});

const NO_ODOR = ['aqc_odor_toggle', 'aqc_odor_run_on_toggle', 'aqc_odor', 'aqc_odor_run_on', 'aqc_stat_odor'];

test('a toilet without odor extraction: the status never gets a value and goes with the button; it comes back with it', async () => {
  const dev = withFlows(await device());
  assert.ok(dev.caps.has(CAP), 'added to every device at first');
  const s = await start(dev, { sessionOptions: { without: NO_ODOR } });
  s.byCap('aqc_model').emit('state', state('Sela'));
  seat(s, true);
  seat(s, false);
  assert.equal(dev.values[CAP], undefined);
  assert.deepEqual(dev.fired.filter(([id]) => id.startsWith('bridge_odor_running')), []);
  await dev.runTimers(30 * 1000);
  await dev.runTimers(3 * 60 * 1000);
  assert.ok(dev.removed.includes(CAP), 'removed with the button it depends on');
  for (const cap of ['aqc_odor_toggle', 'aqc_odour_today']) assert.ok(dev.removed.includes(cap), cap);
  assert.ok(dev.store.capabilities.pruned.includes(CAP));
  await assert.rejects(async () => BridgeFlows.condition(card('bridge_odor_running_is_on'), { device: dev }), /error\.bridge\.not_on_toilet/);

  // After a restart it is not added again.
  const restarted = withFlows(await device({ caps: [...dev.caps], store: { capabilities: dev.store.capabilities } }));
  assert.ok(!restarted.caps.has(CAP));
  assert.deepEqual(restarted.added, []);
  // The bridge lists the button (another toilet): the status is back, and works.
  const full = await start(restarted);
  assert.ok(restarted.added.includes(CAP));
  assert.ok(!restarted.store.capabilities.pruned.includes(CAP));
  seat(full, true);
  assert.equal(restarted.values[CAP], true);
  assert.deepEqual(restarted.odor(), ['on']);
});

test('a toilet with odor extraction keeps the status: it is never removed for having no entity', async () => {
  const dev = withFlows(await device());
  const s = await start(dev);
  s.byCap('aqc_model').emit('state', state('Mera Comfort'));
  await dev.runTimers(30 * 1000);
  await dev.runTimers(3 * 60 * 1000);
  assert.deepEqual(dev.removed, []);
  assert.ok(CAPABILITIES.includes(CAP));
  assert.ok(!dev._report.missing.some((spec) => spec.cap === CAP), 'not an entity the session is missing');
});

test('the three cards are the proxy\'s, for the bridge, and say that the app works the status out', () => {
  const pairs = [
    ['bridge_odor_running_on', 'aquaclean_odour_extraction_running_true', 'on', ODOR_RUNNING_TEXT.started],
    ['bridge_odor_running_off', 'aquaclean_odour_extraction_running_false', 'off', ODOR_RUNNING_TEXT.stopped],
    ['bridge_odor_running_is_on', 'aquaclean_condition_odour', 'is_on', ODOR_RUNNING_TEXT.running],
  ];
  for (const [id, from, kind, text] of pairs) {
    const mine = appCard(id);
    const theirs = appCard(from);
    assert.deepEqual(card(id), { id, kind, cap: CAP });
    assert.deepEqual(mine.args, [{ name: 'device', type: 'device', filter: 'driver_id=bridge' }]);
    assert.equal(mine.title.en, text.en.title);
    assert.match(mine.title.en, /^Odor extraction /, 'the bridge spells it as its tiles do');
    for (const l of LANGS) {
      if (l !== 'en') assert.equal(mine.title[l], theirs.title[l], `${id} title ${l}`);
      assert.equal(mine.hint[l], text.hint[l], `${id} hint ${l}`);
      assert.notEqual(mine.hint[l], theirs.hint[l], `${id}: the proxy's hint says what the proxy does`);
      assert.ok(!/\u2014| \u2013 /.test(mine.title[l] + mine.hint[l]), `${id} ${l}: a dash`);
      if (l !== 'en') assert.notEqual(mine.hint[l], mine.hint.en, `${id} hint ${l} is English`);
    }
    assert.match(mine.hint.en, /The toilet does not report odor extraction, so/);
  }
  // Not to be mistaken for the session's switch, which has cards of its own.
  assert.equal(appCard('bridge_odor_extraction_on').title.en, 'Odor extraction was enabled for this session');
  assert.equal(card('bridge_odor_extraction_is_on').cap, 'aqc_odor');
});

test('the condition answers from what the app worked out, and fails when it cannot know', async () => {
  const { dev, s } = await live();
  const condition = () => BridgeFlows.condition(card('bridge_odor_running_is_on'), { device: dev });
  assert.equal(condition(), false);
  seat(s, true);
  assert.equal(condition(), true);
  dev._onDisconnected();
  assert.throws(condition, /error\.bridge\./, 'without the bridge nothing is known of the seat');
});

// --- 1.16.2: the odor key of the remote control -----------------------------------------------------

// Second hardware run (2026-12-23, a Mera Comfort, the owner's own firmware build
// 1.38.0-mera2): the odor extraction key of the Mera's remote control arrived as the
// event "odor_extraction" of the "Remote control button" entity, and the bridge carried
// it out as its odor command (log 01:16:01). The status follows a short press of that
// key exactly as it follows the odor button in Homey.
const remoteKey = (s, type) => s.byCap('aqc_remote_button').emit('event', type);

test('a short press of the remote control\'s odor key flips the status like the button in Homey does', async () => {
  const { dev, s } = await live();
  // Nobody seated: on, for the run-on time.
  remoteKey(s, 'odor_extraction');
  assert.equal(dev.values[CAP], true);
  assert.deepEqual(dev.odor(), ['on']);
  assert.equal(runOnTimers(dev), 1);
  await dev.runTimers(RUN_ON_MS);
  assert.deepEqual(dev.odor(), ['on', 'off']);
  // Pressed again before it runs out: off, and no timer left.
  remoteKey(s, 'odor_extraction');
  remoteKey(s, 'odor_extraction');
  assert.equal(dev.values[CAP], false);
  assert.equal(runOnTimers(dev), 0);
  assert.deepEqual(dev.odor(), ['on', 'off', 'on', 'off']);
  // The key and the button are the same toggle: one starts it, the other stops it.
  remoteKey(s, 'odor_extraction');
  await dev.sendBridgeCommand('aqc_odor_toggle', true);
  assert.equal(dev.values[CAP], false);
  assert.deepEqual(dev.odor(), ['on', 'off', 'on', 'off', 'on', 'off']);

  // During a visit: switched off with the key, it stays off when they get up.
  seat(s, true);
  assert.equal(dev.values[CAP], true);
  remoteKey(s, 'odor_extraction');
  assert.equal(dev.values[CAP], false);
  seat(s, false);
  assert.equal(runOnTimers(dev), 0);
  // The app only listened: the key itself sent nothing to the bridge.
  assert.equal(s.sent.filter((c) => c.entity !== s.byCap('aqc_odor_toggle')).length, 0);
  assert.equal(s.sent.length, 1, 'the one press of the button in Homey');
  assert.equal(dev.values.aqc_odour_today, 4, 'each start counts today, as a start from Homey does');
  assert.deepEqual(dev.errors, []);
});

test('the odor key changes nothing when it cannot have done anything: a long press, other keys, no toilet, no odor extraction', async () => {
  const { dev, s } = await live();
  for (const type of ['odor_extraction_long', 'dryer', 'shower', 'profile_4', 'unknown', '', null]) remoteKey(s, type);
  assert.equal(dev.values[CAP], false);
  assert.deepEqual(dev.odor(), []);
  // The bridge has lost the toilet: it carries no key out.
  s.byCap('aqc_toilet_connected').emit('state', state(false));
  remoteKey(s, 'odor_extraction');
  assert.equal(dev.values[CAP], false);
  assert.deepEqual(dev.odor(), []);
  assert.equal(runOnTimers(dev), 0);
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  remoteKey(s, 'odor_extraction');
  assert.equal(dev.values[CAP], true);

  // An entity of an earlier session is not heard.
  dev._onDisconnected();
  const again = await start(dev);
  const before = dev.values[CAP];
  remoteKey(s, 'odor_extraction');
  assert.equal(dev.values[CAP], before);
  remoteKey(again, 'odor_extraction');
  assert.equal(dev.values[CAP], !before);

  // A toilet without odor extraction: the key is an event like any other.
  const none = await live({ sessionOptions: { without: ['aqc_odor_toggle', 'aqc_odor', 'aqc_odor_run_on_toggle', 'aqc_odor_run_on'] } });
  remoteKey(none.s, 'odor_extraction');
  assert.ok(none.dev.values[CAP] === undefined || none.dev.values[CAP] === null, 'no status without odor extraction');
  assert.deepEqual(none.dev.odor(), []);
  assert.deepEqual(none.dev.errors, []);
  assert.deepEqual(dev.errors, []);
});
