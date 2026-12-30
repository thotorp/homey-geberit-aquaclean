'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { EsphomeBle } = require('../lib/esphome-ble');
const { EsphomeApiClient } = require('../lib/esphome-api');

// A discover that knows which device it is looking for must resolve as soon
// as that device is seen, not sit out the full window: the difference is
// several seconds on every cold reconnect.
test('discover resolves early when the target advertises', async () => {
  const ble = new EsphomeBle({ host: 'stub' });
  ble._ensureClient = async () => ({
    _collect: handler => {
      // the toilet advertises 200 ms after the collection started
      const timer = setTimeout(() => handler('adv', {}), 200);
      return () => clearTimeout(timer);
    },
    _addressesFromAdvertisement: () => [
      { address: 0xaabbccddeeff, rssi: -80, localName: 'Geberit AC PRO', serviceUuids: [] }
    ]
  });

  const started = Date.now();
  const found = await ble.discover({ targetUuid: 'aabbccddeeff', timeout: 10000 });
  const elapsed = Date.now() - started;

  assert.equal(found.length, 1);
  assert.equal(found[0].uuid, 'aabbccddeeff');
  assert.ok(elapsed < 2000, `resolved in ${elapsed} ms: should not burn the 10 s window`);
});

test('discover without a target still scans the full window', async () => {
  const ble = new EsphomeBle({ host: 'stub' });
  ble._ensureClient = async () => ({
    _collect: handler => {
      const timer = setTimeout(() => handler('adv', {}), 50);
      return () => clearTimeout(timer);
    },
    _addressesFromAdvertisement: () => [
      { address: 0xaabbccddeeff, rssi: -80, localName: '', serviceUuids: [] }
    ]
  });

  const started = Date.now();
  await ble.discover({ timeout: 400 });
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 380, `pairing scans must use the whole window (took ${elapsed} ms)`);
});

test('pairing drops a connection the ESP32 no longer answers on, and keeps one that lives', async () => {
  const make = (answers) => ({
    isConnected: true,
    closed: false,
    deviceInfo: async () => { if (!answers) throw new Error('no answer'); return {}; },
    close: async function close() { this.closed = true; },
    _collect: () => () => {},
    waitForDevice: async () => ({}),
  });
  const ble = new EsphomeBle({ host: 'stub' });
  const dead = make(false);
  const fresh = make(true);
  const ensure = ble._ensureClient;
  ble._ensureClient = async function ensureClient() {
    if (!this._client) this._client = fresh;
    return ensure.call(this);
  };
  ble._client = dead;
  await ble.discover({ timeout: 5 });
  assert.equal(dead.closed, true);
  assert.equal(ble._client, fresh);
  await ble.discover({ timeout: 5 });
  assert.equal(ble._client, fresh);
  assert.equal(fresh.closed, false);
  // A scan for a known toilet does not ask first: find() has run before it.
  ble._client = make(false);
  await ble.discover({ targetUuid: 'aabbccddeeff', timeout: 5 });
  assert.equal(ble._client.closed, false);

  // A known toilet that is not heard: the connection is asked for a sign of life, and a
  // dead one goes, so the scan that follows runs over a new one. One that lives stays.
  for (const answers of [false, true]) {
    const silent = make(answers);
    silent.waitForDevice = async () => { throw new Error('not seen'); };
    ble._client = silent;
    await assert.rejects(() => ble.find('aabbccddeeff', 5), /not seen/);
    assert.equal(silent.closed, !answers);
    assert.equal(ble._client, answers ? silent : null);
  }
});

test('the chip temperature comes from the sensor of that name, and goes when it is old', async () => {
  const make = (sensors) => {
    const client = new EventEmitter();
    client.listEntities = async () => ({ sensors });
    client.subscribed = 0;
    client.subscribeStates = () => { client.subscribed += 1; };
    return client;
  };
  const ble = new EsphomeBle({ host: 'stub' });
  assert.equal(ble.chipSensor, null);
  const client = make(new Map([[7, { key: 7, name: 'Proxy WiFi Signal' }], [9, { key: 9, name: 'Proxy Chip Temperature' }]]));
  ble._client = client;
  await ble._watchChip(client);
  assert.equal(client.subscribed, 1);
  assert.equal(ble.chipSensor, true);
  client.emit('sensorState', { key: 7, value: -60, missing: false });
  assert.equal(ble.chipTemperature, null);
  client.emit('sensorState', { key: 9, value: 62.8, missing: false });
  assert.equal(ble.chipTemperature, 62.8);
  ble._chip.at -= 5 * 60 * 1000;
  assert.equal(ble.chipTemperature, null);

  // Other firmware: nothing is subscribed to. One that does not answer: no error.
  const other = make(new Map());
  ble._client = other;
  await ble._watchChip(other);
  assert.equal(other.subscribed, 0);
  assert.equal(ble.chipSensor, false);
  other.listEntities = async () => { throw new Error('no answer'); };
  await ble._watchChip(other);
});

test('two lists of entities asked for at once are one, so neither gets half of the other', async () => {
  const client = new EsphomeApiClient({ host: 'stub' });
  let sent = 0;
  client._send = () => { sent += 1; };
  const [first, second] = [client.listEntities(), client.listEntities()];
  const say = (type, fields) => client._dispatch(type, fields, Buffer.alloc(0));
  say(16, { 2: 9, 3: Buffer.from('Proxy Chip Temperature') });
  say(19, {});
  assert.equal(await first, await second);
  assert.equal((await first).sensors.size, 1);
  assert.equal(sent, 1);
  const third = client.listEntities();
  say(19, {});
  assert.equal((await third).sensors.size, 0);
  assert.equal(sent, 2);
});
