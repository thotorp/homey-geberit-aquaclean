'use strict';

// lib/bridge-link.js over a real socket: the library's own connection against a small
// ESPHome native API server (plaintext) that behaves like a bridge built in Norwegian,
// with the same entity name, and so the same key, in the session and in a profile.
// What must hold on the wire: both entities are listed, each gets only its own state,
// and a command names the sub-device it is for.

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');

const { pb, id_to_type } = require('@2colors/esphome-native-api/lib/utils/messages');
const { varuint_to_bytes, recv_varuint } = require('@2colors/esphome-native-api/lib/utils');
const { patchEsphomeMessageIds } = require('../lib/esphome-patch');
const { BridgeLink } = require('../lib/bridge-link');
const { matchEntities } = require('../lib/entity-map');

patchEsphomeMessageIds();

const SESSION = 0x1111;
const PROFILE_1 = 0x2222;
const KEY = 0xabcdef; // "Strålestyrke" hashes to one key, whichever sub-device it is on

const frame = (message) => {
  const body = message.serializeBinary();
  return Buffer.from([0, ...varuint_to_bytes(body.length), ...varuint_to_bytes(Number(message.constructor.id)), ...body]);
};

function build(Type, fields) {
  const message = new pb[Type]();
  for (const [setter, value] of Object.entries(fields)) message[setter](value);
  return message;
}

/** A plaintext ESPHome API server with two same-named Number entities. */
function fakeBridge() {
  const commands = [];
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    const send = (Type, fields = {}) => socket.write(frame(build(Type, fields)));
    const handle = (type, message) => {
      if (type === 'HelloRequest') send('HelloResponse', { setApiVersionMajor: 1, setApiVersionMinor: 14, setName: 'geberit-aquaclean' });
      else if (type === 'AuthenticationRequest') send('AuthenticationResponse');
      else if (type === 'PingRequest') send('PingResponse');
      else if (type === 'DisconnectRequest') { send('DisconnectResponse'); socket.end(); }
      else if (type === 'DeviceInfoRequest') {
        const info = build('DeviceInfoResponse', {
          setName: 'geberit-aquaclean', setFriendlyName: 'Geberit AquaClean Bridge', setMacAddress: 'AA:BB:CC:DD:EE:FF',
          setProjectName: 'geberit.aquaclean', setProjectVersion: '1.38.0', setEsphomeVersion: '2025.11.0',
        });
        info.addDevices(build('DeviceInfo', { setDeviceId: SESSION, setName: 'Aktiv økt' }));
        info.addDevices(build('DeviceInfo', { setDeviceId: PROFILE_1, setName: 'Brukerprofil 1' }));
        socket.write(frame(info));
      } else if (type === 'ListEntitiesRequest') {
        for (const deviceId of [SESSION, PROFILE_1]) {
          send('ListEntitiesNumberResponse', { setKey: KEY, setName: 'Strålestyrke', setDeviceId: deviceId, setMinValue: 1, setMaxValue: 5, setStep: 1 });
        }
        send('ListEntitiesButtonResponse', { setKey: 77, setName: 'Start eller stopp dusj', setDeviceId: SESSION });
        send('ListEntitiesTimeResponse', { setKey: 78, setName: 'Orienteringslys vindu 1 start' }); // a class the library does not know
        send('ListEntitiesDoneResponse');
      } else if (type === 'SubscribeStatesRequest') {
        send('NumberStateResponse', { setKey: KEY, setDeviceId: PROFILE_1, setState: 2 });
        send('NumberStateResponse', { setKey: KEY, setDeviceId: SESSION, setState: 4 });
      } else if (type.endsWith('CommandRequest')) {
        commands.push({ type, key: message.getKey(), deviceId: message.getDeviceId(), state: message.getState ? message.getState() : undefined });
      }
    };
    socket.on('error', () => {});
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
        const message = pb[type].deserializeBinary(buffer.subarray(offset, offset + length));
        buffer = buffer.subarray(offset + length);
        handle(type, message);
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, commands, port: server.address().port }));
  });
}

const until = async (condition, what) => {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
};

test('over a real connection: same-named entities stay apart and a command reaches its sub-device', async () => {
  const bridge = await fakeBridge();
  const link = new BridgeLink({ host: '127.0.0.1', port: bridge.port, encryptionKey: '', reconnect: false });
  const errors = [];
  link.on('error', (err) => errors.push(err.message));
  try {
    const sessions = [];
    const values = new Map();
    link.on('session', (session) => {
      sessions.push(session);
      for (const entity of session.entities) entity.on('state', (state) => values.set(entity, state.state));
    });
    link.connect();
    await until(() => sessions.length === 1 && values.size === 2, 'the session and its states');
    const [session] = sessions;
    assert.deepEqual(errors, []);
    assert.equal(session.deviceInfo.projectName, 'geberit.aquaclean');
    assert.deepEqual(session.devices, [{ deviceId: SESSION, name: 'Aktiv økt' }, { deviceId: PROFILE_1, name: 'Brukerprofil 1' }]);
    assert.deepEqual(session.entities.map((e) => [e.type, e.deviceId, e.key]), [
      ['Number', SESSION, KEY], ['Number', PROFILE_1, KEY], ['Button', SESSION, 77], ['Time', 0, 78],
    ]);

    // The Norwegian names match, and only the session entity is the capability's.
    const report = matchEntities(session.entities, session.devices);
    const bound = Object.fromEntries(report.bound.map((b) => [b.spec.cap, b.entity]));
    assert.deepEqual(Object.keys(bound).sort(), ['aqc_profile_1_spray_intensity', 'aqc_shower', 'aqc_spray_intensity']);
    assert.equal(bound.aqc_spray_intensity, session.entities[0]);
    assert.equal(bound.aqc_profile_1_spray_intensity, session.entities[1], 'the stored copy is the profile\'s own entity');
    assert.equal(values.get(session.entities[0]), 4);
    assert.equal(values.get(session.entities[1]), 2);

    bound.aqc_spray_intensity.setState(3);
    bound.aqc_shower.push();
    await until(() => bridge.commands.length === 2, 'the commands');
    assert.deepEqual(bridge.commands, [
      { type: 'NumberCommandRequest', key: KEY, deviceId: SESSION, state: 3 },
      { type: 'ButtonCommandRequest', key: 77, deviceId: SESSION, state: undefined },
    ]);
  } finally {
    link.disconnect();
    await new Promise((resolve) => bridge.server.close(resolve));
  }
});

test('probe over a real connection resolves with the listing and leaves no socket behind', async () => {
  const bridge = await fakeBridge();
  try {
    const session = await BridgeLink.probe({ host: '127.0.0.1', port: bridge.port, encryptionKey: '' }, { timeoutMs: 5000 });
    assert.equal(session.entities.length, 4);
    assert.equal(session.deviceInfo.macAddress, 'AA:BB:CC:DD:EE:FF');
    assert.ok(session.entities.every((entity) => !entity.live), 'the probe has hung up');
  } finally {
    await new Promise((resolve) => bridge.server.close(resolve));
  }
});

// --- a switch that has no state yet ---------------------------------------------------------

// ESPHome 2026.10 sends `bool missing_state = 4` in SwitchStateResponse; the proto
// bundled with the library ends at field 3. lib/esphome-patch.js teaches the class the
// field, so "no state yet" does not arrive as "off".
const switchState = ({ key, state, deviceId, missing }) => {
  const body = [0x0d, key & 0xff, (key >> 8) & 0xff, (key >> 16) & 0xff, (key >>> 24) & 0xff]; // 1: fixed32 key
  if (state) body.push(0x10, 0x01);                       // 2: bool state
  if (deviceId) body.push(0x18, ...varuint_to_bytes(deviceId)); // 3: uint32 device_id
  if (missing) body.push(0x20, 0x01);                     // 4: bool missing_state
  return Buffer.from(body);
};

test('the patched switch state reads missing_state (field 4) and still reads an ordinary state', () => {
  const decode = (bytes) => pb.SwitchStateResponse.deserializeBinary(new Uint8Array(bytes)).toObject();
  assert.deepEqual(decode(switchState({ key: 0x11223344, deviceId: 7, missing: true })), {
    key: 0x11223344, state: false, deviceId: 7, missingState: true,
  });
  assert.deepEqual(decode(switchState({ key: 0x11223344, state: true, deviceId: 7 })), {
    key: 0x11223344, state: true, deviceId: 7, missingState: false,
  });
  assert.deepEqual(decode(switchState({ key: 5 })), { key: 5, state: false, deviceId: 0, missingState: false }, 'a real "off"');
  // A field of a still newer ESPHome is skipped, not fatal.
  assert.deepEqual(decode([...switchState({ key: 5, state: true, missing: true }), 0x28, 0x09]), {
    key: 5, state: true, deviceId: 0, missingState: true,
  });
  // What the class writes is unchanged: a round trip of the fields it knows.
  const message = new pb.SwitchStateResponse();
  message.setKey(9);
  message.setState(true);
  assert.deepEqual(pb.SwitchStateResponse.deserializeBinary(message.serializeBinary()).toObject(), {
    key: 9, state: true, deviceId: 0, missingState: false,
  });
});

test('over a real connection: a switch without a state reaches its entity as missing, then with its value', async () => {
  const SWITCH_KEY = 0x0badcafe;
  const frameOf = (id, body) => Buffer.from([0, ...varuint_to_bytes(body.length), ...varuint_to_bytes(id), ...body]);
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    const send = (Type, fields = {}) => socket.write(frame(build(Type, fields)));
    socket.on('error', () => {});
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
        if (type === 'HelloRequest') send('HelloResponse', { setApiVersionMajor: 1, setApiVersionMinor: 14 });
        else if (type === 'PingRequest') send('PingResponse');
        else if (type === 'DisconnectRequest') socket.end();
        else if (type === 'DeviceInfoRequest') send('DeviceInfoResponse', { setName: 'geberit-aquaclean' });
        else if (type === 'ListEntitiesRequest') {
          send('ListEntitiesSwitchResponse', { setKey: SWITCH_KEY, setName: 'Dryer', setDeviceId: SESSION });
          send('ListEntitiesDoneResponse');
        } else if (type === 'SubscribeStatesRequest') {
          // As ESPHome 2026.10 writes them: first without a state, then the value.
          const id26 = Number(pb.SwitchStateResponse.id);
          socket.write(frameOf(id26, switchState({ key: SWITCH_KEY, deviceId: SESSION, missing: true })));
          socket.write(frameOf(id26, switchState({ key: SWITCH_KEY, state: true, deviceId: SESSION })));
        }
      }
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const link = new BridgeLink({ host: '127.0.0.1', port: server.address().port, encryptionKey: '', reconnect: false });
  const seen = [];
  link.on('error', () => {});
  link.on('session', (session) => {
    session.entities[0].on('state', (state) => seen.push([state.state, state.missingState]));
  });
  try {
    link.connect();
    await until(() => seen.length === 2, 'both switch states');
    assert.deepEqual(seen, [[false, true], [true, false]]);
  } finally {
    link.disconnect();
    await new Promise((resolve) => server.close(resolve));
  }
});
