'use strict';

// Sends a firmware image to an ESPHome node over Wi-Fi: the client side of ESPHome's own
// OTA protocol (`ota: - platform: esphome`, TCP port 3232), as esphome/espota2.py speaks it.
//
// The node writes the image to its spare app partition, checks the MD5 and only then
// starts from it. An upload that breaks off leaves the running firmware as it is.
//
// Only the plain variant is spoken: no password, no encryption, no compression (an ESP32
// takes none). A node that asks for one of the first two is somebody's own build, and its
// answer becomes the code OTA_LOCKED. The errors carry a code; lib/firmware-update.js
// gives them their words:
//   OTA_LOCKED      the node wants a password or an encrypted connection
//   OTA_CONNECT     nothing answered on the port
//   OTA_LOST        the connection dropped or went silent before the image was complete
//   OTA_UNCERTAIN   the same after the last byte: the node may have taken the image
//   OTA_REFUSED     the node said no; `status` has its answer

const net = require('node:net');
const crypto = require('node:crypto');

const OTA_PORT = 3232;
const MAGIC = Buffer.from([0x6c, 0x26, 0xf7, 0x5c, 0x45]);
const BLOCK_BYTES = 8192;
// Understands a SHA256 password question. Not the extended protocol: without that flag
// every version of the firmware answers in the form of the first one.
const FEATURES = 0x02;

const ANSWER = {
  OK: 0x00,
  REQUEST_AUTH: 0x01,
  REQUEST_SHA256_AUTH: 0x02,
  HEADER_OK: 0x40,
  AUTH_OK: 0x41,
  PREPARE_OK: 0x42,
  MD5_OK: 0x43,
  RECEIVE_OK: 0x44,
  END_OK: 0x45,
  SUPPORTS_COMPRESSION: 0x46,
  CHUNK_OK: 0x47,
};
const ERROR_FROM = 0x80;
const ERROR_ENCRYPTION_REQUIRED = 0x94;

const coded = (message, code, extra = {}) => Object.assign(new Error(message), { code, ...extra });

/**
 * Sends `image` (a Buffer) to the node. onProgress(fraction) as the node confirms the
 * parts. Resolves when the node has said that it takes the image and restarts.
 * timeoutMs: how long the node may be silent while it writes to its flash.
 */
function sendFirmware({
  host, port = OTA_PORT, image, onProgress = () => {}, connectMs = 10000, timeoutMs = 60000,
}) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let received = Buffer.alloc(0);
    let waiting = null;
    let done = false;
    let connected = false;
    let complete = false; // the whole image has been handed to the socket

    const finish = (error) => {
      if (done) return;
      done = true;
      clearTimeout(connectTimer);
      socket.destroy();
      if (waiting) { const { fail } = waiting; waiting = null; fail(error || coded('closed', 'OTA_LOST')); }
      if (error) reject(error); else resolve();
    };
    const lost = (why) => coded(why, !connected ? 'OTA_CONNECT' : (complete ? 'OTA_UNCERTAIN' : 'OTA_LOST'));
    const connectTimer = setTimeout(() => finish(lost(`no answer from ${host}:${port}`)), connectMs);

    const deliver = () => {
      if (!waiting || !received.length) return;
      // One error byte is a whole answer, whatever was waited for.
      const need = received[0] >= ERROR_FROM ? 1 : waiting.bytes;
      if (received.length < need) return;
      const { settle, timer } = waiting;
      clearTimeout(timer);
      waiting = null;
      const answer = received.subarray(0, need);
      received = received.subarray(need);
      settle(answer);
    };

    const read = (bytes, ms = timeoutMs) => new Promise((settle, fail) => {
      if (done) { fail(coded('closed', 'OTA_LOST')); return; }
      const timer = setTimeout(() => finish(lost('the node went silent')), ms);
      waiting = { bytes, settle, timer, fail: (error) => { clearTimeout(timer); fail(error); } };
      deliver();
    });

    const expect = async (what, allowed, bytes = 1) => {
      const answer = await read(bytes);
      if (allowed.includes(answer[0])) return answer;
      const locked = [ANSWER.REQUEST_AUTH, ANSWER.REQUEST_SHA256_AUTH, ERROR_ENCRYPTION_REQUIRED].includes(answer[0]);
      throw coded(`${what}: the node answered 0x${answer[0].toString(16).padStart(2, '0')}`, locked ? 'OTA_LOCKED' : 'OTA_REFUSED', { status: answer[0] });
    };

    const run = async () => {
      socket.setNoDelay(true);
      socket.write(MAGIC);
      const version = (await expect('hello', [ANSWER.OK], 2))[1];
      if (version !== 1 && version !== 2) throw coded(`unknown OTA version ${version}`, 'OTA_REFUSED', { status: version });
      socket.write(Buffer.from([FEATURES]));
      await expect('features', [ANSWER.HEADER_OK, ANSWER.SUPPORTS_COMPRESSION]);
      await expect('password', [ANSWER.AUTH_OK]);

      const size = Buffer.alloc(4);
      size.writeUInt32BE(image.length);
      socket.write(size);
      await expect('size', [ANSWER.PREPARE_OK]);
      socket.write(crypto.createHash('md5').update(image).digest('hex'));
      await expect('checksum', [ANSWER.MD5_OK]);

      for (let offset = 0; offset < image.length; offset += BLOCK_BYTES) {
        const block = image.subarray(offset, offset + BLOCK_BYTES);
        const sent = offset + block.length;
        if (sent >= image.length) complete = true;
        if (!socket.write(block)) await new Promise((next) => { socket.once('drain', next); socket.once('close', next); });
        if (version >= 2) await expect('data', [ANSWER.CHUNK_OK]);
        if (done) return;
        onProgress(sent / image.length);
      }
      await expect('received', [ANSWER.RECEIVE_OK]);
      await expect('update', [ANSWER.END_OK]);
      // The node waits a moment for this and restarts with or without it.
      await new Promise((next) => { socket.write(Buffer.from([ANSWER.OK]), () => next()); });
      finish();
    };

    socket.once('connect', () => {
      connected = true;
      clearTimeout(connectTimer);
      run().catch(finish);
    });
    socket.on('data', (chunk) => { received = Buffer.concat([received, chunk]); deliver(); });
    socket.on('error', (error) => finish(lost(error.message)));
    socket.on('close', () => finish(lost('the node closed the connection')));
  });
}

module.exports = { sendFirmware, OTA_PORT, ANSWER, MAGIC };
