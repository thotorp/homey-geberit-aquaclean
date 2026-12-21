'use strict';

// Covers the bridge path's pure matching core (lib/entity-map.js) and the integrity
// of its single source of truth (lib/bridge-entities.js). device.js only wires these
// to Homey, so the logic that can actually be wrong lives here. Fixtures are built from
// the real SPECS so the tests follow the data instead of hardcoding object ids.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  SPECS,
  CONTROL_KINDS,
  ESP_CLASS_BY_KIND,
  matchStandalone,
  profileFromRssi,
  matchProfileSibling,
  isProfileSiblingCandidate,
} = require('../lib/entity-map');

const KNOWN_KINDS = new Set([
  'button', 'switch', 'number', 'enum', 'binsensor', 'numsensor', 'textsensor', 'text', 'daycount',
]);

// An ESPHome entity as device.js sees it: a type (class) and a config object.
const ent = (type, config) => ({ type, config });

const aButton = SPECS.find((s) => s.kind === 'button' && s.objectId);
const aSibling = SPECS.find((s) => s.objectId === null && s.profile);

// --- matchStandalone --------------------------------------------------------

test('matchStandalone resolves by object_id', () => {
  const e = ent(ESP_CLASS_BY_KIND[aButton.kind], { objectId: aButton.objectId });
  assert.equal(matchStandalone(e).cap, aButton.cap);
});

test('matchStandalone is case-insensitive on object_id', () => {
  const e = ent(ESP_CLASS_BY_KIND[aButton.kind], { objectId: aButton.objectId.toUpperCase() });
  assert.equal(matchStandalone(e).cap, aButton.cap);
});

test('matchStandalone falls back to the English name when object_id is absent', () => {
  const e = ent(ESP_CLASS_BY_KIND[aButton.kind], { name: aButton.name });
  assert.equal(matchStandalone(e).cap, aButton.cap);
});

test('matchStandalone rejects a right id on the wrong ESPHome class', () => {
  const e = ent('not_a_real_class', { objectId: aButton.objectId });
  assert.equal(matchStandalone(e), null);
});

test('matchStandalone returns null for an unknown entity', () => {
  const e = ent(ESP_CLASS_BY_KIND[aButton.kind], { objectId: 'no_such_object_id_anywhere' });
  assert.equal(matchStandalone(e), null);
});

test('matchStandalone honours altIds when present', () => {
  const withAlt = SPECS.find((s) => Array.isArray(s.altIds) && s.altIds.length);
  if (!withAlt) return; // data may not use altIds; nothing to assert
  const e = ent(ESP_CLASS_BY_KIND[withAlt.kind], { objectId: withAlt.altIds[0] });
  assert.equal(matchStandalone(e).cap, withAlt.cap);
});

// --- profileFromRssi --------------------------------------------------------

test('profileFromRssi reads the profile number from the RSSI object_id', () => {
  assert.equal(profileFromRssi(ent('sensor', { objectId: 'device_signal_user_profile_3' })), 3);
});

test('profileFromRssi falls back to the friendly name', () => {
  assert.equal(profileFromRssi(ent('sensor', { name: 'Device signal user profile 2' })), 2);
});

test('profileFromRssi returns null for a non-RSSI entity', () => {
  assert.equal(profileFromRssi(ent('sensor', { objectId: 'water_hardness' })), null);
  assert.equal(profileFromRssi(ent('sensor', {})), null);
});

// --- per-profile siblings ---------------------------------------------------

test('matchProfileSibling resolves a colliding sibling once the profile is known', () => {
  assert.ok(aSibling, 'expected at least one per-profile sibling spec');
  const e = ent(ESP_CLASS_BY_KIND[aSibling.kind], { name: aSibling.name });
  assert.equal(matchProfileSibling(aSibling.profile, e).cap, aSibling.cap);
});

test('matchProfileSibling returns null for the wrong profile number', () => {
  const e = ent(ESP_CLASS_BY_KIND[aSibling.kind], { name: aSibling.name });
  assert.equal(matchProfileSibling(aSibling.profile + 100, e), null);
});

test('isProfileSiblingCandidate flags a colliding name but not a standalone one', () => {
  const candidate = ent(ESP_CLASS_BY_KIND[aSibling.kind], { name: aSibling.name });
  assert.ok(isProfileSiblingCandidate(candidate));
  const standalone = ent(ESP_CLASS_BY_KIND[aButton.kind], { name: 'a name no sibling uses' });
  assert.ok(!isProfileSiblingCandidate(standalone));
});

// --- SPECS integrity --------------------------------------------------------

test('every capability id is unique', () => {
  const caps = SPECS.map((s) => s.cap);
  assert.equal(new Set(caps).size, caps.length, 'duplicate cap id in SPECS');
});

test('every spec has a known kind', () => {
  for (const s of SPECS) assert.ok(KNOWN_KINDS.has(s.kind), `${s.cap}: unknown kind ${s.kind}`);
});

test('every non-system kind maps to an ESPHome class, except the derived day counters', () => {
  for (const s of SPECS) {
    if (s.system) continue;
    if (s.kind === 'daycount') {
      assert.ok(!ESP_CLASS_BY_KIND[s.kind], `${s.cap}: a derived kind must never match an entity`);
      continue;
    }
    assert.ok(ESP_CLASS_BY_KIND[s.kind], `${s.cap}: kind ${s.kind} has no ESPHome class`);
  }
});

test('every day counter derives from a lifetime total and borrows a proxy title', () => {
  const app = require('../app.json');
  const counters = SPECS.filter((s) => s.kind === 'daycount');
  assert.equal(counters.length, 5);
  for (const s of counters) {
    const source = SPECS.find((x) => x.cap === s.from);
    assert.ok(source && source.kind === 'numsensor' && source.cat === 'statistics', `${s.cap} from ${s.from}`);
    assert.ok(app.capabilities[s.i18nFrom], `${s.cap} borrows ${s.i18nFrom}`);
    assert.deepEqual(app.capabilities[s.cap].title, app.capabilities[s.i18nFrom].title, s.cap);
    assert.equal(s.objectId, undefined);
    assert.equal(s.bridgeKey, undefined);
  }
});

test('day counters are not candidates for entity matching', () => {
  const { STANDALONE } = require('../lib/entity-map');
  assert.ok(STANDALONE.length > 0);
  assert.deepEqual(STANDALONE.filter((s) => s.kind === 'daycount').map((s) => s.cap), []);
});

test('every entity-backed spec has a bridgeKey', () => {
  const missing = SPECS.filter((s) => s.kind !== 'daycount' && !s.bridgeKey).map((s) => s.cap);
  assert.deepEqual(missing, []);
});

test('every non-system spec has an en/no title', () => {
  for (const s of SPECS) {
    if (s.system) continue;
    assert.ok(s.title && s.title.en && s.title.no, `${s.cap}: missing en/no title`);
  }
});

test('enum specs declare a non-empty options list', () => {
  for (const s of SPECS) {
    if (s.kind !== 'enum') continue;
    assert.ok(Array.isArray(s.options) && s.options.length, `${s.cap}: enum needs options`);
  }
});

test('settable number specs declare numeric min and max', () => {
  for (const s of SPECS) {
    if (s.kind !== 'number') continue;
    assert.equal(typeof s.min, 'number', `${s.cap}: min`);
    assert.equal(typeof s.max, 'number', `${s.cap}: max`);
    assert.ok(s.max > s.min, `${s.cap}: max must exceed min`);
  }
});

test('per-profile sibling specs carry a numeric profile and null object_id', () => {
  for (const s of SPECS) {
    if (s.objectId !== null) continue;
    assert.equal(typeof s.profile, 'number', `${s.cap}: sibling needs a profile number`);
  }
});

test('CONTROL_KINDS is a set of known, settable kinds', () => {
  for (const kind of CONTROL_KINDS) {
    assert.ok(KNOWN_KINDS.has(kind), `control kind ${kind} is not a known kind`);
  }
  assert.ok(CONTROL_KINDS.has('button') && CONTROL_KINDS.has('switch'));
});
