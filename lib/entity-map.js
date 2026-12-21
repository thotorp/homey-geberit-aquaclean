'use strict';

// Runtime matching of discovered ESPHome entities (from the bridge by barloew)
// to this app's Homey capabilities, driven by lib/bridge-entities.js.
//
// Matching order for a discovered entity:
//   1. Standalone entities (unique object_id / unique English name) are matched by
//      object_id first, then by English friendly name, with an ESPHome-class check.
//   2. The six user profiles expose colliding names ("Recognized", "Seated", "User")
//      that differ only by ESPHome sub-device id. We learn the sub-device id -> profile
//      number from each profile's RSSI entity (object_id device_signal_user_profile_N,
//      which is unique) and then resolve the colliding siblings by that device id.
//
// The device logs every entity it sees, so if a real bridge uses different names than
// the extracted ones, the mapping can be corrected here without touching device.js.

const { SPECS, ESP_CLASS_BY_KIND, CONTROL_KINDS, DERIVED_KINDS } = require('./bridge-entities');

// Specs with a concrete object_id or a unique name (everything except the colliding
// per-profile Recognized/Seated/User entities, which carry objectId: null).
const STANDALONE = SPECS.filter((s) => s.objectId !== null && !DERIVED_KINDS.has(s.kind));

// The colliding per-profile identity siblings, grouped by profile number.
const PROFILE_SIBLINGS = SPECS.filter((s) => s.objectId === null && s.profile);

function lc(v) {
  return String(v == null ? '' : v).toLowerCase();
}

function classOk(spec, entity) {
  return ESP_CLASS_BY_KIND[spec.kind] === entity.type;
}

// Match a standalone entity (unique object_id or name). Returns a spec or null.
function matchStandalone(entity) {
  const cfg = entity.config || {};
  const objectId = lc(cfg.objectId);
  const name = lc(cfg.name);

  for (const spec of STANDALONE) {
    if (!classOk(spec, entity)) continue;
    const ids = [spec.objectId, ...(spec.altIds || [])].filter(Boolean).map(lc);
    if (objectId && ids.includes(objectId)) return spec;
  }
  for (const spec of STANDALONE) {
    if (!classOk(spec, entity)) continue;
    const names = [spec.name, ...(spec.altNames || [])].filter(Boolean).map(lc);
    if (name && names.includes(name)) return spec;
  }
  return null;
}

// If this entity is a per-profile RSSI sensor, return its profile number (so the
// caller can learn the ESPHome sub-device id -> profile mapping). Else null.
function profileFromRssi(entity) {
  const cfg = entity.config || {};
  const m = /^device_signal_user_profile_(\d+)$/.exec(lc(cfg.objectId));
  if (m) return Number(m[1]);
  // Fallback: name "Device signal user profile N".
  const n = /device signal user profile\s+(\d+)/.exec(lc(cfg.name));
  return n ? Number(n[1]) : null;
}

// Resolve one of the colliding per-profile siblings once the profile number is known.
function matchProfileSibling(profileNum, entity) {
  const name = lc((entity.config || {}).name);
  for (const spec of PROFILE_SIBLINGS) {
    if (spec.profile !== profileNum) continue;
    if (!classOk(spec, entity)) continue;
    if (lc(spec.name) === name) return spec;
  }
  return null;
}

// Is this entity a candidate colliding sibling (needs a known profile to resolve)?
function isProfileSiblingCandidate(entity) {
  const name = lc((entity.config || {}).name);
  return PROFILE_SIBLINGS.some((s) => lc(s.name) === name && classOk(s, entity));
}

module.exports = {
  SPECS,
  STANDALONE,
  CONTROL_KINDS,
  ESP_CLASS_BY_KIND,
  matchStandalone,
  profileFromRssi,
  matchProfileSibling,
  isProfileSiblingCandidate,
};
