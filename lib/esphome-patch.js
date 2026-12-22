'use strict';

// Repair the @2colors/esphome-native-api message-id table.
//
// The bundled `id_to_type` map stops at id 127 and is missing the Time, Event,
// Date and a few other entity messages. The bridge exposes Time entities
// (orientation-light windows) and Event entities (remote-control button), so
// those frames arrive on the wire. The library's frame parser calls end() on any
// id it cannot resolve - its guard `typeof id_to_type[id] !== undefined` is a bug
// that is always true - so a single Time/Event frame tears the whole connection
// down. The protobuf classes for these messages ARE bundled; only the id mapping
// is missing. We rebuild it from the library's own api.proto before any
// connection opens, which is future-proof: new entity types get picked up too.
//
// A second repair, for one message: the bundled api.proto is older than the ESPHome the
// bridge firmware is built with (2026.10), where SwitchStateResponse has gained
// `bool missing_state = 4` (api_connection.cpp: `resp.missing_state = !a_switch->has_state()`).
// The bundled class skips the unknown field, so a switch that has no state yet arrives
// as a real "off". The firmware's setting switches (oscillating spray, dryer, odor
// extraction, seat heating, the stored copies in every profile, ...) only get a state
// once the toilet has answered, so after every restart of the bridge each of them would
// report off first and its real value seconds later: a "turned off" and a "turned on"
// Flow trigger for nothing, and a flipping tile. patchSwitchMissingState teaches the
// class the field; drivers/bridge/device.js already reads `missingState` as "no value".
//
// Not covered, because ESPHome has no such flag for it: a Light (the orientation
// light). It can still report "off" before the firmware has synced it with the toilet.

const fs = require('node:fs');
const path = require('node:path');

let patched = false;
let switchPatched = false;

// Where the decoded flag is kept on a message object (the bundled class has no field 4).
const MISSING = 'aqcMissingState';
const MISSING_STATE_FIELD = 4;

/**
 * Makes the bundled SwitchStateResponse read field 4 (missing_state) and report it as
 * `missingState` in toObject(), like the other state messages do. Fields 1 to 3 are read
 * as before and unknown fields are skipped. Returns true when the class is patched (now
 * or earlier), false when it could not be.
 */
function patchSwitchMissingState(logger = () => {}) {
  if (switchPatched) return true;
  try {
    const { pb } = require('@2colors/esphome-native-api/lib/utils/messages');
    const Type = pb.SwitchStateResponse;
    if (typeof Type !== 'function' || typeof Type.prototype.toObject !== 'function') throw new Error('no SwitchStateResponse class');
    if ('missingState' in new Type().toObject()) {
      switchPatched = true; // a newer library that knows the field itself
      return true;
    }
    Type.deserializeBinaryFromReader = function deserializeSwitchState(msg, reader) {
      while (reader.nextField()) {
        if (reader.isEndGroup()) break;
        switch (reader.getFieldNumber()) {
          case 1: msg.setKey(reader.readFixed32()); break;
          case 2: msg.setState(reader.readBool()); break;
          case 3: msg.setDeviceId(reader.readUint32()); break;
          case MISSING_STATE_FIELD: msg[MISSING] = Boolean(reader.readBool()); break;
          default: reader.skipField(); break;
        }
      }
      return msg;
    };
    const toObject = Type.prototype.toObject;
    Type.prototype.toObject = function switchStateToObject(...args) {
      const obj = toObject.apply(this, args);
      obj.missingState = Boolean(this[MISSING]);
      return obj;
    };
    switchPatched = true;
    logger('esphome switch state patched (missing_state)');
    return true;
  } catch (err) {
    logger(`esphome switch state patch failed: ${err.message}`);
    return false;
  }
}

function patchEsphomeMessageIds(logger = () => {}) {
  if (patched) return 0;
  patched = true;
  patchSwitchMissingState(logger);
  try {
    const pkgDir = path.dirname(require.resolve('@2colors/esphome-native-api'));
    // Same object references the frame parser uses internally.
    const messages = require('@2colors/esphome-native-api/lib/utils/messages');
    const { pb, id_to_type, type_to_id } = messages;

    const proto = fs.readFileSync(path.join(pkgDir, 'lib', 'protoc', 'api.proto'), 'utf8');
    const messageRe = /message\s+(\w+)\s*\{([\s\S]*?)\n\}/g;
    let match;
    let added = 0;

    while ((match = messageRe.exec(proto)) !== null) {
      const name = match[1];
      const idMatch = match[2].match(/option\s*\(id\)\s*=\s*(\d+)/);
      if (!idMatch) continue;
      const id = Number(idMatch[1]);
      if (id_to_type[id]) continue;             // already known
      if (typeof pb[name] !== 'function') continue; // class not bundled
      id_to_type[id] = name;
      type_to_id[name] = String(id);
      pb[name].id = id;
      pb[name].type = name;
      added += 1;
    }

    logger(`esphome message map patched (+${added} ids)`);
    return added;
  } catch (err) {
    logger(`esphome message map patch failed: ${err.message}`);
    return 0;
  }
}

module.exports = { patchEsphomeMessageIds, patchSwitchMissingState };
