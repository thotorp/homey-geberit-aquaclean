'use strict';

// lib/bridge-link.js against a scripted connection: the entity listing, the routing of
// states by (class, sub-device, key) and the device id on every command. These are the
// three things the library's own entity layer gets wrong for the bridge firmware, whose
// entities share names, and so keys, across sub-devices.

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');

const {
  BridgeLink, BridgeEntity, parseTime, PING_INTERVAL_MS, PING_ATTEMPTS,
} = require('../lib/bridge-link');

const tick = () => new Promise((resolve) => setImmediate(resolve));

const INFO = {
  name: 'geberit-aquaclean',
  projectName: 'geberit.aquaclean',
  devicesList: [{ deviceId: 11, name: 'Active session', areaId: 0 }, { deviceId: 21, name: 'User profile 1', areaId: 0 }],
};

// The same name on two sub-devices: ESPHome gives both the same key.
const LISTING = [
  ['ListEntitiesNumberResponse', { key: 500, name: 'Spray intensity', deviceId: 11, minValue: 1, maxValue: 5 }],
  ['ListEntitiesNumberResponse', { key: 500, name: 'Spray intensity', deviceId: 21, minValue: 1, maxValue: 5 }],
  ['ListEntitiesSensorResponse', { key: 500, name: 'Spray intensity', deviceId: 11 }], // same key, another class
  ['ListEntitiesButtonResponse', { key: 7, name: 'Start or stop shower', deviceId: 11 }],
  ['ListEntitiesSwitchResponse', { key: 8, name: 'Apple Home', deviceId: 0 }],
  ['ListEntitiesSelectResponse', { key: 9, name: 'Water hardness', deviceId: 0, optionsList: ['Soft', 'Hard'] }],
  ['ListEntitiesTextResponse', { key: 10, name: 'User', deviceId: 21 }],
  ['ListEntitiesTimeResponse', { key: 12, name: 'Light window start', deviceId: 0 }],
  ['ListEntitiesServicesResponse', { key: 99, name: 'aquaclean_raw_request' }],
];

class FakeConnection extends EventEmitter {

  constructor(options) {
    super();
    this.options = options;
    this.connected = false;
    this.sent = [];
    this.subscribed = 0;
    this.frameHelper = { end: () => { this.ended = true; } };
    FakeConnection.last = this;
  }

  connect() { this.connected = true; }

  disconnect() { this.connected = false; this.removeAllListeners(); this.disconnected = true; }

  async deviceInfoService() {
    if (this.failInfo) throw new Error('no device info');
    return this.info || INFO;
  }

  async sendMessageAwaitResponse(message, responseType) {
    assert.equal(responseType, 'ListEntitiesDoneResponse');
    for (const [type, config] of this.listing || LISTING) this.emit('message', type, config);
    return {};
  }

  subscribeStatesService() { this.subscribed += 1; }

  sendCommandMessage(message) { this.sent.push(message); }

}

async function connected(options = {}) {
  const link = new BridgeLink({ host: 'bridge.local', encryptionKey: '', ConnectionClass: FakeConnection, ...options });
  const sessions = [];
  link.on('session', (session) => sessions.push(session));
  link.on('error', () => {});
  link.connect();
  const connection = FakeConnection.last;
  connection.emit('authorized');
  await tick();
  return { link, connection, sessions };
}

const find = (session, type, deviceId, name) => session.entities
  .find((e) => e.type === type && e.deviceId === deviceId && (!name || e.name === name));

test('a session lists every entity once per class, sub-device and key', async () => {
  const { link, connection, sessions } = await connected();
  assert.equal(sessions.length, 1);
  const [session] = sessions;
  assert.equal(link.session, session);
  assert.equal(session.deviceInfo.projectName, 'geberit.aquaclean');
  assert.deepEqual(session.devices, [{ deviceId: 11, name: 'Active session' }, { deviceId: 21, name: 'User profile 1' }]);
  // 8 entities: the two same-key Numbers and the same-key Sensor are all kept, the
  // Time entity is listed too (for the summary), the service is not an entity.
  assert.deepEqual(session.entities.map((e) => `${e.type}:${e.deviceId}:${e.key}`), [
    'Number:11:500', 'Number:21:500', 'Sensor:11:500', 'Button:11:7', 'Switch:0:8', 'Select:0:9', 'Text:21:10', 'Time:0:12',
  ]);
  assert.ok(session.entities.every((e) => e instanceof BridgeEntity && e.live));
  assert.equal(connection.subscribed, 1, 'states are subscribed after the listing');
  assert.equal(connection.options.reconnectInterval, 15000);
});

test('states are subscribed only after the session listeners ran', async () => {
  const link = new BridgeLink({ host: 'h', ConnectionClass: FakeConnection });
  let subscribedAtSession = null;
  let socketUp = 0;
  link.on('connected', () => { socketUp += 1; });
  link.on('session', () => { subscribedAtSession = FakeConnection.last.subscribed; });
  link.connect();
  FakeConnection.last.emit('connected');
  assert.equal(socketUp, 1);
  FakeConnection.last.emit('authorized');
  await tick();
  assert.equal(subscribedAtSession, 0);
  assert.equal(FakeConnection.last.subscribed, 1);
});

test('a state reaches only the entity of its own class and sub-device', async () => {
  const { connection, sessions } = await connected();
  const [session] = sessions;
  const live = find(session, 'Number', 11);
  const stored = find(session, 'Number', 21);
  const sensor = find(session, 'Sensor', 11);
  const seen = [];
  for (const [name, entity] of [['live', live], ['stored', stored], ['sensor', sensor]]) {
    entity.on('state', (state) => seen.push([name, state.state]));
  }
  connection.emit('message', 'NumberStateResponse', { key: 500, deviceId: 21, state: 2, missingState: false });
  connection.emit('message', 'NumberStateResponse', { key: 500, deviceId: 11, state: 4, missingState: false });
  connection.emit('message', 'SensorStateResponse', { key: 500, deviceId: 11, state: 9, missingState: false });
  connection.emit('message', 'NumberStateResponse', { key: 500, deviceId: 77, state: 1 }); // nobody's
  connection.emit('message', 'TimeStateResponse', { key: 12, deviceId: 0, hour: 7 });       // another entity's
  assert.deepEqual(seen, [['stored', 2], ['live', 4], ['sensor', 9]]);
  assert.equal(live.state.state, 4);
  assert.equal(stored.state.state, 2);
});

test('a command carries the key and the sub-device id of its entity', async () => {
  const { connection, sessions } = await connected();
  const [session] = sessions;
  find(session, 'Number', 21).setState(3);
  find(session, 'Number', 11).setState(5);
  find(session, 'Button', 11).push();
  find(session, 'Switch', 0).setState(true);
  find(session, 'Select', 0).setState('Hard');
  find(session, 'Text', 21).command({ state: 'Kari' });
  const sent = connection.sent.map((m) => [m.constructor.type || m.constructor.name, m.getKey(), m.getDeviceId(),
    typeof m.getState === 'function' ? m.getState() : undefined]);
  assert.deepEqual(sent.map((m) => m.slice(1)), [
    [500, 21, 3], [500, 11, 5], [7, 11, undefined], [8, 0, true], [9, 0, 'Hard'], [10, 21, 'Kari'],
  ]);
});

test('setState refuses a value outside the range or the options the bridge listed', async () => {
  const { connection, sessions } = await connected();
  const [session] = sessions;
  assert.throws(() => find(session, 'Number', 11).setState(6), /outside 1 to 5/);
  assert.throws(() => find(session, 'Number', 11).setState(Number.NaN), /not a number/);
  assert.throws(() => find(session, 'Select', 0).setState('Medium'), /not one of the options/);
  assert.throws(() => find(session, 'Sensor', 11).command({ state: 1 }), /takes no commands/);
  assert.equal(connection.sent.length, 0);
});

test('when the connection drops, the session ends and its entities are dead', async () => {
  const { link, connection, sessions } = await connected();
  const [first] = sessions;
  const button = find(first, 'Button', 11);
  let dropped = 0;
  link.on('disconnected', () => { dropped += 1; });
  connection.emit('unauthorized');
  assert.equal(dropped, 1);
  assert.equal(link.session, null);
  assert.equal(button.live, false);
  assert.throws(() => button.push(), /no longer lists this entity/);
  const heard = [];
  button.on('state', () => heard.push(1));
  connection.emit('message', 'NumberStateResponse', { key: 500, deviceId: 11, state: 4 });
  assert.deepEqual(heard, []);

  // The library reconnects on the same connection object: a new session, new entities.
  connection.listing = LISTING.slice(3);
  connection.emit('authorized');
  await tick();
  assert.equal(sessions.length, 2);
  assert.notEqual(sessions[1], first);
  assert.equal(find(sessions[1], 'Number', 11), undefined);
  assert.notEqual(find(sessions[1], 'Button', 11), button);
  find(sessions[1], 'Button', 11).push();
  assert.equal(connection.sent.length, 1);
});

test('a listing that fails reports the error and closes the socket for a retry', async () => {
  const link = new BridgeLink({ host: 'h', ConnectionClass: FakeConnection });
  const errors = [];
  const sessions = [];
  link.on('error', (err) => errors.push(err.message));
  link.on('session', (s) => sessions.push(s));
  link.connect();
  const connection = FakeConnection.last;
  connection.failInfo = true;
  connection.emit('authorized');
  await tick();
  assert.deepEqual(errors, ['no device info']);
  assert.equal(sessions.length, 0);
  assert.equal(connection.ended, true);
});

test('disconnect ends the session quietly and a listing still under way is dropped', async () => {
  const { link, connection, sessions } = await connected();
  let dropped = 0;
  link.on('disconnected', () => { dropped += 1; });
  link.disconnect();
  assert.equal(connection.disconnected, true);
  assert.equal(link.session, null);
  assert.equal(dropped, 0, 'the caller asked for it');
  assert.equal(sessions[0].entities[0].live, false);

  const late = new BridgeLink({ host: 'h', ConnectionClass: FakeConnection });
  const lateSessions = [];
  late.on('session', (s) => lateSessions.push(s));
  late.connect();
  FakeConnection.last.emit('authorized'); // the listing starts...
  late.disconnect();                      // ...and the device is deleted meanwhile
  await tick();
  assert.equal(lateSessions.length, 0);
});

test('a bad encryption key throws from connect, not from somewhere unhandled', () => {
  const link = new BridgeLink({ host: 'h', encryptionKey: 'not-a-key' });
  assert.throws(() => link.connect(), /Encryption key/);
});

test('probe resolves with the session, disconnects, and rejects on an error or a timeout', async () => {
  const timers = { setTimeout: (fn) => { timers.fire = fn; return 1; }, clearTimeout: () => { timers.cleared = true; } };

  const pending = BridgeLink.probe({ host: 'h', ConnectionClass: FakeConnection }, { timers });
  const connection = FakeConnection.last;
  assert.equal(connection.options.reconnect, false);
  connection.emit('authorized');
  const session = await pending;
  assert.equal(session.entities.length, 8);
  assert.equal(connection.disconnected, true);
  assert.equal(connection.subscribed, 0, 'a probe does not subscribe to states');
  assert.equal(timers.cleared, true);

  const failing = BridgeLink.probe({ host: 'h', ConnectionClass: FakeConnection }, { timers });
  FakeConnection.last.emit('error', new Error('connect ECONNREFUSED'));
  await assert.rejects(failing, /ECONNREFUSED/);

  const silent = BridgeLink.probe({ host: 'h', ConnectionClass: FakeConnection }, { timers });
  timers.fire();
  await assert.rejects(silent, (err) => err.code === 'timeout');
  assert.equal(FakeConnection.last.disconnected, true);
});

// --- lights, times of day and events: classes the library has no entity for --------------------

const EXTRA_LISTING = [
  ['ListEntitiesLightResponse', { key: 30, name: 'Orientation light', deviceId: 11 }],
  ['ListEntitiesTimeResponse', { key: 31, name: 'Orientation light window 1 start', deviceId: 11 }],
  ['ListEntitiesEventResponse', { key: 32, name: 'Remote control button', deviceId: 21, eventTypesList: ['shower', 'shower_long'] }],
  ['ListEntitiesEventResponse', { key: 32, name: 'Remote control button', deviceId: 11, eventTypesList: [] }],
];

async function withExtras() {
  const link = new BridgeLink({ host: 'h', ConnectionClass: FakeConnection });
  const sessions = [];
  link.on('session', (session) => sessions.push(session));
  link.connect();
  const connection = FakeConnection.last;
  connection.listing = EXTRA_LISTING;
  connection.emit('authorized');
  await tick();
  return { connection, session: sessions[0] };
}

test('a light command sets only on/off, flagged as set, for its sub-device', async () => {
  const { connection, session } = await withExtras();
  const light = find(session, 'Light', 11);
  light.setState(true);
  light.setState(0);
  assert.deepEqual(connection.sent.map((m) => [m.constructor.type || m.constructor.name, m.getKey(), m.getDeviceId(), m.getHasState(), m.getState()]), [
    ['LightCommandRequest', 30, 11, true, true],
    ['LightCommandRequest', 30, 11, true, false],
  ]);
  // Nothing else of the light is touched: the color and the brightness stay the toilet's.
  for (const m of connection.sent) {
    assert.deepEqual([m.getHasBrightness(), m.getHasRgb(), m.getHasColorMode(), m.getHasTransitionLength(), m.getHasEffect()], [false, false, false, false, false]);
  }
  const seen = [];
  light.on('state', (state) => seen.push(state.state));
  connection.emit('message', 'LightStateResponse', { key: 30, deviceId: 11, state: true, brightness: 1 });
  connection.emit('message', 'LightStateResponse', { key: 30, deviceId: 0, state: false }); // another sub-device
  assert.deepEqual(seen, [true]);
});

test('a time entity reports and takes a time of day', async () => {
  const { connection, session } = await withExtras();
  const time = find(session, 'Time', 11);
  const seen = [];
  time.on('state', (state) => seen.push([state.hour, state.minute, state.missingState]));
  connection.emit('message', 'TimeStateResponse', { key: 31, deviceId: 11, hour: 22, minute: 30, second: 0, missingState: false });
  assert.deepEqual(seen, [[22, 30, false]]);
  time.setState('06:05');
  time.setState('23:59:30');
  assert.deepEqual(connection.sent.map((m) => [m.constructor.type || m.constructor.name, m.getKey(), m.getDeviceId(), m.getHour(), m.getMinute(), m.getSecond()]), [
    ['TimeCommandRequest', 31, 11, 6, 5, 0],
    ['TimeCommandRequest', 31, 11, 23, 59, 30],
  ]);
  for (const bad of ['24:00', '12:60', '7', 'noon', '', null, undefined, '12:00:61', '1:2']) {
    assert.throws(() => time.setState(bad), /not a time of day/, String(bad));
  }
  assert.throws(() => time.command({ state: '06:05' }), /needs an hour and a minute/);
  assert.equal(connection.sent.length, 2);
  assert.deepEqual(parseTime(' 7:05 '), { hour: 7, minute: 5, second: 0 });
});

test('an event reaches the event entity of its own sub-device, once, and is no state', async () => {
  const { connection, session } = await withExtras();
  const profile = find(session, 'Event', 21);
  const active = find(session, 'Event', 11);
  const heard = [];
  profile.on('event', (type) => heard.push(['profile', type]));
  active.on('event', (type) => heard.push(['session', type]));
  profile.on('state', () => heard.push(['state']));
  connection.emit('message', 'EventResponse', { key: 32, deviceId: 11, eventType: 'shower_long' });
  connection.emit('message', 'EventResponse', { key: 32, deviceId: 21, eventType: 'shower' });
  connection.emit('message', 'EventResponse', { key: 99, deviceId: 11, eventType: 'shower' }); // nobody's
  assert.deepEqual(heard, [['session', 'shower_long'], ['profile', 'shower']]);
  assert.equal(active.state, undefined);
  assert.throws(() => active.command(), /takes no commands/);
  // After the session nothing is routed any more.
  connection.emit('unauthorized');
  connection.emit('message', 'EventResponse', { key: 32, deviceId: 11, eventType: 'shower' });
  assert.equal(heard.length, 2);
});

// --- what the library reports late, on a socket that is gone ---------------------------------

test('the late hello timeout of a socket that has closed does not replace the real cause', () => {
  const link = new BridgeLink({ host: 'h', ConnectionClass: FakeConnection });
  const errors = [];
  link.on('error', (err) => errors.push(err.message));
  link.connect();
  const connection = FakeConnection.last;
  // No key entered, the bridge requires one: the Noise reject at once, the bridge hangs
  // up, and 5 s later the library's wait for the hello answer runs out.
  connection.emit('connected');
  connection.emit('error', new Error('Bad format: Encryption expected'));
  connection.connected = false;
  connection.emit('error', new Error('sendMessage timeout waiting for HelloResponse'));
  connection.emit('error', new Error('sendMessage timeout waiting for AuthenticationResponse'));
  assert.deepEqual(errors, ['Bad format: Encryption expected']);
});

test('a hello timeout is reported for a socket that is still up, not for one that only just came up', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const link = new BridgeLink({ host: 'h', ConnectionClass: FakeConnection });
  const errors = [];
  link.on('error', (err) => errors.push(err.message));
  link.connect();
  const connection = FakeConnection.last;
  connection.emit('connected');
  // The leftover of the socket before this one, 2 s into the new socket.
  t.mock.timers.tick(2000);
  connection.emit('error', new Error('sendMessage timeout waiting for HelloResponse'));
  assert.deepEqual(errors, []);
  // The bridge really does not answer: this socket's own timeout, 5 s after it came up.
  t.mock.timers.tick(3000);
  connection.emit('error', new Error('sendMessage timeout waiting for HelloResponse'));
  assert.deepEqual(errors, ['sendMessage timeout waiting for HelloResponse']);
  // Any other timeout is passed on whatever the socket's age.
  connection.emit('error', new Error('sendMessage timeout waiting for DeviceInfoResponse'));
  assert.equal(errors.length, 2);
});

// A connection whose two listing waits are settled by the test, as the library's are by
// the bridge's answer or by its own timer (which a closing socket does not cancel).
class SlowConnection extends FakeConnection {

  constructor(options) {
    super(options);
    this.waits = [];
  }

  _wait(what) {
    return new Promise((resolve, reject) => this.waits.push({ what, resolve, reject }));
  }

  async deviceInfoService() { return this._wait('DeviceInfoResponse'); }

  async sendMessageAwaitResponse(message, responseType) { return this._wait(responseType); }

}

test('a listing the bridge interrupted fails late without a word: no error, and the next socket is left alone', async () => {
  const link = new BridgeLink({ host: 'h', ConnectionClass: SlowConnection });
  const errors = [];
  const sessions = [];
  link.on('error', (err) => errors.push(err.message));
  link.on('session', (s) => sessions.push(s));
  link.connect();
  const connection = FakeConnection.last;
  connection.emit('connected');
  connection.emit('authorized'); // the listing starts: device info is asked for
  await tick();
  assert.deepEqual(connection.waits.map((w) => w.what), ['DeviceInfoResponse']);
  // The bridge hangs up. The library reports the cause, and the session is over.
  connection.emit('error', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }));
  connection.connected = false;
  connection.emit('unauthorized');
  // 15 s later the library has reconnected: the same connection object, a new socket,
  // which is up but has not said hello yet.
  connection.connected = true;
  connection.ended = false;
  connection.emit('connected');
  // Now the old wait runs out (the library gives the device info 5 s, the list 30 s).
  connection.waits[0].reject(new Error('sendMessage timeout waiting for DeviceInfoResponse'));
  await tick();
  assert.deepEqual(errors, ['read ECONNRESET'], 'the leftover does not replace the real cause');
  assert.equal(connection.ended, false, 'the new socket is not ended for the old listing');

  // The same for the list itself, with the next listing already under way.
  connection.emit('authorized');
  await tick();
  connection.waits[1].resolve(INFO);
  await tick();
  assert.equal(connection.waits[2].what, 'ListEntitiesDoneResponse');
  connection.connected = false;
  connection.emit('unauthorized');
  connection.connected = true;
  connection.emit('connected');
  connection.emit('authorized'); // the listing of the third socket
  await tick();
  connection.waits[2].reject(new Error('sendMessage timeout waiting for ListEntitiesDoneResponse'));
  await tick();
  assert.equal(errors.length, 1);
  assert.equal(connection.ended, false);
  // That third listing still completes into a session.
  connection.waits[3].resolve(INFO);
  await tick();
  connection.emit('message', 'ListEntitiesSwitchResponse', { key: 8, name: 'Apple Home', deviceId: 0 });
  connection.waits[4].resolve({});
  await tick();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].entities.length, 1);
  assert.equal(connection.subscribed, 1);
});

test('a listing that times out on the socket it was asked on is still an error, and ends that socket', async () => {
  const link = new BridgeLink({ host: 'h', ConnectionClass: SlowConnection });
  const errors = [];
  link.on('error', (err) => errors.push(err.message));
  link.connect();
  const connection = FakeConnection.last;
  connection.emit('connected');
  connection.emit('authorized');
  await tick();
  connection.waits[0].resolve(INFO);
  await tick();
  connection.waits[1].reject(new Error('sendMessage timeout waiting for ListEntitiesDoneResponse'));
  await tick();
  assert.deepEqual(errors, ['sendMessage timeout waiting for ListEntitiesDoneResponse']);
  assert.equal(connection.ended, true);
});

test('the link pings the bridge every 5 s and gives up after three misses, unless told otherwise', () => {
  const link = new BridgeLink({ host: 'h', ConnectionClass: FakeConnection });
  link.connect();
  assert.equal(FakeConnection.last.options.pingInterval, PING_INTERVAL_MS);
  assert.equal(FakeConnection.last.options.pingAttempts, PING_ATTEMPTS);
  assert.equal(PING_INTERVAL_MS, 5000);
  assert.equal(PING_ATTEMPTS, 3, 'never fewer: the ESP shares its radio with Bluetooth');
  const other = new BridgeLink({ host: 'h', ConnectionClass: FakeConnection, pingInterval: 300, pingAttempts: 4 });
  other.connect();
  assert.equal(FakeConnection.last.options.pingInterval, 300);
  assert.equal(FakeConnection.last.options.pingAttempts, 4);
  // The library's own connection takes both.
  const real = new BridgeLink({ host: '127.0.0.1', port: 1, reconnect: false });
  real.on('error', () => {});
  real.connect();
  assert.equal(real.connection.pingInterval, PING_INTERVAL_MS);
  assert.equal(real.connection.pingAttempts, PING_ATTEMPTS);
  real.disconnect();
});

test('a link that was hung up reports nothing more and its dead connection keeps an error listener', async () => {
  const link = new BridgeLink({ host: 'h', ConnectionClass: FakeConnection });
  const errors = [];
  link.on('error', (err) => errors.push(err.message));
  link.connect();
  const connection = FakeConnection.last;
  connection.failInfo = true;
  connection.emit('authorized'); // the listing starts and will fail...
  link.disconnect();             // ...after the link was hung up
  await tick();
  assert.deepEqual(errors, []);
  // disconnect() of the library removes every listener; an 'error' emitted afterwards
  // (its pending hello timeout) must find one, or the emit throws.
  assert.equal(connection.listenerCount('error'), 1);
  assert.doesNotThrow(() => connection.emit('error', new Error('sendMessage timeout waiting for HelloResponse')));
  assert.deepEqual(errors, []);
});
