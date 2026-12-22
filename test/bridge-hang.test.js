'use strict';

// A bridge that answers but turns every connection away before the handshake.
//
// On the first hardware run (2026-12-22, firmware 1.38.0-test3 on a XIAO ESP32-S3) the
// bridge hung after a Wi-Fi roam at 19:51:57: its web server still answered, and the
// native API closed every new connection, from Homey and from a PC alike, with the right
// key. Homey showed "the bridge closed the connection before it was ready, check the API
// encryption key", which blamed the one thing that was known to be right.
//
// So a device that has had a session with the address and key it has now says something
// else: the bridge has probably hung, restart it (lib/bridge-errors.js, and "it has
// worked with this key before" in drivers/bridge/device.js). And the link keeps trying,
// so the device is back by itself once the bridge is restarted.

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');

const { session, device } = require('./bridge-harness');
const { BridgeLink } = require('../lib/bridge-link');
const {
  linkErrorCode, linkErrorMessage, CAUSE_KEYS, HUNG_KEY,
} = require('../lib/bridge-errors');
const { patchEsphomeMessageIds } = require('../lib/esphome-patch');

patchEsphomeMessageIds();

const LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];
const KEY = Buffer.alloc(32, 9).toString('base64');
const OTHER_KEY = Buffer.alloc(32, 7).toString('base64');
const HOST = '192.168.1.50';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const closed = () => Object.assign(new Error('the bridge closed the connection before the session was set up'), { code: 'closed' });
const settings = (more = {}) => ({
  host: HOST, port: 6053, encryption_key: KEY, ...more,
});

test('"closed" is worded by whether the bridge has worked with this key before; no other cause is', () => {
  const homey = { __: (key) => key };
  const target = { host: HOST, port: 6053 };
  assert.equal(HUNG_KEY, 'error.bridge.hung');
  assert.equal(linkErrorMessage(homey, closed(), target), 'error.bridge.closed', 'never reached: the key is the likely cause');
  assert.equal(linkErrorMessage(homey, closed(), target, { known: false }), 'error.bridge.closed');
  assert.equal(linkErrorMessage(homey, closed(), target, { known: true }), 'error.bridge.hung');
  // A reset connection is the same thing said by the socket.
  const reset = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
  assert.equal(linkErrorCode(reset), 'closed');
  assert.equal(linkErrorMessage(homey, reset, target, { known: true }), 'error.bridge.hung');
  // Everything else says what it said: a rejected key is a rejected key, also on a
  // bridge that worked before (its key may have been changed on its /setup page).
  const others = [
    [Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }), 'refused'],
    [Object.assign(new Error('connect EHOSTUNREACH'), { code: 'EHOSTUNREACH' }), 'unreachable'],
    [new Error('Handshake failure: Handshake MAC failure'), 'key_wrong'],
    [new Error('Bad format: Encryption expected'), 'key_required'],
    [Object.assign(new Error('timeout'), { code: 'timeout' }), 'timeout'],
  ];
  for (const [err, code] of others) {
    assert.equal(linkErrorMessage(homey, err, target, { known: true }), CAUSE_KEYS[code], code);
    assert.equal(linkErrorMessage(homey, err, target, { known: true }), linkErrorMessage(homey, err, target), code);
  }
  // The address is named in the message.
  const real = { __: (key) => key.split('.').reduce((node, part) => node && node[part], require('../locales/en.json')) };
  assert.match(linkErrorMessage(real, closed(), target, { known: true }), /^The bridge answers at 192\.168\.1\.50 but closes every connection/);
});

test('the message says in every language that the bridge has hung and how to restart it, and does not blame the key', () => {
  for (const lang of LANGS) {
    const { hung, closed: keyHint } = require(`../locales/${lang}.json`).error.bridge;
    assert.ok(hung && hung !== keyHint, lang);
    assert.ok(hung.includes('{{host}}'), `${lang}: names the address`);
    // The button on the bridge's own web page is ESPHome's, English in every build.
    assert.ok(hung.includes('Restart'), `${lang}: names the Restart button`);
    assert.ok(!/\u2014| \u2013 /.test(hung), `${lang}: a dash`);
    if (lang !== 'en') assert.notEqual(hung, require('../locales/en.json').error.bridge.hung, `${lang} is English`);
  }
  const { hung, closed: keyHint } = require('../locales/en.json').error.bridge;
  assert.match(hung, /has worked with this key before, so the bridge has probably hung: restart it by cutting its power, or with the Restart button on its web page/);
  assert.doesNotMatch(hung, /check the (API )?encryption key/i);
  assert.match(keyHint, /Check the API encryption key/, 'the hint for a bridge that was never reached stays');
  assert.match(require('../locales/no.json').error.bridge.hung, /har sannsynligvis hengt seg: start den på nytt/);
});

test('a device that never had a session is told to check the key; one that had is told the bridge has hung', async () => {
  const dev = await device({ settings: settings() });
  const [link] = dev.links;
  assert.equal(dev.store.linkProof, undefined);
  link.emit('error', closed());
  assert.equal(dev.unavailable, 'error.bridge.closed');
  assert.deepEqual(dev._linkCause, { code: 'closed', message: 'error.bridge.closed' });

  // A session: remembered, the key only as a fingerprint.
  link.emit('session', session());
  await tick();
  assert.equal(dev.available, true);
  assert.deepEqual(Object.keys(dev.store.linkProof).sort(), ['host', 'key', 'port']);
  assert.deepEqual([dev.store.linkProof.host, dev.store.linkProof.port], [HOST, 6053]);
  assert.match(dev.store.linkProof.key, /^[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(dev.store).includes(KEY), 'the key itself is in the settings only');

  // 19:51:57: the session ends, and every attempt after it is turned away.
  link.emit('disconnected');
  for (let attempt = 0; attempt < 3; attempt++) {
    link.emit('error', closed());
    assert.equal(dev.unavailable, 'error.bridge.hung', `attempt ${attempt + 1}`);
    assert.equal(dev.available, false);
  }
  assert.deepEqual(dev._linkCause, { code: 'closed', message: 'error.bridge.hung' });
  // The device leaves the link alone: it is the link that tries again every 15 s.
  assert.equal(dev.links.length, 1);
  assert.equal(link.closed, false);
  assert.equal(link.connects, 1);
  // Commands and cards meanwhile fail with that cause.
  await assert.rejects(dev.sendBridgeCommand('aqc_flush', true), /error\.bridge\.hung/);
  // 19:55:33: the bridge is restarted, and the same link gets its session.
  link.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
  assert.equal(dev.unavailable, 'error.bridge.refused', 'while it restarts');
  link.emit('session', session());
  await tick();
  assert.equal(dev.available, true);
  assert.equal(dev._linkCause, null);
  assert.deepEqual(dev.errors.filter((line) => !line.startsWith('bridge error:')), []);
});

test('what was proven is this address with this key: another key or address is back to the key hint', async () => {
  const dev = await device({ settings: settings() });
  dev.links[0].emit('session', session());
  await tick();
  const proof = { ...dev.store.linkProof };

  // Another key entered: it has never worked.
  dev.settings.encryption_key = OTHER_KEY;
  await dev.onSettings({ newSettings: dev.settings, changedKeys: ['encryption_key'] });
  await dev.runTimers(500);
  assert.equal(dev.links.length, 2);
  dev.links[1].emit('error', closed());
  assert.equal(dev.unavailable, 'error.bridge.closed');
  // Until it has: then that one is what is remembered.
  dev.links[1].emit('session', session());
  await tick();
  assert.notEqual(dev.store.linkProof.key, proof.key);
  dev.links[1].emit('disconnected');
  dev.links[1].emit('error', closed());
  assert.equal(dev.unavailable, 'error.bridge.hung');

  // Another address typed in: possibly another bridge.
  dev.settings.host = '192.168.1.60';
  await dev.onSettings({ newSettings: dev.settings, changedKeys: ['host'] });
  await dev.runTimers(500);
  dev.links[2].emit('error', closed());
  assert.equal(dev.unavailable, 'error.bridge.closed');

  // A build without encryption is remembered as such.
  const plain = await device({ settings: settings({ encryption_key: '' }) });
  plain.links[0].emit('session', session());
  await tick();
  assert.equal(plain.store.linkProof.key, '');
  plain.links[0].emit('disconnected');
  plain.links[0].emit('error', closed());
  assert.equal(plain.unavailable, 'error.bridge.hung');
});

test('it is remembered across a restart of the app, and follows the bridge to a new address', async () => {
  const first = await device({ settings: settings() });
  first.links[0].emit('session', session());
  await tick();

  // The app restarts while the bridge is hung: the first attempt already says so.
  const restarted = await device({ settings: settings(), store: { linkProof: first.store.linkProof } });
  restarted.links[0].emit('error', closed());
  assert.equal(restarted.unavailable, 'error.bridge.hung');
  // A key with the whitespace of a paste is the same key.
  const pasted = await device({ settings: settings({ encryption_key: ` ${KEY}\n` }), store: { linkProof: first.store.linkProof } });
  pasted.links[0].emit('error', closed());
  assert.equal(pasted.unavailable, 'error.bridge.hung');

  // mDNS gives the same bridge (its MAC) another IP address: what was proven goes along.
  restarted.onDiscoveryAddressChanged({ id: 'aabbccddeeff', address: '192.168.1.77', port: 6053 });
  await tick();
  assert.equal(restarted.settings.host, '192.168.1.77');
  assert.equal(restarted.store.linkProof.host, '192.168.1.77');
  assert.equal(restarted.links.length, 2);
  restarted.links[1].emit('error', closed());
  assert.equal(restarted.unavailable, 'error.bridge.hung');

  // A host name in the settings stays the name the proof is kept under.
  const named = await device({ settings: settings({ host: 'Geberit-AquaClean.local' }) });
  named.links[0].emit('session', session());
  await tick();
  assert.equal(named.store.linkProof.host, 'geberit-aquaclean.local');
  named.links[0].emit('disconnected');
  named.links[0].emit('error', closed());
  assert.equal(named.unavailable, 'error.bridge.hung');
});

test('pairing never claims the bridge has worked before', async () => {
  const { BridgeDriver } = require('./bridge-harness');
  const drv = Object.create(BridgeDriver.prototype);
  drv.log = () => {};
  drv.error = () => {};
  drv.homey = { __: (key) => key, setTimeout, clearTimeout };
  drv.getDevices = () => [];
  await assert.rejects(
    drv._probe({ host: HOST, port: 6053, key: KEY }, async () => { throw closed(); }),
    /^Error: error\.bridge\.closed$/,
  );
});

test('over a real socket: a bridge that closes every connection is tried again and again', async () => {
  // Accepts a connection and hangs up as soon as the hello arrives, like the hung bridge.
  let accepted = 0;
  const sockets = new Set();
  const server = net.createServer((socket) => {
    accepted += 1;
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    socket.on('data', () => socket.end());
  });
  const port = await new Promise((resolve) => { server.listen(0, '127.0.0.1', () => resolve(server.address().port)); });
  const link = new BridgeLink({
    host: '127.0.0.1', port, encryptionKey: KEY, reconnectInterval: 150,
  });
  const errors = [];
  link.on('error', (err) => errors.push(err));
  try {
    link.connect();
    const deadline = Date.now() + 5000;
    while (errors.length < 4 && Date.now() < deadline) await sleep(25);
    assert.ok(errors.length >= 4, `only ${errors.length} attempts reported`);
    assert.ok(accepted >= 4, `only ${accepted} connections made`);
    // Every one of them is the cause the device words as "check the key" or "has hung".
    assert.deepEqual([...new Set(errors.map((err) => linkErrorCode(err)))], ['closed']);
    assert.equal(link.session, null);
    // It does not stop: more attempts keep coming for as long as the bridge hangs.
    const before = accepted;
    await sleep(500);
    assert.ok(accepted > before, 'the attempts go on');
  } finally {
    link.disconnect();
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});
