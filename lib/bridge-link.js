'use strict';

// ESPHome native API link to the AquaClean bridge (firmware by barloew).
//
// Uses the transport of @2colors/esphome-native-api (Noise encryption, framing, ping,
// reconnect) but lists the entities, routes their states and sends their commands here,
// as the firmware's own Homey app does (homey/lib/esphome.js). The library's entity
// layer cannot be used with this firmware, because it identifies an entity by its key
// alone. ESPHome derives the key from the entity name, and the firmware reuses names
// across sub-devices ("Spray intensity" in the active session and in every user
// profile). With the library's Client that means:
//   - only the first entity of each name is created, the others are dropped silently;
//   - a state of any of them lands on that first one (a tile flips between the session
//     value and the stored profile values);
//   - commands carry no device id, and ESPHome looks a command's entity up by key AND
//     device id, so a command to anything on a sub-device is dropped without an error.
// Here an entity is (ESPHome class, sub-device id, key), and commands carry the id.
//
// A BridgeEntity emits 'state' (the state message) for the classes in STATE_CLASS and
// 'event' (the event type) for an ESPHome event entity. The library has no class at all
// for Time and Event entities; their raw messages are handled here like the others.
//
// Events:
//   'connected'              the socket is up (before the handshake and the listing)
//   'session' (session)      a connection is up and its entities are listed. session =
//                            { deviceInfo, devices: [{ deviceId, name }], entities }.
//                            States are subscribed right after the listeners return.
//   'disconnected'           the session ended; its entities are dead (entity.live false)
//   'error' (Error)          anything the library reports, plus an Error with code
//                            'closed' when the bridge hangs up before a session was set
//                            up without the library saying why (lib/bridge-errors.js
//                            turns these into messages)

const EventEmitter = require('node:events');
const { Connection } = require('@2colors/esphome-native-api');
const { pb } = require('@2colors/esphome-native-api/lib/utils/messages');
const { patchEsphomeMessageIds } = require('./esphome-patch');

const LIST_PREFIX = 'ListEntities';
const LIST_SUFFIX = 'Response';
const NOT_ENTITIES = new Set(['ListEntitiesDoneResponse', 'ListEntitiesServicesResponse']);
const LIST_TIMEOUT_S = 30;
// The library gives the bridge this long to answer its hello (and its login), per
// socket, and reports "sendMessage timeout waiting for ..." when it does not.
const HANDSHAKE_TIMEOUT_MS = 5000;
const HANDSHAKE_TIMEOUT = /^sendMessage timeout waiting for (HelloResponse|AuthenticationResponse)\b/;
// How soon the link connects again after a session that the bridge ended. The firmware
// closes every API connection on purpose when physical maintenance is switched on or
// off and when its 60 minutes are over (maintenance.cpp, on_fatal_error for every
// client), and listens again at once: waiting the full reconnect interval would leave
// the device unavailable for a quarter of a minute each time. Only the first attempt
// after a session is this quick; a bridge that is really restarting fails it, and the
// attempts after that keep the reconnect interval.
const SESSION_RETRY_MS = 1500;
// How the library notices a bridge that is gone without a word (unplugged: no FIN, no
// RST). It pings every PING_INTERVAL_MS and gives each ping 5 s; after PING_ATTEMPTS
// misses in a row it ends the socket, which takes up to 5 s more. With the library's
// own 15 s and 3 that is 40 to 55 s in which the device looks available and commands
// vanish into a dead socket; with these it is about 20 to 25 s. Not fewer than three
// misses: the ESP shares its radio between Wi-Fi and Bluetooth and may answer late.
const PING_INTERVAL_MS = 5000;
const PING_ATTEMPTS = 3;

// State message -> ESPHome class, for the classes this app reads.
const STATE_CLASS = {
  BinarySensorStateResponse: 'BinarySensor',
  SensorStateResponse: 'Sensor',
  TextSensorStateResponse: 'TextSensor',
  SwitchStateResponse: 'Switch',
  NumberStateResponse: 'Number',
  SelectStateResponse: 'Select',
  TextStateResponse: 'Text',
  LightStateResponse: 'Light',
  TimeStateResponse: 'Time',
};

// Event message -> ESPHome class. An event is not a state: it is passed on once, as the
// entity's 'event' with the event type, and nothing of it is kept. The library has no
// class for Time or Event entities, but its transport delivers their messages (once
// lib/esphome-patch.js has completed its table of message ids).
const EVENT_CLASS = {
  EventResponse: 'Event',
};

// ESPHome class -> command message, for the classes this app writes.
const COMMAND_MESSAGE = {
  Button: 'ButtonCommandRequest',
  Switch: 'SwitchCommandRequest',
  Number: 'NumberCommandRequest',
  Select: 'SelectCommandRequest',
  Text: 'TextCommandRequest',
  Light: 'LightCommandRequest',
  Time: 'TimeCommandRequest',
};

// An error a user can do something about carries a code and the values it names, so the
// device can word it in the language of the Homey (COMMAND_CAUSE_KEYS in
// drivers/bridge/device.js): 'bad_time' { value }, 'no_option' { option }, 'gone'.
const refusal = (message, code, tokens = {}) => Object.assign(new Error(message), { code, tokens });

/** "HH:MM" or "HH:MM:SS" as { hour, minute, second }; throws on anything else. */
function parseTime(value) {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(value === null || value === undefined ? '' : value).trim());
  const [hour, minute, second] = m ? [Number(m[1]), Number(m[2]), Number(m[3] || 0)] : [];
  if (!m || hour > 23 || minute > 59 || second > 59) {
    throw refusal(`"${value}" is not a time of day (HH:MM)`, 'bad_time', { value: String(value) });
  }
  return { hour, minute, second };
}

const entityId = (type, deviceId, key) => `${type}:${deviceId || 0}:${key}`;

class BridgeEntity extends EventEmitter {

  constructor(link, type, config) {
    super();
    this._link = link;
    this.type = type;
    this.config = config;
    this.key = config.key;
    this.deviceId = Number(config.deviceId) || 0;
    this.name = config.name;
    this.state = undefined; // the last state message
    this.live = true;       // false once the session that listed it is over
  }

  /**
   * Sends this entity's command message; fields: { state }, { hour, minute, second } for
   * a Time, or nothing (a button).
   */
  command(fields = {}) {
    this._link._command(this, fields);
  }

  push() {
    this.command();
  }

  setState(state) {
    const { minValue, maxValue, optionsList } = this.config;
    if (this.type === 'Number') {
      if (!Number.isFinite(state)) throw new Error(`${state} is not a number`);
      // The real range can be narrower than the capability's (3 spray levels on some models).
      if (Number.isFinite(minValue) && Number.isFinite(maxValue) && maxValue > minValue && (state < minValue || state > maxValue)) {
        throw new Error(`${state} is outside ${minValue} to ${maxValue}`);
      }
    } else if (this.type === 'Select') {
      if (Array.isArray(optionsList) && optionsList.length && !optionsList.includes(state)) {
        throw refusal(`"${state}" is not one of the options`, 'no_option', { option: String(state) });
      }
    } else if (this.type === 'Time') {
      this.command(parseTime(state));
      return;
    } else if (this.type === 'Light') {
      // On or off only: the color and the brightness of the light are settings of
      // their own, and a command without them leaves them as the toilet has them.
      this.command({ state: Boolean(state) });
      return;
    }
    this.command({ state });
  }

}

class BridgeLink extends EventEmitter {

  /**
   * @param {object} options host, port, encryptionKey (base64, '' for a plaintext build),
   *   reconnect, reconnectInterval (ms), pingInterval (ms), pingAttempts, clientInfo;
   *   ConnectionClass only for tests.
   */
  constructor({
    host, port = 6053, encryptionKey = '', reconnect = true, reconnectInterval = 15000,
    pingInterval = PING_INTERVAL_MS, pingAttempts = PING_ATTEMPTS,
    clientInfo = 'Homey AquaClean Bridge', ConnectionClass = Connection,
  }) {
    super();
    this._options = {
      host, port, encryptionKey, reconnect, reconnectInterval, pingInterval, pingAttempts, clientInfo,
    };
    this._ConnectionClass = ConnectionClass;
    this.connection = null;
    this.session = null;
    this._entities = new Map(); // entityId -> BridgeEntity of the current session
    this._listing = null;       // marks the listing in progress, to drop a stale one
  }

  /** Throws when the options are unusable (an encryption key that is not 32 bytes of base64). */
  connect() {
    if (this.connection) throw new Error('already connecting');
    patchEsphomeMessageIds();
    const connection = new this._ConnectionClass(this._options);
    this.connection = connection;
    // One attempt is one socket, from connecting to closing. The library reconnects on
    // the same connection object, so this is reset every time the socket closes.
    const attempt = { failed: false, session: false, connectedAt: null };
    const fail = (err) => {
      // A link that was hung up has nothing more to report (and may have no listener).
      if (this.connection !== connection) return;
      // The library does not cancel the wait for the answer to its hello when the socket
      // closes, so a bridge that hangs up during the hello is reported twice: at once
      // with the real cause ("Encryption expected" when no key is entered and the
      // bridge requires one), and 5 s later with this timeout for the socket that is
      // long gone. That leftover says nothing new and would replace the useful message.
      // It is told apart from a real timeout by the socket: closed, or (after a quick
      // reconnect) not yet up for as long as the timeout takes.
      if (HANDSHAKE_TIMEOUT.test(String((err && err.message) || ''))) {
        const upFor = attempt.connectedAt === null ? null : Date.now() - attempt.connectedAt;
        if (!connection.connected || (upFor !== null && upFor < HANDSHAKE_TIMEOUT_MS - 250)) return;
      }
      attempt.failed = true;
      this.emit('error', err);
    };
    connection.on('authorized', () => {
      this._startSession(connection, attempt).catch((err) => {
        fail(err);
        // Close the socket, so the library reconnects and the listing is tried again.
        try {
          if (connection.connected && connection.frameHelper) connection.frameHelper.end();
        } catch (e) { /* closing anyway */ }
      });
    });
    connection.on('connected', () => {
      attempt.connectedAt = Date.now();
      this.emit('connected');
    });
    connection.on('unauthorized', () => this._endSession(true));
    connection.on('error', fail);
    connection.on('message', (type, message) => this._onMessage(type, message));
    // A bridge that hangs up before the session is set up, with no error from the
    // library (an old plaintext build that drops an encrypted hello, a full client
    // table), would otherwise leave nothing to show but "connecting" for ever. The
    // library's own 'close' listener was added first, so it has run by now.
    const { frameHelper } = connection;
    if (frameHelper && typeof frameHelper.on === 'function') {
      frameHelper.on('close', () => {
        const silent = !attempt.failed && !attempt.session;
        const hadSession = attempt.session;
        attempt.failed = false;
        attempt.session = false;
        attempt.connectedAt = null;
        if (this.connection !== connection) return;
        if (silent) {
          this.emit('error', Object.assign(new Error('the bridge closed the connection before the session was set up'), { code: 'closed' }));
        }
        if (hadSession && this._options.reconnect && connection.reconnect) {
          // In place of the timer the library has just set (see SESSION_RETRY_MS). The
          // library clears it like its own, on a connect and on disconnect().
          clearTimeout(connection.reconnectTimer);
          connection.reconnectTimer = setTimeout(() => {
            try {
              if (this.connection === connection) connection.connect();
            } catch (err) { /* connected already */ }
          }, SESSION_RETRY_MS);
        }
      });
    }
    connection.connect();
  }

  disconnect() {
    const { connection } = this;
    this.connection = null;
    this._endSession(false);
    if (!connection) return;
    try {
      connection.disconnect(); // also removes every listener
    } catch (err) { /* already gone */ }
    // The library may still be waiting for the answer to its hello on this connection.
    // That wait is not cancelled by disconnect(): up to 5 s later it ends in
    // emit('error') inside the library's async 'connect' handler. With no 'error'
    // listener left, the emit itself throws there and the process gets an unhandled
    // promise rejection. So the dead connection keeps one listener, added after
    // disconnect() because that removes them all.
    try {
      if (typeof connection.on === 'function') connection.on('error', () => {});
    } catch (err) { /* nothing to protect then */ }
  }

  async _startSession(connection, attempt = {}) {
    const listing = {};
    this._listing = listing;
    const stale = () => this._listing !== listing || this.connection !== connection;

    let deviceInfo;
    let listed;
    try {
      deviceInfo = await connection.deviceInfoService();
      if (stale()) return;
      listed = await this._listEntities(connection);
    } catch (err) {
      // The library does not cancel these waits when the socket closes: a listing the
      // bridge interrupted ends here 5 s (device info) or 30 s (the list) later, with
      // "sendMessage timeout waiting for ...". By then the socket it was asked on is
      // gone, the real cause has been reported, and the connection object may carry
      // the next socket already. Such a leftover is no failure of anything current: it
      // is dropped like a stale answer, so the caller neither reports it nor ends a
      // socket it does not belong to.
      if (stale()) return;
      throw err;
    }
    if (stale()) return;

    this._entities = new Map();
    const entities = [];
    for (const { type, config } of listed) {
      const id = entityId(type, config.deviceId, config.key);
      if (this._entities.has(id)) continue; // listed twice: keep the first
      const entity = new BridgeEntity(this, type, config);
      this._entities.set(id, entity);
      entities.push(entity);
    }
    const devices = Array.isArray(deviceInfo && deviceInfo.devicesList)
      ? deviceInfo.devicesList.map((d) => ({ deviceId: Number(d.deviceId) || 0, name: String(d.name || '') }))
      : [];
    this.session = { deviceInfo: deviceInfo || {}, devices, entities };
    attempt.session = true;
    try {
      this.emit('session', this.session);
    } finally {
      // After the listeners, so the first state of every entity finds its listener.
      if (!stale()) connection.subscribeStatesService();
    }
  }

  async _listEntities(connection) {
    const out = [];
    const onMessage = (type, message) => {
      if (!type.startsWith(LIST_PREFIX) || !type.endsWith(LIST_SUFFIX) || NOT_ENTITIES.has(type)) return;
      out.push({ type: type.slice(LIST_PREFIX.length, -LIST_SUFFIX.length), config: message });
    };
    connection.on('message', onMessage);
    try {
      await connection.sendMessageAwaitResponse(new pb.ListEntitiesRequest(), 'ListEntitiesDoneResponse', LIST_TIMEOUT_S);
    } finally {
      connection.off('message', onMessage);
    }
    return out;
  }

  _endSession(announce) {
    this._listing = null;
    const had = this.session !== null;
    for (const entity of this._entities.values()) entity.live = false;
    this._entities = new Map();
    this.session = null;
    if (had && announce) this.emit('disconnected');
  }

  _onMessage(type, message) {
    if (!message) return;
    const eventClass = EVENT_CLASS[type];
    if (eventClass) {
      const source = this._entities.get(entityId(eventClass, message.deviceId, message.key));
      if (source) source.emit('event', String(message.eventType || ''));
      return;
    }
    const cls = STATE_CLASS[type];
    if (!cls) return;
    const entity = this._entities.get(entityId(cls, message.deviceId, message.key));
    if (!entity) return;
    entity.state = message;
    entity.emit('state', message);
  }

  _command(entity, fields) {
    if (!entity.live || !this.connection) throw refusal('the bridge no longer lists this entity', 'gone');
    const name = COMMAND_MESSAGE[entity.type];
    if (!name) throw new Error(`a ${entity.type} entity takes no commands`);
    const message = new pb[name]();
    message.setKey(entity.key);
    // ESPHome looks the entity up by key and device id: without the id, a command to an
    // entity on a sub-device is dropped without an answer.
    if (entity.deviceId) message.setDeviceId(entity.deviceId);
    if (entity.type === 'Time') {
      const { hour, minute, second = 0 } = fields || {};
      if (![hour, minute, second].every(Number.isInteger)) throw new Error('a time needs an hour and a minute');
      message.setHour(hour);
      message.setMinute(minute);
      message.setSecond(second);
    } else if (fields && fields.state !== undefined) {
      // A light takes its fields one by one, each with a flag that says it is set.
      if (entity.type === 'Light') message.setHasState(true);
      message.setState(fields.state);
    }
    this.connection.sendCommandMessage(message);
  }

}

/**
 * One connection for pairing: resolves with the session ({ deviceInfo, devices,
 * entities }) once the entities are listed, then disconnects. Rejects on the first
 * error or after timeoutMs. timers: { setTimeout, clearTimeout } (Homey's in the app).
 */
BridgeLink.probe = (options, { timeoutMs = 20000, timers = { setTimeout, clearTimeout } } = {}) => new Promise((resolve, reject) => {
  const link = new BridgeLink({ ...options, reconnect: false });
  let timer = null;
  let done = false;
  const finish = (err, session) => {
    if (done) return;
    done = true;
    if (timer) timers.clearTimeout(timer);
    const hangUp = () => {
      link.disconnect();
      if (err) reject(err);
      else resolve(session);
    };
    // After an error, hang up once the event that reported it has run its course: the
    // library arms a timer right after it reports a socket error, and a disconnect from
    // inside that report would leave the timer behind. With a session, hang up at once,
    // before the link subscribes to the states.
    if (err) setImmediate(hangUp);
    else hangUp();
  };
  link.on('error', (err) => finish(err instanceof Error ? err : new Error(String(err))));
  link.on('session', (session) => finish(null, session));
  timer = timers.setTimeout(() => finish(Object.assign(new Error('timeout'), { code: 'timeout' })), timeoutMs);
  try {
    link.connect();
  } catch (err) {
    finish(err);
  }
});

module.exports = {
  BridgeLink, BridgeEntity, entityId, parseTime, PING_INTERVAL_MS, PING_ATTEMPTS,
};
