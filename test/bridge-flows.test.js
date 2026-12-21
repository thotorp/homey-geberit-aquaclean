'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const app = require('../app.json');
const CARDS = require('../lib/bridge-flow.json');
const { SPECS } = require('../lib/bridge-entities');
const { BridgeFlows, capOf, argValue } = require('../lib/bridge-flows');

const LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];
const allCards = [...app.flow.triggers, ...app.flow.conditions, ...app.flow.actions];
const bridgeCards = allCards.filter((c) => c.id.startsWith('bridge_'));
const bridgeDriver = app.drivers.find((d) => d.id === 'bridge');

// --- A fake homey.flow that records registrations and trigger calls ----------

function fakeHomey() {
  const cards = new Map();
  const fired = [];
  const make = (id) => {
    const card = {
      id,
      run: null,
      autocomplete: null,
      registerRunListener(fn) { this.run = fn; return this; },
      registerArgumentAutocompleteListener(name, fn) { this.autocomplete = fn; return this; },
      async trigger(device, tokens, state) { fired.push({ id, device, tokens, state }); },
    };
    cards.set(id, card);
    return card;
  };
  const get = (id) => cards.get(id) || make(id);
  return {
    cards,
    fired,
    flow: { getDeviceTriggerCard: get, getConditionCard: get, getActionCard: get },
  };
}

function fakeDevice(values = {}) {
  const sent = [];
  return {
    sent,
    values,
    homey: { __: (key) => key },
    hasCapability: (cap) => cap in values,
    getCapabilityValue: (cap) => values[cap],
    async sendBridgeCommand(cap, value) { sent.push({ cap, value }); return true; },
    error() {},
  };
}

const byId = (id) => CARDS.find((c) => c.id === id);

// --- Card set and map integrity ------------------------------------------------

test('every bridge card in app.json has a map entry and vice versa', () => {
  const inApp = new Set(bridgeCards.map((c) => c.id));
  const inMap = new Set(CARDS.map((c) => c.id));
  assert.deepEqual([...inApp].filter((id) => !inMap.has(id)), []);
  assert.deepEqual([...inMap].filter((id) => !inApp.has(id)), []);
});

test('the map only points at capabilities the bridge driver has', () => {
  const caps = new Set(bridgeDriver.capabilities);
  for (const card of CARDS) {
    const targets = card.profiles ? Object.values(card.profiles) : [card.cap];
    for (const cap of targets) assert.ok(caps.has(cap), `${card.id} -> ${cap}`);
  }
});

test('every bridge entity capability has at least one card, except Homey system capabilities', () => {
  const covered = new Set(CARDS.flatMap((c) => (c.profiles ? Object.values(c.profiles) : [c.cap])));
  // Day counters are derived tiles like the proxy's, which have no cards either.
  const missing = SPECS.filter((s) => s.kind !== 'daycount' && !s.system && !covered.has(s.cap)).map((s) => s.cap);
  assert.deepEqual(missing, []);
  // Homey gives alarm_problem its own cards; ours would show twice in the Flow editor.
  for (const s of SPECS.filter((x) => x.system)) assert.ok(!covered.has(s.cap), s.cap);
});

test('bridge cards target only the bridge driver, device argument first', () => {
  for (const c of bridgeCards) {
    assert.deepEqual(c.args[0], { name: 'device', type: 'device', filter: 'driver_id=bridge' }, c.id);
    assert.equal(c.args.filter((a) => a.type === 'device').length, 1, c.id);
  }
});

test('the proxy cards are untouched and still target the proxy driver', () => {
  const proxy = allCards.filter((c) => !c.id.startsWith('bridge_'));
  assert.equal(proxy.length, 55);
  for (const c of proxy) assert.equal(c.args[0].filter, 'driver_id=mera_comfort', c.id);
});

test('bridge card titles: 13 languages, Homey inversion syntax, no em-dashes', () => {
  for (const c of bridgeCards) {
    for (const field of ['title', 'titleFormatted']) {
      if (!c[field]) continue;
      for (const l of LANGS) {
        const s = c[field][l];
        assert.equal(typeof s, 'string', `${c.id}.${field}.${l}`);
        assert.ok(s.length, `${c.id}.${field}.${l}`);
        assert.ok(!/!\{(?!\{)/.test(s), `${c.id}.${field}.${l} single-brace inversion`);
        assert.ok(!s.includes('\u2014'), `${c.id}.${field}.${l} em-dash`);
      }
    }
  }
});

test('cards with arguments name each one in titleFormatted', () => {
  for (const c of bridgeCards) {
    const named = c.args.filter((a) => a.type !== 'device').map((a) => a.name);
    if (!named.length) continue;
    assert.ok(c.titleFormatted, `${c.id} lacks titleFormatted`);
    for (const name of named) {
      for (const l of LANGS) assert.ok(c.titleFormatted[l].includes(`[[${name}]]`), `${c.id}.${l} lacks [[${name}]]`);
    }
  }
});

test('trigger tokens match what onState sends', () => {
  for (const entry of CARDS.filter((c) => c.kind === 'changed')) {
    const card = bridgeCards.find((c) => c.id === entry.id);
    assert.deepEqual(card.tokens.map((t) => t.name), ['value'], entry.id);
    assert.equal(card.tokens[0].type, entry.token, entry.id);
  }
});

// --- Registration ----------------------------------------------------------------

test('registers every card, with autocomplete only where the card has options', () => {
  const homey = fakeHomey();
  // eslint-disable-next-line no-new
  new BridgeFlows(homey);
  assert.equal(homey.cards.size, CARDS.length);
  for (const entry of CARDS) {
    const card = homey.cards.get(entry.id);
    assert.equal(Boolean(card.autocomplete), Boolean(entry.options), entry.id);
  }
});

test('autocomplete offers the capability options, filtered by the query', async () => {
  const homey = fakeHomey();
  // eslint-disable-next-line no-new
  new BridgeFlows(homey);
  const entry = CARDS.find((c) => c.options && c.kind === 'set');
  const result = await homey.cards.get(entry.id).autocomplete('');
  assert.deepEqual(result.map((r) => r.id), entry.options);
  const q = entry.options[0].slice(0, 2);
  const filtered = await homey.cards.get(entry.id).autocomplete(q.toUpperCase());
  assert.ok(filtered.every((r) => r.id.toLowerCase().includes(q.toLowerCase())));
});

// --- Trigger firing --------------------------------------------------------------

const onCard = CARDS.find((c) => c.kind === 'on' && c.cap);
const offCard = CARDS.find((c) => c.kind === 'off' && c.cap === onCard.cap);
const numChanged = CARDS.find((c) => c.kind === 'changed' && c.token === 'number' && c.cap);
const profileOn = CARDS.find((c) => c.kind === 'on' && c.profiles);

test('the first value after (re)connecting fires nothing', () => {
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  flows.onState(fakeDevice(), onCard.cap, true, undefined);
  flows.onState(fakeDevice(), numChanged.cap, 3, undefined);
  assert.equal(homey.fired.length, 0);
});

test('boolean triggers fire only on the matching transition', () => {
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  const device = fakeDevice();
  flows.onState(device, onCard.cap, true, false);
  flows.onState(device, onCard.cap, true, true);  // unchanged: nothing
  flows.onState(device, onCard.cap, false, true);
  assert.deepEqual(homey.fired.map((f) => f.id), [onCard.id, offCard.id]);
});

test('a changed trigger fires on a new value with the value as token', () => {
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  flows.onState(fakeDevice(), numChanged.cap, 4, 4); // same value: nothing
  flows.onState(fakeDevice(), numChanged.cap, 2, 4);
  assert.equal(homey.fired.length, 1);
  assert.equal(homey.fired[0].id, numChanged.id);
  assert.deepEqual(homey.fired[0].tokens, { value: 2 });
});

test('after a reconnect, an unchanged value fires nothing but a changed one does', () => {
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  flows.onState(fakeDevice(), onCard.cap, true, true, true);       // came back unchanged
  flows.onState(fakeDevice(), numChanged.cap, 4, 4, true);
  assert.equal(homey.fired.length, 0);
  flows.onState(fakeDevice(), onCard.cap, true, false, true);      // changed while away
  flows.onState(fakeDevice(), numChanged.cap, 1, 4, true);
  assert.deepEqual(homey.fired.map((f) => f.id), [onCard.id, numChanged.id]);
});

test('the last remote button fires on every press, but not when it comes back after a reconnect', () => {
  const card = byId('bridge_remote_last_button_changed');
  assert.equal(card.everyUpdate, true);
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  flows.onState(fakeDevice(), card.cap, 'Flush (short)', 'Flush (short)', false); // same button again
  flows.onState(fakeDevice(), card.cap, 'Flush (short)', 'Flush (short)', true);  // reconnect replay
  assert.equal(homey.fired.length, 1);
  assert.deepEqual(homey.fired[0].tokens, { value: 'Flush (short)' });
  // Other changed cards still need a new value.
  assert.ok(CARDS.filter((c) => c.everyUpdate).every((c) => c.id === card.id));
});

test('a missing state (null) fires nothing', () => {
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  flows.onState(fakeDevice(), onCard.cap, null, true);
  flows.onState(fakeDevice(), onCard.cap, true, null);
  assert.equal(homey.fired.length, 0);
});

test('profile triggers carry the profile and only match that profile', async () => {
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  flows.onState(fakeDevice(), profileOn.profiles['3'], true, false);
  assert.equal(homey.fired.length, 1);
  assert.deepEqual(homey.fired[0].state, { profile: '3' });
  const run = homey.cards.get(profileOn.id).run;
  assert.equal(await run({ profile: '3' }, { profile: '3' }), true);
  assert.equal(await run({ profile: '2' }, { profile: '3' }), false);
});

// --- Conditions ------------------------------------------------------------------

test('is_on, above and equals conditions read the capability', () => {
  const isOn = CARDS.find((c) => c.kind === 'is_on' && c.cap);
  const above = CARDS.find((c) => c.kind === 'above' && c.cap);
  const equals = CARDS.find((c) => c.kind === 'equals' && c.cap && !c.options);
  const device = fakeDevice({ [isOn.cap]: true, [above.cap]: 5, [equals.cap]: 'Running' });
  assert.equal(BridgeFlows.condition(isOn, { device }), true);
  assert.equal(BridgeFlows.condition(above, { device, value: 4 }), true);
  assert.equal(BridgeFlows.condition(above, { device, value: 5 }), false);
  assert.equal(BridgeFlows.condition(equals, { device, value: ' running ' }), true);
  assert.equal(BridgeFlows.condition(equals, { device, value: 'idle' }), false);
});

test('a condition fails while the capability has no value, so "is not" cannot pass on unknown state', () => {
  const isOn = CARDS.find((c) => c.kind === 'is_on' && c.cap);
  assert.throws(() => BridgeFlows.condition(isOn, { device: fakeDevice({ [isOn.cap]: null }) }),
    /error\.bridge\.entity_unavailable/);
  assert.throws(() => BridgeFlows.condition(isOn, { device: fakeDevice({}) }),
    /error\.bridge\.entity_unavailable/);
});

test('an autocomplete equals condition compares the chosen option id', () => {
  const equals = CARDS.find((c) => c.kind === 'equals' && c.options);
  const device = fakeDevice({ [equals.cap]: equals.options[1] });
  const opt = { name: equals.options[1], id: equals.options[1] };
  assert.equal(BridgeFlows.condition(equals, { device, value: opt }), true);
});

// --- Actions ---------------------------------------------------------------------

test('actions route through device.sendBridgeCommand with the right value', async () => {
  const pick = (kind) => CARDS.find((c) => c.kind === kind && c.cap);
  const device = fakeDevice({});
  const toggle = pick('toggle');
  device.values[toggle.cap] = true;
  await BridgeFlows.action(pick('press'), { device });
  await BridgeFlows.action(pick('turn_on'), { device });
  await BridgeFlows.action(pick('turn_off'), { device });
  await BridgeFlows.action(toggle, { device });
  const setNum = CARDS.find((c) => c.kind === 'set' && !c.options && !c.profiles);
  await BridgeFlows.action(setNum, { device, value: 3 });
  const setSel = CARDS.find((c) => c.kind === 'set' && c.options);
  await BridgeFlows.action(setSel, { device, value: { name: 'x', id: setSel.options[0] } });
  assert.deepEqual(device.sent, [
    { cap: pick('press').cap, value: true },
    { cap: pick('turn_on').cap, value: true },
    { cap: pick('turn_off').cap, value: false },
    { cap: toggle.cap, value: false },
    { cap: setNum.cap, value: 3 },
    { cap: setSel.cap, value: setSel.options[0] },
  ]);
});

test('a profile action writes the capability of the chosen profile', async () => {
  const setName = byId('bridge_profile_user_name_set');
  assert.ok(setName, 'profile name set card exists');
  const device = fakeDevice({});
  await BridgeFlows.action(setName, { device, profile: '4', value: 'Anna' });
  assert.deepEqual(device.sent, [{ cap: 'aqc_profile_4_name', value: 'Anna' }]);
  assert.throws(() => capOf(setName, { profile: '9' }));
});

test('argValue unwraps autocomplete objects and passes plain values through', () => {
  assert.equal(argValue({ name: 'A', id: 'a' }), 'a');
  assert.equal(argValue({ name: 'A' }), 'A');
  assert.equal(argValue(7), 7);
});

// --- Localization tooling --------------------------------------------------------

test('tools/i18n.js leaves the generated bridge cards alone', () => {
  const { walkAppI18n, collectAppStrings } = require('../tools/i18n');
  const visited = [];
  walkAppI18n(app, (obj) => visited.push(obj));
  const bridgeTitles = new Set(bridgeCards.map((c) => c.title));
  assert.ok(visited.length > 0);
  assert.ok(visited.every((obj) => !bridgeTitles.has(obj)), 'a bridge card title was visited');
  const strings = [];
  collectAppStrings(app, strings);
  const proxyTitle = allCards.find((c) => c.id.startsWith('aquaclean_')).title.en;
  assert.ok(strings.includes(proxyTitle), 'proxy card titles are still extracted');
  const bridgeTitle = bridgeCards.find((c) => c.id === 'bridge_seated_on').title.en;
  assert.ok(!strings.includes(bridgeTitle), 'bridge card titles are not extracted');
});

// --- Threshold and visit-length cards (cloned from the proxy's) ---------------------

test('the threshold and visit cards are the proxy cards, pointed at the bridge', () => {
  const pairs = {
    bridge_visit_longer_than: 'aquaclean_visit_longer_than',
    bridge_days_until_descaling_below: 'aquaclean_days_until_descaling_below',
    bridge_days_until_filter_below: 'aquaclean_days_until_filter_below',
  };
  for (const [bridgeId, proxyId] of Object.entries(pairs)) {
    const ours = bridgeCards.find((c) => c.id === bridgeId);
    const theirs = allCards.find((c) => c.id === proxyId);
    assert.ok(ours, bridgeId);
    assert.deepEqual(ours.title, theirs.title, bridgeId);
    assert.deepEqual(ours.titleFormatted, theirs.titleFormatted, bridgeId);
    assert.deepEqual(ours.hint, theirs.hint, bridgeId);
    assert.deepEqual(ours.tokens, theirs.tokens, bridgeId);
    assert.deepEqual(ours.args.slice(1), theirs.args.slice(1), bridgeId);
    assert.equal(ours.args[0].filter, 'driver_id=bridge');
  }
});

test('a threshold trigger fires on a drop and its flow decides whether the limit was crossed', async () => {
  const card = byId('bridge_days_until_descaling_below');
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  flows.onState(fakeDevice(), card.cap, 15, 15);   // no change
  flows.onState(fakeDevice(), card.cap, 16, 15);   // went up
  assert.ok(!homey.fired.some((f) => f.id === card.id));
  flows.onState(fakeDevice(), card.cap, 14, 15);   // dropped
  const fired = homey.fired.find((f) => f.id === card.id);
  assert.deepEqual(fired.tokens, { days: 14 });
  assert.deepEqual(fired.state, { previous: 15, current: 14 });
  const run = homey.cards.get(card.id).run;
  assert.equal(await run({ days: 15 }, fired.state), true);  // 15 -> 14 crosses "below 15"
  assert.equal(await run({ days: 14 }, fired.state), false); // 14 is not below 14
  assert.equal(await run({ days: 20 }, fired.state), false); // was already below 20
});

test('a threshold drop while the bridge was away still fires; a first value ever does not', () => {
  const card = byId('bridge_days_until_filter_below');
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  flows.onState(fakeDevice(), card.cap, 10, undefined, true, null); // fresh install
  assert.ok(!homey.fired.some((f) => f.id === card.id));
  flows.onState(fakeDevice(), card.cap, 9, 10, true);
  assert.ok(homey.fired.some((f) => f.id === card.id));
});

test('a threshold crossed while the app restarted fires against the value Homey kept', async () => {
  const card = byId('bridge_days_until_descaling_below');
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  flows.onState(fakeDevice(), card.cap, 14, undefined, true, 15);  // first value after restart
  const fired = homey.fired.find((f) => f.id === card.id);
  assert.deepEqual(fired.state, { previous: 15, current: 14 });
  assert.equal(await homey.cards.get(card.id).run({ days: 15 }, fired.state), true);
  // Other kinds still ignore the first value after a restart.
  const changed = CARDS.find((c) => c.cap === card.cap && c.kind === 'changed');
  assert.ok(!homey.fired.some((f) => f.id === changed.id));
});

test('the visit card fires with minutes and seconds, and its flow compares minutes', async () => {
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  const device = fakeDevice();
  flows.fireVisit(device, 330);
  assert.deepEqual(homey.fired, [{
    id: 'bridge_visit_longer_than', device, tokens: { minutes: 6, seconds: 330 }, state: { seconds: 330 },
  }]);
  const run = homey.cards.get('bridge_visit_longer_than').run;
  assert.equal(await run({ minutes: 5 }, { seconds: 330 }), true);
  assert.equal(await run({ minutes: 6 }, { seconds: 330 }), false);
  // It is not driven by a capability value.
  flows.onState(device, 'aqc_user_present', false, true);
  assert.equal(homey.fired.filter((f) => f.id === 'bridge_visit_longer_than').length, 1);
});
