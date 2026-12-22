'use strict';

// Reads the toilet's fault out of the bridge's "Last error" text sensor.
//
// The firmware (by barloew) removed its numeric last-error sensor: what is left is
// last_error_text, built in hub.cpp publish_status_enum_() from the toilet's status 6:
//     0        -> the "no error" text of the firmware's language
//     a code   -> "<error code word> %04X (<module>)", or without the brackets for a
//                 module the firmware has no name for
// e.g. "Error code 040B (Shower unit)", "Feilkode 040B (Dusjenhet)". The four hex digits
// are the notation of Geberit's service manual and of the remote control's display, the
// same one lib/aquaclean-error-codes.js describes for the proxy device type.

const { listsOf } = require('./bridge-options');
const { describeErrorCode, toHex } = require('./aquaclean-error-codes');

// "No error" in every firmware language, plus the firmware's fallback without a table.
const NO_ERROR = new Set(['OK']);
for (const { list } of listsOf(['last_error_text'])) if (list[0]) NO_ERROR.add(list[0]);

// The code is the last word, or the last word before the module in brackets.
const CODE = /(?:^|\s)([0-9A-F]{4})(?:\s*\([^()]*\))?\s*$/;

const norm = (v) => String(v === null || v === undefined ? '' : v).normalize('NFC').trim();

/**
 * What a "Last error" text says: { present, code } (code 0 when there is no fault), or
 * null for no text or one that is neither a fault code nor a known "no error".
 */
function faultOf(text) {
  const value = norm(text);
  if (!value) return null;
  if (NO_ERROR.has(value)) return { present: false, code: 0 };
  const m = CODE.exec(value);
  if (!m) return null;
  const code = parseInt(m[1], 16);
  return { present: code > 0, code };
}

/**
 * The Flow tokens of a fault: its number, the four hex digits, and what is wrong.
 * The description is the service manual's for a code this app knows (in Homey's
 * language when lib/error-codes/ has it, else in English, like the proxy), otherwise
 * the firmware's own text, which names at least the module.
 */
function describeFault(code, text, language) {
  const value = Number(code) || 0;
  return {
    hex: toHex(value),
    description: describeErrorCode(value, language) || norm(text),
  };
}

module.exports = { faultOf, describeFault, NO_ERROR };
