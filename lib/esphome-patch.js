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

const fs = require('node:fs');
const path = require('node:path');

let patched = false;

function patchEsphomeMessageIds(logger = () => {}) {
  if (patched) return 0;
  patched = true;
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

module.exports = { patchEsphomeMessageIds };
