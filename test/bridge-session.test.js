'use strict';

// A bridge device across sessions (drivers/bridge/device.js): binding the entities of
// a session, starting from nothing at every (re)connection, removing and restoring the
// capabilities a toilet has no entity for, and the summary it logs. Plus the pairing
// check of the driver. The sessions are built from the real SPECS and name table, and
// the entities are the real BridgeEntity class on a recording link.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  BridgeDriver, ENTITY_SPECS, DEVICES, INFO, spec, deviceIdOf, session, device, state,
} = require('./bridge-harness');
const { SPECS } = require('../lib/bridge-entities');
const { matchEntities } = require('../lib/entity-map');
const { BridgeEntity } = require('../lib/bridge-link');
const { BridgeFlows } = require('../lib/bridge-flows');
const { assessBridge, sessionSummary, PAIR_MIN_MATCHED } = require('../lib/bridge-report');
const CARDS = require('../lib/bridge-flow.json');

// --- binding a session ---------------------------------------------------------------

test('a session binds every listed entity, makes the device available and logs one summary', async () => {
  const dev = await device();
  assert.equal(dev.available, false, 'no address yet');
  const s = session();
  await dev._onSession(s);
  assert.equal(dev.available, true);
  assert.equal(dev._entityByCapability.size, ENTITY_SPECS.length);
  assert.equal(dev._entityByCapability.get('aqc_spray_intensity'), s.byCap('aqc_spray_intensity'));
  s.byCap('aqc_spray_intensity').emit('state', state(4));
  s.byCap('aqc_user_present').emit('state', state(true));
  assert.equal(dev.values.aqc_spray_intensity, 4);
  assert.equal(dev.values.aqc_user_present, true);
  assert.equal(dev.logs.filter((l) => l.includes('---- bridge session summary ----')).length, 1);
  assert.deepEqual(dev.errors, []);
});

test('a state that arrived before the binding is applied at once', async () => {
  const dev = await device();
  const s = session();
  s.byCap('aqc_model').state = state('Mera Comfort');
  await dev._onSession(s);
  assert.equal(dev.values.aqc_model, 'Mera Comfort');
});

test('a stored profile setting with the session name is its own entity and never changes the tile', async () => {
  const dev = await device();
  const profile1 = DEVICES.find((d) => d.group === 'profile_1').deviceId;
  const s = session();
  await dev._onSession(s);
  const stored = s.entities.find((e) => e.name === 'Spray intensity' && e.deviceId === profile1);
  assert.equal(stored, s.byCap('aqc_profile_1_spray_intensity'));
  s.byCap('aqc_spray_intensity').emit('state', state(3));
  stored.emit('state', state(5));
  assert.equal(dev.values.aqc_spray_intensity, 3);
  // The stored value is kept for the Flow cards and the repair view, without a capability.
  assert.equal(dev.bridgeValue('aqc_profile_1_spray_intensity'), 5);
  assert.ok(!('aqc_profile_1_spray_intensity' in dev.values));
  await dev.sendBridgeCommand('aqc_spray_intensity', 2);
  assert.deepEqual(s.sent.map((c) => [c.entity.deviceId, c.fields.state]), [[deviceIdOf(spec('aqc_spray_intensity')), 2]]);
  assert.equal(dev._report.duplicates.length, 0);
  assert.equal(dev._report.unmatched.length, 0);
});

test('a matching bug never leaves the device dead', async () => {
  const dev = await device();
  await dev._onSession({ deviceInfo: {}, devices: null, entities: [null] });
  assert.equal(dev.available, true);
  assert.match(dev.errors[0], /could not match the bridge entities/);
  assert.equal(dev._entityByCapability.size, 0);
  await dev.runTimers(); // and the later check removes nothing on such a session
  assert.deepEqual(dev.removed, []);
});

test('half a minute into a session the device logs which bound capabilities got a value', async () => {
  const dev = await device();
  const s = session();
  await dev._onSession(s);
  // Neither a button nor an event entity has a state to wait for.
  const stateful = ENTITY_SPECS.filter((x) => x.kind !== 'button' && x.kind !== 'event');
  const readable = stateful.filter((x) => !x.flowOnly).length;
  // The Flow-only entities are counted apart; the field a device key is typed into has no state.
  const flowOnly = stateful.filter((x) => x.flowOnly && !(x.secret && x.kind === 'text')).length;
  s.byCap('aqc_dryer').emit('state', state(true));
  s.byCap('aqc_model').emit('state', { state: '', missingState: true });
  const timer = dev.timers.find((t) => t.ms === 30 * 1000);
  assert.ok(timer && timer.live);
  timer.fn();
  const line = dev.logs.find((l) => l.startsWith('bridge values after 30 s'));
  assert.ok(line.includes(`2 of ${readable} bound capabilities got a state`), line);
  assert.match(line, /no state at all \(\d+\): .*aqc_spray_intensity/);
  assert.ok(!/no state at all[^;]*aqc_shower\b/.test(line), 'a button has no state to wait for');
  assert.match(line, /state "unknown" on the bridge \(1\): aqc_model; /);
  assert.ok(line.includes(`Flow-only entities with a state: 0 of ${flowOnly} (without: `), line);
  assert.match(line, /, and \d+ more\); toilet model: not known yet$/);
  assert.ok(!/aqc_profile_1_spray_intensity|aqc_default_/.test(line), 'the stored settings are not listed one by one');
  // Cancelled with the session.
  const next = await device();
  await next._onSession(session());
  const pending = next.timers.find((t) => t.ms === 30 * 1000);
  next._onDisconnected();
  assert.equal(pending.live, false);
});

// --- every session starts from nothing (reconnects) --------------------------------------

test('a capability whose entity is not listed in the new session is emptied and refuses commands', async () => {
  const dev = await device();
  const first = session();
  await dev._onSession(first);
  first.byCap('aqc_descaling_time_left').emit('state', state(12));
  first.byCap('aqc_filter_days').emit('state', state(80));
  assert.equal(dev.values.aqc_descaling_time_left, 12);
  const oldButton = first.byCap('aqc_descaling_start');

  dev._onDisconnected();
  assert.equal(dev.available, false);
  assert.equal(dev._entityByCapability.size, 0);
  await assert.rejects(dev.sendBridgeCommand('aqc_flush', true), /error\.bridge\.entity_unavailable/);
  assert.equal(dev.values.aqc_descaling_time_left, 12, 'values stay while the bridge is merely away');

  // Maintenance was switched off: the firmware no longer lists its entities.
  const second = session({ without: ['aqc_descaling_time_left', 'aqc_descaling_start'] });
  await dev._onSession(second);
  assert.equal(dev.values.aqc_descaling_time_left, null);
  assert.equal(dev.values.aqc_filter_days, 80, 'a listed entity keeps its value until its state arrives');
  await assert.rejects(dev.sendBridgeCommand('aqc_descaling_start', true), /error\.bridge\.maintenance_off/);
  assert.equal(first.sent.length, 0, 'nothing went to the entity of the old session');
  assert.equal(oldButton, first.byCap('aqc_descaling_start'));

  // A late state of an entity of the old session changes nothing.
  first.byCap('aqc_filter_days').emit('state', state(1));
  first.byCap('aqc_descaling_time_left').emit('state', state(99));
  assert.equal(dev.values.aqc_filter_days, 80);
  assert.equal(dev.values.aqc_descaling_time_left, null);

  await dev.sendBridgeCommand('aqc_flush', true);
  assert.equal(second.sent.length, 1);
  assert.equal(second.sent[0].entity, second.byCap('aqc_flush'));
});

test('a Flow trigger does not fire for a value that comes back unchanged, and has no baseline after an entity was gone', async () => {
  const dev = await device();
  const calls = [];
  dev.homey.app.bridgeFlows = { onState: (d, cap, value, prev, fresh) => calls.push([cap, value, prev, fresh]) };
  const first = session();
  await dev._onSession(first);
  first.byCap('aqc_dryer').emit('state', state(true));
  dev._onDisconnected();
  const second = session({ without: ['aqc_dryer'] });
  await dev._onSession(second);
  dev._onDisconnected();
  const third = session();
  await dev._onSession(third);
  third.byCap('aqc_dryer').emit('state', state(false));
  assert.deepEqual(calls, [
    ['aqc_dryer', true, undefined, true],
    ['aqc_dryer', false, undefined, true], // gone in between: no baseline, so no "turned off"
  ]);
});

// --- capabilities the toilet has no entity for -------------------------------------------

const NOT_ON_THIS_TOILET = ['aqc_accessibility', 'aqc_light_sensitivity', 'aqc_wc_water_heating', 'aqc_descaling_start', 'aqc_stat_dryer'];

async function identified(dev, s) {
  await dev._onSession(s);
  s.byCap('aqc_model').emit('state', state('Mera Comfort'));
}

test('capabilities that never had an entity are removed once the toilet is identified and the session has settled', async () => {
  const dev = await device();
  const s = session({ without: NOT_ON_THIS_TOILET });
  await identified(dev, s);
  assert.deepEqual(dev.removed, [], 'nothing is removed right away');
  assert.equal(dev.timers.filter((t) => t.live && t.ms === 3 * 60 * 1000).length, 1);
  await dev.runTimers();
  // The day counter of a total that is not there goes with it.
  assert.deepEqual([...dev.removed].sort(), [...NOT_ON_THIS_TOILET, 'aqc_dryer_today'].sort());
  assert.deepEqual([...dev.store.capabilities.pruned].sort(), [...NOT_ON_THIS_TOILET, 'aqc_dryer_today'].sort());
  assert.ok(dev.store.capabilities.seen.includes('aqc_spray_intensity'));
  assert.ok(!dev.store.capabilities.seen.includes('aqc_accessibility'));
  assert.ok(dev.caps.has('aqc_visits_today'), 'a day counter whose total is listed stays');
  assert.ok(dev.caps.has('alarm_problem'));
  assert.deepEqual(dev.errors, []);
});

test('after a restart the removed capabilities are not added again, but a new spec would be', async () => {
  const pruned = [...NOT_ON_THIS_TOILET, 'aqc_dryer_today'];
  const dev = await device({
    caps: SPECS.map((s) => s.cap).filter((cap) => !pruned.includes(cap) && cap !== 'aqc_registration'),
    store: { capabilities: { seen: ['aqc_flush'], pruned: [...pruned, 'no_such_capability'] } },
  });
  assert.deepEqual(dev.added, ['aqc_registration']);
  assert.ok(!dev.listeners.aqc_accessibility, 'no listener on a capability that is not there');
  assert.ok(dev.listeners.aqc_flush);
});

test('a capability that ever had an entity, or still holds a value, is never removed', async () => {
  const dev = await device({
    store: { capabilities: { seen: ['aqc_descaling_time_left'], pruned: [] } },
    values: { aqc_filter_days: 80 }, // from before the list of seen capabilities was kept
  });
  const s = session({ without: ['aqc_descaling_time_left', 'aqc_filter_days', 'aqc_accessibility'] });
  await identified(dev, s);
  assert.equal(dev.values.aqc_filter_days, null, 'emptied, because its entity is not listed');
  await dev.runTimers();
  assert.deepEqual(dev.removed, ['aqc_accessibility']);
  assert.ok(dev.store.capabilities.seen.includes('aqc_filter_days'));
});

test('nothing is removed while the toilet is not identified, on a thin listing, or after the session ended', async () => {
  const unidentified = await device();
  await unidentified._onSession(session({ without: NOT_ON_THIS_TOILET }));
  await unidentified.runTimers();
  assert.deepEqual(unidentified.removed, []);
  assert.ok(unidentified.logs.some((l) => l.includes('had not identified the toilet when this session started')));
  assert.ok(unidentified.logs.some((l) => l.includes('toilet model: not known yet')));

  // A fresh bridge learns the model in its first session and then restarts with the
  // toilet's own list: the list of the session in which the model turned up is not it.
  const late = await device();
  const lateSession = session({ without: NOT_ON_THIS_TOILET });
  await late._onSession(lateSession);
  const [valueCheck, removal] = [30 * 1000, 3 * 60 * 1000].map((ms) => late.timers.find((t) => t.ms === ms));
  valueCheck.fn();
  lateSession.byCap('aqc_model').emit('state', state('Mera Comfort'));
  removal.fn();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(late.removed, []);
  // After that restart the model is there from the first states on.
  late._onDisconnected();
  await identified(late, session({ without: NOT_ON_THIS_TOILET }));
  await late.runTimers();
  assert.equal(late.removed.length, NOT_ON_THIS_TOILET.length + 1);

  // A fresh bridge lists only what every model has, far fewer than a toilet's own list.
  const thin = await device();
  const few = ENTITY_SPECS.slice(0, ENTITY_SPECS.length - 12).map((s) => s.cap).filter((cap) => cap !== 'aqc_model');
  const thinSession = session({ without: few });
  await identified(thin, thinSession);
  assert.ok(thin._report.bound.length < 20);
  await thin.runTimers();
  assert.deepEqual(thin.removed, []);

  const dropped = await device();
  await identified(dropped, session({ without: NOT_ON_THIS_TOILET }));
  const timer = dropped.timers.find((t) => t.ms === 3 * 60 * 1000);
  dropped._onDisconnected();
  assert.equal(timer.live, false, 'the check is cancelled when the bridge drops');
  timer.fn(); // even if it ran anyway
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(dropped.removed, []);
});

test('a removed capability comes back, with its listener and value, the moment its entity is listed', async () => {
  const pruned = ['aqc_accessibility', 'aqc_stat_dryer', 'aqc_dryer_today'];
  const dev = await device({
    caps: SPECS.map((s) => s.cap).filter((cap) => !pruned.includes(cap)),
    store: { capabilities: { seen: [], pruned } },
  });
  const s = session();
  s.byCap('aqc_stat_dryer').state = state(41); // arrived while the capability was being added
  await dev._onSession(s);
  assert.deepEqual([...dev.added].sort(), [...pruned].sort());
  assert.deepEqual(dev.store.capabilities.pruned, []);
  assert.ok(dev.store.capabilities.seen.includes('aqc_accessibility'));
  assert.equal(dev.values.aqc_stat_dryer, 41);
  assert.equal(dev.values.aqc_dryer_today, 0, 'the day counter counts from the first reading');
  s.byCap('aqc_accessibility').emit('state', state(true));
  assert.equal(dev.values.aqc_accessibility, true);
  await dev.listeners.aqc_accessibility(false);
  assert.deepEqual(s.sent.map((c) => [c.entity.name, c.fields.state]), [['Accessibility mode', false]]);
  assert.ok(dev.logs.some((l) => l.includes('adding them (2)')), 'the summary says so');
  // Seen now, so it stays when its entity goes away again.
  dev._onDisconnected();
  const later = session({ without: ['aqc_accessibility'] });
  await identified(dev, later);
  await dev.runTimers();
  assert.deepEqual(dev.removed, []);
});

test('Flow cards on a capability the toilet lacks fail with a clear, localized error', async () => {
  const dev = await device();
  const s = session({ without: ['aqc_accessibility'] });
  await identified(dev, s);
  await dev.runTimers();
  assert.ok(!dev.caps.has('aqc_accessibility'));
  const card = (kind) => CARDS.find((c) => c.kind === kind && c.cap === 'aqc_accessibility');
  assert.ok(card('toggle') && card('is_on') && card('turn_on'), 'the cards exist');
  assert.throws(() => BridgeFlows.action(card('toggle'), { device: dev }), /error\.bridge\.not_on_toilet/);
  await assert.rejects(BridgeFlows.action(card('turn_on'), { device: dev }), /error\.bridge\.not_on_toilet/);
  assert.throws(() => BridgeFlows.condition(card('is_on'), { device: dev }), /error\.bridge\.not_on_toilet/);
  // While the bridge is away the same cards say "not ready", not "not on this toilet".
  dev._onDisconnected();
  assert.throws(() => BridgeFlows.condition(card('is_on'), { device: dev }), /error\.bridge\.entity_unavailable/);
  const present = CARDS.find((c) => c.kind === 'is_on' && c.cap === 'aqc_dryer');
  assert.throws(() => BridgeFlows.condition(present, { device: dev }), /error\.bridge\.entity_unavailable/);
});

test('the day counters keep counting when another counter is gone', async () => {
  const dev = await device();
  const s = session({ without: ['aqc_stat_dryer'] });
  await identified(dev, s);
  await dev.runTimers();
  assert.ok(!dev.caps.has('aqc_dryer_today'));
  s.byCap('aqc_stat_users').emit('state', state(100));
  s.byCap('aqc_stat_users').emit('state', state(103));
  assert.equal(dev.values.aqc_visits_today, 3);
  assert.deepEqual(dev.errors, []);
});

// --- another toilet (the Pairing repair view) ------------------------------------------------
//
// The same board on another toilet: the bridge's MAC says nothing, so what the device
// keeps per toilet starts again when the view sends the bridge away from its toilet.

const WINDOWS = ['aqc_light_window_1_start', 'aqc_light_window_1_end', 'aqc_light_window_2_start', 'aqc_light_window_2_end'];
const PRUNE_MS = 3 * 60 * 1000;
const tenPm = { hour: 22, minute: 0, missingState: false };
const liveTimers = (dev, ms) => dev.timers.filter((t) => t.live && t.ms === ms).length;

/** A device on its first toilet: everything listed, a light window set, three showers today. */
async function onFirstToilet(options) {
  const dev = await device(options);
  const calls = [];
  dev.homey.app.bridgeFlows = { onState: (d, cap, value, prev) => calls.push([cap, value, prev]) };
  const s = session();
  await identified(dev, s);
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  s.byCap('aqc_light_window_1_start').emit('state', tenPm);
  s.byCap('aqc_stat_showers').emit('state', state(4000));
  s.byCap('aqc_stat_showers').emit('state', state(4003));
  assert.equal(dev.values.aqc_anal_today, 3);
  assert.ok(dev.values.aqc_light_window_1_start, 'the window shows a time');
  await dev.runTimers();
  assert.deepEqual(dev.removed, []);
  assert.ok(WINDOWS.every((cap) => dev.store.capabilities.seen.includes(cap)));
  return { dev, s, calls };
}

test('a bridge sent to another toilet counts today from that toilet\'s first totals and fires nothing for its first values', async () => {
  const { dev, s, calls } = await onFirstToilet();
  calls.length = 0;
  await dev.setupCommand({ action: 'search_toilet' });
  assert.equal(dev.values.aqc_anal_today, null, 'no count until the other toilet has reported');
  assert.deepEqual([dev.store.dayCounts.base, dev.store.dayCounts.last, dev.store.dayCounts.drop], [{}, {}, {}]);
  assert.equal(dev.store.dayCounts.bridge, 'aabbccddeeff', 'the board is the same');
  assert.deepEqual(dev.store.capabilities, { seen: [], pruned: [], restarted: true });

  // The bridge lets go and connects to the other toilet, in the same session.
  s.byCap('aqc_toilet_connected').emit('state', state(false));
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  s.byCap('aqc_stat_showers').emit('state', state(9000));
  assert.equal(dev.values.aqc_anal_today, 0, 'a much higher lifetime total on the other toilet is not "today"');
  s.byCap('aqc_stat_showers').emit('state', state(9002));
  assert.equal(dev.values.aqc_anal_today, 2);
  // No baseline from the previous toilet: prev is undefined, which fires no card.
  assert.deepEqual(calls.filter((c) => c[0] === 'aqc_stat_showers'), [
    ['aqc_stat_showers', 9000, undefined],
    ['aqc_stat_showers', 9002, 9000],
  ]);
  assert.deepEqual(calls.find((c) => c[0] === 'aqc_toilet_connected'), ['aqc_toilet_connected', false, undefined]);
  assert.match(dev.logs.join('\n'), /forget its toilet and search for a nearby one; the day counters and the list of functions seen so far start again/);
  assert.deepEqual(dev.errors, []);
});

test('the tiles only the previous toilet had go once the bridge has listed the new toilet\'s functions', async () => {
  const { dev, s } = await onFirstToilet();
  await dev.setupCommand({ action: 'search_toilet' });
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  s.byCap('aqc_stat_showers').emit('state', state(9000));
  await dev.setupCommand({ action: 'rediscover' });
  assert.equal(dev.values.aqc_anal_today, 0, 'finding out the functions is no other toilet: the day goes on');
  assert.equal(dev.values.aqc_light_window_1_start !== null, true, 'the old tile still shows its value');

  // The firmware restarts with the list of the new toilet, which has no light windows.
  dev._onDisconnected();
  const next = session({ without: WINDOWS });
  await identified(dev, next);
  assert.deepEqual(dev.removed, [], 'nothing is removed right away');
  assert.deepEqual(WINDOWS.map((cap) => dev.values[cap] ?? null), [null, null, null, null]);
  assert.ok(!WINDOWS.some((cap) => dev.store.capabilities.seen.includes(cap)), 'a value left over from the previous toilet proves nothing');
  assert.ok(dev.store.capabilities.seen.includes('aqc_spray_intensity'));
  assert.ok(!('restarted' in dev.store.capabilities), 'the new list is in use');
  next.byCap('aqc_stat_showers').emit('state', state(9001));
  assert.equal(dev.values.aqc_anal_today, 1, 'the same board after its restart: the count goes on');
  await dev.runTimers();
  assert.deepEqual([...dev.removed].sort(), [...WINDOWS].sort());
  assert.deepEqual([...dev.store.capabilities.pruned].sort(), [...WINDOWS].sort());
  assert.match(dev.logs.join('\n'), /removed 4 capabilities this toilet has no entity for/);

  // From here the list is kept as before: what the new toilet has had stays.
  dev._onDisconnected();
  await identified(dev, session({ without: [...WINDOWS, 'aqc_accessibility'] }));
  await dev.runTimers();
  assert.equal(dev.removed.length, 4);
  assert.ok(dev.caps.has('aqc_accessibility'));
  assert.deepEqual(dev.errors, []);
});

test('a session with the old list between the two buttons does not keep the old tiles', async () => {
  const { dev, s } = await onFirstToilet();
  await dev.setupCommand({ action: 'search_toilet' });
  // The bridge drops off the network while it searches, and comes back with the list
  // it has stored: still the previous toilet's.
  dev._onDisconnected();
  const between = session();
  await identified(dev, between);
  assert.ok(WINDOWS.every((cap) => dev.store.capabilities.seen.includes(cap)), 'listed, so seen again');
  between.byCap('aqc_toilet_connected').emit('state', state(true));
  await dev.setupCommand({ action: 'rediscover' });
  assert.deepEqual(dev.store.capabilities, { seen: [], pruned: [], restarted: true });
  dev._onDisconnected();
  await identified(dev, session({ without: WINDOWS }));
  await dev.runTimers();
  assert.deepEqual([...dev.removed].sort(), [...WINDOWS].sort());
  assert.equal(s.sent.length, 1);
});

test('nothing is removed in the session that is running when the list starts again, and the restart survives an app restart', async () => {
  // Capabilities with no entity in this session that are kept because they had one before.
  const kept = ['aqc_descaling_time_left', 'aqc_accessibility'];
  const dev = await device({ store: { capabilities: { seen: [...kept, ...WINDOWS], pruned: [] } } });
  const s = session({ without: kept });
  await identified(dev, s);
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  s.byCap('aqc_light_window_1_start').emit('state', tenPm);
  assert.equal(liveTimers(dev, PRUNE_MS), 1);
  await dev.setupCommand({ action: 'rediscover' });
  assert.equal(liveTimers(dev, PRUNE_MS), 0, 'the list of this session is the one from before');
  await dev.runTimers();
  assert.deepEqual(dev.removed, []);
  assert.deepEqual(dev.store.capabilities, { seen: [], pruned: [], restarted: true });

  // The app restarts before the bridge does. The store says the list was started
  // again, so the value the window still shows does not count as "had an entity".
  const again = await device({ store: dev.store, values: dev.values });
  assert.equal(again.values.aqc_light_window_1_start !== null, true);
  await identified(again, session({ without: [...kept, ...WINDOWS] }));
  await again.runTimers();
  assert.deepEqual([...again.removed].sort(), [...kept, ...WINDOWS].sort());
  assert.deepEqual(again.errors, []);
});

test('a command the bridge did not take starts nothing again, and rediscovering alone keeps the day', async () => {
  const { dev, s } = await onFirstToilet();
  const before = JSON.stringify([dev.store, dev.values, [...dev._lastValue]]);
  dev._onDisconnected();
  await assert.rejects(dev.setupCommand({ action: 'search_toilet' }), /error\.bridge\./);
  await assert.rejects(dev.setupCommand({ action: 'rediscover' }), /error\.bridge\./);
  assert.equal(JSON.stringify([dev.store, dev.values, [...dev._lastValue]]), before);

  // A firmware that has neither button.
  const old = await device();
  const lacking = session({ without: ['aqc_search_toilet', 'aqc_rediscover'] });
  await identified(old, lacking);
  lacking.byCap('aqc_stat_showers').emit('state', state(10));
  lacking.byCap('aqc_stat_showers').emit('state', state(11));
  const seen = [...old.store.capabilities.seen];
  await assert.rejects(old.setupCommand({ action: 'search_toilet' }), /error\.bridge\.not_on_toilet/);
  assert.equal(old.values.aqc_anal_today, 1);
  assert.deepEqual(old.store.capabilities.seen, seen);

  const { dev: same, s: session1 } = await onFirstToilet();
  await same.setupCommand({ action: 'rediscover' });
  assert.equal(same.values.aqc_anal_today, 3);
  assert.equal(same._lastValue.get('aqc_stat_showers'), 4003, 'the baseline of the Flow triggers stays');
  session1.byCap('aqc_stat_showers').emit('state', state(4004));
  assert.equal(same.values.aqc_anal_today, 4);
  assert.equal(s.sent.length, 0);
});

test('a list started again while a session is still adding capabilities is not filled from that session', async () => {
  const pruned = ['aqc_accessibility'];
  const dev = await device({
    caps: SPECS.map((s) => s.cap).filter((cap) => !pruned.includes(cap)),
    store: { capabilities: { seen: [...WINDOWS], pruned } },
  });
  // The button is pressed while Homey is adding the capability that came back.
  const add = dev.addCapability;
  dev.addCapability = async (cap) => {
    await add(cap);
    await dev._restartSeen();
  };
  await identified(dev, session());
  assert.deepEqual(dev.added, pruned);
  assert.deepEqual(dev.store.capabilities, { seen: [], pruned: [], restarted: true });
  assert.equal(liveTimers(dev, PRUNE_MS), 0, 'and nothing is removed on this session\'s list');
});

// --- the summary ---------------------------------------------------------------------------

test('the session summary names firmware, sub-devices, matches, gaps, duplicates and unknown entities', () => {
  const session1 = DEVICES.find((d) => d.group === 'session').deviceId;
  const s = session({
    without: ['aqc_accessibility', 'aqc_homekit'],
    extra: [['Button', 'Flush', deviceIdOf(spec('aqc_flush'))], ['Light', 'Orientation light', session1], ['Sensor', 'WiFi signal', 0], ['Sensor', 'Odd one', 555]],
  });
  const report = matchEntities(s.entities, s.devices);
  const lines = sessionSummary(s, report, {
    has: (cap) => !['aqc_light_sensitivity', 'aqc_accessibility'].includes(cap),
    pruned: ['aqc_accessibility'],
  });
  const text = lines.join('\n');
  assert.equal(lines[0], '---- bridge session summary ----');
  assert.equal(lines[lines.length - 1], '---- end of bridge session summary ----');
  assert.match(text, /node: name="geberit-aquaclean" friendly name="Geberit AquaClean Bridge" mac=AA:BB:CC:DD:EE:FF/);
  assert.match(text, /firmware: project=geberit\.aquaclean version=1\.38\.0, ESPHome 2025\.11\.0, compiled Dec 20 2026, 10:00:00, board esp32-s3-devkitc-1/);
  assert.match(text, /sub-devices \(10\):/);
  assert.match(text, /#100 "Active session" = session/);
  assert.match(text, /#555 "" = NOT RECOGNIZED/);
  assert.match(text, new RegExp(`entities listed: ${s.entities.length} \\(`));
  assert.match(text, new RegExp(`matched: ${ENTITY_SPECS.length - 2} of ${ENTITY_SPECS.length} capabilities`));
  assert.match(text, /\[Active session\] .*aqc_shower = Button "Start or stop shower"/);
  assert.match(text, /capabilities this device lacks whose entity is listed now, adding them \(1\):\n {2}aqc_light_sensitivity/);
  assert.match(text, /capabilities without an entity \(1\), shown empty:\n {2}aqc_homekit \(homekit_enable\)/);
  assert.match(text, /removed from this device because the toilet has no entity for them \(1\):\n {2}aqc_accessibility/);
  assert.match(text, /more than one candidate \(1\), only the first is used:\n {2}aqc_flush: kept Button "Flush" \[AquaClean Toilet\], ignored Button "Flush" \[AquaClean Toilet\]/);
  assert.match(text, /entities without a capability \(3\):/);
  assert.match(text, /\[Active session\] Light "Orientation light"/);
  assert.match(text, /\[ESP\] Sensor "WiFi signal"/);
  assert.match(text, /\[#555\] Sensor "Odd one" \(unknown sub-device\)/);
  assert.ok(!/[\u2014\u2013]/.test(text), 'no dashes');
});

test('the summary of a session without sub-devices or device info says so and does not throw', () => {
  const lines = sessionSummary({ deviceInfo: {}, devices: [], entities: [] }, matchEntities([], []));
  const text = lines.join('\n');
  assert.match(text, /project=\(none\) version=\?/);
  assert.match(text, /sub-devices: none, every entity is on the ESP itself/);
  assert.match(text, /more than one candidate \(0\): none/);
  assert.match(text, /entities without a capability \(0\): none/);
});

// --- pairing ---------------------------------------------------------------------------------

function driver({ paired = [] } = {}) {
  const drv = Object.create(BridgeDriver.prototype);
  drv.logs = [];
  drv.log = (...args) => drv.logs.push(args.join(' '));
  drv.error = (...args) => drv.logs.push(args.join(' '));
  drv.homey = { __: (key) => key, setTimeout, clearTimeout };
  drv.getDevices = () => paired.map((id) => ({ getData: () => ({ id }) }));
  return drv;
}

test('assessBridge accepts the bridge firmware and tells a proxy from another node', () => {
  const full = assessBridge(session());
  assert.equal(full.ok, true);
  assert.equal(full.matched, ENTITY_SPECS.length);

  // A hand-built firmware has no project name: the recognized entities decide.
  const handBuilt = assessBridge(session({ info: { ...INFO, projectName: '' } }));
  assert.equal(handBuilt.ok, true);

  const keep = ENTITY_SPECS.slice(0, PAIR_MIN_MATCHED - 1).map((s) => s.cap);
  const few = session({ info: { name: 'living-room', projectName: 'other.project' }, without: ENTITY_SPECS.map((s) => s.cap).filter((c) => !keep.includes(c)) });
  const other = assessBridge(few);
  assert.deepEqual([other.ok, other.reason, other.matched, other.project], [false, 'not_bridge', PAIR_MIN_MATCHED - 1, 'other.project']);

  const proxy = assessBridge({ deviceInfo: { name: 'aquaclean-proxy', bluetoothProxyFeatureFlags: 63 }, devices: [], entities: [] });
  assert.deepEqual([proxy.ok, proxy.reason], [false, 'proxy']);

  // The web-installer firmware is accepted on its project name even with nothing matched.
  assert.equal(assessBridge({ deviceInfo: { projectName: 'Geberit.AquaClean' }, devices: [], entities: [] }).ok, true);
  assert.equal(assessBridge(null).ok, false);
});

test('pairing returns the device for a real bridge and logs the summary', async () => {
  const drv = driver();
  const asked = [];
  const probe = async (options, extra) => { asked.push([options, extra.timeoutMs]); return session(); };
  const key = Buffer.alloc(32, 7).toString('base64');
  // Pasted with the whitespace a copy drags along: a space, a line break in the middle.
  const result = await drv._probe({ host: ' bridge.local ', port: '6053', key: ` ${key.slice(0, 20)}\n${key.slice(20)} ` }, probe);
  assert.deepEqual(asked, [[{ host: 'bridge.local', port: 6053, encryptionKey: key }, 20000]]);
  assert.deepEqual(result, {
    name: 'Geberit AquaClean Bridge',
    data: { id: 'aabbccddeeff' },
    settings: { host: 'bridge.local', port: 6053, encryption_key: key },
  });
  assert.ok(drv.logs.some((l) => l.startsWith('pairing: ---- bridge session summary ----')));
});

test('pairing refuses a bridge that is already added, a proxy and a foreign node, each with its own message', async () => {
  await assert.rejects(
    driver({ paired: ['aabbccddeeff'] })._probe({ host: 'h' }, async () => session()),
    /pair\.result\.already_added/,
  );
  await assert.rejects(
    driver()._probe({ host: 'h' }, async () => ({ deviceInfo: { name: 'p', bluetoothProxyFeatureFlags: 1 }, devices: [], entities: [] })),
    /error\.bridge\.is_proxy/,
  );
  await assert.rejects(
    driver()._probe({ host: 'h' }, async () => ({ deviceInfo: { name: 'lamp' }, devices: [], entities: [] })),
    /error\.bridge\.not_bridge/,
  );
  await assert.rejects(driver()._probe({ host: '  ' }, async () => session()), /error\.bridge\.address_required/);
  await assert.rejects(
    driver()._probe({ host: 'h' }, async () => { throw Object.assign(new Error('timeout'), { code: 'timeout' }); }),
    /error\.bridge\.timeout/,
  );
  await assert.rejects(driver()._probe({ host: 'h' }, async () => { throw new Error('connect ECONNREFUSED'); }), /error\.bridge\.refused/);
});

test('the refusal messages fill in what was found', async () => {
  const { translate } = require('../lib/i18n');
  const en = require('../locales/en.json');
  const drv = driver();
  drv.homey.__ = (key) => key.split('.').reduce((node, part) => node && node[part], en);
  await assert.rejects(
    drv._probe({ host: 'h' }, async () => ({ deviceInfo: { friendlyName: 'Lamp', projectName: 'acme.lamp' }, devices: [], entities: [new BridgeEntity({}, 'Light', { key: 1, name: 'Lamp' })] })),
    (err) => {
      assert.match(err.message, /^Lamp answered, but it does not look like the AquaClean bridge firmware \(project: acme\.lamp, recognized entities: 0 of 1\)/);
      return true;
    },
  );
  assert.ok(!translate(drv.homey, 'error.bridge.is_proxy', { name: 'x' }).includes('{{'));
});

test('the new bridge messages exist in all 13 languages, with the same placeholders', () => {
  const holders = (value) => (String(value).match(/\{\{\s*\w+\s*\}\}/g) || []).sort().join(' ');
  const en = require('../locales/en.json').error.bridge;
  for (const lang of ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar']) {
    const bridge = require(`../locales/${lang}.json`).error.bridge;
    for (const key of ['not_on_toilet', 'not_bridge', 'is_proxy']) {
      assert.ok(bridge[key] && bridge[key].trim(), `${lang}: error.bridge.${key} is missing`);
      assert.equal(holders(bridge[key]), holders(en[key]), `${lang}: error.bridge.${key} placeholders`);
      if (lang !== 'en') assert.notEqual(bridge[key], en[key], `${lang}: error.bridge.${key} is still English`);
      assert.ok(!/[\u2014]| \u2013 /.test(bridge[key]), `${lang}: error.bridge.${key} has a dash`);
    }
  }
});
