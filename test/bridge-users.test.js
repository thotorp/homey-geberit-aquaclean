'use strict';

// Stored settings and user recognition on the bridge: the base settings and the six
// profiles behind four Flow cards, linking a phone or watch to a profile, the device
// key that must never be kept or shown, and the two repair views. Everything runs the
// real device (drivers/bridge/device.js), the real Flow runtime (lib/bridge-flows.js)
// and the generated card map, on sessions built from the real SPECS.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  BridgeDriver, DEVICES, spec, deviceIdOf, session, device, state,
} = require('./bridge-harness');
const {
  SPECS, STORED_SETTINGS, STORED_SPECS, RECOGNITION_SPECS, WELCOME_OPTIONS, storedCap, isCapability,
} = require('../lib/bridge-entities');
const { TABLE, groupOfSpec, matchEntities } = require('../lib/entity-map');
const { BridgeFlows, capOf } = require('../lib/bridge-flows');
const users = require('../lib/bridge-users');
const optionTable = require('../lib/bridge-options');
const CARDS = require('../lib/bridge-flow.json');
const app = require('../app.json');

const LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];
const ROOT = path.join(__dirname, '..');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const card = (id) => CARDS.find((c) => c.id === id);
const allCards = [...app.flow.triggers, ...app.flow.conditions, ...app.flow.actions];
const appCard = (id) => allCards.find((c) => c.id === id);
const bridgeDriver = app.drivers.find((d) => d.id === 'bridge');
const groupOf = (s) => TABLE.groups[groupOfSpec(s)];
// What a profile's key sensor shows: dots and the last four digits of the key.
const MASKED = '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022 1a2b';
const KEY_HEX = '00112233445566778899aabbccdd1a2b';

/** A device in a session. `toilet` is reported right away (null: not reported). */
async function live({ options = {}, sessionOptions = {}, toilet = true } = {}) {
  const dev = await device(options);
  const s = session(sessionOptions);
  await dev._onSession(s);
  if (toilet !== null) s.byCap('aqc_toilet_connected').emit('state', state(toilet));
  await tick();
  return { dev, s };
}

const sentTo = (s, cap) => s.sent.filter((c) => c.entity === s.byCap(cap)).map((c) => c.fields);
const everythingSaid = (dev) => JSON.stringify([dev.logs, dev.errors, dev.values, dev.store, [...dev._lastValue], dev.unavailableLog]);

// --- the specs --------------------------------------------------------------------------

test('every stored setting is a Flow-only spec on its own sub-device, named as the firmware names it', () => {
  assert.equal(STORED_SPECS.length, 98);
  // 14 defaults, 14 for each toilet profile, 14 for each bridge profile (two fewer, two more).
  for (const p of [0, 1, 2, 3, 4, 5, 6]) assert.equal(STORED_SPECS.filter((s) => s.stored.profile === p).length, 14, `profile ${p}`);
  for (const s of STORED_SPECS) {
    assert.equal(s.flowOnly, true, s.cap);
    assert.ok(!isCapability(s) && !(s.cap in app.capabilities) && !bridgeDriver.capabilities.includes(s.cap), `${s.cap} must not be a tile`);
    assert.equal(s.cap, storedCap(s.stored.setting, s.stored.profile));
    assert.equal(groupOf(s), s.stored.profile === 0 ? 'toilet' : `profile_${s.stored.profile}`, s.cap);
    assert.equal(s.bridgeKey, s.stored.profile === 0 ? `default_${s.stored.setting}` : `profile_${s.stored.profile}_${s.stored.setting}`);
  }
  // The firmware's own English names (lang/en.yaml).
  assert.deepEqual(STORED_SPECS.filter((s) => s.stored.profile === 0).map((s) => s.name).sort(), [
    'Default WC water heating', 'Default dryer', 'Default dryer intensity', 'Default dryer temperature', 'Default odor extraction',
    'Default oscillating spray', 'Default pre-flush', 'Default seat heating', 'Default seat heating on', 'Default spray arm position',
    'Default spray arm position Lady', 'Default spray intensity', 'Default spray intensity Lady', 'Default water temperature',
  ]);
  // Profiles 4 to 6 are kept on the bridge: no pre-flush or WC water heating, but the Lady shower's own two.
  const has = (p, setting) => STORED_SPECS.some((s) => s.stored.profile === p && s.stored.setting === setting);
  for (const p of [0, 1, 2, 3]) assert.ok(has(p, 'preflush') && has(p, 'wc_water_heating') && !has(p, 'lady_water_temperature'), `profile ${p}`);
  for (const p of [4, 5, 6]) assert.ok(!has(p, 'preflush') && !has(p, 'wc_water_heating') && has(p, 'lady_water_temperature') && has(p, 'lady_oscillating_spray'), `profile ${p}`);
  // A stored copy has the name of the session setting: only the sub-device tells them apart.
  for (const setting of STORED_SETTINGS.filter((x) => x.session)) assert.equal(spec(setting.session).name, setting.name, setting.id);
});

test('what sets up recognition and pairing has no tiles, and the key specs are marked secret', () => {
  assert.equal(RECOGNITION_SPECS.length, 35);
  for (const s of RECOGNITION_SPECS) {
    assert.equal(s.flowOnly, true, s.cap);
    assert.ok(!(s.cap in app.capabilities) && !bridgeDriver.capabilities.includes(s.cap), `${s.cap} must not be a tile`);
  }
  assert.deepEqual(SPECS.filter((s) => s.secret).map((s) => s.bridgeKey).sort(), [1, 2, 3, 4, 5, 6]
    .flatMap((p) => [`profile_${p}_user_irk`, `profile_${p}_user_irk_set`]).sort());
  // Pairing, the Android switch and typing a key in: the repair view only. So are the
  // lid routines (test/bridge-service.test.js).
  assert.deepEqual(SPECS.filter((s) => s.noCards && !/^lid_/.test(s.bridgeKey)).map((s) => s.bridgeKey).sort(), [
    'irk_android', 'pair_as_remote', 'remote_pairing', 'remote_unpair', ...[1, 2, 3, 4, 5, 6].map((p) => `profile_${p}_user_irk_set`),
    // The remedies for a bridge on the wrong toilet (the Pairing and Status views).
    'search_toilet', 'rediscover', 'refresh_settings',
    // Four counters that are tiles and nothing more.
    'stat_oscillation', 'stat_lady_oscillation', 'stat_cleaning', 'stat_system_flush',
    // The toilet's raw status: read by the device, neither a tile nor a card.
    'raw_status',
    // The two buttons of the owner's own firmware builds: the repair views press them.
    'app_pairing', 'maintenance_exit',
  ].sort());
  // On the ESP itself, as the firmware puts them (__init__.py ESP_ONLY and _TO_MAIN).
  for (const cap of ['aqc_recognition_threshold', 'aqc_capture_android', 'aqc_pair_toilet', 'aqc_remote_pairing', 'aqc_remote_unpair']) {
    assert.equal(groupOf(spec(cap)), '', cap);
  }
  for (const p of [1, 2, 3, 4, 5, 6]) {
    for (const what of ['welcome_light', 'capture', 'linked', 'key', 'clear']) assert.equal(groupOf(spec(`aqc_profile_${p}_${what}`)), `profile_${p}`);
  }
});

test('a full session binds every stored setting and every recognition entity to its own spec', () => {
  const s = session();
  const report = matchEntities(s.entities, s.devices);
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.duplicates, []);
  assert.deepEqual(report.unmatched, []);
  for (const { spec: bound, entity } of report.bound) assert.equal(entity.deviceId, deviceIdOf(bound), bound.cap);
});

// --- the cards ----------------------------------------------------------------------------

test('the stored settings have four cards in all, shaped like the proxy\'s profile cards', () => {
  const stored = CARDS.filter((c) => c.settings);
  assert.deepEqual(stored.map((c) => [c.id, c.kind]).sort(), [
    ['bridge_profile_level_above', 'stored_above'], ['bridge_profile_switch_is_on', 'stored_is_on'],
    ['bridge_set_profile_level', 'stored_set'], ['bridge_set_profile_switch', 'stored_switch'],
  ]);
  // Every stored spec is reachable through exactly one action and one condition.
  for (const s of STORED_SPECS) {
    const hits = stored.filter((c) => (c.settings[s.stored.setting] || {})[String(s.stored.profile)] === s.cap).map((c) => c.kind);
    assert.deepEqual(hits.sort(), s.kind === 'number' ? ['stored_above', 'stored_set'] : ['stored_is_on', 'stored_switch'], s.cap);
  }
  // None of the firmware app's per-setting cards came along.
  assert.deepEqual(allCards.filter((c) => /^bridge_(default_|profile_.*(spray|dryer|seat|odor|preflush|water|oscillating))/.test(c.id)).map((c) => c.id), []);

  for (const [ours, theirs] of [['bridge_set_profile_level', 'aquaclean_action_set_profile_level'], ['bridge_set_profile_switch', 'aquaclean_action_set_profile_switch']]) {
    const a = appCard(ours);
    const b = appCard(theirs);
    assert.deepEqual(a.title, b.title, ours);
    assert.deepEqual(a.titleFormatted, b.titleFormatted, ours);
    assert.deepEqual(a.args.map((x) => x.name), b.args.map((x) => x.name), ours);
    assert.equal(a.args[0].filter, 'driver_id=bridge');
    // Base settings and six profiles; no "profile being edited", which is the proxy's.
    assert.deepEqual(a.args.find((x) => x.name === 'profile').values.map((v) => v.id), ['0', '1', '2', '3', '4', '5', '6']);
  }
  assert.deepEqual(appCard('bridge_set_profile_level').args.find((x) => x.name === 'value'), appCard('aquaclean_action_set_profile_level').args.find((x) => x.name === 'value'));
  assert.deepEqual(appCard('bridge_set_profile_switch').args.find((x) => x.name === 'state'), appCard('aquaclean_action_set_profile_switch').args.find((x) => x.name === 'state'));
  // The proxy counts steps from 0; the bridge's hint must not repeat that.
  assert.notDeepEqual(appCard('bridge_set_profile_level').hint, appCard('aquaclean_action_set_profile_level').hint);
  assert.match(appCard('bridge_set_profile_level').hint.en, /1 to 5 for spray intensity/);
});

test('the setting dropdowns list the bridge\'s settings, labelled in all 13 languages', () => {
  for (const [id, kind] of [['bridge_set_profile_level', 'number'], ['bridge_set_profile_switch', 'switch'], ['bridge_profile_level_above', 'number'], ['bridge_profile_switch_is_on', 'switch']]) {
    const values = appCard(id).args.find((a) => a.name === 'setting').values;
    assert.deepEqual(values.map((v) => v.id), STORED_SETTINGS.filter((s) => s.kind === kind).map((s) => s.id), id);
    for (const v of values) {
      assert.deepEqual(Object.keys(v.label).sort(), [...LANGS].sort(), `${id} ${v.id}`);
      for (const l of LANGS) assert.ok(v.label[l].trim() && !/\u2014| \u2013 /.test(v.label[l]), `${id} ${v.id} ${l}`);
      assert.deepEqual(card(id).labels[v.id], v.label, 'the map carries the same label for the repair view');
    }
    // A session capability titled "... enabled this session" is plainly named here.
    assert.ok(values.every((v) => !/session/i.test(v.label.en)), id);
  }
  // The same word as the session tile, so a user finds the setting he knows.
  assert.deepEqual(card('bridge_set_profile_level').labels.spray_intensity, app.capabilities.aqc_spray_intensity.title);
  assert.equal(card('bridge_set_profile_switch').labels.odor_extraction.en, 'Odor extraction');
  assert.equal(users.settingLabel('seat_heating', 'no'), app.capabilities.aqc_seat_heating.title.no);
  assert.equal(users.settingLabel('lady_water_temperature', 'de'), 'Wassertemperatur Ladydusche');
  assert.equal(users.settingLabel('spray_intensity', 'xx'), 'Spray intensity', 'an unknown language reads English');
});

test('this batch\'s own card texts: 13 languages, translated, inverted the Homey way, without dashes', () => {
  const own = ['bridge_profile_level_above', 'bridge_profile_switch_is_on', 'bridge_link_device', 'bridge_profile_linked'];
  for (const id of own) {
    const c = appCard(id);
    assert.ok(c, id);
    for (const field of ['title', 'titleFormatted', 'hint']) {
      assert.deepEqual(Object.keys(c[field]).sort(), [...LANGS].sort(), `${id}.${field}`);
      for (const l of LANGS) {
        assert.ok(c[field][l].trim(), `${id}.${field}.${l}`);
        assert.ok(!/\u2014| \u2013 /.test(c[field][l]), `${id}.${field}.${l} has a dash`);
        if (l !== 'en') assert.notEqual(c[field][l], c[field].en, `${id}.${field}.${l} is still English`);
      }
    }
    if (app.flow.conditions.includes(c)) for (const l of LANGS) assert.match(c.title[l], /!\{\{[^|{}]+\|[^|{}]+\}\}/, `${id} inversion in ${l}`);
  }
  for (const id of ['bridge_profile_delete_press', 'bridge_recognition_threshold_set', 'bridge_set_profile_level']) {
    const { hint } = appCard(id);
    assert.deepEqual(Object.keys(hint).sort(), [...LANGS].sort(), `${id}.hint`);
    for (const l of LANGS) if (l !== 'en') assert.notEqual(hint[l], hint.en, `${id}.hint.${l}`);
  }
  // What the bridge advertises as stays as it is in every language.
  for (const l of LANGS) assert.ok(appCard('bridge_link_device').hint[l].includes('AquaClean IRK') && appCard('bridge_link_device').hint[l].includes('AquaClean Keyboard'), l);
});

test('no card compares, shows or takes a device key', () => {
  const ids = allCards.map((c) => c.id).filter((id) => id.startsWith('bridge_'));
  assert.deepEqual(ids.filter((id) => /irk/i.test(id)), []);
  for (const s of SPECS.filter((x) => x.secret && x.kind === 'text')) {
    assert.ok(!CARDS.some((c) => c.profiles && Object.values(c.profiles).includes(s.cap)), `${s.cap} has a card`);
  }
  // The key sensor is behind one condition only, which answers yes or no.
  const linked = CARDS.filter((c) => c.profiles && Object.values(c.profiles).includes('aqc_profile_2_linked'));
  assert.deepEqual(linked.map((c) => [c.id, c.kind]), [['bridge_profile_linked', 'is_on']]);
  assert.equal(appCard('bridge_profile_linked').tokens, undefined);
  // Linking takes the profile and the kind of device, and one card does both steps.
  assert.deepEqual(appCard('bridge_link_device').args.slice(1).map((a) => [a.name, a.values.map((v) => v.id)]), [
    ['profile', ['1', '2', '3', '4', '5', '6']], ['kind', ['apple', 'android']],
  ]);
  assert.equal(card('bridge_link_device').kind, 'enroll');
  // Pairing is not something a Flow should do.
  assert.deepEqual(ids.filter((id) => /remote_pairing|remote_unpair|pair_as_remote|irk_android/.test(id)), []);
});

// --- Flow runtime ----------------------------------------------------------------------------

test('capOf picks the entity by setting and profile, and says so when a profile lacks the setting', () => {
  const level = card('bridge_set_profile_level');
  const device0 = { homey: { __: (key) => key } };
  assert.equal(capOf(level, { setting: 'seat_heating', profile: '0', device: device0 }), 'aqc_default_seat_heating');
  assert.equal(capOf(level, { setting: 'seat_heating', profile: '6', device: device0 }), 'aqc_profile_6_seat_heating');
  assert.equal(capOf(level, { setting: 'lady_water_temperature', profile: '5', device: device0 }), 'aqc_profile_5_lady_water_temperature');
  assert.throws(() => capOf(level, { setting: 'lady_water_temperature', profile: '2', device: device0 }), /error\.bridge\.setting_not_in_profile/);
  assert.throws(() => capOf(card('bridge_set_profile_switch'), { setting: 'preflush', profile: '4', device: device0 }), /error\.bridge\.setting_not_in_profile/);
  assert.throws(() => capOf(level, { setting: 'no_such', profile: '1', device: device0 }), /Unknown setting/);
});

test('"set [setting] to [value] in [profile]" writes the stored entity of that profile, not the session', async () => {
  const { dev, s } = await live();
  await BridgeFlows.action(card('bridge_set_profile_level'), { device: dev, setting: 'seat_heating', value: 3, profile: '2' });
  await BridgeFlows.action(card('bridge_set_profile_level'), { device: dev, setting: 'water_temperature', value: 0, profile: '0' });
  await BridgeFlows.action(card('bridge_set_profile_switch'), { device: dev, setting: 'dryer', state: 'on', profile: '5' });
  await BridgeFlows.action(card('bridge_set_profile_switch'), { device: dev, setting: 'odor_extraction', state: 'off', profile: '0' });
  assert.deepEqual(s.sent.map((c) => [c.entity.type, c.entity.deviceId, c.entity.name, c.fields.state]), [
    ['Number', DEVICES.find((d) => d.group === 'profile_2').deviceId, 'Seat heating', 3],
    ['Number', DEVICES.find((d) => d.group === 'toilet').deviceId, 'Default water temperature', 0],
    ['Switch', DEVICES.find((d) => d.group === 'profile_5').deviceId, 'Dryer', true],
    ['Switch', DEVICES.find((d) => d.group === 'toilet').deviceId, 'Default odor extraction', false],
  ]);
  assert.deepEqual(sentTo(s, 'aqc_seat_heating'), [], 'the session control was not touched');
});

test('a level outside the entity\'s range is refused with the range, and nothing is sent', async () => {
  // A Cama stores three spray levels; the card's own argument goes from 0 to 5.
  const { dev, s } = await live({ sessionOptions: { config: { aqc_profile_1_spray_intensity: { minValue: 1, maxValue: 3, step: 1 } } } });
  dev.homey.__ = (key) => (key === 'error.bridge.out_of_range' ? '{{value}} not in {{min}}..{{max}}' : key);
  const level = card('bridge_set_profile_level');
  await assert.rejects(async () => BridgeFlows.action(level, { device: dev, setting: 'spray_intensity', value: 5, profile: '1' }), /^Error: 5 not in 1\.\.3$/);
  await assert.rejects(async () => BridgeFlows.action(level, { device: dev, setting: 'spray_intensity', value: 0, profile: '3' }), /^Error: 0 not in 1\.\.5$/);
  assert.deepEqual(s.sent, []);
  await BridgeFlows.action(level, { device: dev, setting: 'spray_intensity', value: 3, profile: '1' });
  assert.deepEqual(sentTo(s, 'aqc_profile_1_spray_intensity'), [{ state: 3 }]);
});

test('a setting the toilet does not list fails as "not on this toilet", and the bridge being away with its cause', async () => {
  const { dev, s } = await live({ sessionOptions: { without: ['aqc_profile_3_dryer_temperature'] } });
  const level = card('bridge_set_profile_level');
  await assert.rejects(async () => BridgeFlows.action(level, { device: dev, setting: 'dryer_temperature', value: 2, profile: '3' }), /error\.bridge\.not_on_toilet/);
  assert.throws(() => BridgeFlows.condition(card('bridge_profile_level_above'), { device: dev, setting: 'dryer_temperature', value: 2, profile: '3' }), /error\.bridge\.not_on_toilet/);
  dev._onDisconnected();
  await assert.rejects(async () => BridgeFlows.action(level, { device: dev, setting: 'dryer_temperature', value: 2, profile: '1' }), /error\.bridge\.entity_unavailable/);
  assert.deepEqual(s.sent, []);
});

test('the base settings and profiles 1 to 3 need the toilet link; profiles 4 to 6 are the bridge\'s own', async () => {
  const { dev, s } = await live({ toilet: false });
  const level = card('bridge_set_profile_level');
  for (const profile of ['0', '1', '3']) {
    await assert.rejects(async () => BridgeFlows.action(level, { device: dev, setting: 'seat_heating', value: 2, profile }), /error\.bridge\.toilet_not_connected/, profile);
  }
  assert.deepEqual(s.sent, []);
  await BridgeFlows.action(level, { device: dev, setting: 'seat_heating', value: 2, profile: '4' });
  await BridgeFlows.action(card('bridge_profile_welcome_light_set'), { device: dev, profile: '2', value: { id: 'Blue', name: 'Blue' } });
  await BridgeFlows.action(card('bridge_recognition_threshold_set'), { device: dev, value: -75 });
  assert.deepEqual(s.sent.map((c) => c.fields.state), [2, 'Blue', -75]);
});

test('the conditions read what the stored entity reported in this session, and fail without a value', async () => {
  const { dev, s } = await live();
  const above = card('bridge_profile_level_above');
  const isOn = card('bridge_profile_switch_is_on');
  const args = { device: dev, setting: 'dryer_intensity', profile: '4' };
  assert.throws(() => BridgeFlows.condition(above, { ...args, value: 2 }), /error\.bridge\.entity_unavailable/, 'no value yet');
  s.byCap('aqc_profile_4_dryer_intensity').emit('state', state(3));
  assert.equal(BridgeFlows.condition(above, { ...args, value: 2 }), true);
  assert.equal(BridgeFlows.condition(above, { ...args, value: 3 }), false);
  // The session value is another entity and says nothing here.
  s.byCap('aqc_dryer_intensity').emit('state', state(5));
  assert.equal(BridgeFlows.condition(above, { ...args, value: 4 }), false);
  // What the bridge sends for a setting it has not read yet is no value.
  s.byCap('aqc_default_dryer_intensity').emit('state', state(NaN));
  assert.throws(() => BridgeFlows.condition(above, { device: dev, setting: 'dryer_intensity', profile: '0', value: 1 }), /error\.bridge\.entity_unavailable/);

  s.byCap('aqc_default_preflush').emit('state', state(true));
  s.byCap('aqc_profile_2_preflush').emit('state', state(false));
  assert.equal(BridgeFlows.condition(isOn, { device: dev, setting: 'preflush', profile: '0' }), true);
  assert.equal(BridgeFlows.condition(isOn, { device: dev, setting: 'preflush', profile: '2' }), false);
  assert.throws(() => BridgeFlows.condition(isOn, { device: dev, setting: 'preflush', profile: '1' }), /error\.bridge\.entity_unavailable/);
  assert.throws(() => BridgeFlows.condition(isOn, { device: dev, setting: 'preflush', profile: '5' }), /error\.bridge\.setting_not_in_profile/);
  // After the bridge went away the value is an old one: the card fails.
  dev._onDisconnected();
  assert.throws(() => BridgeFlows.condition(isOn, { device: dev, setting: 'preflush', profile: '0' }), /error\.bridge\.entity_unavailable/);
  // Nothing of it became a capability value.
  assert.deepEqual(Object.keys(dev.values).filter((cap) => /default_|profile_\d_(dryer|preflush)/.test(cap)), []);
});

test('the welcome light of a profile: set and compared by id, on a firmware in another language too', async () => {
  const nb = optionTable.listIn('welcome_light', 'no');
  assert.equal(nb[1], 'Blå');
  const config = Object.fromEntries([1, 2, 3, 4, 5, 6].map((p) => [`aqc_profile_${p}_welcome_light`, { optionsList: [...nb] }]));
  const { dev, s } = await live({ sessionOptions: { config }, options: { language: 'de' } });
  await BridgeFlows.action(card('bridge_profile_welcome_light_set'), { device: dev, profile: '3', value: { id: 'Warm white', name: 'x' } });
  assert.deepEqual(sentTo(s, 'aqc_profile_3_welcome_light'), [{ state: 'Varmhvit' }]);
  s.byCap('aqc_profile_3_welcome_light').emit('state', state('Turkis'));
  assert.equal(dev.bridgeValue('aqc_profile_3_welcome_light'), 'Turquoise');
  const equals = card('bridge_profile_welcome_light_equals');
  assert.equal(BridgeFlows.condition(equals, { device: dev, profile: '3', value: { id: 'Turquoise' } }), true);
  assert.equal(BridgeFlows.condition(equals, { device: dev, profile: '3', value: { id: 'Off' } }), false);
  // The autocomplete names the colors in Homey's language, whatever the firmware speaks.
  assert.deepEqual(dev.bridgeOptions('aqc_profile_3_welcome_light').slice(0, 3), [
    { id: 'Off', name: 'Aus' }, { id: 'Blue', name: 'Blau' }, { id: 'Turquoise', name: 'Türkis' },
  ]);
  // Without a device that can say, the card's own list names them in 13 languages.
  const fixed = card('bridge_profile_welcome_light_set').options;
  assert.deepEqual(fixed.map((o) => o.id), WELCOME_OPTIONS);
  assert.deepEqual(fixed.map((o) => o.name.no), optionTable.listIn('welcome_light', 'no'));
  assert.ok(fixed.every((o) => Object.keys(o.name).length === 13));
});

// --- linking a device -------------------------------------------------------------------------

test('linking sets the kind of device first, then starts the capture of that profile', async () => {
  const { dev, s } = await live({ toilet: false }); // the bridge's own business: no toilet needed
  const link = card('bridge_link_device');
  const steps = () => s.sent.splice(0).map((c) => [c.entity.name, c.entity.deviceId, c.fields.state]);
  const esp = 0;
  const profile = (p) => DEVICES.find((d) => d.group === `profile_${p}`).deviceId;

  // The switch has not reported: it is set either way.
  await BridgeFlows.action(link, { device: dev, profile: '2', kind: 'apple' });
  assert.deepEqual(steps(), [['Capture IRK as Android keyboard', esp, false], ['Capture IRK', profile(2), undefined]]);
  s.byCap('aqc_capture_android').emit('state', state(false));
  await BridgeFlows.action(link, { device: dev, profile: '2', kind: 'apple' });
  assert.deepEqual(steps(), [['Capture IRK', profile(2), undefined]], 'already as asked');
  await BridgeFlows.action(link, { device: dev, profile: '6', kind: 'android' });
  assert.deepEqual(steps(), [['Capture IRK as Android keyboard', esp, true], ['Capture IRK', profile(6), undefined]]);
  s.byCap('aqc_capture_android').emit('state', state(true));
  await BridgeFlows.action(link, { device: dev, profile: '1', kind: 'apple' });
  assert.deepEqual(steps(), [['Capture IRK as Android keyboard', esp, false], ['Capture IRK', profile(1), undefined]]);
  assert.ok(dev.logs.some((l) => /device link: the bridge waits 120 s for an Apple device to pair, for profile 1/.test(l)));
  await assert.rejects(() => dev.startDeviceLink(9, 'apple'), /Unknown profile 9/);
});

test('linking fails clearly when the bridge lists no capture for the profile, or no Android mode', async () => {
  const noCapture = await live({ sessionOptions: { without: ['aqc_profile_2_capture'] } });
  await assert.rejects(() => noCapture.dev.startDeviceLink(2, 'apple'), /error\.bridge\.not_on_toilet/);
  assert.deepEqual(noCapture.s.sent, [], 'the Android switch is not flipped for a capture that cannot start');

  const noSwitch = await live({ sessionOptions: { without: ['aqc_capture_android'] } });
  await assert.rejects(() => noSwitch.dev.startDeviceLink(1, 'android'), /error\.bridge\.not_on_toilet/);
  assert.deepEqual(noSwitch.s.sent, []);
  await noSwitch.dev.startDeviceLink(1, 'apple'); // the firmware's default
  assert.deepEqual(noSwitch.s.sent.map((c) => c.entity.name), ['Capture IRK']);

  const away = await device();
  await assert.rejects(() => away.startDeviceLink(1, 'apple'), /error\.bridge\.entity_unavailable/);
});

// --- the device key is a secret ------------------------------------------------------------

test('cleanDeviceKey takes the forms the firmware takes and nothing else', () => {
  assert.equal(users.cleanDeviceKey(KEY_HEX), KEY_HEX);
  assert.equal(users.cleanDeviceKey(` IRK: ${KEY_HEX.toUpperCase().match(/../g).join(':')} \n`), KEY_HEX);
  assert.equal(users.cleanDeviceKey(KEY_HEX.match(/.{4}/g).join(' - ')), KEY_HEX);
  const base64 = Buffer.from(KEY_HEX, 'hex').toString('base64');
  assert.equal(base64.length, 24);
  assert.equal(users.cleanDeviceKey(` irk:${base64} `), base64, 'base64 keeps its case');
  assert.equal(users.cleanDeviceKey(''), '', 'empty removes the key');
  assert.equal(users.cleanDeviceKey('  \n'), '');
  assert.equal(users.cleanDeviceKey(null), '');
  for (const bad of [KEY_HEX.slice(1), `${KEY_HEX}0`, KEY_HEX.replace('0', 'g'), base64.slice(0, -1), `${base64.slice(0, -2)}A=`, 'AA:BB:CC:DD:EE:FF', 'hello']) {
    assert.equal(users.cleanDeviceKey(bad), null, bad);
  }
});

test('the key sensor of a profile is reduced to "a device is linked": its digits are kept nowhere', async () => {
  const { dev, s } = await live();
  assert.equal(dev.bridgeValue('aqc_profile_2_linked'), null);
  assert.throws(() => BridgeFlows.condition(card('bridge_profile_linked'), { device: dev, profile: '2' }), /error\.bridge\.entity_unavailable/);
  s.byCap('aqc_profile_2_linked').emit('state', state(''));
  assert.equal(dev.bridgeValue('aqc_profile_2_linked'), false);
  assert.equal(BridgeFlows.condition(card('bridge_profile_linked'), { device: dev, profile: '2' }), false);
  // As the link delivers it: the message is put on the entity, then announced.
  s.byCap('aqc_profile_2_linked').state = state(MASKED);
  s.byCap('aqc_profile_2_linked').emit('state', s.byCap('aqc_profile_2_linked').state);
  assert.equal(dev.bridgeValue('aqc_profile_2_linked'), true);
  assert.equal(s.byCap('aqc_profile_2_linked').state, undefined, 'not left on the entity either');
  assert.equal(BridgeFlows.condition(card('bridge_profile_linked'), { device: dev, profile: '2' }), true);
  assert.throws(() => BridgeFlows.condition(card('bridge_profile_linked'), { device: dev, profile: '3' }), /error\.bridge\.entity_unavailable/, 'another profile');
  // Two reports in this session: the second one is a change, which is how a capture shows.
  assert.equal(dev.setupOverview().profiles[1].keyEvents, 2);
  assert.equal(dev.setupOverview().profiles[1].linked, true);
  assert.equal(dev.setupOverview().profiles[0].keyEvents, 0);

  await dev.runTimers(30 * 1000); // the value check logs capability ids, never values
  const said = everythingSaid(dev) + JSON.stringify(dev.setupOverview());
  assert.ok(!said.includes('1a2b') && !said.includes('\u2022'), 'the masked key leaked');
  // A session later the count starts again.
  dev._onDisconnected();
  await dev._onSession(session());
  assert.equal(dev.setupOverview().profiles[1].keyEvents, 0);
  assert.equal(dev.setupOverview().profiles[1].linked, null);
});

test('a typed key is checked, passed on bare and never logged or kept', async () => {
  const { dev, s } = await live({ toilet: false });
  await assert.rejects(() => dev.setDeviceKey(3, 'not a key'), /error\.bridge\.key_format/);
  await assert.rejects(() => dev.setDeviceKey(3, KEY_HEX.slice(2)), /error\.bridge\.key_format/);
  assert.deepEqual(s.sent, [], 'a malformed key never reaches the bridge, which would only log it');
  await dev.setDeviceKey(3, `irk: ${KEY_HEX.toUpperCase()}`);
  assert.deepEqual(sentTo(s, 'aqc_profile_3_key'), [{ state: KEY_HEX }]);
  await dev.setDeviceKey(3, '');
  assert.deepEqual(sentTo(s, 'aqc_profile_3_key'), [{ state: KEY_HEX }, { state: '' }], 'an empty key removes the stored one');
  // The field itself reports "" after every write: that is no value of anything.
  s.byCap('aqc_profile_3_key').emit('state', state(''));
  assert.equal(dev.bridgeValue('aqc_profile_3_key'), null);
  assert.ok(dev.logs.some((l) => l === 'device link: a key was entered for profile 3'));
  assert.ok(dev.logs.some((l) => l === 'device link: the key was removed from profile 3'));
  const said = everythingSaid(dev).toLowerCase();
  assert.ok(!said.includes(KEY_HEX) && !said.includes(KEY_HEX.slice(0, 12)), 'the key leaked');
  await assert.rejects(() => dev.setDeviceKey(7, KEY_HEX), /Unknown profile 7/);

  // A key the entity would not take is refused without quoting it.
  const short = await live({ sessionOptions: { config: { aqc_profile_1_key: { maxLength: 16 } } } });
  const error = await short.dev.setDeviceKey(1, KEY_HEX).then(() => null, (err) => err);
  assert.equal(error.message, 'error.bridge.text_too_long');
  assert.ok(!error.message.includes(KEY_HEX.slice(0, 8)));
});

// --- the repair views -------------------------------------------------------------------------

test('the overview gives the views every profile, with ranges and options from the entities', async () => {
  const { dev, s } = await live({
    options: { language: 'no' },
    sessionOptions: {
      without: ['aqc_profile_3_capture', 'aqc_remote_pairing', 'aqc_remote_unpair'],
      config: { aqc_profile_1_spray_intensity: { minValue: 1, maxValue: 3, step: 1 }, aqc_profile_1_name: { maxLength: 23 } },
    },
  });
  s.byCap('aqc_profile_1_name').emit('state', state('Anna'));
  s.byCap('aqc_profile_1_recognized').emit('state', state(true));
  s.byCap('aqc_profile_1_rssi').emit('state', state(-58));
  s.byCap('aqc_profile_1_welcome_light').emit('state', state('Orange'));
  s.byCap('aqc_profile_1_spray_intensity').emit('state', state(2));
  s.byCap('aqc_profile_1_dryer').emit('state', state(true));
  s.byCap('aqc_default_water_temperature').emit('state', state(4));
  s.byCap('aqc_recognition_threshold').emit('state', state(-60));
  const view = dev.setupOverview();
  assert.equal(view.reachable, true);
  assert.equal(view.toiletConnected, true);
  assert.equal(view.captureSeconds, 120);
  assert.deepEqual(view.threshold, { value: -60, min: -100, max: -30 });
  assert.equal(view.androidCapture, true);
  assert.deepEqual(view.profiles.map((p) => p.profile), [1, 2, 3, 4, 5, 6]);

  const [first, , third, fourth] = view.profiles;
  assert.equal(first.name, 'Anna');
  assert.equal(first.nameMax, 23);
  assert.equal(first.recognized, true);
  assert.equal(first.signal, -58);
  assert.equal(first.linked, null, 'the key sensor has not reported');
  assert.equal(first.canCapture && first.canEnterKey && first.canClear && first.canStore && first.canRename, true);
  assert.equal(first.welcome.value, 'Orange');
  assert.deepEqual(first.welcome.options.slice(0, 2), [{ id: 'Off', name: 'Av' }, { id: 'Blue', name: 'Blå' }]);
  assert.equal(first.settings.length, 14);
  assert.deepEqual(first.settings.find((x) => x.id === 'spray_intensity'), {
    id: 'spray_intensity', kind: 'number', label: 'Styrke analdusj', value: 2, min: 1, max: 3, step: 1,
  });
  assert.deepEqual(first.settings.find((x) => x.id === 'dryer'), { id: 'dryer', kind: 'switch', label: 'Tørker', value: true });
  assert.equal(first.settings.find((x) => x.id === 'seat_heating').value, null, 'not reported yet');
  assert.equal(third.canCapture, false);
  assert.ok(fourth.settings.some((x) => x.id === 'lady_water_temperature') && !fourth.settings.some((x) => x.id === 'preflush'));
  assert.equal(view.defaults.settings.length, 14);
  assert.equal(view.defaults.settings.find((x) => x.id === 'water_temperature').value, 4);
  // The harness's session lists everything the app knows, so also the button of the
  // owner's own firmware builds that opens the window for the Geberit Home app.
  assert.deepEqual(view.pairing, {
    canPairToilet: true, canPairRemote: false, remotePairing: null, canUnpairRemote: false, remoteConnected: null,
    canSearchToilet: true, canRediscover: true, canAddApp: true,
  });
  // Apple Home: listed, not reported yet, and the page at the address the device has
  // (none here: this device was given no address).
  assert.deepEqual(view.homekit, {
    listed: true, on: null, code: null, url: null,
  });
  // Plain data, as it has to cross to the view.
  assert.deepEqual(JSON.parse(JSON.stringify(view)), view);
});

test('the overview of a bridge that is away or lists nothing says so and offers nothing', async () => {
  const away = (await device()).setupOverview();
  assert.equal(away.reachable, false);
  assert.equal(away.threshold, null);
  assert.equal(away.androidCapture, false);
  assert.deepEqual(away.defaults.settings, []);
  for (const p of away.profiles) {
    assert.deepEqual([p.listed, p.canCapture, p.canEnterKey, p.canClear, p.canRename, p.welcome, p.linked, p.settings.length], [false, false, false, false, false, null, null, 0]);
  }
  // A toilet without stored user profiles: profiles 1 to 3 are not listed at all.
  const toiletProfiles = SPECS.filter((s) => [1, 2, 3].includes(s.profile)).map((s) => s.cap);
  const { dev } = await live({ sessionOptions: { without: toiletProfiles } });
  assert.deepEqual(dev.setupOverview().profiles.map((p) => p.listed), [false, false, false, true, true, true]);
});

test('every change a view asks for goes through the same checks as a Flow card', async () => {
  const { dev, s } = await live();
  const names = () => s.sent.splice(0).map((c) => [c.entity.name, c.entity.deviceId, c.fields.state]);
  const profile = (p) => DEVICES.find((d) => d.group === `profile_${p}`).deviceId;
  const sessionDevice = DEVICES.find((d) => d.group === 'session').deviceId;
  await dev.setupCommand({ action: 'name', profile: 2, value: '  Ola ' });
  await dev.setupCommand({ action: 'welcome', profile: 2, value: 'Yellow' });
  await dev.setupCommand({ action: 'threshold', value: '-80' });
  await dev.setupCommand({ action: 'stored', profile: 0, setting: 'seat_heating', value: '4' });
  await dev.setupCommand({ action: 'stored', profile: 5, setting: 'lady_oscillating_spray', value: true });
  await dev.setupCommand({ action: 'store', profile: 5 });
  await dev.setupCommand({ action: 'clear', profile: 6 });
  await dev.setupCommand({ action: 'pair_toilet' });
  await dev.setupCommand({ action: 'pair_remote', value: true });
  await dev.setupCommand({ action: 'pair_remote', value: false });
  await dev.setupCommand({ action: 'unpair_remote' });
  assert.deepEqual(names(), [
    ['User', profile(2), 'Ola'],
    ['Welcome light', profile(2), 'Yellow'],
    ['User recognition signal strength', 0, -80],
    ['Default seat heating', DEVICES.find((d) => d.group === 'toilet').deviceId, 4],
    ['Oscillating spray Lady', profile(5), true],
    ['Store settings in profile 5', sessionDevice, undefined],
    ['Clear profile', profile(6), undefined],
    ['Pair with toilet', 0, undefined],
    ['Pair remote control', 0, true],
    ['Pair remote control', 0, false],
    ['Unpair remote control', 0, undefined],
  ]);
  await dev.setupCommand({ action: 'link', profile: 4, kind: 'android' });
  assert.deepEqual(names().map((n) => n[0]), ['Capture IRK as Android keyboard', 'Capture IRK']);
  await dev.setupCommand({ action: 'key', profile: 4, value: KEY_HEX });
  await dev.setupCommand({ action: 'unlink', profile: 4 });
  assert.deepEqual(names(), [['Enter IRK', profile(4), KEY_HEX], ['Enter IRK', profile(4), '']]);

  await assert.rejects(() => dev.setupCommand({ action: 'threshold', value: -20 }), /error\.bridge\.out_of_range/);
  await assert.rejects(() => dev.setupCommand({ action: 'stored', profile: 5, setting: 'preflush', value: true }), /error\.bridge\.setting_not_in_profile/);
  await assert.rejects(() => dev.setupCommand({ action: 'stored', profile: 1, setting: 'spray_intensity', value: 9 }), /error\.bridge\.out_of_range/);
  await assert.rejects(() => dev.setupCommand({ action: 'name', profile: 8, value: 'x' }), /Unknown profile 8/);
  await assert.rejects(() => dev.setupCommand({ action: 'format_disk' }), /Unknown setup action/);
  await assert.rejects(() => dev.setupCommand(), /Unknown setup action/);
  assert.deepEqual(s.sent, []);
});

test('a bridge on the wrong toilet: searching again and rediscovering the functions, from the Pairing view', async () => {
  const { dev, s } = await live();
  for (const cap of ['aqc_search_toilet', 'aqc_rediscover', 'aqc_refresh_settings']) {
    assert.equal(spec(cap).flowOnly && spec(cap).noCards, true, cap);
    assert.ok(!(cap in app.capabilities) && !CARDS.some((c) => c.cap === cap), `${cap}: neither a tile nor a card`);
    assert.ok(s.byCap(cap), `${cap} is bound in a full session`);
  }
  // As the firmware places and names them (__init__.py ESP_ONLY and _TO_TOILET; lang/en.yaml).
  assert.equal(groupOf(spec('aqc_search_toilet')), '');
  assert.equal(groupOf(spec('aqc_rediscover')), 'toilet');
  assert.equal(groupOf(spec('aqc_refresh_settings')), 'toilet');
  assert.deepEqual(['aqc_search_toilet', 'aqc_rediscover', 'aqc_refresh_settings'].map((cap) => spec(cap).name),
    ['Search for a nearby toilet', 'Rediscover functions', 'Refresh settings']);
  assert.equal(dev.setupOverview().pairing.canSearchToilet, true);
  assert.equal(dev.setupOverview().pairing.canRediscover, true);

  await dev.setupCommand({ action: 'rediscover' });
  assert.deepEqual(sentTo(s, 'aqc_rediscover'), [{}]);
  // Rediscovering asks the toilet; searching is what one does without one.
  s.byCap('aqc_toilet_connected').emit('state', state(false));
  await assert.rejects(dev.setupCommand({ action: 'rediscover' }), /error\.bridge\.toilet_not_connected/);
  await dev.setupCommand({ action: 'search_toilet' });
  assert.deepEqual(sentTo(s, 'aqc_search_toilet'), [{}]);
  assert.equal(sentTo(s, 'aqc_rediscover').length, 1);
  assert.match(dev.logs.join('\n'), /forget its toilet and search/);

  // A firmware that lists neither: nothing is offered, and a request says why.
  const old = await live({ sessionOptions: { without: ['aqc_search_toilet', 'aqc_rediscover'] } });
  assert.equal(old.dev.setupOverview().pairing.canSearchToilet, false);
  assert.equal(old.dev.setupOverview().pairing.canRediscover, false);
  await assert.rejects(old.dev.setupCommand({ action: 'search_toilet' }), /error\.bridge\.not_on_toilet/);
});

test('the driver\'s repair session answers with the overview and logs a request without its value', async () => {
  const { dev, s } = await live();
  const driver = Object.create(BridgeDriver.prototype);
  const logs = [];
  driver.log = (...args) => logs.push(args.join(' '));
  const handlers = {};
  await driver.onRepair({ setHandler: (name, fn) => { handlers[name] = fn; } }, dev);
  // Next to the handlers of the status and lid views (test/bridge-service.test.js).
  assert.deepEqual(Object.keys(handlers).filter((name) => /setup/i.test(name)).sort(), ['getSetup', 'setup']);
  assert.deepEqual(await handlers.getSetup(), dev.setupOverview());
  const after = await handlers.setup({ action: 'key', profile: 2, value: KEY_HEX });
  assert.deepEqual(after, dev.setupOverview());
  assert.deepEqual(sentTo(s, 'aqc_profile_2_key'), [{ state: KEY_HEX }]);
  await handlers.setup({ action: 'threshold', value: -70 });
  assert.deepEqual(logs, ['repair: key (profile 2)', 'repair: threshold']);
  assert.ok(!JSON.stringify([logs, dev.logs]).includes(KEY_HEX));
  // An error reaches the view as it is: localized by the device.
  await assert.rejects(() => handlers.setup({ action: 'key', profile: 2, value: 'nope' }), /error\.bridge\.key_format/);
  await assert.rejects(() => handlers.setup(null), /Unknown setup action/);
});

test('the repair views are declared, exist, name only real locale keys and write nothing as HTML', () => {
  // The repair screen opens on the status; the other views are reached from it.
  assert.deepEqual(bridgeDriver.repair, [{ id: 'error_status' }, { id: 'users' }, { id: 'pairing' }, { id: 'calibrate_lid' }]);
  // What each view asks the driver for: handlers the driver registers, and nothing else.
  const EMITS = {
    error_status: ['getStatus', 'reconnect', 'service'], users: ['getSetup', 'setup'], pairing: ['getSetup', 'setup'], calibrate_lid: ['getLid', 'lid'],
  };
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', 'en.json'), 'utf8'));
  const get = (key) => key.split('.').reduce((node, part) => (node === undefined || node === null ? undefined : node[part]), en);
  for (const { id } of bridgeDriver.repair) {
    const html = fs.readFileSync(path.join(ROOT, 'drivers', 'bridge', 'repair', `${id}.html`), 'utf8');
    assert.ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(html), `${id}: what the bridge says is never written as HTML`);
    assert.ok(!/\u2014| \u2013 /.test(html), `${id} has a dash`);
    const keys = [...html.matchAll(/['"]((?:repair|error)\.[a-z_]+\.[a-z_]+)['"]/g)].map((m) => m[1]);
    assert.ok(keys.length > 15, id);
    for (const key of keys) assert.equal(typeof get(key), 'string', `${id}: ${key} is not in locales/en.json`);
    // The English fallback in the view is the English of the locale file.
    const fallback = /const FALLBACK = (\{[\s\S]*?\n {2}\});/.exec(html);
    assert.ok(fallback, `${id} has a fallback table`);
    // eslint-disable-next-line no-new-func
    const table = new Function(`return ${fallback[1]}`)();
    for (const [key, text] of Object.entries(table)) assert.equal(text, get(key), `${id}: fallback of ${key}`);
    for (const [, key, text] of html.matchAll(/data-i18n="([^"]+)"[^>]*>([^<]*)</g)) {
      assert.equal(text.replace(/&quot;/g, '"'), get(key), `${id}: markup text of ${key}`);
    }
    assert.deepEqual([...new Set([...html.matchAll(/emit\('([a-zA-Z]+)'/g)].map((m) => m[1]))].sort(), EMITS[id], id);
    // Every view another one opens is declared.
    for (const [, target] of html.matchAll(/showView\('([a-z_]+)'\)/g)) {
      assert.ok(bridgeDriver.repair.some((view) => view.id === target), `${id} opens ${target}`);
    }
  }
  const usersView = fs.readFileSync(path.join(ROOT, 'drivers', 'bridge', 'repair', 'users.html'), 'utf8');
  assert.match(usersView, /id="aqu-key" type="password"/, 'a key is typed into a password field');
  assert.match(usersView, /field\.value = '';/, 'and cleared from the page when it is sent');
  // Every action a view sends is one the device knows.
  const pairingView = fs.readFileSync(path.join(ROOT, 'drivers', 'bridge', 'repair', 'pairing.html'), 'utf8');
  const actions = [...new Set([...(usersView + pairingView).matchAll(/action: '([a-z_]+)'/g)].map((m) => m[1]))].sort();
  assert.deepEqual(actions, ['add_app', 'clear', 'homekit', 'key', 'link', 'name', 'pair_remote', 'pair_toilet', 'rediscover', 'search_toilet', 'store', 'stored', 'threshold', 'unlink', 'unpair_remote', 'welcome']);
  const deviceSource = fs.readFileSync(path.join(ROOT, 'drivers', 'bridge', 'device.js'), 'utf8');
  for (const action of actions) assert.ok(deviceSource.includes(`case '${action}':`), `setupCommand lacks ${action}`);
});

// --- locales ---------------------------------------------------------------------------------

test('the new messages and view texts exist in all 13 languages, translated, with the same placeholders', () => {
  const locale = Object.fromEntries(LANGS.map((l) => [l, JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', `${l}.json`), 'utf8'))]));
  const flat = (object, prefix = '') => Object.entries(object).flatMap(([key, value]) => (value && typeof value === 'object' ? flat(value, `${prefix}${key}.`) : [`${prefix}${key}`]));
  const get = (lang, key) => key.split('.').reduce((node, part) => (node ? node[part] : undefined), locale[lang]);
  const keys = [
    'error.bridge.out_of_range', 'error.bridge.setting_not_in_profile', 'error.bridge.key_format',
    ...flat(locale.en.repair.setup, 'repair.setup.'), ...flat(locale.en.repair.users, 'repair.users.'), ...flat(locale.en.repair.pairing, 'repair.pairing.'),
  ];
  assert.ok(keys.length >= 60, `${keys.length} keys`);
  const holders = (text) => (text.match(/\{\{\w+\}\}/g) || []).sort().join();
  // Short words that are the same in several languages ("Ja", "Profil", "1. WC").
  const mayEqualEnglish = (text) => text.length < 30;
  for (const key of keys) {
    for (const lang of LANGS) {
      const text = get(lang, key);
      assert.equal(typeof text, 'string', `${lang}: ${key}`);
      assert.ok(text.trim(), `${lang}: ${key} is empty`);
      assert.ok(!/\u2014| \u2013 /.test(text), `${lang}: ${key} has a dash`);
      assert.equal(holders(text), holders(get('en', key)), `${lang}: ${key} placeholders`);
      if (lang !== 'en' && !mayEqualEnglish(get('en', key))) assert.notEqual(text, get('en', key), `${lang}: ${key} is still English`);
    }
  }
  // Every language has exactly the keys English has in these blocks.
  for (const lang of LANGS) {
    for (const block of ['setup', 'users', 'pairing']) {
      assert.deepEqual(Object.keys(locale[lang].repair[block]).sort(), Object.keys(locale.en.repair[block]).sort(), `${lang}: repair.${block}`);
    }
  }
  assert.equal(get('no', 'repair.users.base'), appCard('bridge_set_profile_level').args.find((a) => a.name === 'profile').values[0].label.no, 'the same word as in the Flow card');
});

// --- the documentation says what the app does ----------------------------------------------------

test('the README points at the repair views for users, profiles and pairing', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const firmware = fs.readFileSync(path.join(ROOT, 'firmware', 'README.md'), 'utf8');
  for (const text of [readme, firmware]) {
    assert.match(text, /Users and profiles/);
    assert.ok(!/\u2014| \u2013 /.test(text.split('\n').filter((line) => /Users and profiles|stored setting|linked device|Identity Resolving/i.test(line)).join('\n')));
  }
});

// --- 1.16.2: the Geberit Home app and Apple Home in the Pairing view -----------------------------

const { OWN_BUILD_SPECS } = require('../lib/bridge-entities');
const vm = require('node:vm');

const OWN_BUILD_CAPS = OWN_BUILD_SPECS.map((s) => s.cap);
// Not a real setup code: the form the firmware shows one in (homekit.cpp).
const SETUP_CODE = '123-45-678';

test('the two buttons of the owner\'s own firmware builds: no tile, no card, and found on whichever sub-device lists them', () => {
  assert.deepEqual(OWN_BUILD_SPECS.map((s) => [s.cap, s.bridgeKey, s.name]), [
    ['aqc_app_pairing', 'app_pairing', 'Add Geberit Home app'], ['aqc_maintenance_exit', 'maintenance_exit', 'Exit maintenance'],
  ]);
  for (const s of OWN_BUILD_SPECS) {
    assert.deepEqual([s.kind, s.flowOnly, s.noCards, s.anyGroup], ['button', true, true, true], s.cap);
    assert.ok(!isCapability(s) && !(s.cap in app.capabilities) && !bridgeDriver.capabilities.includes(s.cap), `${s.cap} must not be a tile`);
    assert.equal(JSON.stringify(CARDS).includes(`"${s.cap}"`), false, `${s.cap} must have no Flow card`);
    assert.ok(s.title.en && s.title.no, s.cap);
    // In the name table with its one English name, like the raw status (EXTRA of the generator).
    assert.equal(TABLE.keys[TABLE.names[s.name]], s.bridgeKey, s.cap);
    assert.equal(Object.keys(TABLE.names).filter((name) => [].concat(TABLE.names[name]).includes(TABLE.keys.indexOf(s.bridgeKey))).length, 1, s.cap);
  }
  assert.deepEqual(SPECS.filter((s) => s.anyGroup).map((s) => s.cap), OWN_BUILD_CAPS, 'nothing else is matched across sub-devices');

  // Wherever the firmware puts them: on the ESP itself, in the session, under maintenance.
  const base = session({ without: OWN_BUILD_CAPS });
  for (const group of ['', 'session', 'maintenance', 'toilet']) {
    const deviceId = group ? DEVICES.find((d) => d.group === group).deviceId : 0;
    const entities = [
      ...base.entities,
      { type: 'Button', config: { key: 9001, name: 'Add Geberit Home app', deviceId } },
      { type: 'Button', config: { key: 9002, name: 'Exit maintenance', deviceId } },
    ];
    const report = matchEntities(entities, base.devices);
    const bound = (cap) => report.bound.find((b) => b.spec.cap === cap);
    assert.equal(bound('aqc_app_pairing').entity.config.key, 9001, `on "${group}"`);
    assert.equal(bound('aqc_maintenance_exit').entity.config.key, 9002, `on "${group}"`);
    assert.deepEqual(report.unmatched, [], `on "${group}"`);
    assert.deepEqual(report.duplicates, [], `on "${group}"`);
  }
  // Another kind of entity by that name is not the button, and barloew's firmware has neither.
  const wrong = matchEntities([...base.entities, { type: 'Switch', config: { key: 9003, name: 'Exit maintenance', deviceId: 0 } }], base.devices);
  assert.ok(!wrong.bound.some((b) => b.spec.cap === 'aqc_maintenance_exit'));
  assert.deepEqual(wrong.unmatched.map((u) => u.entity.config.key), [9003]);
  const plain = matchEntities(base.entities, base.devices);
  assert.deepEqual(plain.missing.map((s) => s.cap), OWN_BUILD_CAPS);
  // An ordinary spec is still only taken on its own sub-device.
  const stray = matchEntities([{ type: 'Button', config: { key: 1, name: 'Pair with toilet', deviceId: DEVICES.find((d) => d.group === 'session').deviceId } }], base.devices);
  assert.deepEqual(stray.bound, []);
});

test('opening the window for the Geberit Home app: a button of the bridge when it has one, an explanation when it has not', async () => {
  const { dev, s } = await live();
  assert.equal(dev.setupOverview().pairing.canAddApp, true);
  assert.equal(await dev.setupCommand({ action: 'add_app' }), true);
  assert.deepEqual(s.sent.map((c) => [c.entity.name, c.entity.type, c.fields.state]), [['Add Geberit Home app', 'Button', undefined]]);
  assert.match(dev.logs.join('\n'), /pairing: the bridge was told to open the window for adding the toilet in the Geberit Home app/);
  // It is the bridge's own business: no toilet needed.
  s.byCap('aqc_toilet_connected').emit('state', state(false));
  await dev.setupCommand({ action: 'add_app' });
  assert.equal(s.sent.length, 2);

  // barloew's firmware lists no such button: nothing to press, and said so.
  const plain = await live({ sessionOptions: { without: OWN_BUILD_CAPS } });
  assert.equal(plain.dev.setupOverview().pairing.canAddApp, false);
  await assert.rejects(plain.dev.setupCommand({ action: 'add_app' }), /error\.bridge\.not_on_toilet/);
  assert.deepEqual(plain.s.sent, []);
  const away = (await device()).setupOverview();
  assert.equal(away.pairing.canAddApp, false);
});

test('Apple Home in the overview: the switch, the setup code out of the firmware\'s text, and the bridge\'s own page', async () => {
  assert.equal(users.setupCodeOf(''), null);
  assert.equal(users.setupCodeOf(undefined), null);
  assert.equal(users.setupCodeOf(null), null);
  assert.equal(users.setupCodeOf(SETUP_CODE), SETUP_CODE);
  assert.equal(users.setupCodeOf(`${SETUP_CODE} \u00b7 http://192.168.1.50/homekit`), SETUP_CODE, 'the address the firmware adds is left out');

  const { dev, s } = await live({ options: { settings: { host: '192.168.1.50', port: 6053, encryption_key: '' } } });
  assert.deepEqual(dev.setupOverview().homekit, {
    listed: true, on: null, code: null, url: 'http://192.168.1.50/homekit',
  });
  s.byCap('aqc_homekit').emit('state', state(false));
  s.byCap('aqc_homekit_code').emit('state', state(''));
  assert.deepEqual(dev.setupOverview().homekit, {
    listed: true, on: false, code: null, url: 'http://192.168.1.50/homekit',
  });
  // Switched on from the view: the firmware's switch, on the ESP itself, without the toilet.
  s.sent.length = 0;
  assert.equal(await dev.setupCommand({ action: 'homekit', value: true }), true);
  assert.deepEqual(s.sent.map((c) => [c.entity.name, c.fields.state]), [['Apple Home', true]]);
  s.byCap('aqc_homekit').emit('state', state(true));
  s.byCap('aqc_homekit_code').emit('state', state(`${SETUP_CODE} \u00b7 http://192.168.1.50/homekit`));
  assert.deepEqual(dev.setupOverview().homekit, {
    listed: true, on: true, code: SETUP_CODE, url: 'http://192.168.1.50/homekit',
  });
  await dev.setupCommand({ action: 'homekit', value: false });
  assert.deepEqual(s.sent.map((c) => [c.entity.name, c.fields.state]), [['Apple Home', true], ['Apple Home', false]]);
  assert.match(dev.logs.join('\n'), /pairing: Apple Home on the bridge was switched off; the bridge restarts/);
  // Plain data, and a host that is no address gives no link.
  const view = dev.setupOverview();
  assert.deepEqual(JSON.parse(JSON.stringify(view)), view);
  assert.equal(users.overview({ reachable: true, entity: () => undefined, value: () => undefined, target: { host: 'a b' } }).homekit.url, null);

  // A firmware built without HomeKit lists neither.
  const none = await live({ sessionOptions: { without: ['aqc_homekit', 'aqc_homekit_code'] } });
  assert.deepEqual(none.dev.setupOverview().homekit, {
    listed: false, on: null, code: null, url: null,
  });
  await assert.rejects(none.dev.setupCommand({ action: 'homekit', value: true }), /error\.bridge\./);
});

/**
 * Runs the Pairing view's own script against a recording DOM, as test/bridge-service.test.js
 * does for the other views: every element with an id, and every element with a
 * data-i18n key. answer(event, data) is what the driver's handler returns.
 */
function pairingView(answer, lang = 'en') {
  const html = fs.readFileSync(path.join(ROOT, 'drivers', 'bridge', 'repair', 'pairing.html'), 'utf8');
  const script = /<script type="application\/javascript">([\s\S]*?)<\/script>/.exec(html)[1];
  const locale = JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', `${lang}.json`), 'utf8'));
  const elements = new Map();
  const translated = [];
  for (const [, attributes, own] of html.matchAll(/<(?:p|div|dl|dd|dt|button)\b([^>]*)>([^<]*)/g)) {
    const id = (/\sid="([^"]+)"/.exec(attributes) || [])[1];
    const key = (/data-i18n="([^"]+)"/.exec(attributes) || [])[1] || null;
    if (!id && !key) continue;
    const listeners = {};
    const element = {
      id,
      key,
      textContent: own.replace(/&quot;/g, '"'),
      className: (/class="([^"]*)"/.exec(attributes) || [])[1] || '',
      hidden: /\shidden(\s|$)/.test(attributes),
      disabled: /\sdisabled(\s|$)/.test(attributes),
      getAttribute(attribute) { return attribute === 'data-i18n' ? this.key : null; },
      addEventListener(type, fn) { listeners[type] = fn; },
      click() { if (!this.disabled && !this.hidden && listeners.click) listeners.click.call(this); },
    };
    if (id) elements.set(id, element);
    if (key) translated.push(element);
  }
  const page = {
    calls: [], popups: [], confirms: [], intervals: [], pending: [],
  };
  const Homey = {
    __: (key) => { const value = key.split('.').reduce((node, part) => (node ? node[part] : undefined), locale); return value === undefined ? key : value; },
    setTitle() {},
    emit(event, data, callback) {
      page.calls.push([event, JSON.parse(JSON.stringify(data))]);
      page.pending.push(Promise.resolve().then(() => answer(event, data)).then((result) => callback(null, result), (error) => callback(error)));
    },
    showView() {},
    popup(url) { page.popups.push(url); },
    confirm(message, icon, callback) { page.confirms.push(message); callback(null, true); },
  };
  vm.runInNewContext(script, {
    Homey,
    document: {
      body: { contains: () => true },
      getElementById: (id) => { if (!elements.has(id)) throw new Error(`pairing: no element ${id}`); return elements.get(id); },
      querySelectorAll: () => translated,
    },
    window: {},
    setInterval: (fn) => { page.intervals.push(fn); return page.intervals.length; },
    clearInterval: () => {},
    setTimeout: () => 0,
    Date,
  });
  page.$ = (id) => elements.get(`aqp-${id}`);
  page.settle = async () => {
    do {
      while (page.pending.length) await page.pending.shift();
      await tick();
    } while (page.pending.length);
  };
  page.again = async () => { page.intervals[0](); await page.settle(); };
  page.sent = () => page.calls.filter(([event]) => event === 'setup').map(([, data]) => data);
  return page;
}

const pairingState = ({ pairing = {}, homekit = {}, ...changes } = {}) => ({
  reachable: true,
  toiletConnected: true,
  pairing: {
    canPairToilet: true, canPairRemote: true, remotePairing: false, canUnpairRemote: true, remoteConnected: true, canSearchToilet: true, canRediscover: true, canAddApp: false, ...pairing,
  },
  homekit: {
    listed: true, on: false, code: null, url: 'http://192.168.1.50/homekit', ...homekit,
  },
  ...changes,
});

test('the Pairing view, Geberit Home app: the button of a firmware that has one, else why the window cannot be opened from here', async () => {
  let current = pairingState();
  const page = pairingView(() => current);
  await page.settle();
  // barloew's firmware: the steps, no button, and what that firmware needs instead.
  assert.equal(page.$('app-open').hidden, true);
  assert.equal(page.$('app-button-how').hidden, true);
  assert.equal(page.$('app-remote-only').hidden, false);
  assert.match(page.$('app-remote-only').textContent, /long press of \+ on the remote control.*accepted the bridge.*Mera Comfort.*firmware 1\.38\.0 of the project barloew\/geberit-aquaclean-bridge-for-esp\.$/);
  page.$('app-open').click();
  assert.deepEqual(page.sent(), [], 'a hidden button sends nothing');

  // A firmware with the button: pressed from here, and told what to do in the next minute.
  current = pairingState({ pairing: { canAddApp: true } });
  await page.again();
  assert.equal(page.$('app-open').hidden, false);
  assert.equal(page.$('app-button-how').hidden, false);
  assert.equal(page.$('app-remote-only').hidden, true);
  assert.match(page.$('app-open').className, /primary/);
  page.$('app-open').click();
  assert.equal(page.$('app-open').disabled, true, 'nothing can be pressed while it is under way');
  await page.settle();
  assert.deepEqual(page.sent(), [{ action: 'add_app' }]);
  assert.equal(page.$('app-open').disabled, false);
  assert.equal(page.$('log').textContent, 'The window is open for about 60 seconds. Add the toilet in the Geberit Home app now.');

  // The bridge away: neither the button nor the explanation, which is about a firmware.
  current = pairingState({ reachable: false, pairing: { canAddApp: true } });
  await page.again();
  assert.deepEqual([page.$('app-open').hidden, page.$('app-remote-only').hidden, page.$('offline').hidden], [true, true, false]);

  // The steps themselves, as the owner asked for them.
  const how = fs.readFileSync(path.join(ROOT, 'locales', 'en.json'), 'utf8');
  assert.match(JSON.parse(how).repair.pairing.app_how, /remove the old toilet and add it again.*hold \+ on the remote control.*window of about 60 seconds/);
});

test('the Pairing view, Apple Home: state, switch with a warning before the restart, setup code and the page with the QR code', async () => {
  let current = pairingState();
  const page = pairingView(() => current);
  await page.settle();
  assert.equal(page.$('homekit').textContent, 'No');
  assert.deepEqual([page.$('homekit-on').disabled, page.$('homekit-off').disabled], [false, true]);
  assert.deepEqual([page.$('homekit-code-row').hidden, page.$('homekit-page').hidden, page.$('homekit-none').hidden], [true, true, true]);
  assert.equal(page.$('homekit-url').textContent, '');

  // Switched on: no question asked, and the code and the page appear when the bridge reports them.
  page.$('homekit-on').click();
  await page.settle();
  assert.deepEqual(page.sent(), [{ action: 'homekit', value: true }]);
  assert.deepEqual(page.confirms, []);
  current = pairingState({ homekit: { on: true, code: SETUP_CODE } });
  await page.again();
  assert.equal(page.$('homekit').textContent, 'Yes');
  assert.deepEqual([page.$('homekit-on').disabled, page.$('homekit-off').disabled], [true, false]);
  assert.equal(page.$('homekit-code-row').hidden, false);
  assert.equal(page.$('homekit-code').textContent, SETUP_CODE);
  assert.equal(page.$('homekit-page').hidden, false);
  assert.equal(page.$('homekit-url').textContent, 'http://192.168.1.50/homekit');
  assert.equal(page.$('log').textContent, 'Apple Home is switched on. Add the accessory in the Home app with the setup code or the QR code.');
  // The link opens with Homey.popup, the only way a repair view can open one.
  page.$('homekit-page').click();
  assert.deepEqual(page.popups, ['http://192.168.1.50/homekit']);

  // Switched off: asked first, because the bridge restarts.
  page.$('homekit-off').click();
  await page.settle();
  assert.deepEqual(page.confirms, ['Switch Apple Home off? The bridge restarts, and Homey loses it for about half a minute.']);
  assert.deepEqual(page.sent().at(-1), { action: 'homekit', value: false });
  current = pairingState({ reachable: false });
  await page.again();
  assert.equal(page.$('log').textContent, 'Apple Home is switched off. The bridge is restarting.');
  assert.deepEqual([page.$('homekit').textContent, page.$('homekit-on').disabled, page.$('homekit-off').disabled, page.$('homekit-page').hidden], ['-', true, true, true]);

  // A firmware without the switch says so and offers nothing.
  current = pairingState({ homekit: { listed: false, on: null, url: 'http://192.168.1.50/homekit' } });
  await page.again();
  assert.equal(page.$('homekit-none').hidden, false);
  assert.deepEqual([page.$('homekit-on').disabled, page.$('homekit-off').disabled, page.$('homekit-page').hidden], [true, true, true]);

  // The markup: opened with Homey.popup and never openURL, the restart and the warning said.
  const html = fs.readFileSync(path.join(ROOT, 'drivers', 'bridge', 'repair', 'pairing.html'), 'utf8');
  assert.ok(html.includes('Homey.popup(url)') && !/openURL\(/.test(html));
  for (const key of ['repair.pairing.homekit_restart', 'repair.pairing.homekit_uncertified', 'repair.pairing.homekit_how']) assert.ok(html.includes(`data-i18n="${key}"`), key);
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', 'en.json'), 'utf8')).repair.pairing;
  assert.match(en.homekit_restart, /Switching Apple Home off restarts the bridge/);
  assert.match(en.homekit_uncertified, /not certified\. That is expected/);
  // Norwegian, through the same script.
  const norsk = pairingView(() => pairingState({ homekit: { on: true, code: SETUP_CODE } }), 'no');
  await norsk.settle();
  assert.equal(norsk.$('homekit').textContent, 'Ja');
  assert.equal(norsk.$('homekit-on').textContent, 'Slå på Apple Home');
  assert.equal(norsk.$('homekit-page').textContent, 'Åpne siden med QR-koden');
});
