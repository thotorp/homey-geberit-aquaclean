'use strict';

// Why Homey cannot reach the ESPHome Bluetooth proxy, in words a user can act on.
//
// The proxy client (lib/esphome-api.js) reports a failure as an English, and in one
// case Norwegian, Error. The pairing view and the settings page show the message behind
// "Could not reach the proxy:", so it has to be in the user's language. What arrives:
//   - a socket error with a Node `code` (ECONNREFUSED, EHOSTUNREACH, ETIMEDOUT,
//     ENOTFOUND, ECONNRESET, ...);
//   - code PROXY_NO_ANSWER: the address took the connection, or never did, and the
//     ESPHome hello or the device information did not come back in time;
//   - code PROXY_ENCRYPTED: the first byte was not a plaintext frame, so the node has
//     `api: encryption:`. The proxy client speaks plaintext only;
//   - code PROXY_CLOSED: the node hung up without saying why;
//   - 'invalid_host' / 'invalid_port' from api.js and the pairing session, for input
//     the views already refuse.
// lib/bridge-errors.js does the same for the bridge device type.
//
// The locale keys are named here, so test/locales.test.js scans this file too.

const { translate } = require('./i18n');

const SOCKET_CODES = {
  ECONNREFUSED: 'refused',
  EHOSTUNREACH: 'unreachable',
  ENETUNREACH: 'unreachable',
  EHOSTDOWN: 'unreachable',
  ENETDOWN: 'unreachable',
  EADDRNOTAVAIL: 'unreachable',
  ETIMEDOUT: 'unreachable',
  ENOTFOUND: 'not_found',
  EAI_AGAIN: 'not_found',
  ECONNRESET: 'closed',
  EPIPE: 'closed',
};

const CLIENT_CODES = {
  PROXY_NO_ANSWER: 'no_answer',
  PROXY_ENCRYPTED: 'encrypted',
  PROXY_CLOSED: 'closed',
};

/**
 * Sorts an error from the proxy client into one cause: 'invalid_host', 'invalid_port',
 * 'refused', 'unreachable', 'not_found', 'no_answer', 'encrypted', 'closed', or 'other'
 * for anything it does not know.
 */
function proxyErrorCode(err) {
  const message = String((err && err.message) || err || '');
  if (message === 'invalid_host' || message === 'invalid_port') return message;
  const code = err && typeof err.code === 'string' ? err.code : '';
  if (SOCKET_CODES[code]) return SOCKET_CODES[code];
  if (CLIENT_CODES[code]) return CLIENT_CODES[code];
  return 'other';
}

const CAUSE_KEYS = {
  invalid_host: 'pair.proxy.invalidHost',
  invalid_port: 'pair.proxy.invalidPort',
  refused: 'error.proxy.refused',
  unreachable: 'error.proxy.unreachable',
  not_found: 'error.proxy.not_found',
  no_answer: 'error.proxy.no_answer',
  encrypted: 'error.proxy.encrypted',
  closed: 'error.proxy.closed',
};

/**
 * The localized message for an error from the proxy client. target: { host, port } the
 * client was dialling, named in the message. An error this module does not know keeps
 * its own text: a raw detail says more than a guess.
 */
function proxyErrorMessage(homey, err, target = {}) {
  const key = CAUSE_KEYS[proxyErrorCode(err)];
  if (key) {
    return translate(homey, key, {
      host: target.host === undefined || target.host === null || target.host === '' ? '?' : target.host,
      port: target.port === undefined || target.port === null || target.port === '' ? '?' : target.port,
    });
  }
  const own = err && typeof err.message === 'string' ? err.message : String(err || '');
  return own.trim() || translate(homey, 'pair.proxy.failed');
}

/**
 * The same error with a localized message, for a handler whose rejection a view shows
 * as it is. The original stays on `cause` for the log.
 */
function localizedProxyError(homey, err, target = {}) {
  const error = new Error(proxyErrorMessage(homey, err, target));
  error.cause = err;
  error.proxyCause = proxyErrorCode(err);
  return error;
}

module.exports = {
  proxyErrorCode, proxyErrorMessage, localizedProxyError, CAUSE_KEYS,
};
