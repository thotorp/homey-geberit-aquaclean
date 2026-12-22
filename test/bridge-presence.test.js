'use strict';

// "Someone is seated" on a bridge device: taken from the toilet's raw status (index 0)
// whenever that has a value, and from the firmware's "User detected" sensor only when
// it has not (drivers/bridge/device.js "who is seated").
//
// The sequences marked with a time are what the test bridge sent on the first hardware
// run (2026-12-22, a Mera Comfort on firmware 1.38.0-test3), in the order and at the
// seconds of the recorded event stream: there the sensor was on once the bridge had
// connected to the toilet and read it, while the raw status said nobody was seated.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  session, device, state, rawStatus, seat,
} = require('./bridge-harness');
const { BridgeFlows } = require('../lib/bridge-flows');

const MISSING = { state: false, missingState: true };
const NO_TEXT = { state: '', missingState: true };
const IDLE = rawStatus();
const SEATED = rawStatus({ 0: 1 });
// How long the sensor's value waits for the raw status: until that has reported at all
// in a session, and after a change of the sensor later on.
const START_WAIT_MS = 15 * 1000;
const WAIT_MS = 5000;
const tick = () => new Promise((resolve) => setImmediate(resolve));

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
  // The cards about the user only: sitting down also starts the odor status, which has
  // tests of its own (test/bridge-odor.test.js).
  dev.ids = () => fired.map(([id]) => id).filter((id) => !id.startsWith('bridge_odor_running'));
  return dev;
}

/** A device in a session. options: for the device; sessionOptions: for the session. */
async function live({ options = {}, sessionOptions = {} } = {}) {
  const dev = await flowDevice(options);
  const s = session(sessionOptions);
  await dev._onSession(s);
  const sensor = s.byCap('aqc_user_present');
  const raw = s.byCap('aqc_raw_status');
  return {
    dev,
    s,
    sensor: (value) => sensor.emit('state', value === null ? MISSING : state(value)),
    status: (text) => raw.emit('state', text === null ? NO_TEXT : state(text)),
  };
}

const waiting = (dev, ms) => dev.timers.filter((t) => t.live && (ms === undefined ? t.ms === WAIT_MS || t.ms === START_WAIT_MS : t.ms === ms)).length;

test('18:26:08, the start of a session: the sensor says on, the raw status says nobody, and nothing fires', async () => {
  const { dev, s, sensor, status } = await live();
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  // The sensor reports first, and is not believed while the raw status is still to come.
  sensor(true);
  assert.equal(dev.values.aqc_user_present, undefined, 'not shown yet');
  assert.equal(dev._liveValue('aqc_user_present'), undefined);
  assert.equal(waiting(dev, START_WAIT_MS), 1, 'for as long as the first states of a session may take');
  status(IDLE);
  assert.equal(dev.values.aqc_user_present, false);
  assert.equal(dev._liveValue('aqc_user_present'), false);
  assert.equal(waiting(dev), 0, 'the wait is over: the raw status has spoken');
  assert.deepEqual(dev.fired, [], 'no "user sat down" at connect');
  assert.equal(dev._sittingSince, null);
  // Said once in the log, for whoever looks into it.
  const log = dev.logs.join('\n');
  assert.match(log, /presence: taken from the toilet's raw status \(index 0\) in this session/);
  assert.match(log, /presence: the firmware's seat sensor says on while the toilet's raw status says nobody is seated; following the raw status/);
  // What needs someone seated is refused, whatever the sensor says.
  await assert.rejects(dev.sendBridgeCommand('aqc_shower', true), /error\.bridge\.not_seated/);
  assert.equal(dev.lidOverview().seated, false);
  assert.equal(BridgeFlows.condition({ kind: 'is_on', cap: 'aqc_user_present' }, { device: dev }), false);
  assert.deepEqual(dev.errors, []);
});

test('19:26:29 to 19:27:13, two real visits: the raw status starts and ends them, and they are timed', async (t) => {
  const at = (clock) => Date.parse(`2026-12-22T${clock}Z`);
  t.mock.timers.enable({ apis: ['Date'], now: at('19:26:00') });
  const { dev, sensor, status } = await live();
  sensor(true); // on since the bridge started, wrongly
  status(IDLE);
  assert.deepEqual(dev.ids(), []);

  t.mock.timers.setTime(at('19:26:29'));
  status(SEATED); // the sensor says nothing: it was on already
  assert.equal(dev.values.aqc_user_present, true);
  assert.deepEqual(dev.ids(), ['bridge_seated_on']);
  // The shower and the Lady shower run: other indexes of the same text change.
  t.mock.timers.setTime(at('19:26:31'));
  status(rawStatus({ 0: 1, 1: 1 }));
  t.mock.timers.setTime(at('19:26:38'));
  status(SEATED);
  t.mock.timers.setTime(at('19:26:46'));
  status(rawStatus({ 0: 1, 2: 1 }));
  t.mock.timers.setTime(at('19:26:56'));
  status(SEATED);
  assert.deepEqual(dev.ids(), ['bridge_seated_on'], 'the same seat state again is nothing new');

  t.mock.timers.setTime(at('19:27:02'));
  sensor(false);
  status(IDLE);
  t.mock.timers.setTime(at('19:27:06'));
  sensor(true);
  status(SEATED);
  t.mock.timers.setTime(at('19:27:13'));
  sensor(false);
  status(IDLE);
  assert.deepEqual(dev.ids(), [
    'bridge_seated_on', 'bridge_seated_off', 'bridge_visit_longer_than',
    'bridge_seated_on', 'bridge_seated_off', 'bridge_visit_longer_than',
  ]);
  const visits = dev.fired.filter(([id]) => id === 'bridge_visit_longer_than').map(([, tokens]) => tokens.seconds);
  assert.deepEqual(visits, [33, 7]);
  assert.equal(dev.values.aqc_user_present, false);
  assert.equal(waiting(dev), 0, 'with a seat value in the raw status the sensor is never waited for');
});

test('19:29:28, the sensor goes on by itself while keys are pressed on the remote control: ignored', async () => {
  const { dev, sensor, status } = await live();
  sensor(false);
  status(IDLE);
  dev.fired.length = 0;
  sensor(true);
  assert.equal(dev.values.aqc_user_present, false);
  assert.deepEqual(dev.fired, []);
  assert.equal(waiting(dev), 0);
  await assert.rejects(dev.sendBridgeCommand('aqc_dryer_toggle', true), /error\.bridge\.not_seated/);
  // Half a minute into the session the log says that the two disagree.
  assert.doesNotMatch(dev.logs.join('\n'), /seat sensor says on/);
  await dev.runTimers(30 * 1000);
  assert.match(dev.logs.join('\n'), /presence: the firmware's seat sensor says on while the toilet's raw status says nobody is seated/);
});

test('20:07:05, the toilet reconnects: the sensor flickers on and off a second before the raw status, and nothing fires', async () => {
  const { dev, s, sensor, status } = await live();
  // The bridge had restarted: nothing read from the toilet yet.
  s.byCap('aqc_toilet_connected').emit('state', state(false));
  sensor(false);
  status(null);
  assert.equal(dev.values.aqc_user_present, undefined);
  assert.equal(waiting(dev, WAIT_MS), 1, 'the raw status has reported, without a value: the short wait, in case one follows');
  assert.equal(waiting(dev, START_WAIT_MS), 0);
  await dev.runTimers(WAIT_MS);
  // It never spoke, so the sensor is all there is.
  assert.equal(dev.values.aqc_user_present, false);
  assert.match(dev.logs.join('\n'), /presence: the bridge gives no raw status with a seat value; taken from the firmware's seat sensor/);

  // 20:07:02 the toilet is back, 20:07:05 ON and OFF, 20:07:06 the raw status and ON again.
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  dev.fired.length = 0; // ("toilet connected" has its own card)
  sensor(true);
  assert.equal(dev.values.aqc_user_present, false, 'not taken at once');
  sensor(false);
  assert.equal(waiting(dev, WAIT_MS), 1, 'one wait, started again by the change');
  status(IDLE);
  sensor(true);
  await dev.runTimers(WAIT_MS);
  assert.equal(dev.values.aqc_user_present, false);
  assert.deepEqual(dev.fired, [], 'no "user sat down" and no "odor extraction starts" at the reconnect');
  assert.equal(dev._sittingSince, null);
  assert.match(dev.logs.join('\n'), /presence: taken from the toilet's raw status/);

  // 20:12:30 someone does sit down; 20:13:27 the sensor follows, 20:13:28 the raw status.
  status(SEATED);
  assert.deepEqual(dev.ids(), ['bridge_seated_on']);
  sensor(false);
  assert.equal(dev.values.aqc_user_present, true, 'the sensor going off is not the end of the visit');
  status(IDLE);
  assert.deepEqual(dev.ids(), ['bridge_seated_on', 'bridge_seated_off', 'bridge_visit_longer_than']);
});

test('a raw status that is listed and never reports: the sensor is taken after the long wait, not for ever held back', async () => {
  const { dev, sensor, status } = await live();
  sensor(true);
  assert.equal(waiting(dev, START_WAIT_MS), 1);
  await dev.runTimers(WAIT_MS);
  assert.equal(dev.values.aqc_user_present, undefined, 'the short wait is for later changes');
  await dev.runTimers(START_WAIT_MS);
  assert.equal(dev.values.aqc_user_present, true);
  assert.deepEqual(dev.ids(), [], 'the first value of a device fires nothing');
  // Still silent: a change of the sensor is held just as long, and then it counts.
  sensor(false);
  assert.equal(waiting(dev, START_WAIT_MS), 1);
  await dev.runTimers(START_WAIT_MS);
  assert.equal(dev.values.aqc_user_present, false);
  assert.deepEqual(dev.ids(), ['bridge_seated_off']);
  // When it does speak, it is believed at once.
  status(SEATED);
  assert.equal(dev.values.aqc_user_present, true);
  assert.equal(waiting(dev), 0);
});

test('a firmware without a raw status: the sensor is all there is, and it is taken at once', async () => {
  const { dev, s, sensor } = await live({ sessionOptions: { without: ['aqc_raw_status'] } });
  assert.equal(s.byCap('aqc_raw_status'), undefined);
  sensor(false);
  assert.equal(dev.values.aqc_user_present, false);
  assert.equal(waiting(dev), 0);
  sensor(true);
  sensor(false);
  assert.deepEqual(dev.ids(), ['bridge_seated_on', 'bridge_seated_off', 'bridge_visit_longer_than']);
  assert.match(dev.logs.join('\n'), /taken from the firmware's seat sensor/);
  assert.doesNotMatch(dev.logs.join('\n'), /taken from the toilet's raw status/);
});

test('a raw status without a seat value: the sensor decides, and the raw status takes over when it gets one', async () => {
  // The toilet does not report the seat (-1): said, so there is nothing to wait for.
  const none = await live();
  none.status(rawStatus({ 0: -1 }));
  assert.equal(none.dev.values.aqc_user_present, undefined, 'the sensor has not spoken either');
  none.sensor(true);
  assert.equal(none.dev.values.aqc_user_present, true);
  assert.equal(waiting(none.dev), 0);
  none.sensor(false);
  assert.equal(none.dev.values.aqc_user_present, false);

  // A text that is no raw status at all is said once and does not count.
  const odd = await live();
  odd.sensor(false);
  odd.status('unknown');
  odd.status('unknown');
  assert.equal(odd.dev.logs.filter((l) => l.includes('is not a list of index:value pairs')).length, 1);
  assert.equal(odd.dev.values.aqc_user_present, undefined);
  await odd.dev.runTimers(WAIT_MS);
  assert.equal(odd.dev.values.aqc_user_present, false);
  // Then a real one: from here the raw status decides, against the sensor.
  odd.status(SEATED);
  assert.equal(odd.dev.values.aqc_user_present, true);
  odd.sensor(false);
  assert.equal(odd.dev.values.aqc_user_present, true);
  odd.status(IDLE);
  assert.equal(odd.dev.values.aqc_user_present, false);
});

test('"no value" from the sensor empties the tile at once, and the raw status still wins over it', async () => {
  const { dev, s, sensor } = await live();
  seat(s, true);
  assert.equal(dev.values.aqc_user_present, true);
  // With a seat value in the raw status, a sensor without a state changes nothing.
  sensor(null);
  assert.equal(dev.values.aqc_user_present, true);

  // A new session after a restart of the bridge: both without a value.
  dev._onDisconnected();
  const second = session();
  await dev._onSession(second);
  second.byCap('aqc_user_present').emit('state', MISSING);
  second.byCap('aqc_raw_status').emit('state', NO_TEXT);
  assert.equal(dev.values.aqc_user_present, null, 'emptied, not waited for');
  assert.equal(waiting(dev), 0);
  assert.equal(dev._lastValue.get('aqc_user_present'), true, 'the baseline is the value from before');
});

test('a session that ends takes the wait and the raw status with it', async () => {
  const { dev, status } = await live();
  status(rawStatus({ 0: 0, 9: -1 }));
  await assert.rejects(dev.sendBridgeCommand('aqc_orientation_light', true), /error\.bridge\.light_not_reported/);
  dev._onDisconnected();
  assert.equal(dev._status, null);
  assert.deepEqual(dev._presence, {
    firmware: undefined, spoke: false, source: null, mismatch: false,
  });

  const second = session();
  await dev._onSession(second);
  second.byCap('aqc_user_present').emit('state', state(true));
  assert.equal(waiting(dev), 1);
  dev._onDisconnected();
  assert.equal(waiting(dev), 0, 'nothing is taken from a session that is over');
  await dev.runTimers(START_WAIT_MS);
  assert.equal(dev.values.aqc_user_present, false, 'still the value of the first session');
  await tick();
  assert.deepEqual(dev.errors, []);
});

test('the raw status entity is bound like any other, has no capability, and is read from the toilet\'s sub-device', async () => {
  const { dev, s, status } = await live();
  const raw = s.byCap('aqc_raw_status');
  assert.equal(raw.type, 'TextSensor');
  assert.equal(dev._entityByCapability.get('aqc_raw_status'), raw);
  assert.ok(!dev.caps.has('aqc_raw_status'));
  status(SEATED);
  assert.equal(dev.bridgeValue('aqc_raw_status'), SEATED, 'kept for this session, like every Flow-only value');
  assert.ok(!('aqc_raw_status' in dev.values), 'and not shown');
  assert.equal(dev._report.unmatched.length, 0);
});
