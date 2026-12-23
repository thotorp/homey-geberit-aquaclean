'use strict';

// Runtime matching of the ESPHome entities of one bridge session (firmware by barloew)
// to this app's Homey capabilities, driven by lib/bridge-entities.js.
//
// What identifies an entity. The firmware names every entity in the language it was
// built in, and ESPHome (API 1.14+) no longer sends an object_id, so the name is all
// there is. Names repeat: with sub_devices: true (the firmware default) "Spray
// intensity" exists in the active session and once more in every user profile, and
// "Recognized" exists in all six profiles. Only the ESPHome sub-device tells them apart.
//
// So an entity is matched on (sub-device group, name):
//   1. lib/bridge-match.json (tools/gen-bridge-match.js) knows the names of the
//      sub-devices and of every entity this app uses, in the firmware's 29 languages.
//      The sub-device name from DeviceInfo gives the group; group and entity name give
//      the firmware key; the key gives the spec. This is how the firmware's own Homey
//      app matches (homey/lib/esphome.js), reduced to a table a tenth of the size.
//   2. A sub-device whose name the table does not know gets its group from its
//      entities: names that exist in one group only (a profile's "Device signal user
//      profile 3", the session's "User detected") give it away, in any language.
//   3. Fallback for a name the table does not know: the English object_id / name /
//      altNames of the spec, but only inside the spec's own group, so a stored profile
//      setting can never take the place of the live session control. The one exception
//      is a spec with `anyGroup`: an entity only some firmware builds have, whose
//      sub-device no table of the firmware names. Its name is its own, so it is taken
//      on whichever sub-device lists it.
//
// One capability binds to one entity. A second candidate is reported, never bound.

const { SPECS, ESP_CLASS_BY_KIND, CONTROL_KINDS, DERIVED_KINDS } = require('./bridge-entities');
const TABLE = require('./bridge-match.json');

const MAIN = 0; // index of group '' (the ESP itself, or everything with sub_devices: false)
const SESSION = TABLE.groups.indexOf('session');

// Specs that an entity can back (everything except the derived day counters).
const ENTITY_SPECS = SPECS.filter((s) => !DERIVED_KINDS.has(s.kind));

// Specs with a concrete object_id or a unique English name (everything except the
// per-profile Recognized/Seated/User entities, which carry objectId: null).
const STANDALONE = ENTITY_SPECS.filter((s) => s.objectId !== null);

const SPEC_BY_KEY = new Map();
for (const spec of ENTITY_SPECS) {
  for (const key of [spec.bridgeKey, ...(spec.altKeys || [])]) if (key) SPEC_BY_KEY.set(key, spec);
}

const KEY_INDEX = new Map(TABLE.keys.map((key, i) => [key, i]));
const ANCHOR_KEYS = new Set(TABLE.anchorKeys);
const NAMES = new Map(Object.entries(TABLE.names).map(([name, target]) => [name, [].concat(target)]));
const DEVICES = new Map(Object.entries(TABLE.devices));
// Longest first, so "User profile 1" is not cut short by a shorter name it starts with.
const DEVICE_NAMES = [...DEVICES.keys()].sort((a, b) => b.length - a.length);

function lc(v) {
  return String(v == null ? '' : v).toLowerCase();
}

// Names as the table stores them: composed Unicode, no stray whitespace.
function norm(v) {
  return String(v == null ? '' : v).normalize('NFC').trim();
}

function classOk(spec, entity) {
  return ESP_CLASS_BY_KIND[spec.kind] === entity.type;
}

/** The firmware group (index into TABLE.groups) of a spec, from its firmware key. */
function groupOfSpec(spec) {
  const i = KEY_INDEX.get(spec.bridgeKey);
  return i === undefined ? null : TABLE.keyGroup[i];
}

function nameOf(entity) {
  return norm((entity.config || {}).name);
}

function deviceIdOf(entity) {
  return Number((entity.config || {}).deviceId) || 0;
}

/** The firmware key index a name has in a group, or undefined. */
function keyIn(group, name) {
  const candidates = NAMES.get(name);
  if (!candidates) return undefined;
  return candidates.find((i) => TABLE.keyGroup[i] === group);
}

/**
 * The firmware key index of an entity, from the table. group: the group of the
 * entity's sub-device, MAIN for an entity on the ESP itself. flat: the firmware was
 * built with sub_devices: false, so everything is on the ESP: the session entities
 * under their plain name and the others prefixed with the name of the sub-device they
 * would have been on.
 */
function tableKey(group, name, flat) {
  const direct = keyIn(group, name);
  if (direct !== undefined || group !== MAIN || !flat) return direct;
  const session = keyIn(SESSION, name);
  if (session !== undefined) return session;
  for (const device of DEVICE_NAMES) {
    if (!name.startsWith(`${device} `)) continue;
    const key = keyIn(DEVICES.get(device), norm(name.slice(device.length + 1)));
    if (key !== undefined) return key;
  }
  return undefined;
}

/**
 * Gives every sub-device of a session its firmware group.
 * devices: DeviceInfo's device list ([{ deviceId, name }]); entities: all listed entities.
 * Returns Map(deviceId -> { deviceId, name, group, via }), group as an index into
 * TABLE.groups or null when unknown; via 'name', 'entities' or null.
 */
function resolveDevices(devices, entities) {
  const out = new Map();
  const taken = new Set();
  for (const d of devices || []) {
    const deviceId = Number(d.deviceId) || 0;
    if (!deviceId || out.has(deviceId)) continue;
    const name = norm(d.name);
    const group = DEVICES.has(name) ? DEVICES.get(name) : null;
    out.set(deviceId, { deviceId, name, group, via: group === null ? null : 'name' });
    if (group !== null) taken.add(group);
  }
  // A sub-device the device list does not name at all.
  for (const entity of entities) {
    const deviceId = deviceIdOf(entity);
    if (deviceId && !out.has(deviceId)) out.set(deviceId, { deviceId, name: '', group: null, via: null });
  }
  // Unknown name: let the entities that exist in one group only say which group it is.
  for (const device of out.values()) {
    if (device.group !== null) continue;
    const votes = new Map();
    for (const entity of entities) {
      if (deviceIdOf(entity) !== device.deviceId) continue;
      const groups = new Set((NAMES.get(nameOf(entity)) || [])
        .filter((i) => ANCHOR_KEYS.has(i))
        .map((i) => TABLE.keyGroup[i]));
      if (groups.size !== 1) continue;
      const [group] = groups;
      votes.set(group, (votes.get(group) || 0) + 1);
    }
    const ranked = [...votes].sort((a, b) => b[1] - a[1]);
    if (!ranked.length || (ranked[1] && ranked[1][1] === ranked[0][1])) continue;
    const [group] = ranked[0];
    if (group === MAIN || taken.has(group)) continue;
    device.group = group;
    device.via = 'entities';
    taken.add(group);
  }
  return out;
}

// The English fallback: a standalone spec by object_id, then by name; a per-profile
// sibling by name inside its own profile's sub-device. With sub-devices in use the
// spec must be of the entity's own group; without them (flat) the ESP holds everything.
function englishSpec(entity, group, flat, free) {
  const cfg = entity.config || {};
  const objectId = lc(cfg.objectId);
  const name = lc(norm(cfg.name));
  const usable = (spec) => free(spec) && classOk(spec, entity)
    && ((flat && group === MAIN) || groupOfSpec(spec) === group || Boolean(spec.anyGroup));
  if (objectId) {
    const byId = STANDALONE.find((spec) => usable(spec)
      && [spec.objectId, ...(spec.altIds || [])].filter(Boolean).map(lc).includes(objectId));
    if (byId) return byId;
  }
  if (!name) return null;
  const byName = STANDALONE.find((spec) => usable(spec)
    && [spec.name, ...(spec.altNames || [])].filter(Boolean).map(lc).includes(name));
  if (byName) return byName;
  if (group === MAIN) return null; // a bare "Recognized" on the ESP itself is nobody's profile
  return ENTITY_SPECS.find((spec) => spec.objectId === null && usable(spec) && lc(spec.name) === name) || null;
}

/**
 * Matches all entities of one bridge session to specs.
 *
 * entities: [{ type, config: { name, objectId, deviceId, key, ... } }] in listing order.
 * devices: DeviceInfo's device list ([{ deviceId, name }]), may be empty.
 *
 * Returns {
 *   flat:       true when no entity is on a sub-device (sub_devices: false)
 *   devices:    [{ deviceId, name, group, via }]      sub-devices; group as a name or null
 *   bound:      [{ spec, entity, via, key }]          via 'table' or 'english'
 *   duplicates: [{ spec, entity, winner }]            further candidates, not bound
 *   unmatched:  [{ entity, group, reason }]           'no spec', 'wrong class' or 'unknown sub-device'
 *   missing:    [spec]                                 entity-backed specs with no entity
 * }
 */
function matchEntities(entities, devices) {
  const list = Array.isArray(entities) ? entities : [];
  const deviceMap = resolveDevices(devices, list);
  const flat = !list.some((entity) => deviceIdOf(entity));
  const groupOf = (entity) => {
    const deviceId = deviceIdOf(entity);
    return deviceId ? deviceMap.get(deviceId).group : MAIN;
  };
  const groupName = (group) => (group === null ? null : TABLE.groups[group]);

  const winner = new Map(); // spec.cap -> bound entry
  const bound = [];
  const duplicates = [];
  const unmatched = [];
  const later = []; // entities the table does not know: English fallback

  const bind = (spec, entity, via, key) => {
    if (winner.has(spec.cap)) {
      duplicates.push({ spec, entity, winner: winner.get(spec.cap).entity });
      return;
    }
    const entry = { spec, entity, via, key };
    winner.set(spec.cap, entry);
    bound.push(entry);
  };

  for (const entity of list) {
    const group = groupOf(entity);
    if (group === null) {
      unmatched.push({ entity, group: null, reason: 'unknown sub-device' });
      continue;
    }
    const index = tableKey(group, nameOf(entity), flat);
    if (index === undefined) {
      later.push({ entity, group });
      continue;
    }
    const key = TABLE.keys[index];
    const spec = SPEC_BY_KEY.get(key);
    if (!spec || !classOk(spec, entity)) {
      // Same name, another ESPHome class: another entity of the firmware. Leave it to
      // the fallback, which checks the class too.
      later.push({ entity, group, wrongClass: Boolean(spec) });
      continue;
    }
    bind(spec, entity, 'table', key);
  }

  for (const { entity, group, wrongClass } of later) {
    const spec = englishSpec(entity, group, flat, (s) => !winner.has(s.cap))
      // A spec that is taken already still makes this entity a second candidate.
      || englishSpec(entity, group, flat, () => true);
    if (spec) bind(spec, entity, 'english', spec.bridgeKey);
    else unmatched.push({ entity, group: groupName(group), reason: wrongClass ? 'wrong class' : 'no spec' });
  }

  return {
    flat,
    devices: [...deviceMap.values()].map((d) => ({ ...d, group: groupName(d.group) })),
    bound,
    duplicates,
    unmatched,
    missing: ENTITY_SPECS.filter((spec) => !winner.has(spec.cap)),
  };
}

module.exports = {
  SPECS,
  ENTITY_SPECS,
  STANDALONE,
  CONTROL_KINDS,
  ESP_CLASS_BY_KIND,
  TABLE,
  groupOfSpec,
  resolveDevices,
  matchEntities,
};
