'use strict';

// Why Homey cannot reach the AquaClean bridge (firmware by barloew), in words a user
// can act on, and the check of the API encryption key.
//
// The connection library (@2colors/esphome-native-api) reports every failure as an
// English Error on the connection's 'error' event. What it emits, and when:
//   - a socket error with a Node `code` (ECONNREFUSED, EHOSTUNREACH, ETIMEDOUT,
//     ENOTFOUND, ECONNRESET, ...) from lib/utils/frameHelper.js;
//   - "Bad format: Encryption expected" (plaintextFrameHelper.js): no key is entered,
//     and the bridge answered with a Noise frame, so it requires one;
//   - "Bad format. Expected 1 at the begin" (noiseFrameHelper.js): a key is entered,
//     and the bridge answered in plaintext ("Bad indicator byte"), so it uses none;
//   - "Handshake failure: Handshake MAC failure" (noiseFrameHelper.js): the bridge
//     rejected the key;
//   - "Handshake timeout", "sendMessage timeout waiting for <Message>" (connection.js);
//   - "Encryption key must be base64 and 32 bytes long", thrown by the constructor.
// lib/bridge-link.js adds code 'closed' (the bridge hung up before the session was set
// up, without saying why) and its probe adds code 'timeout'.
//
// 'closed' has two wordings. For a bridge this device has never had a session with, the
// likeliest cause is the key or the encryption, and the message says to check the key.
// For one it has had a session with, at this address and with this key, the key is
// known to be right: the bridge answers and turns every connection away, which is what
// a hung bridge did on the first hardware run (2026-12-22, after a Wi-Fi roam, until it
// was restarted). The message then says that, and to restart the bridge.
//
// The locale keys are named here, so test/locales.test.js scans this file too.

const { translate } = require('./i18n');

const KEY_BYTES = 32;
// Stricter than the library's own check (which lets a backslash through), so a key
// that passes here never makes the library's constructor throw.
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** The key as typed or pasted, without the whitespace a copy and paste drags along. */
function cleanEncryptionKey(key) {
  return String(key === null || key === undefined ? '' : key).replace(/\s+/g, '');
}

/** True for an empty key (a plaintext build) or 32 bytes of base64. Give it a cleaned key. */
function isValidEncryptionKey(key) {
  if (key === '') return true;
  if (typeof key !== 'string' || !BASE64.test(key)) return false;
  return Buffer.from(key, 'base64').length === KEY_BYTES;
}

const SOCKET_CODES = {
  ECONNREFUSED: 'refused',
  EHOSTUNREACH: 'unreachable',
  ENETUNREACH: 'unreachable',
  EHOSTDOWN: 'unreachable',
  ENETDOWN: 'unreachable',
  EADDRNOTAVAIL: 'unreachable',
  ETIMEDOUT: 'unreachable', // nothing at that address answered the TCP connect
  ENOTFOUND: 'not_found',
  EAI_AGAIN: 'not_found',
  ECONNRESET: 'closed',
  EPIPE: 'closed',
};
const SOCKET_CODE_IN_TEXT = new RegExp(`\\b(${Object.keys(SOCKET_CODES).join('|')})\\b`);

/**
 * Sorts an error from the bridge link into one cause: 'key_invalid', 'key_wrong',
 * 'key_required', 'key_unexpected', 'refused', 'unreachable', 'not_found', 'timeout',
 * 'closed', or 'other' for anything it does not know.
 */
function linkErrorCode(err) {
  const code = err && typeof err.code === 'string' ? err.code : '';
  const message = String((err && err.message) || err || '');
  if (code === 'key_invalid' || /Encryption key must be base64/i.test(message)) return 'key_invalid';
  if (code === 'closed') return 'closed';
  if (SOCKET_CODES[code]) return SOCKET_CODES[code];
  if (code === 'timeout' || /timeout/i.test(message)) return 'timeout';
  if (/Encryption expected/i.test(message)) return 'key_required';
  if (/Expected 1 at the begin/i.test(message)) return 'key_unexpected';
  if (/Handshake failure|MAC failure|NOISE_ERROR|Unknown protocol selected/i.test(message)) return 'key_wrong';
  const named = SOCKET_CODE_IN_TEXT.exec(message);
  if (named) return SOCKET_CODES[named[1]];
  return 'other';
}

const CAUSE_KEYS = {
  key_invalid: 'error.bridge.key_invalid',
  key_wrong: 'error.bridge.key_wrong',
  key_required: 'error.bridge.key_required',
  key_unexpected: 'error.bridge.key_unexpected',
  refused: 'error.bridge.refused',
  unreachable: 'error.bridge.unreachable',
  not_found: 'error.bridge.not_found',
  timeout: 'error.bridge.timeout',
  closed: 'error.bridge.closed',
};
// 'closed' from a bridge that has worked with this address and key before.
const HUNG_KEY = 'error.bridge.hung';

/**
 * The localized message for an error from the bridge link. target: { host, port } the
 * link was connecting to, named in the message. An unknown error keeps its own text
 * inside the generic "could not connect" message. known: the device has had a session
 * with this address and key before (see above).
 */
function linkErrorMessage(homey, err, target = {}, { known = false } = {}) {
  const code = linkErrorCode(err);
  const key = code === 'closed' && known ? HUNG_KEY : CAUSE_KEYS[code];
  if (key) {
    return translate(homey, key, {
      host: target.host === undefined || target.host === null ? '?' : target.host,
      port: target.port === undefined || target.port === null ? '?' : target.port,
    });
  }
  const message = String((err && err.message) || err || '').trim();
  if (!message) return translate(homey, 'error.bridge.connection_failed');
  return translate(homey, 'error.bridge.connect_failed', { message });
}

/** The localized "this key cannot be right" message, for pairing and settings. */
function invalidKeyMessage(homey) {
  return translate(homey, 'error.bridge.key_invalid');
}

module.exports = {
  cleanEncryptionKey, isValidEncryptionKey, linkErrorCode, linkErrorMessage, invalidKeyMessage, CAUSE_KEYS, HUNG_KEY,
};
