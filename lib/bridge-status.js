'use strict';

// The toilet's raw status, as the bridge firmware by barloew passes it on.
//
// The firmware polls the toilet's status (twelve numbered values) and publishes them
// once more as one text, the "Raw status" sensor on the toilet's sub-device
// (hub.cpp handle_status_: "0:0 1:0 2:0 3:0 4:0 5:0 6:0 7:0 8:-1 9:-1 10:-1 11:0",
// index:value pairs separated by spaces). It starts every value at -1 and only writes
// the ones the toilet answers with, so -1 means: this toilet does not report that value.
// The sensor is published when any of the values changes, and it is one of the
// firmware's "discovery" entities: disabled by default in Home Assistant, but listed
// over the API like every other entity.
//
// What this app reads from it (drivers/bridge/device.js):
//   index 0  someone is seated (the firmware's own is_seated() is "status 0 is 1").
//            The firmware's binary sensor "User detected" is meant to say the same, but
//            on the first hardware run (2026-12-22, a Mera Comfort, firmware
//            1.38.0-test3) it was on once the bridge had connected to the toilet and
//            read it, while this value said 0 and the seat was empty. So presence is
//            taken from here.
//   index 9  the orientation light is lit. The firmware drops a command to the light
//            without a word while this is -1 (entities.cpp OrientationLight::write_state:
//            "if (lit < 0) return;"), which is always on a Mera Comfort.
// The other indexes have entities of their own (1 the shower, 2 the Lady shower, ...).

const SEATED_INDEX = 0;
const LIGHT_INDEX = 9;
// More pairs than the firmware has status values (twelve) is not this text.
const MAX_PAIRS = 64;

/**
 * The raw status text as a Map(index -> value), or null when the text is not a raw
 * status: empty, or anything in it that is not "<index>:<integer>".
 */
function parseRawStatus(text) {
  if (typeof text !== 'string') return null;
  const parts = text.trim().split(/\s+/).filter(Boolean);
  if (!parts.length || parts.length > MAX_PAIRS) return null;
  const out = new Map();
  for (const part of parts) {
    const m = /^(\d{1,3}):(-?\d{1,15})$/.exec(part);
    if (!m) return null;
    out.set(Number(m[1]), Number(m[2]));
  }
  return out;
}

/** The value of one index, or undefined when the status (or that index) is not there. */
function statusValue(status, index) {
  return status instanceof Map && status.has(index) ? status.get(index) : undefined;
}

/**
 * Whether someone is seated, from a parsed status: true, false, or null when the
 * status does not say (no status, no index 0, or -1: the toilet does not report it).
 */
function seatedOf(status) {
  const value = statusValue(status, SEATED_INDEX);
  if (value === undefined || value < 0) return null;
  return value !== 0;
}

/**
 * Whether the toilet reports if its orientation light is lit: false when the status
 * says -1 for it (the firmware then drops every command to the light), true when it
 * gives a value, null when the status does not say.
 */
function lightReported(status) {
  const value = statusValue(status, LIGHT_INDEX);
  if (value === undefined) return null;
  return value >= 0;
}

module.exports = {
  SEATED_INDEX, LIGHT_INDEX, parseRawStatus, statusValue, seatedOf, lightReported,
};
