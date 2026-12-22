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
  dev._reported = new Map();
  dev.homey = { __: (key) => key, app: {} };
  dev._status = null;
  dev._presence = {
    firmware: undefined, spoke: false, source: null, mismatch: false,
  };
  dev._presenceTimer = null;
  dev.errors = [];
  dev.error = (...args) => dev.errors.push(args.join(' '));
  dev.logs = [];
  dev.log = (...args) => dev.logs.push(args.join(' '));
  dev.values = {};
  dev.hasCapability = () => true;
  dev.setCapabilityValue = async (cap, value) => { dev.values[cap] = value; };
  dev.getCapabilityValue = (cap) => (cap in dev.values ? dev.values[cap] : null);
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
  await assert.rejects(dev.sendBridgeCommand('aqc_profile_2_name', 'x'.repeat(64)), /^Error: error\.bridge\.text_too_long$/);
  assert.equal(sink.length, 1);
});

test('a command that cannot be sent says why in the language of the Homey', async () => {
  const dev = device();
  const texts = {
    'error.bridge.text_too_short': 'at least {{min}}',
    'error.bridge.text_too_long': 'at most {{max}}',
    'error.bridge.bad_time': '{{value}} is no time',
    'error.bridge.no_option': 'no option {{option}}',
    'error.bridge.entity_unavailable': 'not ready',
    'error.bridge.command_failed': 'failed: {{message}}',
  };
  dev.homey.__ = (key) => texts[key] || key;
  const sink = [];
  dev._entityByCapability.set('aqc_profile_2_name', entity({ minLength: 2, maxLength: 5 }, sink));
  await assert.rejects(dev.sendBridgeCommand('aqc_profile_2_name', 'x'), /^Error: at least 2$/);
  await assert.rejects(dev.sendBridgeCommand('aqc_profile_2_name', 'much too long'), /^Error: at most 5$/);
  assert.deepEqual(sink, []);

  // What the link refuses carries a code too (lib/bridge-link.js): a time that is none,
  // an option the toilet does not list, an entity the bridge has stopped listing.
  const { BridgeEntity } = require('../lib/bridge-link');
  const sent = [];
  const link = { connection: {}, _command(e, fields) { sent.push(fields); } };
  dev._entityByCapability.set('aqc_light_window_1_start', new BridgeEntity(link, 'Time', { key: 1, name: 'Start' }));
  await assert.rejects(dev.sendBridgeCommand('aqc_light_window_1_start', 'half past six'), /^Error: half past six is no time$/);
  dev._entityByCapability.set('aqc_light_color', new BridgeEntity(link, 'Select', { key: 2, name: 'Color', optionsList: ['Blue', 'White'] }));
  await assert.rejects(dev.sendBridgeCommand('aqc_light_color', 'Magenta'), /^Error: no option Magenta$/);
  assert.deepEqual(sent, []);

  const { BridgeLink } = require('../lib/bridge-link');
  const gone = new BridgeEntity(Object.create(BridgeLink.prototype), 'Button', { key: 3, name: 'Flush' });
  gone.live = false;
  dev._entityByCapability.set('aqc_flush', gone);
  await assert.rejects(dev.sendBridgeCommand('aqc_flush', true), /^Error: not ready$/);

  // Anything without a code stays the detail of the generic message.
  dev._entityByCapability.set('aqc_dryer', { config: {}, setState() { throw new Error('Not connected'); } });
  await assert.rejects(dev.sendBridgeCommand('aqc_dryer', true), /^Error: failed: Not connected$/);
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

// --- Day counters --------------------------------------------------------------------

function dayDevice(date, stored) {
  const dev = device();
  dev._localDate = () => date.value;
  dev.store = stored ? { dayCounts: stored } : {};
  dev.getStoreValue = (k) => dev.store[k];
  dev.setStoreValue = async (k, v) => { dev.store[k] = JSON.parse(JSON.stringify(v)); };
  dev.hasCapability = () => true;
  dev.getCapabilityValue = (cap) => dev.values[cap];
  const s = dev.store.dayCounts || {};
  dev._day = { date: s.date || null, base: { ...(s.base || {}) }, last: { ...(s.last || {}) } };
  return dev;
}

test('a day counter is the total now minus the total at the start of the day', () => {
  const date = { value: '2026-12-21' };
  const dev = dayDevice(date);
  dev._rollDay();
  dev._countToday('aqc_stat_users', 500);   // first reading of the day: counts from here
  assert.equal(dev.values.aqc_visits_today, 0);
  dev._countToday('aqc_stat_users', 503);
  dev._countToday('aqc_stat_showers', 40);
  dev._countToday('aqc_stat_showers', 41);
  assert.equal(dev.values.aqc_visits_today, 3);
  assert.equal(dev.values.aqc_anal_today, 1);
  assert.equal(dev.store.dayCounts.last.aqc_stat_users, 503);
});

test('at a new day the counters start from the last total of the day before', () => {
  const date = { value: '2026-12-21' };
  const dev = dayDevice(date, { date: '2026-12-21', base: { aqc_stat_users: 500 }, last: { aqc_stat_users: 507 } });
  dev._rollDay();
  assert.equal(dev.values.aqc_visits_today, 7);
  date.value = '2026-12-22';
  dev._rollDay();                         // the 5-minute check passes midnight
  assert.equal(dev.values.aqc_visits_today, 0);
  dev._countToday('aqc_stat_users', 509); // visits made after midnight, read later
  assert.equal(dev.values.aqc_visits_today, 2);
  assert.equal(dev.store.dayCounts.date, '2026-12-22');
});

test('visits while Homey was off over one midnight count on the new day', () => {
  const date = { value: '2026-12-22' };
  const dev = dayDevice(date, { date: '2026-12-21', base: { aqc_stat_users: 500 }, last: { aqc_stat_users: 507 } });
  dev._rollDay();
  dev._countToday('aqc_stat_users', 510);
  assert.equal(dev.values.aqc_visits_today, 3);
});

test('after several days away, a day starts from its first reading, not the whole gap', () => {
  const date = { value: '2026-12-28' };
  const dev = dayDevice(date, { date: '2026-12-21', base: { aqc_stat_users: 500 }, last: { aqc_stat_users: 507 } });
  dev._rollDay();
  assert.equal(dev.values.aqc_visits_today, null);
  dev._countToday('aqc_stat_users', 560);
  assert.equal(dev.values.aqc_visits_today, 0);
  dev._countToday('aqc_stat_users', 561);
  assert.equal(dev.values.aqc_visits_today, 1);
});

test('a total that goes down (the toilet was reset) keeps the count and goes on from there', () => {
  const date = { value: '2026-12-21' };
  const dev = dayDevice(date, { date: '2026-12-21', base: { aqc_stat_users: 500 }, last: { aqc_stat_users: 503 } });
  dev._countToday('aqc_stat_users', 2);
  assert.equal(dev.values.aqc_visits_today, 3);
  dev._countToday('aqc_stat_users', 4);
  assert.equal(dev.values.aqc_visits_today, 5);
  dev._countToday('aqc_stat_users', 5);
  assert.equal(dev.values.aqc_visits_today, 6);
});

test('one bad low reading does not add the lifetime total to today', () => {
  const date = { value: '2026-12-21' };
  const dev = dayDevice(date, { date: '2026-12-21', base: { aqc_stat_users: 500 }, last: { aqc_stat_users: 503 } });
  dev._countToday('aqc_stat_users', 0);   // glitch
  assert.equal(dev.values.aqc_visits_today, 3);
  dev._countToday('aqc_stat_users', 503); // back to normal
  assert.equal(dev.values.aqc_visits_today, 3);
  dev._countToday('aqc_stat_users', 504);
  assert.equal(dev.values.aqc_visits_today, 4);
});

test('a counter whose total never arrived shows no value, not 0', () => {
  const date = { value: '2026-12-21' };
  const dev = dayDevice(date, { date: '2026-12-21', base: { aqc_stat_users: 500 }, last: { aqc_stat_users: 501 } });
  dev._rollDay();
  assert.equal(dev.values.aqc_visits_today, 1);
  assert.equal(dev.values.aqc_odour_today, null);
});

test('_initDayCounters restores the stored day, reads the timezone and starts the day check', async () => {
  const dev = device();
  const stored = { date: null, base: {}, last: {} };
  dev.getStoreValue = (k) => (k === 'dayCounts' ? { date: '2000-01-01', base: { aqc_stat_dryer: 10 }, last: { aqc_stat_dryer: 12 } } : undefined);
  dev.setStoreValue = async (k, v) => { Object.assign(stored, JSON.parse(JSON.stringify(v))); };
  dev.hasCapability = () => true;
  dev.getCapabilityValue = (cap) => dev.values[cap];
  const timers = [];
  dev.homey.clock = { getTimezone: async () => 'Pacific/Auckland' };
  dev.homey.setInterval = (fn, ms) => { timers.push(ms); return 1; };
  await dev._initDayCounters();
  assert.equal(dev._timeZone, 'Pacific/Auckland');
  assert.deepEqual(timers, [5 * 60 * 1000]);
  assert.equal(stored.date, dev._localDate(), 'an old stored day is rolled to today');
  assert.deepEqual(stored.base, {}, 'a gap of years starts the day from its first reading');
  assert.deepEqual(stored.last, { aqc_stat_dryer: 12 });
});

test('_localDate follows the Homey timezone across local midnight', (t) => {
  const dev = device();
  dev._timeZone = 'Europe/Oslo';
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-21T22:59:00Z') }); // 23:59 in Oslo
  assert.equal(dev._localDate(), '2026-12-21');
  t.mock.timers.tick(2 * 60 * 1000);                                                  // 00:01 in Oslo
  assert.equal(dev._localDate(), '2026-12-22');
});

// --- Visit duration -------------------------------------------------------------------

function visitDevice() {
  const dev = device();
  dev.visits = [];
  dev.homey.app.bridgeFlows = { onState() {}, fireVisit: (d, s) => dev.visits.push(s) };
  return dev;
}

test('a visit seen from start to end fires with its length', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const dev = visitDevice();
  dev._trackVisit('aqc_user_present', true, false, false);
  t.mock.timers.tick(7 * 60 * 1000);
  dev._trackVisit('aqc_user_present', false, true, false);
  assert.deepEqual(dev.visits, [420]);
});

test('a visit under way at start, or one that ended while the bridge was away, fires nothing', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const dev = visitDevice();
  dev._trackVisit('aqc_user_present', true, undefined, true);  // already seated at start
  dev._trackVisit('aqc_user_present', false, true, false);
  dev._trackVisit('aqc_user_present', true, false, false);     // a live start
  dev._droppedAt = Date.now();
  dev._trackVisit('aqc_user_present', false, true, true);      // its end missed in a drop
  assert.deepEqual(dev.visits, []);
});

test('a short drop mid-visit keeps the timing; a long one drops it', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const dev = visitDevice();
  dev._trackVisit('aqc_user_present', true, false, false);     // live start
  dev._droppedAt = Date.now();
  t.mock.timers.tick(20 * 1000);
  dev._trackVisit('aqc_user_present', true, true, true);       // back after 20 s, still seated
  t.mock.timers.tick(40 * 1000);
  dev._trackVisit('aqc_user_present', false, true, false);
  assert.deepEqual(dev.visits, [60]);

  dev._trackVisit('aqc_user_present', true, false, false);     // next visit, live start
  dev._droppedAt = Date.now();
  t.mock.timers.tick(10 * 60 * 1000);
  dev._trackVisit('aqc_user_present', true, true, true);       // back after 10 min: may be someone else
  dev._trackVisit('aqc_user_present', false, true, false);
  assert.deepEqual(dev.visits, [60]);
});
