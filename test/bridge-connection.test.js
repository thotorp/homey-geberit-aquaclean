'use strict';

// Connection handling of the Bridge device type: the API encryption key, the reason a
// bridge cannot be reached, following the bridge to a new address, the pairing scan,
// the day counters across a change of bridge, the "connection lost / restored" cards,
// and the commands the firmware would drop without a word.

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const EventEmitter = require('node:events');

const {
  BridgeDriver, INFO, session, device, state, seat,
} = require('./bridge-harness');
const { Connection, Discovery } = require('@2colors/esphome-native-api');
const PlaintextFrameHelper = require('@2colors/esphome-native-api/lib/utils/plaintextFrameHelper');
const NoiseFrameHelper = require('@2colors/esphome-native-api/lib/utils/noiseFrameHelper');
const { SPECS, CONTROL_KINDS } = require('../lib/bridge-entities');
const { BridgeLink } = require('../lib/bridge-link');
const { BridgeFlows } = require('../lib/bridge-flows');
const { commandGate } = require('../lib/bridge-gates');
const {
  cleanEncryptionKey, isValidEncryptionKey, linkErrorCode, linkErrorMessage, CAUSE_KEYS,
} = require('../lib/bridge-errors');
const app = require('../app.json');
const CARDS = require('../lib/bridge-flow.json');

const LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];
const KEY = Buffer.alloc(32, 9).toString('base64');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const english = (key) => key.split('.').reduce((node, part) => node && node[part], require('../locales/en.json'));
const bridgeDriver = app.drivers.find((d) => d.id === 'bridge');
const spec = (cap) => SPECS.find((s) => s.cap === cap);

function driver({ paired = [], results = null } = {}) {
  const drv = Object.create(BridgeDriver.prototype);
  drv.logs = [];
  drv.log = (...args) => drv.logs.push(args.join(' '));
  drv.error = (...args) => drv.logs.push(args.join(' '));
  drv.timers = [];
  drv.homey = {
    __: (key) => key,
    setTimeout: (fn, ms) => { const t = { fn, ms, live: true }; drv.timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.live = false; },
  };
  drv.getDevices = () => paired.map((id) => ({ getData: () => ({ id }) }));
  if (results) drv.getDiscoveryStrategy = () => ({ getDiscoveryResults: () => results });
  return drv;
}

/** A device with an address, whose first FakeLink is waiting for its session. */
async function connecting(options = {}) {
  const dev = await device({ settings: { host: '192.168.1.50', port: 6053, encryption_key: '' }, ...options });
  return dev;
}

// --- rank 6: the encryption key --------------------------------------------------------

test('the key check accepts what the library accepts and nothing the library throws on', () => {
  assert.equal(isValidEncryptionKey(''), true, 'no key: a plaintext build');
  assert.equal(isValidEncryptionKey(KEY), true);
  assert.equal(KEY.length, 44);
  const bad = [
    KEY.slice(0, -4), // 30 bytes
    `${KEY}AAAA`, // 35 bytes
    KEY.replace(/.$/, '!'),
    'not a key',
    'abc',
    KEY.replace(/\+|\//g, '-').replace(/^./, '-'), // URL-safe alphabet
    `${KEY.slice(0, 20)}\\${KEY.slice(21)}`, // the library's own check lets a backslash through
  ];
  for (const key of bad) assert.equal(isValidEncryptionKey(key), false, JSON.stringify(key));
  // The library's constructor is what would throw from a timer: it must agree.
  assert.doesNotThrow(() => new Connection({ host: 'h', encryptionKey: KEY }));
  assert.throws(() => new Connection({ host: 'h', encryptionKey: 'abc' }), /Encryption key must be base64 and 32 bytes long/);
  assert.throws(() => new Connection({ host: 'h', encryptionKey: `${KEY} ` }), /Encryption key/, 'a trailing space is enough for the library');
});

test('a pasted key loses its whitespace before it is checked or used', () => {
  assert.equal(cleanEncryptionKey(` ${KEY}\n`), KEY);
  assert.equal(cleanEncryptionKey(`${KEY.slice(0, 10)} \r\n\t${KEY.slice(10)}`), KEY);
  assert.equal(cleanEncryptionKey(null), '');
  assert.equal(cleanEncryptionKey(undefined), '');
});

test('a device whose stored key is malformed never throws, opens no link and says what is wrong', async () => {
  const dev = await device({ settings: { host: '192.168.1.50', port: 6053, encryption_key: 'abc' } });
  assert.equal(dev.links.length, 0, 'the library is never given the key');
  assert.equal(dev.unavailable, 'error.bridge.key_invalid');
  // The path that ran from a timer: a settings change, then the reconnect.
  assert.doesNotThrow(() => dev._reconnect());
  assert.equal(dev.links.length, 0);
  // Even a link that throws on construction stays inside _connect.
  dev.settings.encryption_key = KEY;
  dev._createLink = () => { throw new Error('Encryption key must be base64 and 32 bytes long'); };
  assert.doesNotThrow(() => dev._connect());
  assert.equal(dev.unavailable, 'error.bridge.key_invalid');
});

test('a key with whitespace around it connects with the clean key', async () => {
  const dev = await device({ settings: { host: ' 192.168.1.50 ', port: 6053, encryption_key: ` ${KEY}\n` } });
  assert.deepEqual(dev.links.map((l) => l.options), [{ host: '192.168.1.50', port: 6053, encryptionKey: KEY }]);
  assert.equal(dev.links[0].connects, 1);
  assert.equal(dev.unavailable, 'error.bridge.connecting');
});

test('settings refuse a malformed key with a localized error and accept a pasted one', async () => {
  const dev = await connecting();
  await assert.rejects(
    dev.onSettings({ newSettings: { encryption_key: 'abc' }, changedKeys: ['encryption_key'] }),
    /error\.bridge\.key_invalid/,
  );
  assert.equal(dev.timers.filter((t) => t.live && t.ms === 500).length, 0, 'no reconnect was scheduled');
  dev.settings.encryption_key = `${KEY} \n`;
  await dev.onSettings({ newSettings: { ...dev.settings }, changedKeys: ['encryption_key'] });
  await dev.runTimers(500);
  assert.equal(dev.links.length, 2);
  assert.equal(dev.links[0].closed, true);
  assert.equal(dev.links[1].options.encryptionKey, KEY);
  // An unrelated setting neither checks the key nor reconnects.
  await dev.onSettings({ newSettings: { ...dev.settings }, changedKeys: ['something_else'] });
  assert.equal(dev.timers.filter((t) => t.live && t.ms === 500).length, 0);
});

test('pairing refuses a malformed key before it reaches the library', async () => {
  let asked = 0;
  await assert.rejects(
    driver()._probe({ host: 'h', key: 'abc' }, async () => { asked += 1; return session(); }),
    /error\.bridge\.key_invalid/,
  );
  assert.equal(asked, 0);
});

test('the key is a password field in the device settings', () => {
  const fields = bridgeDriver.settings.flatMap((s) => s.children || [s]);
  const key = fields.find((f) => f.id === 'encryption_key');
  assert.equal(key.type, 'password');
  for (const l of LANGS) assert.ok(key.label[l] && key.hint[l], `encryption_key label and hint in ${l}`);
});

// --- rank 10: the cause of a failed connection -----------------------------------------

/** The error the library's own frame helper raises for these bytes from the bridge. */
function libraryError(helper, bytes, prepare = () => {}) {
  const errors = [];
  helper.on('error', (err) => errors.push(err));
  prepare(helper);
  helper.onData(Buffer.from(bytes));
  helper.removeAllListeners();
  assert.equal(errors.length, 1, 'the library reported one error');
  return errors[0];
}

test('the library\'s own errors for a wrong key or a plaintext/encrypted mismatch are told apart', () => {
  // No key entered, and the bridge answers with a Noise frame (it rejects the hello).
  const needsKey = libraryError(new PlaintextFrameHelper('127.0.0.1', 1), [1, 0, 19, 1, ...Buffer.from('Bad indicator byte')]);
  assert.match(needsKey.message, /Encryption expected/);
  assert.equal(linkErrorCode(needsKey), 'key_required');

  // A key entered, and the bridge answers in plaintext.
  const noEncryption = libraryError(new NoiseFrameHelper('127.0.0.1', 1, KEY, ''), [0, ...Buffer.from('Bad indicator byte')]);
  assert.equal(linkErrorCode(noEncryption), 'key_unexpected');

  // The bridge rejects the handshake: the key is not its key.
  const reason = Buffer.from('Handshake MAC failure');
  const rejected = libraryError(
    new NoiseFrameHelper('127.0.0.1', 1, KEY, ''),
    [1, 0, reason.length + 1, 1, ...reason],
    (helper) => { helper.handshakeState = 2; }, // waiting for the handshake answer
  );
  assert.match(rejected.message, /Handshake failure: Handshake MAC failure/);
  assert.equal(linkErrorCode(rejected), 'key_wrong');
});

test('socket errors, timeouts and unknown errors each get their cause', () => {
  const coded = (code) => Object.assign(new Error(`connect ${code} 192.168.1.50:6053`), { code });
  assert.equal(linkErrorCode(coded('ECONNREFUSED')), 'refused');
  assert.equal(linkErrorCode(coded('EHOSTUNREACH')), 'unreachable');
  assert.equal(linkErrorCode(coded('ENETUNREACH')), 'unreachable');
  assert.equal(linkErrorCode(coded('ETIMEDOUT')), 'unreachable');
  assert.equal(linkErrorCode(coded('ENOTFOUND')), 'not_found');
  assert.equal(linkErrorCode(coded('ECONNRESET')), 'closed');
  assert.equal(linkErrorCode(new Error('connect EHOSTUNREACH 192.168.1.50:6053')), 'unreachable', 'the code only in the text');
  assert.equal(linkErrorCode(new Error('Handshake timeout')), 'timeout');
  assert.equal(linkErrorCode(new Error('sendMessage timeout waiting for HelloResponse')), 'timeout');
  assert.equal(linkErrorCode(Object.assign(new Error('timeout'), { code: 'timeout' })), 'timeout');
  assert.equal(linkErrorCode(new Error('Encryption key must be base64 and 32 bytes long')), 'key_invalid');
  assert.equal(linkErrorCode(new Error('Failed find or parsed message type for Id: 999')), 'other');
  assert.equal(linkErrorCode(null), 'other');
  assert.equal(linkErrorCode('boom'), 'other');
});

test('the message names the address, and an unknown error keeps its own text', () => {
  const homey = { __: english };
  const refused = linkErrorMessage(homey, Object.assign(new Error('x'), { code: 'ECONNREFUSED' }), { host: '192.168.1.50', port: 6053 });
  assert.match(refused, /^192\.168\.1\.50 refused the connection on port 6053\./);
  const gone = linkErrorMessage(homey, Object.assign(new Error('x'), { code: 'EHOSTUNREACH' }), { host: '192.168.1.50', port: 6053 });
  assert.match(gone, /^Nothing answers at 192\.168\.1\.50\./);
  assert.equal(linkErrorMessage(homey, new Error('something odd')), 'Could not connect to the bridge: something odd');
  assert.equal(linkErrorMessage(homey, null), 'Could not connect to the bridge.');
  for (const code of Object.keys(CAUSE_KEYS)) {
    const text = linkErrorMessage(homey, Object.assign(new Error('x'), { code: code === 'timeout' ? 'timeout' : `_${code}` }), {});
    assert.ok(!text.includes('{{'), text);
  }
});

const freePort = () => new Promise((resolve) => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

test('over a real socket: nothing listening is "refused", at once', async () => {
  const port = await freePort();
  const started = Date.now();
  await assert.rejects(
    BridgeLink.probe({ host: '127.0.0.1', port, encryptionKey: '' }, { timeoutMs: 5000 }),
    (err) => {
      assert.equal(linkErrorCode(err), 'refused');
      return true;
    },
  );
  assert.ok(Date.now() - started < 4000, 'did not wait for the probe timeout');
});

test('over a real socket: a bridge that hangs up without a word is "closed", not a silent wait', async () => {
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', () => socket.destroy()); // drops the encrypted hello, as an old plaintext build does
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await assert.rejects(
      BridgeLink.probe({ host: '127.0.0.1', port: server.address().port, encryptionKey: KEY }, { timeoutMs: 5000 }),
      (err) => {
        assert.equal(err.code, 'closed');
        assert.equal(linkErrorCode(err), 'closed');
        return true;
      },
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('a device shows the cause instead of "connecting" for ever, and says it again on every failed attempt', async () => {
  const dev = await connecting();
  const [link] = dev.links;
  assert.equal(dev.unavailable, 'error.bridge.connecting');
  const refused = Object.assign(new Error('connect ECONNREFUSED 192.168.1.50:6053'), { code: 'ECONNREFUSED' });
  link.emit('error', refused);
  assert.equal(dev.unavailable, 'error.bridge.refused');
  assert.match(dev.errors.join('\n'), /bridge error: connect ECONNREFUSED/);
  // The link retries every 15 s: the same failure says the same thing again, so that
  // nothing else can leave the device looking available (see the tests below).
  const before = dev.unavailableLog.length;
  link.emit('error', refused);
  link.emit('error', refused);
  assert.equal(dev.unavailableLog.length, before + 2);
  assert.deepEqual(dev.unavailableLog.slice(-2), ['error.bridge.refused', 'error.bridge.refused']);
  // Another cause replaces it.
  link.emit('error', new Error('Handshake failure: Handshake MAC failure'));
  assert.equal(dev.unavailable, 'error.bridge.key_wrong');
  // A Flow card meanwhile gets the cause, not "try again in a moment".
  assert.equal(dev.bridgeUnavailableError('aqc_flush').message, 'error.bridge.key_wrong');

  // Connected: available, and the cause is forgotten.
  link.emit('session', session());
  await tick();
  assert.equal(dev.available, true);
  assert.equal(dev._linkCause, null);
});

// Homey's discovery strategy sets a device available by itself after
// onDiscoveryAvailable. The device owns its availability: it says "unavailable" again.
test('a device Homey set available from outside is unavailable again after the next failed attempt', async () => {
  const dev = await connecting();
  const [link] = dev.links;
  const refused = Object.assign(new Error('connect ECONNREFUSED 192.168.1.50:6053'), { code: 'ECONNREFUSED' });
  link.emit('error', refused);
  await dev.setAvailable(); // what Homey does
  assert.equal(dev.available, true);
  assert.equal(dev.isBridgeReachable(), false);
  link.emit('error', refused); // the same cause as before
  assert.equal(dev.available, false);
  assert.equal(dev.unavailable, 'error.bridge.refused');
});

test('after a discovery callback the device restates that it is away, also in the states that have no retry', async () => {
  const AFTER = 1000;
  // A malformed key: no link, so no error will ever come to repair it.
  const bad = await device({ settings: { host: '192.168.1.50', port: 6053, encryption_key: 'abc' } });
  assert.equal(bad.links.length, 0);
  await bad.onDiscoveryAvailable({ id: 'aabbccddeeff', address: '192.168.1.50' });
  await bad.setAvailable(); // Homey, once the callback has resolved
  assert.equal(bad.available, true);
  await bad.runTimers(AFTER);
  assert.equal(bad.available, false);
  assert.equal(bad.unavailable, 'error.bridge.key_invalid');

  // No address at all.
  const blank = await device();
  await blank.onDiscoveryAvailable(null);
  await blank.setAvailable();
  await blank.runTimers(AFTER);
  assert.equal(blank.available, false);
  assert.equal(blank.unavailable, 'error.bridge.no_address');

  // Still connecting, or failing with a cause: the text that was showing comes back.
  const dev = await connecting();
  dev.onDiscoveryLastSeenChanged({ id: 'aabbccddeeff', address: '192.168.1.50' });
  dev.onDiscoveryAddressChanged({ id: 'aabbccddeeff', address: '192.168.1.50' });
  assert.equal(dev.timers.filter((t) => t.live && t.ms === AFTER).length, 1, 'one pending restatement, not one per callback');
  await dev.setAvailable();
  await dev.runTimers(AFTER);
  assert.equal(dev.unavailable, 'error.bridge.connecting');
  assert.equal(dev.available, false);
  dev.links[0].emit('error', new Error('Handshake failure: Handshake MAC failure'));
  await dev.onDiscoveryAvailable({ id: 'aabbccddeeff', address: '192.168.1.50' });
  await dev.setAvailable();
  await dev.runTimers(AFTER);
  assert.equal(dev.unavailable, 'error.bridge.key_wrong');
  assert.equal(dev.available, false);
});

test('with a session a discovery callback leaves the device available, and a deleted device restates nothing', async () => {
  const dev = await connecting();
  dev.links[0].emit('session', session());
  await tick();
  assert.equal(dev.available, true);
  const shown = dev.unavailableLog.length;
  await dev.onDiscoveryAvailable({ id: 'aabbccddeeff', address: '192.168.1.50' });
  await dev.runTimers(1000);
  assert.equal(dev.available, true);
  assert.equal(dev.unavailableLog.length, shown);
  // The bridge drops: unavailable, and that is what a later callback restates.
  dev.links[0].emit('disconnected');
  dev.onDiscoveryLastSeenChanged({ id: 'aabbccddeeff', address: '192.168.1.50' });
  await dev.setAvailable();
  await dev.runTimers(1000);
  assert.equal(dev.unavailable, 'error.bridge.disconnected');
  assert.equal(dev.available, false);

  const gone = await connecting();
  gone.onDiscoveryLastSeenChanged({ id: 'aabbccddeeff', address: '192.168.1.50' });
  await gone.onDeleted();
  assert.equal(gone.timers.filter((t) => t.live).length, 0, 'the restatement is cancelled with the device');
  const before = gone.unavailableLog.length;
  gone.onDiscoveryLastSeenChanged({ id: 'aabbccddeeff', address: '192.168.1.50' });
  await gone.runTimers();
  assert.equal(gone.unavailableLog.length, before);
});

test('an error during a session is only logged; the session ends through "disconnected"', async () => {
  const dev = await connecting();
  const [link] = dev.links;
  link.emit('session', session());
  await tick();
  link.emit('error', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }));
  assert.equal(dev.available, true);
  link.emit('disconnected');
  assert.equal(dev.unavailable, 'error.bridge.disconnected');
  link.emit('error', Object.assign(new Error('connect EHOSTUNREACH'), { code: 'EHOSTUNREACH' }));
  assert.equal(dev.unavailable, 'error.bridge.unreachable');
});

test('events of a link that was replaced are ignored', async () => {
  const dev = await connecting();
  const [old] = dev.links;
  dev._reconnect();
  assert.equal(dev.links.length, 2);
  old.emit('error', Object.assign(new Error('late'), { code: 'ECONNREFUSED' }));
  old.emit('disconnected');
  assert.equal(dev.unavailable, 'error.bridge.connecting');
});

test('pairing shows the cause in the user\'s language, with the address', async () => {
  const drv = driver();
  drv.homey.__ = english;
  const fail = (err) => drv._probe({ host: '192.168.1.50', port: 6053, key: KEY }, async () => { throw err; });
  await assert.rejects(fail(Object.assign(new Error('connect ECONNREFUSED 192.168.1.50:6053'), { code: 'ECONNREFUSED' })), /^Error: 192\.168\.1\.50 refused the connection on port 6053/);
  await assert.rejects(fail(Object.assign(new Error('connect EHOSTUNREACH'), { code: 'EHOSTUNREACH' })), /Nothing answers at 192\.168\.1\.50/);
  await assert.rejects(fail(new Error('Handshake failure: Handshake MAC failure')), /The bridge rejected the API encryption key/);
  await assert.rejects(fail(new Error('Bad format: Encryption expected')), /requires an API encryption key/);
  await assert.rejects(fail(new Error('Bad format. Expected 1 at the begin')), /does not use encryption/);
  await assert.rejects(fail(Object.assign(new Error('getaddrinfo ENOTFOUND bridge.local'), { code: 'ENOTFOUND' })), /cannot find the name 192\.168\.1\.50/);
  await assert.rejects(fail(Object.assign(new Error('timeout'), { code: 'timeout' })), /Timed out waiting for the bridge/);
  await assert.rejects(fail(new Error('something odd')), /Could not connect to the bridge: something odd/);
  assert.ok(drv.logs.some((l) => l.includes('something odd')), 'the raw error is logged');
});

// --- rank 24: following the bridge to a new address -------------------------------------

test('the bridge driver has Homey\'s mDNS discovery of ESPHome nodes, identified by MAC', () => {
  assert.deepEqual(app.discovery.esphome, {
    type: 'mdns-sd',
    'mdns-sd': { name: 'esphomelib', protocol: 'tcp' },
    id: '{{txt.mac}}',
  });
  assert.equal(bridgeDriver.discovery, 'esphome');
  assert.equal(app.drivers.find((d) => d.id === 'mera_comfort').discovery, undefined, 'the proxy driver is untouched');
});

test('a discovery result belongs to the device with the same MAC, however it is written', async () => {
  const dev = await connecting();
  assert.equal(dev.onDiscoveryResult({ id: 'aabbccddeeff' }), true);
  assert.equal(dev.onDiscoveryResult({ id: 'AA:BB:CC:DD:EE:FF' }), true);
  assert.equal(dev.onDiscoveryResult({ id: 'aabbccddee00' }), false);
  assert.equal(dev.onDiscoveryResult({}), false);
  assert.equal(dev.onDiscoveryResult(null), false);
  // A device paired without a MAC (its address is its id) matches nothing.
  const old = await connecting({ id: '192.168.1.50' });
  assert.equal(old.onDiscoveryResult({ id: '192168150' }), false);
});

test('with no connection, the device follows the bridge to its new IP address and keeps its baselines', async () => {
  const dev = await connecting();
  const [first] = dev.links;
  const s = session();
  first.emit('session', s);
  await tick();
  s.byCap('aqc_stat_users').emit('state', state(100));
  s.byCap('aqc_stat_users').emit('state', state(103));
  assert.equal(dev.values.aqc_visits_today, 3);

  // The bridge restarts with another address. The old session is still thought alive.
  dev.onDiscoveryAddressChanged({ id: 'aabbccddeeff', address: '192.168.1.77', port: 6053 });
  await tick();
  assert.equal(dev.links.length, 1, 'a working connection is not moved');
  assert.equal(dev.settings.host, '192.168.1.50');

  first.emit('disconnected');
  await tick();
  assert.equal(dev.settings.host, '192.168.1.77', 'the IP address in the settings follows');
  assert.equal(dev.links.length, 2);
  assert.equal(first.closed, true);
  assert.equal(dev.links[1].options.host, '192.168.1.77');
  assert.match(dev.logs.join('\n'), /the bridge moved from 192\.168\.1\.50 to 192\.168\.1\.77: following it/);

  // The same bridge: today's count stands, and a value that changed meanwhile still fires.
  const again = session();
  dev.links[1].emit('session', again);
  await tick();
  again.byCap('aqc_stat_users').emit('state', state(104));
  assert.equal(dev.values.aqc_visits_today, 4);
  assert.equal(dev._lastValue.get('aqc_stat_users'), 104);
  assert.equal(dev.store.dayCounts.moved, undefined);
});

test('a failed attempt at the old address moves to the address mDNS gave meanwhile', async () => {
  const dev = await connecting();
  const [first] = dev.links;
  first.emit('error', Object.assign(new Error('connect EHOSTUNREACH'), { code: 'EHOSTUNREACH' }));
  assert.equal(dev.links.length, 1, 'nothing known yet');
  await dev.onDiscoveryAvailable({ id: 'aabbccddeeff', address: '192.168.1.77' });
  await tick();
  assert.equal(dev.links.length, 2);
  assert.equal(dev.links[1].options.host, '192.168.1.77');
  // Seen again at the address in use: nothing to do.
  dev.onDiscoveryLastSeenChanged({ id: 'aabbccddeeff', address: '192.168.1.77' });
  await tick();
  assert.equal(dev.links.length, 2);
});

test('a host name in the settings stays as typed; the link uses the address mDNS gave', async () => {
  const dev = await device({ settings: { host: 'geberit-aquaclean.local', port: 6053, encryption_key: '' } });
  assert.equal(dev.links[0].options.host, 'geberit-aquaclean.local');
  dev.links[0].emit('error', Object.assign(new Error('getaddrinfo ENOTFOUND geberit-aquaclean.local'), { code: 'ENOTFOUND' }));
  assert.equal(dev.unavailable, 'error.bridge.not_found');
  await dev.onDiscoveryAvailable({ id: 'aabbccddeeff', address: '192.168.1.77' });
  await tick();
  assert.equal(dev.settings.host, 'geberit-aquaclean.local');
  assert.equal(dev.links[1].options.host, '192.168.1.77');
});

test('an address typed in the settings wins over what mDNS said before', async () => {
  const dev = await connecting();
  dev.onDiscoveryLastSeenChanged({ id: 'aabbccddeeff', address: '192.168.1.50' });
  dev.settings.host = '192.168.1.99';
  await dev.onSettings({ newSettings: { ...dev.settings }, changedKeys: ['host'] });
  await dev.runTimers(500);
  assert.equal(dev.links.at(-1).options.host, '192.168.1.99');
  dev.links.at(-1).emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
  await tick();
  assert.equal(dev.settings.host, '192.168.1.99', 'not pulled back to the old address');
  assert.equal(dev.links.at(-1).options.host, '192.168.1.99');
});

test('a device pointed by hand at another bridge is not pulled back by mDNS', async () => {
  const dev = await connecting();
  const other = session({ info: { ...INFO, macAddress: '11:22:33:44:55:66' } });
  dev.links[0].emit('session', other);
  await tick();
  assert.equal(dev.store.foreignHost, '192.168.1.50');
  assert.match(dev.logs.join('\n'), /another bridge \(MAC 112233445566\) than the one this device was paired with \(aabbccddeeff\)/);
  dev.links[0].emit('disconnected');
  await dev.onDiscoveryAvailable({ id: 'aabbccddeeff', address: '192.168.1.77' });
  await tick();
  assert.equal(dev.links.length, 1);
  assert.equal(dev.settings.host, '192.168.1.50');

  // After an app restart too: the note is in the device store.
  const restarted = await connecting({ store: { foreignHost: '192.168.1.50' } });
  await restarted.onDiscoveryAvailable({ id: 'aabbccddeeff', address: '192.168.1.77' });
  await tick();
  assert.equal(restarted.links.length, 1);
  // Back on its own bridge, the note goes.
  restarted.links[0].emit('session', session());
  await tick();
  assert.equal(restarted.store.foreignHost, null);
});

test('the discovery callbacks never throw or reject, whatever Homey hands them', async () => {
  const dev = await connecting();
  dev.setSettings = async () => { throw new Error('settings are locked'); };
  await assert.doesNotReject(dev.onDiscoveryAvailable(null));
  await assert.doesNotReject(dev.onDiscoveryAvailable({}));
  assert.doesNotThrow(() => dev.onDiscoveryAddressChanged(undefined));
  assert.doesNotThrow(() => dev.onDiscoveryLastSeenChanged({ address: 42 }));
  await tick();
  // The address could not be stored: it is used for this run all the same.
  await dev.onDiscoveryAvailable({ id: 'aabbccddeeff', address: '192.168.1.77' });
  await tick();
  assert.equal(dev.links.at(-1).options.host, '192.168.1.77');
  assert.match(dev.errors.join('\n'), /could not store the new bridge address: settings are locked/);
});

test('the pairing list finds a bridge by its project or its name, and leaves the proxy out', () => {
  const { looksLikeBridge } = BridgeDriver;
  assert.equal(looksLikeBridge({ names: ['geberit-aquaclean.local', 'Geberit AquaClean Bridge'] }), true, 'the example YAML name');
  assert.equal(looksLikeBridge({ names: ['aquaclean-1a2b3c.local'] }), true);
  assert.equal(looksLikeBridge({ project: 'geberit.aquaclean', names: ['bathroom-esp.local', 'Bathroom'] }), true, 'a renamed bridge');
  assert.equal(looksLikeBridge({ project: 'Geberit.AquaClean', names: [] }), true);
  assert.equal(looksLikeBridge({ names: ['geberit-aquaclean-proxy.local'] }), false, 'the other device type');
  assert.equal(looksLikeBridge({ project: 'esphome.bluetooth-proxy', names: ['living-room.local'] }), false);
  assert.equal(looksLikeBridge({ names: [undefined, null] }), false);
  assert.equal(looksLikeBridge({}), false);
});

test('pairing lists the bridges Homey\'s discovery knows, without opening a socket', async () => {
  const drv = driver({
    results: {
      aabbccddeeff: { id: 'aabbccddeeff', address: '192.168.1.50', port: 6053, host: 'geberit-aquaclean', name: 'geberit-aquaclean', txt: { friendly_name: 'Geberit AquaClean Bridge', mac: 'aabbccddeeff' } },
      112233445566: { id: '112233445566', address: '192.168.1.60', host: 'bathroom-esp', txt: { project_name: 'geberit.aquaclean' } },
      proxy: { id: '0000000000aa', address: '192.168.1.61', host: 'geberit-aquaclean-proxy', txt: {} },
      lamp: { id: '0000000000bb', address: '192.168.1.62', host: 'lamp', txt: { project_name: 'acme.lamp' } },
      nowhere: { id: '0000000000cc', host: 'geberit-aquaclean-2', txt: {} },
    },
  });
  drv._scan = () => { throw new Error('must not scan'); };
  assert.deepEqual(await drv._discover(), [
    { name: 'Geberit AquaClean Bridge', host: '192.168.1.50', port: 6053 },
    { name: 'bathroom-esp', host: '192.168.1.60', port: 6053 },
  ]);
});

// --- rank 25: the app's own mDNS scan -----------------------------------------------------

test('pairing falls back to its own scan when Homey knows no bridge, or its discovery fails', async () => {
  const empty = driver({ results: {} });
  empty._scan = async () => [{ name: 'x', host: '1.2.3.4', port: 6053 }];
  assert.deepEqual(await empty._discover(), [{ name: 'x', host: '1.2.3.4', port: 6053 }]);
  const broken = driver();
  broken.getDiscoveryStrategy = () => { throw new Error('no strategy'); };
  broken._scan = async () => [];
  assert.deepEqual(await broken._discover(), []);
});

/** A dgram socket that cannot bind, for the real multicast-dns and the real Discovery. */
function deadSocket(code) {
  const socket = new EventEmitter();
  socket.closed = 0;
  socket.bind = () => setImmediate(() => socket.emit('error', Object.assign(new Error(`bind ${code} 0.0.0.0:5353`), { code })));
  socket.close = (cb) => { socket.closed += 1; if (cb) cb(); };
  socket.send = () => {};
  socket.addMembership = () => {};
  socket.dropMembership = () => {};
  socket.setMulticastTTL = () => {};
  socket.setMulticastLoopback = () => {};
  socket.setMulticastInterface = () => {};
  socket.address = () => ({ port: 5353 });
  return socket;
}

test('a scan whose socket cannot bind ends at once, closes the socket and throws nothing', async () => {
  for (const code of ['EADDRINUSE', 'EACCES']) {
    const socket = deadSocket(code);
    class DeadDiscovery extends Discovery {

      constructor() { super({ socket }); }

    }
    const drv = driver();
    // Without the 'error' listener the library's event would be thrown inside the
    // socket callback, and this test would die of an uncaught exception.
    assert.deepEqual(await drv._scan(4000, DeadDiscovery), []);
    assert.equal(socket.closed, 1, 'the socket is closed');
    assert.equal(drv.timers.filter((t) => t.live).length, 0, 'the scan timer is cleared');
    assert.ok(drv.logs.some((l) => l.includes(`discovery: scan stopped: bind ${code}`)), drv.logs.join('\n'));
  }
});

class FakeDiscovery extends EventEmitter {

  constructor() {
    super();
    FakeDiscovery.last = this;
    this.destroyed = 0;
    this.mdns = new EventEmitter();
  }

  run() { if (FakeDiscovery.failRun) throw new Error('no network'); }

  destroy() { this.destroyed += 1; }

}

test('a scan lists the bridges that answer and closes its socket when the time is up', async () => {
  const drv = driver();
  const scan = drv._scan(4000, FakeDiscovery);
  const discovery = FakeDiscovery.last;
  discovery.emit('info', { host: 'geberit-aquaclean.local', address: '192.168.1.50', port: 6053, mac: 'aabbccddeeff', friendly_name: 'Geberit AquaClean Bridge' });
  discovery.emit('info', { host: 'geberit-aquaclean.local', address: '192.168.1.50', port: 6053, mac: 'aabbccddeeff', friendly_name: 'Geberit AquaClean Bridge' });
  discovery.emit('info', { host: 'bathroom.local', address: '192.168.1.60', project_name: 'geberit.aquaclean' });
  discovery.emit('info', { host: 'geberit-aquaclean-proxy.local', address: '192.168.1.61' });
  discovery.emit('info', { host: 'lamp.local', address: '192.168.1.62' });
  discovery.emit('info', {});
  discovery.emit('info', null);
  discovery.mdns.emit('warning', new Error('could not join on one interface'));
  assert.equal(discovery.destroyed, 0);
  const [timer] = drv.timers;
  assert.equal(timer.ms, 4000);
  timer.fn();
  assert.deepEqual(await scan, [
    { name: 'Geberit AquaClean Bridge', host: '192.168.1.50', port: 6053 },
    { name: 'bathroom.local', host: '192.168.1.60', port: 6053 },
  ]);
  assert.equal(discovery.destroyed, 1);
  // A late error or a second timer run does not close it twice.
  discovery.mdns.emit('error', new Error('late'));
  timer.fn();
  assert.equal(discovery.destroyed, 1);
});

test('a scan that cannot start, or fails midway, still closes what it opened', async () => {
  const drv = driver();
  FakeDiscovery.failRun = true;
  try {
    assert.deepEqual(await drv._scan(4000, FakeDiscovery), []);
    assert.equal(FakeDiscovery.last.destroyed, 1, 'closed although run() threw');
  } finally {
    FakeDiscovery.failRun = false;
  }
  class Unbuildable { constructor() { throw new Error('no dgram here'); } }
  assert.deepEqual(await drv._scan(4000, Unbuildable), []);

  const scan = drv._scan(4000, FakeDiscovery);
  FakeDiscovery.last.emit('info', { host: 'geberit-aquaclean.local', address: '192.168.1.50' });
  FakeDiscovery.last.mdns.emit('error', Object.assign(new Error('bind EADDRINUSE'), { code: 'EADDRINUSE' }));
  assert.deepEqual(await scan, [{ name: 'geberit-aquaclean.local', host: '192.168.1.50', port: 6053 }], 'what was found so far is kept');
  assert.equal(FakeDiscovery.last.destroyed, 1);
  assert.equal(drv.timers.filter((t) => t.live).length, 0);
});

// --- rank 31: day counters and another bridge ------------------------------------------------

async function countingDevice() {
  const dev = await connecting();
  const s = session();
  dev.links[0].emit('session', s);
  await tick();
  s.byCap('aqc_stat_users').emit('state', state(100));
  s.byCap('aqc_stat_users').emit('state', state(105));
  assert.equal(dev.values.aqc_visits_today, 5);
  assert.equal(dev.store.dayCounts.bridge, 'aabbccddeeff');
  return dev;
}

async function changeAddress(dev, host) {
  dev.settings.host = host;
  await dev.onSettings({ newSettings: { ...dev.settings }, changedKeys: ['host'] });
  await dev.runTimers(500);
  return dev.links.at(-1);
}

test('pointing the device at another bridge starts the day counters again', async () => {
  const dev = await countingDevice();
  const link = await changeAddress(dev, '192.168.1.99');
  const other = session({ info: { ...INFO, macAddress: '11:22:33:44:55:66' } });
  link.emit('session', other);
  await tick();
  assert.equal(dev.values.aqc_visits_today, null, 'no count until the other toilet has reported');
  // A much higher lifetime total on the other toilet is not "today".
  other.byCap('aqc_stat_users').emit('state', state(9000));
  assert.equal(dev.values.aqc_visits_today, 0);
  other.byCap('aqc_stat_users').emit('state', state(9002));
  assert.equal(dev.values.aqc_visits_today, 2);
  assert.equal(dev.store.dayCounts.bridge, '112233445566');
  assert.match(dev.logs.join('\n'), /day counters: another bridge than before \(aabbccddeeff -> 112233445566\)/);
});

test('correcting the address of the same bridge keeps today\'s counts', async () => {
  const dev = await countingDevice();
  const link = await changeAddress(dev, '192.168.1.99');
  assert.equal(dev.store.dayCounts.moved, true, 'undecided until the bridge has answered');
  const same = session();
  link.emit('session', same);
  await tick();
  same.byCap('aqc_stat_users').emit('state', state(106));
  assert.equal(dev.values.aqc_visits_today, 6);
  assert.equal(dev.store.dayCounts.moved, undefined);
});

test('a changed port counts as a changed address; a changed key does not', async () => {
  const dev = await countingDevice();
  dev.settings.encryption_key = KEY;
  await dev.onSettings({ newSettings: { ...dev.settings }, changedKeys: ['encryption_key'] });
  assert.equal(dev.store.dayCounts.moved, undefined);
  dev.settings.port = 6054;
  await dev.onSettings({ newSettings: { ...dev.settings }, changedKeys: ['port'] });
  assert.equal(dev.store.dayCounts.moved, true);
});

test('when the bridge of the stored totals is unknown, a changed address decides', async () => {
  // Stored by an app version that did not note the bridge.
  const today = new Date().toLocaleDateString('en-CA');
  const stored = { dayCounts: { date: today, base: { aqc_stat_users: 100 }, last: { aqc_stat_users: 105 } } };
  const kept = await connecting({ store: stored });
  const s1 = session();
  kept.links[0].emit('session', s1);
  await tick();
  s1.byCap('aqc_stat_users').emit('state', state(106));
  assert.equal(kept.values.aqc_visits_today, 6, 'no change of address: the totals are this bridge\'s');
  assert.equal(kept.store.dayCounts.bridge, 'aabbccddeeff');

  const moved = await connecting({ store: { dayCounts: { ...stored.dayCounts, moved: true } } });
  const s2 = session({ info: { ...INFO, macAddress: '' } });
  moved.links[0].emit('session', s2);
  await tick();
  s2.byCap('aqc_stat_users').emit('state', state(9000));
  assert.equal(moved.values.aqc_visits_today, 0);
});

// --- rank 9: connection lost / restored, and the reachable condition --------------------------

function withFlows(dev) {
  const fired = [];
  const cards = new Map();
  const homey = {
    flow: ['getDeviceTriggerCard', 'getConditionCard', 'getActionCard'].reduce((flow, name) => {
      flow[name] = (id) => {
        if (!cards.has(id)) {
          cards.set(id, {
            registerRunListener(fn) { this.run = fn; return this; },
            registerArgumentAutocompleteListener() { return this; },
            async trigger(device, tokens, triggerState) { fired.push({ id, device, tokens, state: triggerState }); },
          });
        }
        return cards.get(id);
      };
      return flow;
    }, {}),
  };
  dev.homey.app.bridgeFlows = new BridgeFlows(homey);
  return { fired, cards };
}

test('the connection cards exist for the bridge driver in all 13 languages and do not speak of Bluetooth', () => {
  const find = (section, id) => app.flow[section].find((c) => c.id === id);
  const lost = find('triggers', 'bridge_connection_lost');
  const restored = find('triggers', 'bridge_connection_restored');
  const reachable = find('conditions', 'bridge_reachable');
  for (const card of [lost, restored, reachable]) {
    assert.ok(card);
    assert.deepEqual(card.args, [{ name: 'device', type: 'device', filter: 'driver_id=bridge' }]);
    for (const field of ['title', 'hint']) {
      assert.deepEqual(Object.keys(card[field]).sort(), [...LANGS].sort(), `${card.id}.${field}`);
      for (const l of LANGS) {
        assert.ok(card[field][l].trim(), `${card.id}.${field}.${l}`);
        assert.ok(!/[\u2014]| \u2013 /.test(card[field][l]), `${card.id}.${field}.${l} has a dash`);
        if (l !== 'en') assert.notEqual(card[field][l], card[field].en, `${card.id}.${field}.${l} is still English`);
      }
    }
    for (const l of LANGS) assert.ok(!/bluetooth/i.test(card.title[l]), `${card.id}.title.${l}`);
  }
  for (const l of LANGS) assert.match(reachable.title[l], /!\{\{[^|{}]+\|[^|{}]+\}\}/, `inversion in ${l}`);
  assert.deepEqual(CARDS.filter((c) => /^link_|^reachable$/.test(c.kind)), [
    { id: 'bridge_connection_lost', kind: 'link_lost' },
    { id: 'bridge_connection_restored', kind: 'link_restored' },
    { id: 'bridge_reachable', kind: 'reachable' },
  ]);
});

test('"lost" fires after a minute without the bridge, once, and "restored" when it is back', async () => {
  const dev = await connecting();
  const { fired } = withFlows(dev);
  const [link] = dev.links;
  link.emit('session', session());
  await tick();
  assert.deepEqual(fired, []);

  link.emit('disconnected');
  const timer = dev.timers.find((t) => t.live && t.ms === 60 * 1000);
  assert.ok(timer, 'a one-minute timer runs');
  // Failed attempts meanwhile start no second timer.
  link.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
  assert.equal(dev.timers.filter((t) => t.live && t.ms === 60 * 1000).length, 1);
  await dev.runTimers(60 * 1000);
  assert.deepEqual(fired.map((f) => f.id), ['bridge_connection_lost']);
  assert.equal(fired[0].device, dev);

  // Still away: nothing more, whatever happens.
  link.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
  dev._reconnect();
  await dev.runTimers(60 * 1000);
  assert.deepEqual(fired.map((f) => f.id), ['bridge_connection_lost']);

  dev.links.at(-1).emit('session', session());
  await tick();
  assert.deepEqual(fired.map((f) => f.id), ['bridge_connection_lost', 'bridge_connection_restored']);
  // And again from the start.
  dev.links.at(-1).emit('disconnected');
  await dev.runTimers(60 * 1000);
  assert.deepEqual(fired.map((f) => f.id), ['bridge_connection_lost', 'bridge_connection_restored', 'bridge_connection_lost']);
});

test('a short drop, such as a restart of the bridge, fires neither card', async () => {
  const dev = await connecting();
  const { fired } = withFlows(dev);
  const [link] = dev.links;
  link.emit('session', session());
  await tick();
  link.emit('disconnected');
  const timer = dev.timers.find((t) => t.live && t.ms === 60 * 1000);
  link.emit('session', session());
  await tick();
  assert.equal(timer.live, false, 'the timer is cancelled by the new session');
  await dev.runTimers(60 * 1000);
  assert.deepEqual(fired, []);
});

test('a bridge that cannot be reached when the app starts is "lost" after a minute too', async () => {
  const dev = await connecting();
  const { fired } = withFlows(dev);
  await dev.runTimers(60 * 1000);
  assert.deepEqual(fired.map((f) => f.id), ['bridge_connection_lost']);
  // A device without an address has nothing to lose.
  const blank = await device();
  withFlows(blank);
  assert.equal(blank.timers.filter((t) => t.live && t.ms === 60 * 1000).length, 0);
});

test('deleting the device stops the timers of the connection', async () => {
  const dev = await connecting();
  await dev.onDeleted();
  assert.equal(dev.timers.filter((t) => t.live).length, 0);
  assert.equal(dev.links[0].closed, true);
});

test('the "bridge is reachable" condition answers from the connection, not from a value', async () => {
  const dev = await connecting();
  const { cards } = withFlows(dev);
  const run = () => cards.get('bridge_reachable').run({ device: dev });
  assert.equal(await run(), false);
  dev.links[0].emit('session', session());
  await tick();
  assert.equal(await run(), true);
  dev.links[0].emit('disconnected');
  assert.equal(await run(), false);
});

test('without a connection to the bridge every other condition fails instead of answering from old values', async () => {
  const dev = await connecting();
  const { cards } = withFlows(dev);
  const s = session();
  dev.links[0].emit('session', s);
  await tick();
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  s.byCap('aqc_spray_intensity').emit('state', state(4));
  s.byCap('aqc_water_hardness').emit('state', state('Hard'));
  const conditions = CARDS.filter((c) => ['is_on', 'above', 'equals'].includes(c.kind));
  const argsFor = (card) => ({ device: dev, value: card.kind === 'above' ? 1 : 'Hard', profile: '1' });
  const toilet = conditions.find((c) => c.cap === 'aqc_toilet_connected');
  assert.equal(await cards.get(toilet.id).run(argsFor(toilet)), true);

  dev.links[0].emit('disconnected');
  assert.equal(dev.values.aqc_toilet_connected, true, 'the last value is still in the capability');
  for (const card of conditions) {
    await assert.rejects(cards.get(card.id).run(argsFor(card)), /error\.bridge\.disconnected|error\.bridge\.entity_unavailable/, card.id);
  }
  // With the cause, once the link has one.
  dev.links[0].emit('error', Object.assign(new Error('connect EHOSTUNREACH'), { code: 'EHOSTUNREACH' }));
  await assert.rejects(cards.get(toilet.id).run(argsFor(toilet)), /error\.bridge\.unreachable/);
});

// --- rank 7: commands the firmware would drop -----------------------------------------------

test('the gates follow the firmware: who needs the toilet, the seat, or maintenance', () => {
  const controls = SPECS.filter((s) => CONTROL_KINDS.has(s.kind) || s.kind === 'text');
  const gates = Object.fromEntries(controls.map((s) => [s.cap, commandGate(s)]));
  // send_command 0x00, 0x01 and 0x02. The "dryer" switch is the session setting, not the toggle.
  assert.deepEqual(controls.filter((s) => gates[s.cap].seated).map((s) => s.cap), ['aqc_shower', 'aqc_lady_shower', 'aqc_dryer_toggle']);
  assert.equal(gates.aqc_dryer.seated, false, 'a session setting may be written before sitting down');
  // The odor commands (0x0C, 0x0D) and the light (0x14) work with nobody seated.
  for (const cap of ['aqc_odor_toggle', 'aqc_odor_run_on_toggle', 'aqc_orientation_light']) {
    assert.deepEqual(gates[cap], {
      toilet: true, seated: false, maintenance: false, lightState: cap === 'aqc_orientation_light',
    }, cap);
  }
  // Only the light needs a toilet that reports whether it is lit (entities.cpp write_state).
  assert.deepEqual(controls.filter((s) => gates[s.cap].lightState).map((s) => s.cap), ['aqc_orientation_light']);
  // Kept on the bridge itself.
  const onBridge = controls.filter((s) => !gates[s.cap].toilet).map((s) => s.cap);
  const profiles = [1, 2, 3, 4, 5, 6];
  assert.deepEqual([...onBridge].sort(), [
    // The maintenance switch is a switch of the ESP itself (hub.cpp maintenance_switch_).
    'aqc_maintenance_mode', 'aqc_homekit',
    // Recognizing users and pairing are the bridge's own business (users.cpp,
    // irk_capture.cpp, remote_link.cpp): none of it waits for the toilet.
    'aqc_recognition_threshold', 'aqc_capture_android', 'aqc_pair_toilet', 'aqc_remote_pairing', 'aqc_remote_unpair',
    // ESPHome's restart button, and searching for a toilet, which is what one does
    // when the bridge has none (__init__.py ESP_ONLY).
    'aqc_restart', 'aqc_search_toilet',
    // The two buttons only the owner's own firmware builds have: filed on the ESP
    // itself, so neither waits for the toilet (lib/bridge-entities.js OWN_BUILD_SPECS).
    'aqc_app_pairing', 'aqc_maintenance_exit',
    ...profiles.flatMap((p) => ['name', 'welcome_light', 'capture', 'key', 'clear'].map((what) => `aqc_profile_${p}_${what}`)),
    // What profiles 4 to 6 store is kept on the bridge (KIND_LOCAL in write_setting).
    ...SPECS.filter((s) => s.stored && s.stored.profile >= 4).map((s) => s.cap),
  ].sort());
  // The base settings and profiles 1 to 3 are kept in the toilet (KIND_DEFAULT).
  const onToilet = SPECS.filter((s) => s.stored && s.stored.profile <= 3);
  assert.equal(onToilet.length, 14 * 4);
  for (const s of onToilet) assert.equal(gates[s.cap].toilet, true, s.cap);
  // Activating or storing a profile writes settings on the toilet, for every profile.
  for (const p of [1, 2, 3, 4, 5, 6]) {
    for (const what of ['activate', 'store']) assert.equal(gates[`aqc_profile_${p}_${what}`].toilet, true, `profile ${p} ${what}`);
  }
  assert.equal(commandGate({ bridgeKey: 'profile_5_water_temperature' }).toilet, false, 'profiles 4 to 6 are kept on the bridge');
  assert.equal(commandGate({ bridgeKey: 'profile_2_water_temperature' }).toilet, true, 'profiles 1 to 3 are on the toilet');
  assert.equal(commandGate({ bridgeKey: 'profile_5_activate' }).toilet, true, 'activating writes to the toilet');
  // The maintenance procedures of maintenance.cpp is_maintenance_command.
  assert.deepEqual(controls.filter((s) => gates[s.cap].maintenance).map((s) => s.cap).sort(), [
    'aqc_arm_cleaning_next', 'aqc_arm_cleaning_start', 'aqc_descaling_cancel', 'aqc_descaling_continue',
    'aqc_descaling_start', 'aqc_filter_reset',
    // The lid routines of the repair view: commands 0x0B and 0x21 to 0x24.
    'aqc_lid_angle_down', 'aqc_lid_angle_save', 'aqc_lid_angle_start', 'aqc_lid_angle_up', 'aqc_lid_calibration',
    'aqc_shower_unlock',
  ]);
  // Rediscovering the functions and re-reading the settings talk to the toilet.
  const plain = {
    toilet: true, seated: false, maintenance: false, lightState: false,
  };
  for (const cap of ['aqc_rediscover', 'aqc_refresh_settings']) assert.deepEqual(gates[cap], plain, cap);
  assert.deepEqual(commandGate(null), plain);
});

async function live({ toilet = true, seated = false } = {}) {
  const dev = await connecting();
  const s = session();
  dev.links[0].emit('session', s);
  await tick();
  if (toilet !== null) s.byCap('aqc_toilet_connected').emit('state', state(toilet));
  if (seated !== null) seat(s, seated);
  return { dev, s };
}

test('with the toilet not connected, a command fails clearly and is not sent; what the bridge keeps still works', async () => {
  const { dev, s } = await live({ toilet: false });
  for (const cap of ['aqc_flush', 'aqc_stop', 'aqc_lid_toggle']) {
    await assert.rejects(dev.sendBridgeCommand(cap, true), /error\.bridge\.toilet_not_connected/, cap);
  }
  await assert.rejects(dev.sendBridgeCommand('aqc_spray_intensity', 3), /error\.bridge\.toilet_not_connected/);
  await assert.rejects(dev.sendBridgeCommand('aqc_light_color', 'Blue'), /error\.bridge\.toilet_not_connected/);
  await assert.rejects(dev.listeners.aqc_dryer(true), /error\.bridge\.toilet_not_connected/, 'the tile takes the same path');
  assert.equal(s.sent.length, 0);

  assert.equal(await dev.sendBridgeCommand('aqc_homekit', true), true);
  assert.equal(await dev.sendBridgeCommand('aqc_profile_1_name', 'Kari'), true);
  assert.deepEqual(s.sent.map((c) => c.entity.name), ['Apple Home', 'User']);

  // Connected again: the same command goes out.
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  assert.equal(await dev.sendBridgeCommand('aqc_flush', true), true);
  assert.equal(s.sent.at(-1).entity, s.byCap('aqc_flush'));
});

test('the shower buttons fail while nobody is seated; the dryer switch and the rest do not', async () => {
  const { dev, s } = await live({ seated: false });
  await assert.rejects(dev.sendBridgeCommand('aqc_shower', true), /error\.bridge\.not_seated/);
  await assert.rejects(dev.sendBridgeCommand('aqc_lady_shower', true), /error\.bridge\.not_seated/);
  assert.equal(s.sent.length, 0);
  assert.equal(await dev.sendBridgeCommand('aqc_dryer', true), true, 'a session setting, written before sitting down too');
  assert.equal(await dev.sendBridgeCommand('aqc_stop', true), true);
  assert.equal(await dev.sendBridgeCommand('aqc_odor', true), true);
  assert.equal(s.sent.length, 3);

  seat(s, true);
  assert.equal(await dev.sendBridgeCommand('aqc_shower', true), true);
  assert.equal(s.sent.at(-1).entity, s.byCap('aqc_shower'));

  // Through the Flow action as well.
  seat(s, false);
  const press = CARDS.find((c) => c.kind === 'press' && c.cap === 'aqc_shower');
  await assert.rejects(BridgeFlows.action(press, { device: dev }), /error\.bridge\.not_seated/);
});

test('a state the bridge has not reported in this session blocks nothing', async () => {
  const { dev, s } = await live({ toilet: null, seated: null });
  assert.equal(await dev.sendBridgeCommand('aqc_shower', true), true);
  assert.equal(await dev.sendBridgeCommand('aqc_flush', true), true);
  assert.equal(s.sent.length, 2);
  // Nor does "false" left over from the session before.
  s.byCap('aqc_toilet_connected').emit('state', state(false));
  dev.links[0].emit('disconnected');
  const next = session();
  dev.links[0].emit('session', next);
  await tick();
  assert.equal(dev.values.aqc_toilet_connected, false, 'Homey still shows the old value');
  assert.equal(await dev.sendBridgeCommand('aqc_flush', true), true);
  // A state "unknown" on the bridge is not "not connected".
  next.byCap('aqc_toilet_connected').emit('state', { state: false, missingState: true });
  assert.equal(await dev.sendBridgeCommand('aqc_flush', true), true);
});

test('a maintenance command while maintenance is off says so', async () => {
  const dev = await connecting();
  const maintenance = SPECS.filter((s) => commandGate(s).maintenance).map((s) => s.cap);
  const s = session({ without: maintenance });
  dev.links[0].emit('session', s);
  await tick();
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  await assert.rejects(dev.sendBridgeCommand('aqc_descaling_start', true), /error\.bridge\.maintenance_off/);
  await assert.rejects(dev.sendBridgeCommand('aqc_filter_reset', true), /error\.bridge\.maintenance_off/);
  const press = CARDS.find((c) => c.kind === 'press' && c.cap === 'aqc_arm_cleaning_start');
  await assert.rejects(BridgeFlows.action(press, { device: dev }), /error\.bridge\.maintenance_off/);
  assert.equal(s.sent.length, 0);

  // Switched on at the remote control: the firmware lists them, and they are sent.
  const on = session();
  dev.links[0].emit('disconnected');
  dev.links[0].emit('session', on);
  await tick();
  assert.equal(await dev.sendBridgeCommand('aqc_descaling_start', true), true);
  // But not without the toilet.
  on.byCap('aqc_toilet_connected').emit('state', state(false));
  await assert.rejects(dev.sendBridgeCommand('aqc_descaling_cancel', true), /error\.bridge\.toilet_not_connected/);
});

test('"bridge up, toilet not connected" shows as a warning on a device that stays available', async () => {
  const { dev, s } = await live({ toilet: true });
  assert.equal(dev.warning, null);
  s.byCap('aqc_toilet_connected').emit('state', state(false));
  assert.equal(dev.warning, null, 'not at once: the link comes up a little after the bridge');
  await dev.runTimers(20 * 1000);
  assert.equal(dev.warning, 'warning.bridge.toilet_not_connected');
  assert.equal(dev.available, true);
  // Repeated "false" states do not set it again.
  s.byCap('aqc_toilet_connected').emit('state', state(false));
  await dev.runTimers(20 * 1000);
  assert.equal(dev.warnings.length, 1);

  s.byCap('aqc_toilet_connected').emit('state', state(true));
  assert.equal(dev.warning, null);
});

test('a toilet link that is back within seconds shows no warning, and a lost bridge clears it', async () => {
  const { dev, s } = await live({ toilet: false });
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  await dev.runTimers(20 * 1000);
  assert.deepEqual(dev.warnings, []);

  s.byCap('aqc_toilet_connected').emit('state', state(false));
  await dev.runTimers(20 * 1000);
  assert.equal(dev.warning, 'warning.bridge.toilet_not_connected');
  dev.links[0].emit('disconnected');
  await tick();
  assert.equal(dev.warning, null, '"unavailable" says it now');
  assert.equal(dev.available, false);
});

// --- the new texts ---------------------------------------------------------------------------

test('the new messages exist in all 13 languages, with the same placeholders, translated, without dashes', () => {
  const holders = (value) => (String(value).match(/\{\{\s*\w+\s*\}\}/g) || []).sort().join(' ');
  const keys = [
    ...Object.values(CAUSE_KEYS),
    'error.bridge.toilet_not_connected', 'error.bridge.not_seated', 'error.bridge.maintenance_off',
    'warning.bridge.toilet_not_connected',
  ];
  const get = (json, key) => key.split('.').reduce((node, part) => node && node[part], json);
  const en = require('../locales/en.json');
  for (const lang of LANGS) {
    const json = require(`../locales/${lang}.json`);
    for (const key of keys) {
      const text = get(json, key);
      assert.ok(typeof text === 'string' && text.trim(), `${lang}: ${key} is missing`);
      assert.equal(holders(text), holders(get(en, key)), `${lang}: ${key} placeholders`);
      if (lang !== 'en') assert.notEqual(text, get(en, key), `${lang}: ${key} is still English`);
      assert.ok(!/[\u2014]| \u2013 /.test(text), `${lang}: ${key} has a dash`);
    }
  }
});

test('the pairing view localizes everything it shows and passes the key on as typed', () => {
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'drivers', 'bridge', 'pair', 'connect.html'), 'utf8');
  assert.match(html, /<input type="password" id="key"/);
  assert.match(html, /Homey\.emit\('connect', \{ host, port, key \}\)/);
  assert.match(html, /setError\(\(err && err\.message\) \? err\.message/, 'the driver\'s localized error is shown as it is');
  const en = require('../locales/en.json');
  for (const [, key] of html.matchAll(/data-i18n="([^"]+)"/g)) assert.ok(english(key), `${key} exists`);
  assert.ok(en.pair.bridge_connect);
});

test('an address mDNS gave while the device was starting up is used as soon as it has started', async () => {
  const dev = await connecting({
    before: (d) => {
      // Homey may call this before onInit has run: it must neither throw nor be lost.
      d.onDiscoveryAvailable({ id: 'aabbccddeeff', address: '192.168.1.77' });
    },
  });
  await tick();
  assert.equal(dev.settings.host, '192.168.1.77');
  assert.deepEqual(dev.links.map((l) => [l.options.host, l.closed]), [['192.168.1.50', true], ['192.168.1.77', false]]);
  assert.deepEqual(dev.errors, []);
});
