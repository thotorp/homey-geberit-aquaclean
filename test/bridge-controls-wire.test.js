'use strict';

// lib/bridge-link.js over a real socket, for the three entity classes the library has no
// entity for or that this app drives itself: a light, a time of day and an event. A
// small plaintext ESPHome native API server stands in for the bridge. What must hold on
// the wire: the frames of these classes arrive at all (the library's own table of
// message ids stops before Time and Event; lib/esphome-patch.js completes it), their
// states and events reach the entity of the right sub-device, and the commands the
// bridge receives say what this app means and nothing more.

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');

const { pb, id_to_type } = require('@2colors/esphome-native-api/lib/utils/messages');
const { varuint_to_bytes, recv_varuint } = require('@2colors/esphome-native-api/lib/utils');
const { patchEsphomeMessageIds } = require('../lib/esphome-patch');
const { BridgeLink } = require('../lib/bridge-link');
const { matchEntities } = require('../lib/entity-map');

patchEsphomeMessageIds();

const TOILET = 0x3333;
const SESSION = 0x1111;

const frame = (message) => {
  const body = message.serializeBinary();
  return Buffer.from([0, ...varuint_to_bytes(body.length), ...varuint_to_bytes(Number(message.constructor.id)), ...body]);
};

function build(Type, fields) {
  const message = new pb[Type]();
  for (const [setter, value] of Object.entries(fields)) message[setter](value);
  return message;
}

/** A plaintext ESPHome API server with a light, a time and an event entity (English names). */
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
        const info = build('DeviceInfoResponse', { setName: 'geberit-aquaclean', setMacAddress: 'AA:BB:CC:DD:EE:FF', setProjectName: 'geberit.aquaclean' });
        info.addDevices(build('DeviceInfo', { setDeviceId: TOILET, setName: 'AquaClean Toilet' }));
        info.addDevices(build('DeviceInfo', { setDeviceId: SESSION, setName: 'Active session' }));
        socket.write(frame(info));
      } else if (type === 'ListEntitiesRequest') {
        send('ListEntitiesLightResponse', { setKey: 1, setName: 'Orientation light', setDeviceId: TOILET });
        send('ListEntitiesTimeResponse', { setKey: 2, setName: 'Orientation light window 1 start', setDeviceId: TOILET });
        const event = build('ListEntitiesEventResponse', { setKey: 3, setName: 'Remote control button', setDeviceId: SESSION });
        event.setEventTypesList(['shower', 'shower_long']);
        socket.write(frame(event));
        send('ListEntitiesSensorResponse', { setKey: 4, setName: 'Last descaling', setDeviceId: TOILET });
        send('ListEntitiesDoneResponse');
      } else if (type === 'SubscribeStatesRequest') {
        send('LightStateResponse', { setKey: 1, setDeviceId: TOILET, setState: true, setBrightness: 0.6 });
        send('TimeStateResponse', { setKey: 2, setDeviceId: TOILET, setHour: 22, setMinute: 30 });
        send('SensorStateResponse', { setKey: 4, setDeviceId: TOILET, setState: 1782858600 });
        send('EventResponse', { setKey: 3, setDeviceId: SESSION, setEventType: 'shower_long' });
      } else if (type === 'LightCommandRequest') {
        commands.push({
          type, key: message.getKey(), deviceId: message.getDeviceId(), hasState: message.getHasState(), state: message.getState(),
          hasBrightness: message.getHasBrightness(), hasRgb: message.getHasRgb(),
        });
      } else if (type === 'TimeCommandRequest') {
        commands.push({
          type, key: message.getKey(), deviceId: message.getDeviceId(), hour: message.getHour(), minute: message.getMinute(), second: message.getSecond(),
        });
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

test('over a real connection: a light, a time of day and an event are listed, heard and commanded', async () => {
  const bridge = await fakeBridge();
  const link = new BridgeLink({ host: '127.0.0.1', port: bridge.port, encryptionKey: '', reconnect: false });
  const errors = [];
  link.on('error', (err) => errors.push(err.message));
  try {
    const sessions = [];
    const states = new Map();
    const events = [];
    link.on('session', (session) => {
      sessions.push(session);
      for (const entity of session.entities) {
        entity.on('state', (state) => states.set(entity.type, state));
        entity.on('event', (type) => events.push([entity.type, entity.deviceId, type]));
      }
    });
    link.connect();
    await until(() => sessions.length === 1 && states.size === 3 && events.length === 1, 'the session, its states and the event');
    const [session] = sessions;
    assert.deepEqual(errors, [], 'no frame of these classes broke the connection');
    assert.deepEqual(session.entities.map((e) => [e.type, e.deviceId, e.key]), [
      ['Light', TOILET, 1], ['Time', TOILET, 2], ['Event', SESSION, 3], ['Sensor', TOILET, 4],
    ]);
    assert.deepEqual(session.entities[2].config.eventTypesList, ['shower', 'shower_long']);

    // They are the entities of this app's capabilities and of its Flow-only event.
    const report = matchEntities(session.entities, session.devices);
    const bound = Object.fromEntries(report.bound.map((b) => [b.spec.cap, b.entity]));
    assert.deepEqual(Object.keys(bound).sort(), ['aqc_last_descaling', 'aqc_light_window_1_start', 'aqc_orientation_light', 'aqc_remote_button']);

    assert.equal(states.get('Light').state, true);
    assert.deepEqual([states.get('Time').hour, states.get('Time').minute], [22, 30]);
    // A moment in time travels as a 32-bit float: right to within a few minutes.
    assert.ok(Math.abs(states.get('Sensor').state - 1782858600) < 128);
    assert.deepEqual(events, [['Event', SESSION, 'shower_long']]);

    bound.aqc_orientation_light.setState(false);
    bound.aqc_light_window_1_start.setState('06:05');
    await until(() => bridge.commands.length === 2, 'the commands');
    assert.deepEqual(bridge.commands, [
      { type: 'LightCommandRequest', key: 1, deviceId: TOILET, hasState: true, state: false, hasBrightness: false, hasRgb: false },
      { type: 'TimeCommandRequest', key: 2, deviceId: TOILET, hour: 6, minute: 5, second: 0 },
    ]);
  } finally {
    link.disconnect();
    await new Promise((resolve) => bridge.server.close(resolve));
  }
});
