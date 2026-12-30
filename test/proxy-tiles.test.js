'use strict';

// The tiles of drivers/mera_comfort/tiles.js,
// and the page "Users and profiles". What they write moves water and air on a real
// toilet, so the wire values, and when they are sent, are what is pinned here.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const originalLoad = Module._load;
Module._load = function loadWithHomeyMock(request, parent, isMain) {
  if (request === 'homey') return { App: class App {}, Device: class Device {} };
  return originalLoad.call(this, request, parent, isMain);
};
const MeraComfortDevice = require('../drivers/mera_comfort/device');
Module._load = originalLoad;
const {
  SHARED_CAPABILITIES, SESSION_TILES, CONFIG_TILES, MODEL_TILES, COUNTER_TILES, DURATION_TILES, READ_NAMES, newestDurations
} = require('../drivers/mera_comfort/tiles');
const { AquaCleanProtocol } = require('../lib/aquaclean-protocol');

const P = MeraComfortDevice.prototype;
const app = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app.json'), 'utf8'));
const driver = app.drivers.find(({ id }) => id === 'mera_comfort');
const refusal = () => Object.assign(new Error('refused'), { code: 'AQUACLEAN_PROCEDURE', status: 0x80 });
const lost = () => new Error('The connection to the Bluetooth proxy dropped.');
const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise(resolve => setImmediate(resolve)); };

/** A device with the real methods on a toilet that keeps what is written. */
function make({ toilet = {}, missing = [], refuse = () => false, store = {}, settings = {} } = {}) {
  const session = { ...toilet.session };
  const common = { ...toilet.common };
  const profiles = toilet.profiles || Object.fromEntries([0, 1, 2, 3, 4].map(n => [n, {}]));
  const sent = [];
  const guard = (kind, id) => { if (refuse(kind, id)) throw refusal(); };
  const protocol = {
    getSessionSetting: async id => { guard('session', id); return session[id] === undefined ? 0 : session[id]; },
    setSessionSetting: async (id, value) => { guard('set session', id); sent.push(['session', id, value]); session[id] = value; },
    getCommonSetting: async id => { guard('common', id); return common[id] === undefined ? 0 : common[id]; },
    setCommonSetting: async (id, value) => { sent.push(['common', id, value]); common[id] = value; return value; },
    getProfileSetting: async (id, n) => { if (!profiles[n]) throw refusal(); return profiles[n][id] === undefined ? 0 : profiles[n][id]; },
    setProfileSetting: async (id, value, n) => { if (!profiles[n]) throw refusal(); sent.push(['profile', n, id, value]); profiles[n][id] = value; },
    getStatisticCounter: async index => { guard('counter', index); return { value: (toilet.counters || {})[index] || 0, hex: '' }; },
    getStatisticDurations: async (timer, page) => { guard('duration', timer); return (((toilet.durations || {})[timer]) || [])[page] || null; },
    hasFlushModule: async () => { asked.push('module'); guard('module'); return toilet.flushModule === true; },
    getSystemState: async () => ({ state: {} })
  };
  const asked = [];
  const caps = new Map(driver.capabilities.filter(id => !missing.includes(id)).map(id => [id, null]));
  const listeners = {};
  const device = Object.create(P);
  Object.assign(device, {
    sent, asked, caps, listeners, session, profiles, common, protocol,
    store: { ...store }, settings: { ...settings }, warnings: [], commands: [], errors: [], tasks: [],
    _language: 'no', _timeZone: 'Europe/Oslo', _optionalReads: null, _idleWaiters: [], _controlRequestsWaiting: 0,
    homey: {
      __: key => key,
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: timer => clearTimeout(timer)
    },
    hasCapability: id => caps.has(id),
    getCapabilities: () => [...caps.keys()],
    getCapabilityValue: id => caps.get(id),
    setCapabilityValue: async (id, value) => { assert.ok(caps.has(id), id); caps.set(id, value); },
    addCapability: async id => { caps.set(id, null); },
    removeCapability: async id => { caps.delete(id); },
    registerCapabilityListener: (id, fn) => { listeners[id] = fn; },
    getStoreValue: key => device.store[key],
    setStoreValue: async (key, value) => { device.store[key] = JSON.parse(JSON.stringify(value)); },
    getSetting: id => device.settings[id],
    setSettings: async update => { Object.assign(device.settings, update); },
    setWarning: async text => { device.warnings.push(text); },
    unsetWarning: async () => { device.warnings.push(null); },
    runProtocolOperation: async ({ task, taskLabel }) => { device.tasks.push(taskLabel); return task(protocol, () => {}); },
    executeControlCapability: async id => { device.commands.push(id); },
    log: () => {},
    error: (...args) => { device.errors.push(args); }
  });
  device._tiles = P.createTiles.call(device);
  return device;
}

test('every shared tile is defined, at the end of the driver, and does something', async () => {
  assert.deepEqual(driver.capabilities.slice(-SHARED_CAPABILITIES.length), [...SHARED_CAPABILITIES]);
  const device = make();
  device._tiles.modelHas = () => true;
  await device._tiles.start();
  for (const cap of SHARED_CAPABILITIES) {
    assert.ok(app.capabilities[cap], cap);
    assert.equal(typeof device.listeners[cap], app.capabilities[cap].setable ? 'function' : 'undefined', cap);
  }
  // A choice on the page is a value the toilet has, and the other way round.
  for (const [cap, { values }] of Object.entries(CONFIG_TILES)) {
    if (!values) continue;
    const shown = ((driver.capabilitiesOptions[cap] || {}).values || app.capabilities[cap].values).map(({ id }) => id);
    assert.deepEqual([...shown].sort(), [...values].sort(), cap);
  }
  for (const [cap, tile] of Object.entries({ ...SESSION_TILES })) {
    const { min, max } = app.capabilities[cap];
    if (tile.on) assert.deepEqual([tile.setting.min, tile.setting.max], [0, 1], cap);
    else assert.deepEqual([tile.setting.min + tile.offset, tile.setting.max + tile.offset], [min, max], cap);
  }
});

test('the switches, sliders and pickers write the toilet\'s own numbers', async () => {
  const device = make();
  await device._tiles.start();
  const press = async (cap, value) => { device.sent.length = 0; await device.listeners[cap](value); return device.sent; };
  assert.deepEqual(await press('aqc_spray_intensity', 5), [['session', 2, 4]]);
  assert.deepEqual(await press('aqc_spray_intensity', 1), [['session', 2, 0]]);
  assert.deepEqual(await press('aqc_seat_heating', 5), [['session', 7, 5]]);
  assert.deepEqual(await press('aqc_water_temperature', 0), [['session', 6, 0]]);
  assert.deepEqual(await press('aqc_dryer_intensity', 3), [['session', 13, 2]]);
  assert.deepEqual(await press('aqc_dryer', true), [['session', 9, 1]]);
  assert.deepEqual(await press('aqc_odor', false), [['session', 0, 0]]);
  assert.deepEqual(await press('aqc_oscillation', true), [['session', 1, 1]]);
  assert.deepEqual(await press('aqc_preflush', true), [['session', 10, 1]]);
  assert.deepEqual(await press('aqc_lid_sensor_range', 1), [['common', 4, 0]]);
  assert.deepEqual(await press('aqc_light_brightness', 5), [['common', 1, 4]]);
  assert.deepEqual(await press('aqc_light_activation', 'mode_3'), [['common', 3, 2]]);
  assert.equal(device.caps.get('aqc_orientation_light'), false, 'on approach is not "on"');
  assert.deepEqual(await press('aqc_orientation_light', true), [['common', 3, 1]]);
  assert.equal(device.caps.get('aqc_light_activation'), 'mode_2');
  assert.deepEqual(await press('aqc_light_color', 'White'), [['common', 2, 6]]);
  assert.deepEqual(await press('aqc_water_hardness', 'Hard'), [['common', 0, 2]]);
  assert.deepEqual(await press('aqc_odor_run_on', true), [['common', 5, 1]]);
  assert.deepEqual(await press('aqc_lid_auto_open', true), [['common', 6, 1]]);
  assert.deepEqual(await press('aqc_lid_auto_close', false), [['common', 7, 0]]);
  // Not a value of this toilet: nothing is sent.
  device.sent.length = 0;
  await assert.rejects(() => device.listeners.aqc_light_activation('mode_4'), /error\.out_of_range/);
  assert.deepEqual(device.sent, []);
  // A Flow card writes the same settings: the tile follows.
  await P.writeConfigSetting.call(device, 'light_brightness', 0);
  assert.equal(device.caps.get('aqc_light_brightness'), 1);
  await P.writeSessionSetting.call(device, 'profile_seat_heat', 3);
  assert.equal(device.caps.get('aqc_seat_heating'), 3);
});

test('"always" writes the base settings, every profile there is, and the visit', async () => {
  const device = make({ toilet: { profiles: { 0: {}, 1: {}, 2: {}, 3: {} } } });
  await device._tiles.start();
  await device.listeners.aquaclean_odour_always(true);
  assert.deepEqual(device.sent, [['profile', 0, 0, 1], ['profile', 1, 0, 1], ['profile', 2, 0, 1], ['profile', 3, 0, 1], ['session', 0, 1]]);
  assert.equal(device.caps.get('aquaclean_odour_always'), true);
  assert.equal(device.caps.get('aqc_odor'), true);
  device.sent.length = 0;
  await device.listeners.aqc_preflush_always(false);
  assert.deepEqual(device.sent.map(row => row.slice(-2)), Array(5).fill([10, 0]));

  // Base settings that were not kept: said, and nothing else is written.
  const stubborn = make();
  stubborn.protocol.getProfileSetting = async () => 0;
  await stubborn._tiles.start();
  await assert.rejects(() => stubborn.listeners.aquaclean_odour_always(true), /error\.not_kept_profile/);
  assert.equal(stubborn.sent.length, 1);
  assert.equal(stubborn.caps.get('aquaclean_odour_always'), null);
});

test('the values of a visit are read at sit-down, again after ten seconds, every minute, and after it', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
  const device = make({ toilet: { session: { 7: 4, 2: 2, 1: 1 } } });
  const tiles = device._tiles;
  await tiles.start();
  assert.equal(tiles.isSessionReadDue(), true, 'once at the start, so the tiles are not empty');
  await tiles.refreshSession();
  assert.equal(device.caps.get('aqc_seat_heating'), 4);
  assert.equal(device.caps.get('aqc_spray_intensity'), 3);
  assert.equal(device.caps.get('aqc_oscillation'), true);
  assert.equal(tiles.isSessionReadDue(), false, 'nobody is there: not asked again');

  tiles.followState({ userIsSitting: true, ladyShowerIsRunning: false });
  assert.equal(tiles.isSessionReadDue(), true);
  await tiles.refreshSession();
  const due = ms => { t.mock.timers.tick(ms); return tiles.isSessionReadDue(); };
  assert.deepEqual([due(9000), due(1000)], [false, true], 'a profile chosen on the remote loads other values');
  await tiles.refreshSession();
  assert.deepEqual([due(59000), due(1000)], [false, true]);
  await tiles.refreshSession();

  device._statisticsDue = false;
  tiles.followState({ userIsSitting: false, ladyShowerIsRunning: false });
  assert.equal(device._statisticsDue, true, 'the counters have moved');
  assert.deepEqual([due(14000), due(1000)], [false, true]);
  await tiles.refreshSession();
  assert.equal(due(3600 * 1000), false);
  tiles.sessionChanged();
  assert.equal(due(1000), true, 'after a write to a profile');
});

test('a waiting command stops the reading between two questions, and it is taken up again', async () => {
  const device = make();
  let asked = 0;
  const get = device.protocol.getSessionSetting;
  device.protocol.getSessionSetting = async id => { asked += 1; if (asked === 3) device._controlRequestsWaiting = 1; return get(id); };
  device._tiles.seated = true;
  await device._tiles.refreshSession();
  assert.equal(asked, 3);
  assert.ok(device._tiles.sessionDueAt <= Date.now() + 5000);
});

test('the base settings are read with the other settings, whoever is waiting', async () => {
  const device = make({ toilet: { profiles: { 0: { 0: 1 } } } });
  device._idleWaiters.push(() => {});
  assert.deepEqual(await device._tiles.readBase(device.protocol), { 0: 1, 1: 0, 9: 0, 10: 0 });
});

test('a tile the toilet refuses three times comes off, and is back when it answers', async () => {
  let there = false;
  const device = make({ refuse: (kind, id) => kind === 'session' && id === 10 && !there });
  for (let i = 0; i < 3; i += 1) await device._tiles.refreshSession();
  assert.equal(device.caps.has('aqc_preflush'), false);
  assert.equal(device.caps.has('aqc_dryer'), true);
  assert.ok(!device._tiles.wantedCapabilities().includes('aqc_preflush'), 'and is not added at the next start');

  // Neither coming off nor coming back, last of all, is a reason to rebuild the order.
  device.driver = { manifest: driver };
  const before = [...device.caps.keys()];
  await P.alignCapabilityOrderToManifest.call(device);
  assert.deepEqual([...device.caps.keys()], before);
  there = true;
  await P.resetOptionalReads.call(device);
  await device._tiles.refreshSession();
  assert.equal(device.caps.get('aqc_preflush'), false);
  assert.equal(typeof device.listeners.aqc_preflush, 'function', 'and works');
  assert.equal([...device.caps.keys()].at(-1), 'aqc_preflush');
  device.removeCapability = async id => { throw new Error(`rebuilt: ${id}`); };
  await P.alignCapabilityOrderToManifest.call(device);
  assert.equal(device.store.capabilityOrderAttempt, undefined);
});

test('a tile that has a value stays, whatever the toilet says later', async () => {
  let refusing = false;
  const device = make({ refuse: () => refusing });
  await device._tiles.refreshSession();
  refusing = true;
  for (let i = 0; i < 4; i += 1) await device._tiles.refreshSession();
  assert.ok(Object.keys(SESSION_TILES).every(cap => device.caps.has(cap) || MODEL_TILES[cap]));
});

test('the oscillating Lady shower: the button starts it, and the oscillation is written once it runs', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1e12 });
  const device = make();
  const tiles = device._tiles;
  await tiles.start();
  device.caps.set('aqc_oscillation', false);
  tiles.followState({ userIsSitting: true, ladyShowerIsRunning: false });
  await device.listeners.aqc_lady_shower_oscillating();
  assert.deepEqual(device.commands, ['aquaclean_button_lady_shower']);
  assert.deepEqual(device.sent, [], 'nothing before the shower runs: the toilet would drop it');
  tiles.followState({ userIsSitting: true, ladyShowerIsRunning: true });
  t.mock.timers.tick(1400); await settle();
  assert.deepEqual(device.sent, []);
  t.mock.timers.tick(200); await settle();
  assert.deepEqual(device.sent, [['session', 1, 1]]);
  assert.equal(device.caps.get('aqc_oscillation'), true);
  // The toilet dropped it after all: written once more, and only once.
  device.session[1] = 0;
  t.mock.timers.tick(1500); await settle();
  assert.equal(device.sent.length, 2);
  device.session[1] = 0;
  t.mock.timers.tick(20000); await settle();
  assert.equal(device.sent.length, 2, 'two tries at the most');
  device.session[1] = 1;
  tiles.followState({ userIsSitting: true, ladyShowerIsRunning: false }); await settle();
  assert.deepEqual(device.sent.at(-1), ['session', 1, 0], 'it was off before, so the next shower does not oscillate');
  // Once: the next plain Lady shower has none.
  device.sent.length = 0;
  t.mock.timers.tick(20000);
  tiles.followState({ userIsSitting: true, ladyShowerIsRunning: true });
  t.mock.timers.tick(10000); await settle();
  assert.deepEqual(device.sent, []);
  // The button while it runs plain: it gets the oscillation instead of stopping.
  await device.listeners.aqc_lady_shower_oscillating();
  t.mock.timers.tick(1); await settle();
  assert.equal(device.commands.length, 1);
  assert.deepEqual(device.sent, [['session', 1, 1]]);
  // And once more: it stops.
  await device.listeners.aqc_lady_shower_oscillating();
  assert.equal(device.commands.length, 2);
  tiles.stop();
});

test('oscillation switched off by hand during the Lady shower stays off, and nothing holds the connection', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1e12 });
  const device = make();
  const run = device.runProtocolOperation;
  const warm = [];
  device.runProtocolOperation = async options => { if (/^oscillation/.test(options.taskLabel)) warm.push(options.keepWarm); return run(options); };
  const tiles = device._tiles;
  await tiles.start();
  device.caps.set('aqc_lady_oscillation', true);
  tiles.followState({ userIsSitting: true, ladyShowerIsRunning: true });
  t.mock.timers.tick(1500); await settle();
  await device.listeners.aqc_oscillation(false);
  t.mock.timers.tick(20000); await settle();
  assert.deepEqual(device.sent, [['session', 1, 1], ['session', 1, 0]]);
  assert.deepEqual(warm, [false]);
  tiles.stop();
});

test('a toilet that drops the connection on a question of the visit is still asked for its status', async () => {
  const device = make();
  device.protocol.getSessionSetting = async () => { throw lost(); };
  const polls = [];
  Object.assign(device, {
    _busy: false, _deleted: false, _lastBackgroundPollFinishedAt: 0, _nextReconnectAt: 0,
    getStatusPollIntervalMilliseconds: () => 0, isSessionReady: () => true, isUsageStatisticsDue: () => false, isFullStatusDue: () => false,
    refreshLiveStatus: async () => { polls.push('status'); return {}; }
  });
  const refresh = device._tiles.refreshSession.bind(device._tiles);
  device._tiles.refreshSession = async () => { polls.push('visit'); return refresh(); };
  device._tiles.sessionDueAt = 0;
  for (let i = 0; i < 6; i += 1) { await P.pollStatus.call(device); device._tiles.sessionDueAt = 0; }
  assert.deepEqual(polls, ['visit', 'status', 'visit', 'status', 'visit', 'status']);
  assert.equal(device.isOptionalReadEnabled('session_9'), false, 'counted, and paused after three');
});

test('"this session" lasts for the visit, "always" stays, and shows the warning', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1e12 });
  const device = make();
  const tiles = device._tiles;
  await tiles.start();
  assert.equal(device.caps.get('aqc_lady_oscillation'), false, 'a switch of this app has a value from the start');
  device.caps.set('aqc_oscillation', true);
  await device.listeners.aqc_lady_oscillation_session(true);
  device.caps.set('aqc_lady_oscillation_session', true);
  assert.deepEqual(device.warnings, [null], 'one from before a restart is cleared');
  device.warnings.length = 0;
  await device.listeners.aqc_lady_oscillation(true);
  device.caps.set('aqc_lady_oscillation', true);
  assert.deepEqual(device.warnings, ['warning.lady_oscillation\n\nwarning.lady_oscillation_keys']);
  t.mock.timers.tick(20000); await settle();
  assert.deepEqual(device.warnings, ['warning.lady_oscillation\n\nwarning.lady_oscillation_keys', null]);
  // Switched off again before that: it goes at once, and only once.
  device.warnings.length = 0;
  await device.listeners.aqc_lady_oscillation(true);
  await device.listeners.aqc_lady_oscillation(false);
  t.mock.timers.tick(20000); await settle();
  assert.deepEqual(device.warnings, ['warning.lady_oscillation\n\nwarning.lady_oscillation_keys', null]);

  tiles.followState({ userIsSitting: true, ladyShowerIsRunning: true });
  t.mock.timers.tick(1500); await settle();
  assert.deepEqual(device.sent, [['session', 1, 1]]);
  tiles.followState({ userIsSitting: true, ladyShowerIsRunning: false }); await settle();
  assert.equal(device.sent.length, 1, 'it was on before: left to the toilet, which puts it back');
  tiles.followState({ userIsSitting: false, ladyShowerIsRunning: false }); await settle();
  assert.equal(device.caps.get('aqc_lady_oscillation_session'), false);
  assert.equal(device.caps.get('aqc_lady_oscillation'), true);

  // Both off: a plain Lady shower stays plain.
  device.caps.set('aqc_lady_oscillation', false);
  device.session[1] = 0;
  tiles.followState({ userIsSitting: true, ladyShowerIsRunning: true });
  t.mock.timers.tick(10000); await settle();
  assert.equal(device.sent.length, 1);
  tiles.stop();
});

test('a shower that ends while the oscillation is on its way does not leave it on', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1e12 });
  const device = make();
  const tiles = device._tiles;
  await tiles.start();
  device.caps.set('aqc_oscillation', false);
  device.caps.set('aqc_lady_oscillation', true);
  let release;
  const set = device.protocol.setSessionSetting;
  device.protocol.setSessionSetting = async (id, value) => {
    if (value === 1) await new Promise(resolve => { release = resolve; });
    return set(id, value);
  };
  tiles.followState({ userIsSitting: true, ladyShowerIsRunning: true });
  t.mock.timers.tick(1500); await settle();
  tiles.followState({ userIsSitting: true, ladyShowerIsRunning: false });
  release(); await settle();
  assert.deepEqual(device.sent, [['session', 1, 1], ['session', 1, 0]]);
  assert.equal(device.caps.get('aqc_oscillation'), false);
  tiles.stop();
});

test('how long the uses lasted: the newest entry is the first of the list', () => {
  // As read from a Mera Comfort before and after one more visit, of 48 seconds.
  const before = [108, 49, 52, 226, 148, 81, 234, 66, 254, 227, 252, 631, 69, 106, 79, 60, 435, 50, 57, 41, 79, 14, 46, 58, 77];
  const after = [48, ...before.slice(0, -1)];
  assert.deepEqual(newestDurations(before), { last: 108, average: 140 });
  assert.deepEqual(newestDurations(after), { last: 48, average: 139 });
  // Fewer uses than places, and one that was stopped right away.
  assert.deepEqual(newestDurations([24, 30, 6, ...Array(22).fill(0)]), { last: 24, average: 20 });
  assert.deepEqual(newestDurations([0, 30, 10, ...Array(22).fill(0)]), { last: 30, average: 20 });
  assert.equal(newestDurations(Array(25).fill(0)), null);
  assert.equal(newestDurations(null), null);
});

test('the counters: hours from seconds, lengths only when the counter moved, one refusal costs one tile', async () => {
  const device = make({
    toilet: {
      counters: { 0: 5819040, 1: 5447520, 6: 2, 20: 33 },
      durations: { 0: [[47, 17, ...Array(23).fill(0)]], 1: [[11, 33, ...Array(23).fill(0)]] }
    },
    refuse: (kind, id) => (kind === 'counter' && id === 11) || (kind === 'duration' && id === 4)
  });
  const known = { 3: 2, 6: 2, 12: 22, 13: 650, 18: 1 };
  const read = await device._tiles.readStatistics(device.protocol, known);
  assert.equal(read.complete, true);
  assert.equal(read.values.aqc_stat_uptime, 1616);
  assert.equal(read.values.aqc_stat_run_time, 1513);
  assert.equal(read.values.aqc_stat_profile_1, 33);
  assert.equal(read.values.aqc_stat_dryer, 22, 'from the read that was made already');
  assert.deepEqual([read.values.aqc_stat_last_shower, read.values.aqc_stat_avg_shower], [47, 32]);
  assert.deepEqual([read.values.aqc_stat_last_lady, read.values.aqc_stat_avg_lady], [11, 22]);
  assert.equal(read.values.aqc_stat_lady_oscillation, undefined);
  assert.equal(read.values.aqc_stat_avg_sitting, undefined);
  await device._tiles.showStatistics(read.values);
  assert.equal(device.caps.get('aqc_stat_uptime'), 1616);

  let asked = 0;
  device.protocol.getStatisticDurations = async timer => { if (timer !== 4) asked += 1; throw refusal(); };
  await device._tiles.readStatistics(device.protocol, known);
  assert.equal(asked, 0, 'no visit since: the lists are the same');
  assert.deepEqual(Object.keys(COUNTER_TILES).concat(Object.keys(DURATION_TILES)).filter(cap => !READ_NAMES[cap]), []);
});

test('a link that drops in a row of questions ends it without an error, and the next poll judges', async () => {
  const device = make();
  device.protocol.getStatisticCounter = async () => { throw lost(); };
  const read = await device._tiles.readStatistics(device.protocol, {});
  assert.deepEqual(read, { complete: false, values: {} });
  assert.equal(device.store.optionalReads, undefined);
  await P.settleOptionalReadsThatThrew.call(device, true);
  assert.equal(Object.keys(device.store.optionalReads).length, 1);
});

test('the list of durations on the wire: timer and page, 25 little-endian numbers', async () => {
  const asked = [];
  let result = Buffer.alloc(50);
  result.writeUInt16LE(300, 2);
  const protocol = Object.create(AquaCleanProtocol.prototype);
  protocol.request = async request => { asked.push(request); return { result }; };
  const page = await protocol.getStatisticDurations(4, 3, { timeoutMs: 9 });
  assert.deepEqual([asked[0].context, asked[0].procedure, [...asked[0].args], asked[0].timeoutMs], [1, 0x4b, [4, 3], 9]);
  assert.deepEqual([page.length, page[0], page[1]], [25, 0, 300]);
  result = Buffer.alloc(3);
  assert.equal(await protocol.getStatisticDurations(4, 9), null);
  await assert.rejects(() => protocol.getStatisticDurations(4, 256), RangeError);
});

test('the page "Users and profiles": the levels of the tiles, one write per change', async () => {
  const device = make({ toilet: { profiles: { 0: { 7: 3 }, 1: { 2: 4, 0: 1 } } } });
  const one = await P.readProfile.call(device, 1);
  assert.equal(one.profile, 1);
  assert.equal(one.settings.length, 13);
  const of = id => one.settings.find(setting => setting.id === id);
  assert.deepEqual([of('profile_anal_pressure').value, of('profile_anal_pressure').min, of('profile_anal_pressure').max], [5, 1, 5]);
  assert.deepEqual([of('profile_seat_heat').value, of('profile_seat_heat').min], [0, 0]);
  assert.equal(of('profile_odour_extraction').value, true);
  assert.equal(of('profile_odour_extraction').label, 'Luktavsug');
  assert.equal(P.getViewedProfileId.call(device), 1, 'the page opens with it the next time');
  assert.equal(P.getEditProfileId.call(device), 0, 'an older Flow card still means the same profile');
  assert.deepEqual((await P.readProfile.call(device, 4)).settings, [], 'the toilet does not have it');

  await P.writeProfile.call(device, { profile: 1, setting: 'profile_anal_pressure', value: 1 });
  await P.writeProfile.call(device, { profile: 0, setting: 'profile_odour_extraction', value: true });
  assert.deepEqual(device.sent, [['profile', 1, 2, 0], ['profile', 0, 0, 1]]);
  assert.equal(device.caps.get('aquaclean_odour_always'), true, 'the base settings are what that tile shows');
  for (const change of [{ profile: 7, setting: 'profile_seat_heat', value: 1 }, { profile: 0, setting: 'light_mode', value: 1 }, {}]) {
    await assert.rejects(() => P.writeProfile.call(device, change), /error\.unknown_setting/);
  }
  await assert.rejects(() => P.writeProfile.call(device, { profile: 0, setting: 'profile_seat_heat', value: 6 }), /error\.out_of_range/);
  assert.equal(device.sent.length, 2);
  // An older Flow card: the profile of the setting that went away, else the base settings.
  const older = make({ settings: { edit_profile: '2' } });
  await P.keepFlowProfile.call(older);
  delete older.settings.edit_profile;
  await P.readProfile.call(older, 1);
  await P.keepFlowProfile.call(older);
  assert.equal(P.getEditProfileId.call(older), 2);
  assert.equal(P.getViewedProfileId.call(older), 1);
  assert.equal(P.getEditProfileId.call(make({ settings: { edit_profile: '2' } })), 2);
  assert.equal(P.getEditProfileId.call(make()), 0);
});

test('"Last saved" has the time on the tile and the rest on the status page', async () => {
  const device = make();
  await P.noteSettingSaved.call(device, 'profile_seat_heat', 3, 1);
  assert.match(device.caps.get('aquaclean_last_setting_write'), /^\d{1,2}\. \S+, \d{2}:\d{2}$/);
  assert.match(device.store.lastSettingWrite, /^setting\.profile_seat_heat: 3 \(state\.profile 1\), \d/);
  // The long text of an earlier version.
  const old = make();
  old.caps.set('aquaclean_last_setting_write', 'Demomodus: på, lagret 19:00');
  await P.shortenLastWrite.call(old);
  assert.equal(old.caps.get('aquaclean_last_setting_write'), null);
  assert.equal(old.store.lastSettingWrite, 'Demomodus: på, lagret 19:00');
});

test('what the toilet says about itself is on the tiles; a dash is no value', async () => {
  const device = make();
  await P.applyDeviceInformation.call(device, {
    descale: { numberOfDescaleCycles: 7, showerCyclesUntilConfirmation: 1, lastDescaleAt: 1735689600 }, filter: null,
    information: { identification: { description: 'AquaClean Mera Comfort', serialNumber: 'X1', sapNumber: null } }
  });
  assert.deepEqual(['aqc_descaling_count', 'aqc_showers_until_unlock', 'aqc_model', 'aqc_serial', 'aqc_article']
    .map(cap => device.caps.get(cap)), [7, 1, 'AquaClean Mera Comfort', 'X1', null]);
  assert.match(device.caps.get('aqc_last_descaling'), /2025/);
});

test('an odour extraction started by hand before a visit is not taken to stop with it', async () => {
  const TOGGLE = { code: 12 };
  const device = make({ settings: { odour_run_on_seconds: 0 } });
  device._optimisticStateUntil = new Map();
  device.setStatusCapabilityValue = async (id, value) => { device.caps.set(id, value); };
  const tile = 'aquaclean_odour_extraction_running';
  device.caps.set('aquaclean_user_sitting', false);
  await P.applyOptimisticCommandState.call(device, TOGGLE);
  assert.equal(device.caps.get(tile), true);
  await P.applyAutomaticOdourState.call(device, true, false);
  await P.applyAutomaticOdourState.call(device, false, true);
  assert.equal(device.caps.get(tile), true, 'the fan runs on, and the next press stops it');
  await P.applyOptimisticCommandState.call(device, TOGGLE);
  assert.equal(device.caps.get(tile), false);
  // The visit after that is an ordinary one.
  await P.applyAutomaticOdourState.call(device, true, false);
  assert.equal(device.caps.get(tile), true);
  await P.applyAutomaticOdourState.call(device, false, true);
  assert.equal(device.caps.get(tile), false);
});

test('Stop is for the showers and the dryer: the odor extraction goes on', async () => {
  const device = make();
  device._optimisticStateUntil = new Map();
  device.setStatusCapabilityValue = async (id, value) => { device.caps.set(id, value); };
  const running = ['aquaclean_anal_shower_running', 'aquaclean_lady_shower_running', 'aquaclean_odour_extraction_running'];
  for (const id of running) device.caps.set(id, true);
  device._odourByHand = true;
  await P.applyOptimisticCommandState.call(device, { code: 3 });
  assert.deepEqual(running.map((id) => device.caps.get(id)), [false, false, true]);
  assert.equal(device._odourByHand, true, 'and it is still the one started by hand');
  const hint = app.flow.actions.find(({ id }) => id === 'aquaclean_action_stop').hint;
  assert.equal(hint.no, 'Stopper analdusjen eller ladydusjen, og tørkeren.');
  assert.equal(Object.keys(hint).length, 13);
  assert.ok(!/odou?r/i.test(hint.en));
});

test('with the run-on of the toilet switched off the odour extraction stops with the visit', async () => {
  const tile = 'aquaclean_odour_extraction_running';
  const visit = async (runOn) => {
    const device = make({ settings: { odour_run_on_seconds: 120 } });
    const timers = [];
    device.homey.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
    device.homey.clearTimeout = () => {};
    device.setStatusCapabilityValue = async (id, value) => { device.caps.set(id, value); };
    device.caps.set('aqc_odor_run_on', runOn);
    await P.applyAutomaticOdourState.call(device, true, false);
    assert.equal(device.caps.get(tile), true);
    await P.applyAutomaticOdourState.call(device, false, true);
    // The polls after it set no second timer.
    await P.applyAutomaticOdourState.call(device, false, false);
    return { on: device.caps.get(tile), timers: timers.map(({ ms }) => ms) };
  };
  assert.deepEqual(await visit(false), { on: false, timers: [] });
  assert.deepEqual(await visit(true), { on: true, timers: [120000] });
  assert.deepEqual(await visit(null), { on: true, timers: [120000] }, 'not read yet: the run-on is assumed');
});

test('an odour extraction that was on when the app stopped does not stay on until the next visit', async () => {
  const tile = 'aquaclean_odour_extraction_running';
  const device = make({ settings: { odour_run_on_seconds: 120 } });
  const timers = [];
  device.homey.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  device.homey.clearTimeout = () => {};
  device.setStatusCapabilityValue = async (id, value) => { device.caps.set(id, value); };
  device.caps.set(tile, true);
  device.caps.set('aquaclean_user_sitting', false);
  await P.applyAutomaticOdourState.call(device, false, false);
  await P.applyAutomaticOdourState.call(device, false, false);
  assert.deepEqual(timers.map(({ ms }) => ms), [120000]);
  timers[0].fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(device.caps.get(tile), false);
});

test('the page "Users and profiles" names every setting in the language of the Homey', async () => {
  const names = {};
  for (const language of ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar']) {
    const device = make();
    device._language = language;
    names[language] = (await P.readProfile.call(device, 1)).settings.map(({ label }) => label);
    assert.equal(names[language].length, 13, language);
    assert.ok(names[language].every(label => typeof label === 'string' && label.trim()), language);
  }
  assert.ok(names.ar.every(label => /[\u0600-\u06ff]/.test(label) && !/[a-zæøå]{3}/i.test(label)), names.ar.join(', '));
  assert.ok(names.ru.every(label => /[\u0400-\u04ff]/.test(label)), names.ru.join(', '));
  assert.ok(names.ko.every(label => /[\uac00-\ud7af]/.test(label)), names.ko.join(', '));
  for (const language of ['nl', 'de', 'fr', 'it', 'es', 'pl', 'sv']) {
    assert.ok(names[language].filter((label, i) => label === names.no[i]).length <= 2, `${language}: ${names[language].join(', ')}`);
  }
});

// ---- what only some models have ---------------------------------------------------------------

const ofModel = device => Object.keys(MODEL_TILES).filter(cap => device.caps.has(cap));
const FLUSH = 'aqc_flush';
const SEAT = 'aqc_seat_heating_on';
const SEAT_ALWAYS = 'aqc_seat_heating_always';

test('flush, seat heating, WC water heating and accessibility mode are there only on a model that has them', async () => {
  const expected = {
    '146.21x.xx.1': ['aqc_seat_heating_on', 'aqc_seat_heating_always'], // the Mera Comfort: by its level; no flush without the module
    '146.20x.xx.1': [],
    '146.24x.xx.1': ['aqc_accessibility'],
    '146.27x.xx.1': ['aqc_seat_heating_on', 'aqc_seat_heating_always', 'aqc_wc_water_heating', 'aqc_wc_water_heating_always'],
    '146.31x.xx.1': ['aqc_seat_heating_on', 'aqc_seat_heating_always', 'aqc_wc_water_heating', 'aqc_wc_water_heating_always'],
    '146.07x.xx.1': ['aqc_wc_water_heating', 'aqc_wc_water_heating_always'],
    '999.99': []
  };
  for (const [article, caps] of Object.entries(expected)) {
    // As paired: Homey gives the device everything in the manifest.
    const device = make();
    await device._tiles.start();
    assert.deepEqual(ofModel(device), [], 'not before the model is known');
    const { values } = await P.readModelSettings.call(device, device.protocol, { identification: { sapNumber: article } });
    assert.equal('accessibility_mode' in values, article.startsWith('146.24'), article);
    await device._tiles.fitToModel();
    assert.deepEqual(ofModel(device), caps, article);
    for (const cap of caps) assert.equal(typeof device.listeners[cap], 'function', cap);
    // The value the tile "Article number" keeps is enough after a restart of the app.
    device.caps.set('aqc_article', article);
    device._tiles = P.createTiles.call(device);
    await device._tiles.start();
    assert.deepEqual(ofModel(device), caps, `${article}, restarted`);
    assert.deepEqual(device.errors, []);
  }
});

test('the flush button comes with the module, stays while the toilet is silent and goes with the module', async () => {
  const toilet = { flushModule: true };
  let silent = false;
  const device = make({ toilet, refuse: kind => kind === 'module' && silent });
  const read = async () => {
    await P.readModelSettings.call(device, device.protocol, { identification: { sapNumber: '146.21x.xx.1' } });
    await device._tiles.fitToModel();
  };
  await device._tiles.start();
  await read();
  assert.deepEqual(ofModel(device), [FLUSH, SEAT, SEAT_ALWAYS]);
  await device.listeners[FLUSH](true);
  assert.deepEqual(device.commands, [FLUSH]);
  device.caps.set('aqc_article', '146.21x.xx.1');
  device._tiles = P.createTiles.call(device);
  await device._tiles.start();
  assert.deepEqual(ofModel(device), [FLUSH, SEAT, SEAT_ALWAYS], 'kept over a restart');
  silent = true;
  await read();
  assert.deepEqual(ofModel(device), [FLUSH, SEAT, SEAT_ALWAYS], 'no answer is no news');
  silent = false;
  toilet.flushModule = false;
  await read();
  assert.deepEqual(ofModel(device), [SEAT, SEAT_ALWAYS]);
  // A model that cannot have one is not asked.
  const tuma = make({ toilet: { flushModule: true } });
  await P.readModelSettings.call(tuma, tuma.protocol, { identification: { sapNumber: '146.27x.xx.1' } });
  assert.deepEqual(tuma.asked, []);
});

test('the switches of the other models are read and written with their own numbers', async () => {
  const tuma = make({ toilet: { session: { 11: 1, 12: 0 } } });
  tuma._tiles.knowModel('146.27x.xx.1');
  await tuma._tiles.start();
  const { values } = await tuma._tiles.readSession(tuma.protocol);
  await tuma._tiles.showSession(values);
  assert.deepEqual([tuma.caps.get('aqc_seat_heating_on'), tuma.caps.get('aqc_wc_water_heating')], [true, false]);
  await tuma.listeners.aqc_seat_heating_on(false);
  await tuma.listeners.aqc_wc_water_heating(true);
  assert.deepEqual(tuma.sent, [['session', 11, 0], ['session', 12, 1]]);
  const mera = make();
  mera._tiles.knowModel('146.24x.xx.1');
  await mera._tiles.start();
  await mera.listeners.aqc_accessibility(true);
  assert.deepEqual(mera.sent, [['common', 12, 1]]);
  assert.equal(mera.caps.get('aqc_accessibility'), true);
  const comfort = make();
  comfort._tiles.knowModel('146.21x.xx.1');
  const read = await comfort._tiles.readSession(comfort.protocol);
  assert.ok(!('11' in read.values) && !('12' in read.values), 'not asked of a model without them');
});

test('the connected modules: status 0x64, bit 0; -1 and another parameter are no module', async () => {
  const answer = (id, value) => {
    const result = Buffer.alloc(6);
    result[0] = 1;
    result[1] = id;
    result.writeUInt32LE(value, 2);
    const requests = [];
    const protocol = Object.create(AquaCleanProtocol.prototype);
    protocol.request = async request => { requests.push(request); return { result }; };
    return { protocol, requests };
  };
  for (const [value, has] of [[0, false], [1, true], [2, false], [3, true], [0xffffffff, false]]) {
    const { protocol, requests } = answer(0x64, value);
    assert.equal(await protocol.hasFlushModule({ timeoutMs: 2500 }), has, String(value));
    assert.deepEqual([requests[0].procedure, requests[0].timeoutMs, ...requests[0].args.subarray(0, 3)], [0x0d, 2500, 1, 0x64, 0]);
  }
  await assert.rejects(answer(0, 1).protocol.hasFlushModule(), { code: 'AQUACLEAN_UNEXPECTED_ANSWER' });
});

test('seat heating on a Mera Comfort: the switch is the level, and on goes back to the last one', async () => {
  const device = make({ toilet: { session: { 7: 5 } } });
  device._tiles.knowModel('146.21x.xx.1');
  await device._tiles.start();
  const read = async () => {
    const { values } = await device._tiles.readSession(device.protocol);
    assert.ok(!('11' in values), 'the switch of a Tuma is not asked for');
    await device._tiles.showSession(values);
    return [device.caps.get(SEAT), device.caps.get('aqc_seat_heating')];
  };
  const press = async (cap, value) => { device.sent.length = 0; await device.listeners[cap](value); return device.sent; };
  assert.deepEqual(await read(), [true, 5]);
  assert.deepEqual(await press(SEAT, false), [['session', 7, 0]]);
  assert.deepEqual([device.caps.get(SEAT), device.caps.get('aqc_seat_heating')], [false, 0]);
  assert.deepEqual(await read(), [false, 0]);
  assert.deepEqual(await press(SEAT, true), [['session', 7, 5]]);
  assert.deepEqual([device.caps.get(SEAT), device.caps.get('aqc_seat_heating')], [true, 5]);
  // The slider moves the switch, and what on means.
  await press('aqc_seat_heating', 2);
  await press('aqc_seat_heating', 0);
  assert.equal(device.caps.get(SEAT), false);
  // Over a restart of the app as well, and shown before the toilet is asked.
  device.caps.set('aqc_article', '146.21x.xx.1');
  device.caps.set(SEAT, null);
  device._tiles = P.createTiles.call(device);
  await device._tiles.start();
  assert.equal(device.caps.get(SEAT), false);
  assert.deepEqual(await press(SEAT, true), [['session', 7, 2]]);
  // No level ever seen but 0: the middle one.
  const cold = make();
  cold._tiles.knowModel('146.21x.xx.1');
  await cold._tiles.start();
  await cold.listeners[SEAT](true);
  assert.deepEqual(cold.sent, [['session', 7, 3]]);
  assert.deepEqual([...device.errors, ...cold.errors], []);
});

test('the odour status follows the switch of the visit: off stays off, and off during a visit has no run-on', async () => {
  const RUNNING = 'aquaclean_odour_extraction_running';
  const start = async (session, values = {}, settings = {}) => {
    const device = make({ toilet: { session }, settings: { odour_run_on_seconds: 0.05, ...settings } });
    const changes = [];
    for (const [cap, value] of Object.entries({ [RUNNING]: false, aquaclean_user_sitting: false, aqc_odor_run_on: true, ...values })) device.caps.set(cap, value);
    device._optimisticStateUntil = new Map();
    device._sessionOdourVisit = null;
    device.setStatusCapabilityValue = async (id, value) => {
      if (id === RUNNING && device.caps.get(id) !== value) changes.push(value);
      device.caps.set(id, value);
    };
    await device._tiles.start();
    const seat = async on => {
      const state = { userIsSitting: on, sessionOdourDeferred: on && device.caps.get('aquaclean_user_sitting') !== true };
      const satDown = state.sessionOdourDeferred;
      await P.applyLiveState.call(device, state);
      await P.followSessionOdourExtraction.call(device, { protocol: device.protocol }, state, satDown);
    };
    const read = async () => device._tiles.showSession((await device._tiles.readSession(device.protocol)).values);
    return { device, changes, seat, read };
  };
  const runOn = () => new Promise(resolve => setTimeout(resolve, 90));

  // Off when they sit down: never on, and nothing after the visit.
  let v = await start({ 0: 0 });
  await v.seat(true);
  await v.read();
  await v.seat(false);
  await runOn();
  assert.deepEqual(v.changes, []);

  // On, off, on again with the tile, and the run-on after the visit.
  v = await start({ 0: 1 });
  await v.seat(true);
  await v.read();
  assert.deepEqual(v.changes, [true]);
  await v.device.listeners.aqc_odor(false);
  assert.deepEqual(v.changes, [true, false], 'at once');
  await v.read();
  await v.device.listeners.aqc_odor(true);
  assert.deepEqual(v.changes, [true, false, true]);
  await v.seat(false);
  assert.equal(v.device.caps.get(RUNNING), true, 'the run-on');
  await runOn();
  assert.deepEqual(v.changes, [true, false, true, false]);
  // Between visits the switch says nothing about the fan.
  await v.device.listeners.aqc_odor(false);
  await v.device.listeners.aqc_odor(true);
  assert.equal(v.changes.length, 4);

  // Switched off and then up: no run-on, though the toilet's own is on.
  v = await start({ 0: 1 });
  await v.seat(true);
  await v.device.listeners.aqc_odor(false);
  await v.seat(false);
  await runOn();
  assert.deepEqual(v.changes, [true, false]);

  // A new visit without odour extraction during the run-on of the last: it runs out.
  v = await start({ 0: 1 });
  await v.seat(true);
  await v.seat(false);
  v.device.session[0] = 0;
  await v.seat(true);
  assert.deepEqual(v.changes, [true]);
  await runOn();
  assert.deepEqual(v.changes, [true, false]);
  // And one with it keeps the fan going, past the end of that run-on.
  v = await start({ 0: 1 });
  await v.seat(true);
  await v.seat(false);
  await v.seat(true);
  await runOn();
  assert.deepEqual(v.changes, [true]);

  // The app started during the visit: a value that is no news leaves the status, a switch does not.
  v = await start({ 0: 1 }, { aquaclean_user_sitting: true, aqc_odor: true, [RUNNING]: true });
  await v.read();
  assert.deepEqual(v.changes, []);
  await v.device.listeners.aqc_odor(false);
  assert.deepEqual(v.changes, [false]);

  // Tracking switched off in the settings: left alone.
  v = await start({ 0: 1 }, {}, { odour_auto_tracking: false });
  await v.seat(true);
  await v.device.listeners.aqc_odor(false);
  await v.device.listeners.aqc_odor(true);
  assert.deepEqual(v.changes, []);
  assert.deepEqual(v.device.errors, []);
});

// ---- the oscillating Lady shower per profile ----------------------------------------------------

/** A proxy with the wish of some profiles, on a toilet whose profile counters can be moved. */
async function perProfile(t, wish) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1e12 });
  const counters = { 20: 12, 21: 11, 22: 9, 23: 8 };
  const device = make({ toilet: { counters }, store: { ladyOscillationProfiles: wish } });
  const tiles = device._tiles;
  await tiles.start();
  device.caps.set('aqc_oscillation', false);
  const read = () => tiles.readStatistics(device.protocol, {});
  const sit = async () => { tiles.followState({ userIsSitting: true, ladyShowerIsRunning: false }); await tiles.refreshSession(); };
  const leave = async () => { tiles.followState({ userIsSitting: false, ladyShowerIsRunning: false }); await read(); };
  /** What a Lady shower writes to the oscillation, without putting it back at the end. */
  const shower = async () => {
    device.session[1] = 0; device.sent.length = 0;
    tiles.followState({ userIsSitting: true, ladyShowerIsRunning: true });
    for (let i = 0; i < 4; i += 1) { t.mock.timers.tick(1500); await settle(); }
    const out = [...device.sent];
    tiles.followState({ userIsSitting: true, ladyShowerIsRunning: false }); await settle();
    return out;
  };
  return { device, tiles, counters, read, sit, leave, shower };
}
const ON = [['session', 1, 1]];

test('per profile: the profile whose counter went up is the one in use, until the visit is over', async t => {
  const { tiles, counters, read, sit, leave, shower } = await perProfile(t, { 2: true });
  await read();
  await sit();
  assert.deepEqual(await shower(), [], 'no profile chosen: the base settings');
  counters[21] += 1; // the key of profile 2, during the visit
  assert.deepEqual(await shower(), ON);
  assert.deepEqual(await shower(), ON, 'and the next one of the same visit');
  counters[20] += 1;
  assert.deepEqual(await shower(), [], 'profile 1 now');
  counters[21] += 1;
  await leave();
  await sit();
  assert.deepEqual(await shower(), [], 'the next visit starts with the base settings again');
  await leave();
  counters[21] += 1; // chosen before sitting down
  await sit();
  assert.deepEqual(await shower(), ON);
  tiles.stop();
});

test('per profile: the base settings, and what is not known is not guessed', async t => {
  const { device, tiles, counters, read, sit, shower } = await perProfile(t, { 0: true, 2: true });
  tiles.followState({ userIsSitting: true, ladyShowerIsRunning: false });
  assert.deepEqual(await shower(), [], 'the app started in the middle of a visit: any profile it can be');
  tiles.followState({ userIsSitting: false, ladyShowerIsRunning: false });
  await read();
  await sit();
  assert.deepEqual(await shower(), ON, 'the base settings');
  counters[21] += 1; counters[22] += 1;
  assert.deepEqual(await shower(), [], 'two chosen between two readings: 3 can be the last');
  counters[21] += 1;
  assert.deepEqual(await shower(), ON);
  // A toilet that does not give the counters.
  device.protocol.getStatisticCounter = async () => { throw refusal(); };
  assert.deepEqual(await shower(), ON, 'the last that was known');
  // With all of them on there is nothing to ask.
  for (const profile of [1, 3, 4]) await tiles.setLadyInProfile(profile, true);
  let asked = 0;
  device.protocol.getStatisticCounter = async () => { asked += 1; throw refusal(); };
  assert.deepEqual(await shower(), ON);
  assert.equal(asked, 0);
  tiles.stop();
});

test('per profile: nobody who has not set it is asked anything more', async t => {
  const { device, tiles, sit, shower } = await perProfile(t, undefined);
  let asked = 0;
  device.protocol.getStatisticCounter = async () => { asked += 1; return { value: 0 }; };
  await sit();
  assert.deepEqual(await shower(), []);
  assert.equal(asked, 0);
  tiles.stop();
});

test('per profile: the button and the switches work while the profile is being asked for', async t => {
  const { device, tiles, read, sit } = await perProfile(t, { 2: true });
  await read();
  await sit();
  device.sent.length = 0;
  tiles.followState({ userIsSitting: true, ladyShowerIsRunning: true });
  await device.listeners.aqc_lady_shower_oscillating();
  t.mock.timers.tick(1); await settle();
  assert.deepEqual([device.sent, device.commands], [ON, []], 'it gets the oscillation, it does not stop');
  tiles.stop();
});

test('per profile: the page and the Flow card keep it in the app, with the warning', async () => {
  const device = make();
  const of = (n) => P.readProfile.call(device, n).then(({ settings }) => settings.find(({ id }) => id === 'profile_lady_oscillation'));
  assert.deepEqual(await of(3), { id: 'profile_lady_oscillation', kind: 'switch', label: 'Oscillerende ladydusj', value: false });
  await P.writeProfile.call(device, { profile: 3, setting: 'profile_lady_oscillation', value: true });
  await P.writeConfigSetting.call(device, 'profile_lady_oscillation', true, 0);
  assert.deepEqual(device.store.ladyOscillationProfiles, { 0: true, 3: true });
  assert.equal((await of(3)).value, true);
  assert.equal((await of(1)).value, false);
  assert.deepEqual(device.sent, [], 'nothing of it goes to the toilet');
  assert.equal(device.warnings.filter(Boolean).length, 2);
  device._tiles.stop();
  await assert.rejects(() => P.writeProfile.call(device, { profile: 9, setting: 'profile_lady_oscillation', value: true }), /error\.unknown_setting/);
  const card = app.flow.actions.find(({ id }) => id === 'aquaclean_action_set_profile_switch');
  assert.ok(card.args.find(({ name }) => name === 'setting').values.some(({ id }) => id === 'profile_lady_oscillation'));
});

test('"Lady shower oscillating": the arrow keys are seen while it runs, and only then is the toilet asked', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1e12 });
  const ACTIVE = 'aqc_lady_oscillation_active';
  const device = make({ toilet: { session: { 1: 1 } } });
  let asked = 0;
  const session = { ready: true, protocol: { ...device.protocol, getSessionSetting: async id => { assert.equal(id, 1); asked += 1; return device.session[1]; } } };
  const tiles = device._tiles;
  await tiles.start();
  const status = async running => {
    tiles.followState({ userIsSitting: true, ladyShowerIsRunning: running });
    await tiles.readOscillates(session); await settle();
  };
  await status(false);
  assert.equal(device.caps.get(ACTIVE), null, 'no value before the toilet has answered for the oscillation');
  device.caps.set('aqc_oscillation', true);
  await status(false);
  assert.equal(device.caps.get(ACTIVE), false);
  await status(true);
  assert.deepEqual([device.caps.get(ACTIVE), asked], [false, 0], 'still the value of before the start');
  device.session[1] = 0;
  t.mock.timers.tick(2500); await status(true);
  assert.deepEqual([device.caps.get(ACTIVE), asked], [false, 1]);
  device.session[1] = 1; // both arrow keys
  t.mock.timers.tick(2500); await status(true);
  assert.equal(asked, 1, 'not at every status');
  t.mock.timers.tick(2500); await status(true);
  assert.deepEqual([device.caps.get(ACTIVE), asked], [true, 2]);
  // Switched in Homey: at once.
  await device.listeners.aqc_oscillation(false);
  assert.equal(device.caps.get(ACTIVE), false);
  await device.listeners.aqc_oscillation(true);
  assert.equal(device.caps.get(ACTIVE), true);
  // A command that waits for the connection goes first.
  device._controlRequestsWaiting = 1;
  t.mock.timers.tick(10000); await status(true);
  assert.equal(asked, 2);
  device._controlRequestsWaiting = 0;
  await status(false);
  assert.deepEqual([device.caps.get(ACTIVE), asked], [false, 2]);
  assert.deepEqual(device.errors, []);
  tiles.stop();
});

test('"Lady shower oscillating" is on as soon as this app has switched the oscillation on, and goes with a toilet without it', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1e12 });
  const ACTIVE = 'aqc_lady_oscillation_active';
  const device = make();
  await device._tiles.start();
  device.caps.set('aqc_oscillation', false);
  device.caps.set('aqc_lady_oscillation', true);
  device._tiles.followState({ userIsSitting: true, ladyShowerIsRunning: true });
  t.mock.timers.tick(1500); await settle();
  assert.equal(device.caps.get(ACTIVE), true);
  device._tiles.stop();

  const without = make({ refuse: (kind, id) => kind === 'session' && id === 1 });
  await without._tiles.start();
  for (let i = 0; i < 3; i += 1) {
    without._tiles.followState({ userIsSitting: true, ladyShowerIsRunning: false });
    await without._tiles.refreshSession();
  }
  assert.equal(without.hasCapability('aqc_oscillation'), false);
  assert.equal(without.hasCapability(ACTIVE), false);
  without._tiles.stop();
});

test('"Anal shower oscillating": from the start of the shower, and the arrow keys are seen while it runs', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1e12 });
  const ANAL = 'aqc_anal_oscillation_active';
  const LADY = 'aqc_lady_oscillation_active';
  const device = make({ toilet: { session: { 1: 1 } } });
  let asked = 0;
  const session = { ready: true, protocol: { ...device.protocol, getSessionSetting: async id => { assert.equal(id, 1); asked += 1; return device.session[1]; } } };
  const tiles = device._tiles;
  await tiles.start();
  device.caps.set('aqc_oscillation', true);
  const status = async (anal, lady = false) => {
    tiles.followState({ userIsSitting: true, analShowerIsRunning: anal, ladyShowerIsRunning: lady });
    await tiles.readOscillates(session); await settle();
  };
  const shown = () => [device.caps.get(ANAL), device.caps.get(LADY), device.caps.get('aqc_oscillation')];
  await status(false);
  assert.deepEqual([...shown(), asked], [false, false, true, 0]);
  await status(true);
  assert.deepEqual([...shown(), asked], [true, false, true, 1]);
  device.session[1] = 0; // both arrow keys
  t.mock.timers.tick(5000); await status(true);
  assert.deepEqual([...shown(), asked], [false, false, false, 2], 'the switch follows as well');
  await device.listeners.aqc_oscillation(true);
  assert.equal(device.caps.get(ANAL), true);
  await status(false);
  assert.equal(device.caps.get(ANAL), false);
  // The Lady shower lights its own tile only.
  await status(false, true);
  t.mock.timers.tick(5000); await status(false, true);
  assert.deepEqual([device.caps.get(ANAL), device.caps.get(LADY)], [false, true]);
  assert.deepEqual(device.errors, []);
  tiles.stop();
});

test('a new device gets the sensors in the order of the page, and one that has them otherwise is left alone', async () => {
  const { displayOrder, TILE_ORDER } = require('../drivers/mera_comfort/tiles');
  const manifest = driver.capabilities;
  const now = displayOrder(manifest);
  assert.deepEqual([...now].sort(), [...manifest].sort());
  assert.equal(new Set(TILE_ORDER).size, TILE_ORDER.length);
  const at = now.indexOf('aquaclean_user_sitting');
  assert.deepEqual(now.slice(at, at + TILE_ORDER.length), [...TILE_ORDER], 'every one of them is in the manifest');
  const others = ids => ids.filter(id => !TILE_ORDER.includes(id));
  assert.deepEqual(others(now), others(manifest), 'the rest keeps its place');
  assert.deepEqual(displayOrder(['a', 'b']), ['a', 'b']);
  // Every sensor has a place: a new one left out would end up below the switches.
  const definitions = require('../app.json').capabilities;
  const sensors = manifest.filter(id => id === 'alarm_problem' || (definitions[id] && definitions[id].uiComponent === 'sensor'));
  assert.deepEqual(sensors.filter(id => !TILE_ORDER.includes(id)), []);

  // The order of before, the new one, and the sensors put last: nothing is taken off for any.
  for (const order of [manifest, now, [...others(manifest), ...TILE_ORDER]]) {
    const device = make();
    const removed = [];
    device.driver = { manifest: driver };
    device.getCapabilities = () => [...order];
    device.removeCapability = async id => { removed.push(id); };
    device.addCapability = async () => {};
    await P.alignCapabilityOrderToManifest.call(device);
    assert.deepEqual(removed, []);
  }

  // A rebuild that is needed for something else puts them in the new order.
  const device = make();
  let list = [...manifest.filter(id => id !== 'aquaclean_error_code'), 'aquaclean_error_code'];
  device.driver = { manifest: driver };
  device.getCapabilities = () => [...list];
  device.removeCapability = async id => { list = list.filter(item => item !== id); };
  device.addCapability = async id => { list.push(id); };
  await P.alignCapabilityOrderToManifest.call(device);
  assert.deepEqual(list, now);
});

test('the alarm of Homey is called a toilet fault, in every language and on every device type', () => {
  const app = require('../app.json');
  const langs = Object.keys(app.name);
  assert.equal(langs.length, 13);
  for (const entry of app.drivers.filter(({ capabilities }) => capabilities.includes('alarm_problem'))) {
    const { title } = entry.capabilitiesOptions.alarm_problem;
    assert.deepEqual(Object.keys(title).sort(), [...langs].sort(), entry.id);
    assert.equal(title.no, 'Feil på toalettet');
    assert.deepEqual(title, driver.capabilitiesOptions.alarm_problem.title, entry.id);
  }
});

test('what runs at the toilet says it in the same words on every tile, and all the names are built alike', () => {
  const manifest = require('../app.json');
  const RUNNING = {
    mera_comfort: ['aquaclean_anal_shower_running', 'aquaclean_lady_shower_running', 'aqc_anal_oscillation_active', 'aqc_lady_oscillation_active', 'aquaclean_dryer_running', 'aquaclean_odour_extraction_running'],
    bridge: ['aqc_shower_active', 'aqc_lady_shower_active', 'aqc_anal_oscillation_active', 'aqc_lady_oscillation_active', 'aqc_dryer_active', 'aqc_odor_running'],
  };
  for (const driver of manifest.drivers) {
    const [first] = RUNNING[driver.id];
    const words = driver.capabilitiesOptions[first];
    assert.deepEqual([words.titleTrue.no, words.titleFalse.no], ['Pågår', 'Av']);
    assert.equal(Object.keys(words.titleTrue).length, 13);
    for (const cap of RUNNING[driver.id]) {
      const options = { ...manifest.capabilities[cap], ...driver.capabilitiesOptions[cap] };
      assert.deepEqual([options.titleTrue, options.titleFalse], [words.titleTrue, words.titleFalse], `${driver.id} ${cap}`);
      assert.match(options.insightsTitleTrue.no, / pågår$/, cap);
      assert.match(options.insightsTitleFalse.no, / av$/, cap);
      assert.equal(Object.keys(options.insightsTitleTrue).length, 13, cap);
      assert.match(manifest.capabilities[cap].title.no, / aktiv$/, cap);
    }
  }
});

// ---- the two buttons of the anal shower ----------------------------------------------------------

const PLAIN = 'aquaclean_button_anal_shower';
const OSCILLATING = 'aqc_shower_oscillating';

/** A device whose commands run what comes before them, on a toilet with someone seated. */
async function seatedDevice(t, oscillation) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1e12 });
  const device = make({ toilet: { session: { 1: oscillation } } });
  const order = [];
  const write = device.protocol.setSessionSetting;
  device.protocol.setSessionSetting = async (id, value) => { order.push(`${id}=${value}`); return write(id, value); };
  device.executeControlCapability = async (id, before) => {
    if (before) await before(device.protocol);
    order.push(id);
  };
  device.refreshStatus = async () => {};
  const tiles = device._tiles;
  await tiles.start();
  P.registerControlCapabilityListeners.call(device);
  device.caps.set('aqc_oscillation', oscillation === 1);
  const state = async (anal, lady = false, sitting = true) => {
    tiles.followState({ userIsSitting: sitting, ladyShowerIsRunning: lady, analShowerIsRunning: anal });
    await settle();
  };
  await state(false);
  const took = () => order.splice(0);
  return { device, tiles, state, took, press: async id => { await device.listeners[id](); await settle(); return took(); } };
}

test('"Anal shower" starts it without the oscillation, "Oscillating anal shower" with it, and the setting comes back', async t => {
  const { device, state, took, press } = await seatedDevice(t, 1);
  assert.deepEqual(await press(PLAIN), ['1=0', PLAIN], 'before the start, so it never oscillates');
  assert.equal(device.caps.get('aqc_oscillation'), false);
  await state(true);
  assert.equal(device.caps.get('aqc_anal_oscillation_active'), false);
  t.mock.timers.tick(60000); await settle();
  assert.deepEqual(took(), [], 'nothing while it runs');
  await state(false);
  assert.deepEqual(took(), ['1=1'], 'as it was');
  assert.equal(device.caps.get('aqc_oscillation'), true);

  assert.deepEqual(await press(OSCILLATING), [PLAIN], 'on already');
  await state(true);
  assert.equal(device.caps.get('aqc_anal_oscillation_active'), true);
  assert.deepEqual(await press(OSCILLATING), [PLAIN], 'the same button stops it');
  await state(false);
  assert.deepEqual(took(), []);
});

test('with the setting off it is the other way round, and a plain one that runs gets the oscillation', async t => {
  const { state, took, press } = await seatedDevice(t, 0);
  assert.deepEqual(await press(OSCILLATING), ['1=1', PLAIN]);
  await state(true);
  await state(false);
  assert.deepEqual(took(), ['1=0']);
  assert.deepEqual(await press(PLAIN), [PLAIN]);
  await state(true);
  assert.deepEqual(await press(OSCILLATING), ['1=1'], 'not stopped');
  assert.deepEqual(await press(PLAIN), [PLAIN], 'stopped');
  // Pressed again while the arm goes in: a new shower, and still the setting from before the first.
  assert.deepEqual(await press(PLAIN), ['1=0', PLAIN]);
  await state(false);
  assert.deepEqual(took(), []);
});

test('the Stop button counts as a stop as well', async t => {
  const { state, press } = await seatedDevice(t, 1);
  await press(OSCILLATING);
  await state(true);
  await press('aquaclean_button_stop');
  assert.deepEqual(await press(PLAIN), ['1=0', PLAIN], 'a new one, without');
});

test('a shower that does not start gets the setting back, and one chosen by hand is left', async t => {
  const { device, state, took, press } = await seatedDevice(t, 1);
  await press(PLAIN);
  t.mock.timers.tick(15000); await settle();
  assert.deepEqual(took(), ['1=1']);
  await press(PLAIN);
  await state(true);
  await device.listeners.aqc_oscillation(false);
  took();
  await state(false);
  assert.deepEqual(took(), [], 'switched off in Homey meanwhile');
});

test('whoever leaves during the shower leaves nothing for the next visit', async t => {
  const { state, took, press } = await seatedDevice(t, 1);
  await press(PLAIN);
  await state(true);
  await state(false, false, false);
  t.mock.timers.tick(60000); await settle();
  assert.deepEqual(took(), []);
});

test('a Lady shower in between: the setting comes back after it, so it does not oscillate', async t => {
  const { state, took, press } = await seatedDevice(t, 1);
  await press(PLAIN);
  await state(true);
  await state(false, true);
  assert.deepEqual(took(), []);
  await state(false, false);
  assert.deepEqual(took(), ['1=1']);
  // Started during one: written when it runs, for the toilet switches it off for the Lady shower.
  await state(false, true);
  assert.deepEqual(await press(PLAIN), [PLAIN]);
  await state(true, false);
  t.mock.timers.tick(1500); await settle();
  assert.deepEqual(took(), ['1=0']);
  await state(false, false);
  assert.deepEqual(took(), ['1=1']);
});

test('a toilet that declines the oscillation starts the shower all the same', async t => {
  const { device, state, press } = await seatedDevice(t, 0);
  device.protocol.setSessionSetting = async () => { throw refusal(); };
  assert.deepEqual(await press(OSCILLATING), [PLAIN]);
  await state(true);
  await state(false);
  device.protocol.getSessionSetting = async () => { throw refusal(); };
  assert.deepEqual(await press(PLAIN), [PLAIN]);
  assert.deepEqual(device.errors, []);
});

test('what comes before a command is in its connection, and is done over when the connection is lost', async () => {
  const device = Object.create(P);
  const steps = [];
  let losses = 1;
  const protocol = {
    executeCommand: async code => { steps.push(`command ${code}`); return {}; },
    getSystemState: async () => { throw new Error('no state'); }
  };
  Object.assign(device, {
    homey: { __: key => key, setTimeout: fn => { fn(); return 1; }, clearTimeout: () => {} },
    _idleWaiters: [], _controlRequestsWaiting: 0,
    log: () => {}, error: () => {},
    ensureProtocolSession: async () => { steps.push('connect'); return { protocol, ready: false }; },
    closeProtocolSession: async () => {},
    storeOperationResult: async () => {}, applyOptimisticCommandState: async () => {},
    setConnectionState: async () => {}, setConnectionError: async () => {}, setAvailable: async () => {},
    getSetting: () => 0
  });
  await P.executeControlCapability.call(device, PLAIN, async given => {
    assert.equal(given, protocol);
    steps.push('before');
    if (losses) { losses -= 1; throw lost(); }
  });
  assert.deepEqual(steps, ['connect', 'before', 'connect', 'before', 'command 0'], 'and the command is sent once');
});

// ---- the "Always" switches that came with them -----------------------------------------------------

test('always dryer and always oscillating anal shower write everything, and show the base settings', async () => {
  const device = make({ toilet: { profiles: { 0: {}, 1: {} } } });
  await device._tiles.start();
  for (const [cap, id, session] of [['aqc_dryer_always', 9, 'aqc_dryer'], ['aqc_oscillation_always', 1, 'aqc_oscillation']]) {
    device.sent.length = 0;
    await device.listeners[cap](true);
    assert.deepEqual(device.sent, [['profile', 0, id, 1], ['profile', 1, id, 1], ['session', id, 1]], cap);
    assert.deepEqual([device.caps.get(cap), device.caps.get(session)], [true, true], cap);
  }
  await device._tiles.showBase({ 9: 0 });
  assert.deepEqual([device.caps.get('aqc_dryer_always'), device.caps.get('aqc_oscillation_always')], [false, true]);
});

test('always seat heating by the level: off is 0 everywhere, and on gives each profile its own level back', async () => {
  const profiles = { 0: { 7: 3 }, 1: { 7: 5 }, 2: { 7: 0 }, 3: { 7: 1 } };
  const device = make({ toilet: { profiles, session: { 7: 5 } } });
  device.caps.set('aqc_article', '146.21x.xx.1');
  await device._tiles.start();
  await device._tiles.showBase(await device._tiles.readBase(device.protocol));
  assert.equal(device.caps.get(SEAT_ALWAYS), true);
  await device.listeners[SEAT_ALWAYS](false);
  assert.deepEqual(Object.values(profiles).map(p => p[7]), [0, 0, 0, 0]);
  assert.equal(device.session[7], 0);
  assert.deepEqual([device.caps.get(SEAT_ALWAYS), device.caps.get(SEAT)], [false, false]);
  // Off once more: the levels are not forgotten.
  await device.listeners[SEAT_ALWAYS](false);
  await device.listeners[SEAT_ALWAYS](true);
  assert.deepEqual(Object.values(profiles).map(p => p[7]), [3, 5, 3, 1], 'one that had none gets that of the base settings');
  assert.ok(device.session[7] > 0);
  assert.deepEqual([device.caps.get(SEAT_ALWAYS), device.caps.get(SEAT)], [true, true]);
  assert.deepEqual(device.errors, []);
});

test('always seat heating and WC water heating on a model with switches of its own for them', async () => {
  const device = make({ toilet: { profiles: { 0: {}, 1: {} } } });
  device.caps.set('aqc_article', '146.27x.xx.1');
  await device._tiles.start();
  for (const cap of [SEAT_ALWAYS, 'aqc_wc_water_heating_always']) {
    device.sent.length = 0;
    await device.listeners[cap](true);
    assert.equal(device.sent.length, 3, cap);
    assert.equal(new Set(device.sent.map(row => row.at(-2))).size, 1, cap);
    assert.ok(device.sent.every(row => row.at(-1) === 1), cap);
    assert.equal(device.caps.get(cap), true, cap);
  }
});
