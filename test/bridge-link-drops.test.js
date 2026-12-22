'use strict';

// lib/bridge-link.js over a real socket, with the library's own connection, when the
// bridge hangs up or is hung up on:
//   - a bridge that requires an API key answers a plaintext hello with a Noise reject
//     and closes. The library's wait for the hello answer is not cancelled by that, nor
//     by disconnect(): 5 s later it ends in emit('error') on a connection that has no
//     listener left. Nothing of that may reach the process as an unhandled rejection,
//     and the late timeout must not replace "the bridge requires a key";
//   - a bridge that ends a session on purpose (the firmware does when physical
//     maintenance is switched on or off) is connected to again at once.
// The first two cases wait out the library's 5 s; they run side by side.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');

const { pb, id_to_type } = require('@2colors/esphome-native-api/lib/utils/messages');
const { varuint_to_bytes, recv_varuint } = require('@2colors/esphome-native-api/lib/utils');
const { patchEsphomeMessageIds } = require('../lib/esphome-patch');
const { BridgeLink } = require('../lib/bridge-link');
const { linkErrorCode } = require('../lib/bridge-errors');

patchEsphomeMessageIds();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const close = (server) => new Promise((resolve) => server.close(resolve));
const listen = (server) => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => resolve(server.address().port));
});

// What ESPHome sends to a plaintext hello when it is built with an API encryption key:
// a Noise frame (indicator 1) of 19 bytes, a failure byte and its reason. Then it closes.
const NOISE_REJECT = Buffer.from([1, 0, 19, 1, ...Buffer.from('Bad indicator byte')]);

/** Rejects every connection like a bridge that requires an API key. */
function encryptedBridge() {
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', () => socket.end(NOISE_REJECT));
  });
  return listen(server).then((port) => ({ server, port }));
}

/** Accepts every connection and never answers. */
function silentBridge() {
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('data', () => {});
    socket.on('close', () => sockets.delete(socket));
  });
  return listen(server).then((port) => ({ server, port, sockets }));
}

const rejections = [];
process.on('unhandledRejection', (reason) => rejections.push(reason));
process.on('uncaughtException', (reason) => rejections.push(reason));

describe('the hello that is never answered', { concurrency: true }, () => {
  it('pairing without a key against a bridge that requires one: the cause, and no unhandled rejection 5 s later', async () => {
    const bridge = await encryptedBridge();
    try {
      const started = Date.now();
      await assert.rejects(
        BridgeLink.probe({ host: '127.0.0.1', port: bridge.port, encryptionKey: '' }, { timeoutMs: 4000 }),
        (err) => linkErrorCode(err) === 'key_required',
      );
      assert.ok(Date.now() - started < 2000, 'reported at once, not after a timeout');
      await sleep(5600 - (Date.now() - started)); // past the library's hello timeout
      assert.deepEqual(rejections, []);
    } finally {
      await close(bridge.server);
    }
  });

  it('a link hung up during a pending hello, and one left to retry: only the real cause is reported', async () => {
    const silent = await silentBridge();
    const encrypted = await encryptedBridge();
    // Deleted 1 s into an attempt the bridge has not answered.
    const hungUp = new BridgeLink({ host: '127.0.0.1', port: silent.port, encryptionKey: '' });
    const hungUpErrors = [];
    hungUp.on('error', (err) => hungUpErrors.push(err.message));
    // Left alone against a bridge that requires a key (the device's link, no key set).
    const kept = new BridgeLink({ host: '127.0.0.1', port: encrypted.port, encryptionKey: '', reconnectInterval: 60000 });
    const keptErrors = [];
    kept.on('error', (err) => keptErrors.push(linkErrorCode(err)));
    try {
      hungUp.connect();
      kept.connect();
      await sleep(1000);
      hungUp.disconnect();
      await sleep(4700);
      assert.deepEqual(rejections, []);
      assert.deepEqual(hungUpErrors, [], 'a link that was hung up reports nothing');
      assert.deepEqual(keptErrors, ['key_required'], 'the late hello timeout of the closed socket is dropped');
    } finally {
      hungUp.disconnect();
      kept.disconnect();
      for (const socket of silent.sockets) socket.destroy();
      await close(silent.server);
      await close(encrypted.server);
    }
  });
});

// --- a session the bridge ends on purpose --------------------------------------------------

const frame = (message) => {
  const body = message.serializeBinary();
  return Buffer.from([0, ...varuint_to_bytes(body.length), ...varuint_to_bytes(Number(message.constructor.id)), ...body]);
};

/**
 * A plaintext bridge with one entity; `sockets` are its open connections. Setting
 * `mute` on the result makes it read on and answer nothing more, like a bridge whose
 * power was cut (as far as a socket on one machine can: the connection stays open).
 */
function listingBridge() {
  const sockets = new Set();
  const bridge = { sockets, mute: false };
  const server = net.createServer((socket) => {
    sockets.add(socket);
    let buffer = Buffer.alloc(0);
    const send = (message) => { if (!socket.destroyed && !bridge.mute) socket.write(frame(message)); };
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    socket.on('data', (data) => {
      buffer = Buffer.concat([buffer, data]);
      for (;;) {
        let offset = 0;
        const next = () => (offset >= buffer.length ? null : buffer[offset++]);
        if (next() === null) return;
        const length = recv_varuint(next);
        const id = recv_varuint(next);
        if (length === null || id === null || offset + length > buffer.length) return;
        const type = id_to_type[id];
        buffer = buffer.subarray(offset + length);
        if (type === 'HelloRequest') {
          const hello = new pb.HelloResponse();
          hello.setApiVersionMajor(1);
          hello.setApiVersionMinor(14);
          send(hello);
        } else if (type === 'PingRequest') send(new pb.PingResponse());
        else if (type === 'DeviceInfoRequest') send(new pb.DeviceInfoResponse());
        else if (type === 'ListEntitiesRequest') {
          const sensor = new pb.ListEntitiesSensorResponse();
          sensor.setKey(1);
          sensor.setName('Uptime');
          send(sensor);
          send(new pb.ListEntitiesDoneResponse());
        } else if (type === 'DisconnectRequest') socket.end();
      }
    });
  });
  return listen(server).then((port) => Object.assign(bridge, { server, port }));
}

const until = async (condition, what, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (condition()) return;
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${what}`);
};

describe('a session the bridge ends on purpose', { concurrency: true }, () => {
  it('the link is back within about two seconds, once', async () => {
    const bridge = await listingBridge();
    // The ordinary rhythm is far longer than this test: only the quick retry can pass it.
    const link = new BridgeLink({ host: '127.0.0.1', port: bridge.port, encryptionKey: '', reconnectInterval: 60000 });
    const events = [];
    link.on('error', (err) => events.push(`error ${linkErrorCode(err)}`));
    link.on('session', () => events.push('session'));
    link.on('disconnected', () => events.push('disconnected'));
    try {
      link.connect();
      await until(() => events.length === 1, 'the first session');
      // Let the bridge read what the link sent after the listing: closing a socket with
      // unread data resets the connection, which the link reports as an error.
      await sleep(100);
      // What the firmware does when maintenance is switched: it closes its API clients.
      for (const socket of bridge.sockets) socket.destroy();
      const dropped = Date.now();
      await until(() => events.filter((e) => e === 'session').length === 2, 'the session after the drop', 3000);
      const took = Date.now() - dropped;
      assert.ok(took >= 1000 && took < 2500, `back after ${took} ms`);
      assert.deepEqual(events.filter((e) => e !== 'session' && e !== 'disconnected'), [], 'no error on the way');
      assert.deepEqual(events.filter((e) => e !== 'session'), ['disconnected']);

      // A bridge that is really away fails the quick attempt, and the link falls back to
      // its reconnect interval: one attempt, not one every 1.5 s.
      for (const socket of bridge.sockets) socket.destroy();
      await close(bridge.server);
      bridge.closed = true;
      const errors = () => events.filter((e) => e.startsWith('error')).length;
      await until(() => errors() === 1, 'the quick attempt to fail', 8000);
      await sleep(4000); // a second quick attempt would have failed by now as well
      assert.equal(errors(), 1, events.join(', '));
      assert.equal(events.filter((e) => e === 'session').length, 2);
    } finally {
      link.disconnect();
      if (!bridge.closed) await close(bridge.server);
    }
  });

  // The library gives every ping 5 s, so three misses take a little over 5 s here
  // (the pings are 0.3 s apart); with the link's own 5 s between pings it is 20 to 25 s.
  it('a bridge that stops answering pings is dropped after three misses, not left looking connected', async () => {
    const bridge = await listingBridge();
    const link = new BridgeLink({
      host: '127.0.0.1', port: bridge.port, encryptionKey: '', reconnect: false, pingInterval: 300, pingAttempts: 3,
    });
    const events = [];
    link.on('error', (err) => events.push(`error ${err.message}`));
    link.on('session', () => events.push('session'));
    link.on('disconnected', () => events.push('disconnected'));
    try {
      link.connect();
      await until(() => events.length === 1, 'the session');
      await sleep(700); // two pings answered: the session stays
      assert.deepEqual(events, ['session']);
      bridge.mute = true;
      const muted = Date.now();
      await until(() => events.includes('disconnected'), 'the link to notice the silent bridge', 9000);
      const took = Date.now() - muted;
      assert.ok(took >= 5000 && took < 8500, `dropped after ${took} ms`);
      assert.equal(link.session, null);
    } finally {
      link.disconnect();
      for (const socket of bridge.sockets) socket.destroy();
      await close(bridge.server);
    }
  });

  it('a link without reconnect is not retried', async () => {
    const bridge = await listingBridge();
    const link = new BridgeLink({ host: '127.0.0.1', port: bridge.port, encryptionKey: '', reconnect: false });
    let sessions = 0;
    link.on('error', () => {});
    link.on('session', () => { sessions += 1; });
    try {
      link.connect();
      await until(() => sessions === 1, 'the session');
      for (const socket of bridge.sockets) socket.destroy();
      await sleep(2000);
      assert.equal(sessions, 1);
      assert.equal(bridge.sockets.size, 0);
    } finally {
      link.disconnect();
      await close(bridge.server);
    }
  });
});
