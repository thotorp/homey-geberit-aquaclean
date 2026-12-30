'use strict';

// An ESP32 as ESPHome's OTA client sees it (components/esphome/ota/ota_esphome.cpp), as
// far as lib/esphome-ota.js goes. ESPHome's own espota2.py uploads to it as well
// (checked by hand: `node test/fake-ota.js <port>`), so it is not just this app's idea of it.

const net = require('node:net');
const crypto = require('node:crypto');

/** options: version, answers { hello, header, auth, size, md5, end }, dropAt (bytes), silentAt ('auth') */
function fakeOta(options = {}, port = 0) {
  const { version = 2, answers = {}, dropAt = null, silentAt = null } = options;
  const seen = { image: null, done: false, features: null, connections: 0 };
  const server = net.createServer((socket) => {
    seen.connections += 1;
    let buffer = Buffer.alloc(0);
    let wake = null;
    socket.on('data', (chunk) => { buffer = Buffer.concat([buffer, chunk]); if (wake) wake(); });
    socket.on('error', () => {});
    const read = async (bytes) => {
      while (buffer.length < bytes) await new Promise((next) => { wake = next; });
      const out = buffer.subarray(0, bytes);
      buffer = buffer.subarray(bytes);
      return out;
    };
    const say = (...bytes) => socket.write(Buffer.from(bytes));
    const step = (name, normal) => {
      const answer = answers[name] === undefined ? normal : answers[name];
      say(answer);
      if (answer !== normal) { socket.end(); throw new Error('refused'); }
    };
    (async () => {
      if ((await read(5)).toString('hex') !== '6c26f75c45') { say(0x80); return; }
      say(0x00, version);
      [seen.features] = await read(1);
      step('header', 0x40);
      if (silentAt === 'auth') return;
      step('auth', 0x41);
      const size = (await read(4)).readUInt32BE(0);
      step('size', 0x42);
      const md5 = (await read(32)).toString('latin1');
      step('md5', 0x43);
      const parts = [];
      let got = 0;
      let confirmed = 0;
      while (got < size) {
        const part = await read(Math.min(size - got, Math.max(1, buffer.length)));
        parts.push(part);
        got += part.length;
        if (dropAt !== null && got >= dropAt) { socket.destroy(); return; }
        while (version >= 2 && (confirmed + 8192 <= got || (got === size && confirmed < size))) { say(0x47); confirmed += 8192; }
      }
      seen.image = Buffer.concat(parts);
      say(0x44);
      step('end', crypto.createHash('md5').update(seen.image).digest('hex') === md5 ? 0x45 : 0x8b);
      await read(1);
      seen.done = true;
      socket.end();
    })().catch(() => {});
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve({ port: server.address().port, seen, close: () => server.close() }));
  });
}

module.exports = { fakeOta };

// `node --test` runs every file in this folder by itself, without a port: nothing to do then.
if (require.main === module && process.argv[2]) {
  fakeOta({ version: Number(process.argv[3]) || 2 }, Number(process.argv[2])).then(({ seen, close }) => {
    const timer = setInterval(() => {
      if (!seen.done) return;
      clearInterval(timer);
      console.log(`received ${seen.image.length} bytes, md5 ${crypto.createHash('md5').update(seen.image).digest('hex')}`);
      close();
    }, 100);
  });
}
