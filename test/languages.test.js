'use strict';

// The places that keep their own texts outside locales/ and app.json, and how each of
// them picks a language: the fault descriptions (lib/error-codes/), the timestamps and
// Insights titles of the proxy device, and the causes of a proxy that cannot be reached.
// What is translated, and whether every language is complete, is the business of
// test/i18n-complete.test.js; this file is about the code that chooses.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const Module = require('node:module');

const originalLoad = Module._load;
Module._load = function loadWithHomeyMock(request, parent, isMain) {
  if (request === 'homey') return { App: class App {}, Driver: class Driver {}, Device: class Device {} };
  return originalLoad.call(this, request, parent, isMain);
};
const MeraComfortDevice = require('../drivers/mera_comfort/device');
const MeraComfortDriver = require('../drivers/mera_comfort/driver');
Module._load = originalLoad;

const {
  LANGUAGES, LOCALES, normalizeLanguage, languageOf, localeOf, pick,
} = require('../lib/languages');
const errorCodes = require('../lib/aquaclean-error-codes');
const { proxyErrorCode, proxyErrorMessage, localizedProxyError, CAUSE_KEYS } = require('../lib/proxy-errors');
const { EsphomeApiClient } = require('../lib/esphome-api');
const { fillTokens } = require('../lib/i18n');
const api = require('../api');

const ROOT = path.join(__dirname, '..');
const json = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
const appJson = json('app.json');

// A Homey that speaks one language, with the real locale file behind __().
const homeyIn = (language, extra = {}) => {
  const locale = json(`locales/${language}.json`);
  return {
    __: (key) => {
      const value = key.split('.').reduce((node, part) => (node && typeof node === 'object' ? node[part] : undefined), locale);
      return typeof value === 'string' ? value : key;
    },
    i18n: { getLanguage: () => language },
    app: { log: () => {} },
    ...extra,
  };
};

// --- lib/languages.js ---------------------------------------------------------------------------

test('the app knows the thirteen languages of Homey, each with a way to write dates', () => {
  assert.deepEqual([...LANGUAGES].sort(), ['ar', 'da', 'de', 'en', 'es', 'fr', 'it', 'ko', 'nl', 'no', 'pl', 'ru', 'sv']);
  assert.deepEqual(Object.keys(LOCALES).sort(), [...LANGUAGES].sort());
  // The languages the manifest declares texts in are the same thirteen.
  assert.deepEqual(Object.keys(appJson.name).sort(), [...LANGUAGES].sort());
  for (const language of LANGUAGES) {
    assert.ok(fs.existsSync(path.join(ROOT, 'locales', `${language}.json`)), `locales/${language}.json`);
    assert.doesNotThrow(() => new Intl.DateTimeFormat(LOCALES[language]), LOCALES[language]);
  }
});

test('whatever Homey says its language is becomes one of the thirteen, English otherwise', () => {
  for (const language of LANGUAGES) assert.equal(normalizeLanguage(language), language);
  assert.equal(normalizeLanguage('nb'), 'no');
  assert.equal(normalizeLanguage('nn-NO'), 'no');
  assert.equal(normalizeLanguage('de-DE'), 'de');
  assert.equal(normalizeLanguage('KO'), 'ko');
  assert.equal(normalizeLanguage(' fr_FR '), 'fr');
  for (const odd of ['xx', '', null, undefined, 42, {}, 'japanese']) assert.equal(normalizeLanguage(odd), 'en', String(odd));

  assert.equal(languageOf({ i18n: { getLanguage: () => 'pl' } }), 'pl');
  assert.equal(languageOf({ i18n: { getLanguage: () => 'zz' } }), 'en');
  assert.equal(languageOf({ i18n: { getLanguage: () => { throw new Error('not ready'); } } }), 'en');
  assert.equal(languageOf({}), 'en');
  assert.equal(languageOf(null), 'en');

  assert.equal(localeOf('no'), 'nb-NO');
  assert.equal(localeOf('en'), 'en-GB', 'day before month and a 24-hour clock');
  assert.equal(localeOf('unknown'), 'en-GB');
});

test('a text table gives the language asked for, and English where it has none', () => {
  const texts = { en: 'Dryer', no: 'Tørker', de: 'Föhn', sv: '' };
  assert.equal(pick(texts, 'no'), 'Tørker');
  assert.equal(pick(texts, 'de'), 'Föhn');
  assert.equal(pick(texts, 'nb'), 'Tørker');
  assert.equal(pick(texts, 'ko'), 'Dryer', 'not translated yet');
  assert.equal(pick(texts, 'sv'), 'Dryer', 'an empty text is no text');
  assert.equal(pick(texts, undefined), 'Dryer');
  assert.equal(pick(null, 'en'), undefined);
  assert.equal(pick({ no: 'bare norsk' }, 'de'), undefined);
});

// --- fault descriptions -------------------------------------------------------------------------

const tableDir = (files) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aqc-codes-'));
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return dir;
};

test('a fault is described in the language of the Homey when that language has a table', () => {
  const dir = tableDir({
    'en.json': { none: 'No error', unknown: 'Unknown error', codes: { '040B': 'Shower unit: reference lost', '0509': 'Lid lever: overcurrent' } },
    'de.json': { none: 'Kein Fehler', unknown: 'Unbekannter Fehler', codes: { '040B': 'Duscheinheit: Referenz verloren' } },
    'ko.json': { none: '', codes: { '040B': '   ' } },
    'fr.json': '{ this is not JSON',
    'xx.json': { none: 'ignored', codes: {} },
  });
  try {
    const catalog = errorCodes.loadCatalog(dir);
    assert.deepEqual(catalog.describedLanguages(), ['en', 'de', 'ko'], 'a damaged table is left out, and so is a language Homey does not have');
    assert.deepEqual(Object.keys(catalog.CODES).map(Number), [0x040B, 0x0509], 'English says which codes exist');

    assert.equal(catalog.formatErrorCode(0x040B, 'de').text, '040B: Duscheinheit: Referenz verloren');
    assert.equal(catalog.formatErrorCode(0x040B, 'de-AT').description, 'Duscheinheit: Referenz verloren');
    assert.equal(catalog.formatErrorCode(0, 'de').text, 'Kein Fehler');
    assert.equal(catalog.formatErrorCode(0x1234, 'de').text, '1234: Unbekannter Fehler');
    // A code the German table leaves out reads in English, not as undefined.
    assert.equal(catalog.formatErrorCode(0x0509, 'de').text, '0509: Lid lever: overcurrent');
    assert.deepEqual(catalog.CODES[0x0509], { en: 'Lid lever: overcurrent' });
    // Empty texts count as missing.
    assert.equal(catalog.formatErrorCode(0x040B, 'ko').text, '040B: Shower unit: reference lost');
    assert.equal(catalog.formatErrorCode(0, 'ko').text, 'No error');
    assert.equal(catalog.formatErrorCode(0x1234, 'ko').text, '1234: Unknown error');
    // The damaged table and the missing one read in English.
    assert.equal(catalog.formatErrorCode(0x040B, 'fr').text, '040B: Shower unit: reference lost');
    assert.equal(catalog.formatErrorCode(0x040B, 'sv').text, '040B: Shower unit: reference lost');
    assert.equal(catalog.describeErrorCode(0x040B, 'de'), 'Duscheinheit: Referenz verloren');
    assert.equal(catalog.describeErrorCode(0x9999, 'de'), undefined);
    assert.equal(catalog.formatErrorCode('not a number', 'de'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.throws(() => errorCodes.loadCatalog(path.join(os.tmpdir(), 'aqc-no-such-directory')), 'English is required');
});

test('the tables that ship are read from lib/error-codes, one file per language', () => {
  const files = fs.readdirSync(path.join(ROOT, 'lib', 'error-codes')).sort();
  for (const name of files) {
    assert.match(name, /^[a-z]{2}\.json$/, name);
    assert.ok(LANGUAGES.includes(name.slice(0, 2)), `${name} is not a language Homey has`);
  }
  assert.deepEqual(errorCodes.describedLanguages().sort(), files.map((name) => name.slice(0, 2)).sort());
  const en = json('lib/error-codes/en.json');
  assert.equal(Object.keys(errorCodes.CODES).length, Object.keys(en.codes).length);
  for (const [hex, text] of Object.entries(en.codes)) {
    assert.match(hex, /^[0-9A-F]{4}$/, hex);
    assert.equal(errorCodes.CODES[parseInt(hex, 16)].en, text);
    assert.equal(errorCodes.toHex(parseInt(hex, 16)), hex);
  }
  // The table is not packaged away from the app.
  const ignored = fs.readFileSync(path.join(ROOT, '.homeyignore'), 'utf8').split(/\r?\n/);
  assert.ok(!ignored.some((line) => line.startsWith('lib')), 'lib/ ships');
});

// --- the proxy device ---------------------------------------------------------------------------

const proxyDevice = (language, timeZone = 'Europe/Oslo') => {
  const device = Object.create(MeraComfortDevice.prototype);
  Object.assign(device, {
    _language: 'en',
    _timeZone: null,
    homey: {
      i18n: { getLanguage: typeof language === 'function' ? language : () => language },
      clock: { getTimezone: async () => timeZone },
    },
    log: () => {},
    error: () => {},
  });
  return device;
};

test('the proxy device takes any of the thirteen languages from Homey, not only Norwegian', async () => {
  for (const language of LANGUAGES) {
    const device = proxyDevice(language);
    await device.loadHomeyTimezone();
    assert.equal(device._language, language);
    assert.equal(device._timeZone, 'Europe/Oslo');
  }
  const unknown = proxyDevice('tlh');
  await unknown.loadHomeyTimezone();
  assert.equal(unknown._language, 'en');

  const failing = proxyDevice(() => { throw new Error('i18n is not ready'); });
  await failing.loadHomeyTimezone();
  assert.equal(failing._language, 'en', 'a Homey that cannot say reads in English');
  assert.equal(failing._timeZone, 'Europe/Oslo', 'and the timezone is still read');
});

test('timestamps are written the way the language of the Homey writes them', () => {
  const moment = new Date('2026-08-13T20:05:09Z');
  const format = (language, options) => MeraComfortDevice.prototype.formatLocalTime.call(
    { _language: language, _timeZone: 'Europe/Oslo' }, moment, options,
  );
  const dateOnly = { day: '2-digit', month: '2-digit', year: 'numeric' };

  // English and Norwegian read exactly as they did before the other languages came.
  assert.equal(format('en'), moment.toLocaleString('en-GB', { timeZone: 'Europe/Oslo' }));
  assert.equal(format('no'), moment.toLocaleString('nb-NO', { timeZone: 'Europe/Oslo' }));
  assert.equal(format('en', dateOnly), '13/08/2026');
  assert.equal(format('no', dateOnly), '13.08.2026');
  assert.equal(format(undefined, dateOnly), '13/08/2026', 'a device that has not read the language yet');

  assert.equal(format('de', dateOnly), '13.08.2026');
  assert.equal(format('nl', dateOnly), '13-08-2026');
  assert.equal(format('sv', dateOnly), '2026-08-13');
  assert.equal(format('fr', dateOnly), '13/08/2026');
  assert.match(format('ko', dateOnly), /^2026\. 08\. 13\.$/);
  // Arabic keeps Western digits, like the values and the fault codes around it.
  assert.match(format('ar', dateOnly), /13/);
  assert.doesNotMatch(format('ar'), /[\u0660-\u0669\u06F0-\u06F9]/);

  for (const language of LANGUAGES) {
    const time = format(language, { hour: '2-digit', minute: '2-digit' });
    assert.match(time, /05/, `${language}: ${time}`);
    // An unknown timezone must not cost the timestamp, in any language.
    const fallback = MeraComfortDevice.prototype.formatLocalTime.call(
      { _language: language, _timeZone: 'Not/AZone' }, moment, { hour: '2-digit', minute: '2-digit' },
    );
    assert.match(fallback, /\d/, `${language}: ${fallback}`);
  }
});

test('the repair status describes the fault in the language of the Homey', async () => {
  const status = async (language) => {
    const device = Object.create(MeraComfortDevice.prototype);
    Object.assign(device, {
      _busy: false,
      _language: language,
      hasCapability: (id) => id === 'aquaclean_error_code',
      getCapabilityValue: () => 0x040B,
      getSetting: () => null,
      getStoreValue: () => null,
      log: () => {},
      error: () => {},
    });
    return device.getErrorStatus({ refresh: false });
  };
  assert.equal((await status('no')).description, errorCodes.CODES[0x040B].no);
  assert.equal((await status('en')).description, errorCodes.CODES[0x040B].en);
  for (const language of LANGUAGES) {
    const result = await status(language);
    assert.equal(result.hex, '040B');
    assert.equal(result.description, errorCodes.CODES[0x040B][language] || errorCodes.CODES[0x040B].en, language);
  }
});

test('the Insights titles are pushed in every language of the manifest, not in two', async () => {
  const driverManifest = appJson.drivers.find((driver) => driver.id === 'mera_comfort');
  const BOOLEANS = [
    'aquaclean_user_sitting', 'aquaclean_anal_shower_running', 'aquaclean_lady_shower_running',
    'aquaclean_odour_extraction_running', 'aquaclean_dryer_running',
  ];
  const run = async (extra) => {
    const applied = {};
    const store = {};
    const device = {
      hasCapability: () => true,
      getCapabilityOptions: (id) => (id === 'aquaclean_error_code' ? (() => { throw new Error('no options'); })() : { titleTrue: { en: 'kept' } }),
      setCapabilityOptions: async (id, options) => { applied[id] = options; },
      getStoreValue: (key) => store[key],
      setStoreValue: async (key, value) => { store[key] = value; },
      ...extra,
    };
    if (extra.throwing) Object.defineProperty(device, 'driver', { get() { throw new Error('gone'); } });
    await MeraComfortDevice.prototype.ensureInsightsCapabilityOptions.call(device);
    return { applied, store };
  };

  const { applied, store } = await run({ driver: { manifest: driverManifest }, homey: { manifest: appJson } });
  for (const id of BOOLEANS) {
    for (const key of ['insightsTitleTrue', 'insightsTitleFalse']) {
      assert.deepEqual(Object.keys(applied[id][key]).sort(), [...LANGUAGES].sort(), `${id}.${key}`);
      assert.deepEqual(applied[id][key], driverManifest.capabilitiesOptions[id] && driverManifest.capabilitiesOptions[id][key]
        ? driverManifest.capabilitiesOptions[id][key] : appJson.capabilities[id][key], `${id}.${key} is the manifest's`);
    }
    assert.equal(applied[id].insights, true);
    assert.equal(applied[id].preventInsights, false);
    assert.deepEqual(applied[id].titleTrue, { en: 'kept' }, 'what the device already had stays');
  }
  assert.deepEqual(applied.aquaclean_error_code, { insights: true, chartType: 'stepLine' });
  assert.ok(store.insightsOptionsVersion >= 13, 'devices that got two languages earlier are pushed again');

  // Only the app manifest: the capability definition has the titles too.
  const fromApp = await run({ homey: { manifest: appJson } });
  assert.deepEqual(Object.keys(fromApp.applied.aquaclean_dryer_running.insightsTitleTrue).sort(), [...LANGUAGES].sort());

  // No manifest to read: the two languages of the table, rather than nothing.
  const bare = await run({});
  assert.deepEqual(bare.applied.aquaclean_user_sitting.insightsTitleTrue, { en: 'User sitting', no: 'Bruker sitter' });
  const broken = await run({ throwing: true });
  assert.deepEqual(broken.applied.aquaclean_user_sitting.insightsTitleFalse, { en: 'Seat vacant', no: 'Ingen bruker' });
});

test('a proxy address that cannot be one is refused in the language of the Homey', async () => {
  for (const language of ['en', 'no']) {
    const homey = homeyIn(language);
    const device = Object.create(MeraComfortDevice.prototype);
    Object.assign(device, { homey, log: () => {}, error: () => {} });
    const error = await device.onSettings({
      changedKeys: ['proxy_host'], newSettings: { proxy_host: 'not a host!' }, oldSettings: {},
    }).then(() => null, (err) => err);
    assert.ok(error, 'the settings page is rolled back');
    assert.equal(error.message, json(`locales/${language}.json`).error.proxy.invalid_address);
    assert.match(error.message, /192\.168\.1\.50/);
    assert.match(error.message, /geberit-aquaclean-proxy\.local/);
  }
});

// --- a proxy that cannot be reached -------------------------------------------------------------

test('every way the proxy client fails is sorted into a cause', () => {
  const coded = (code, message = 'x') => Object.assign(new Error(message), { code });
  assert.equal(proxyErrorCode(coded('ECONNREFUSED')), 'refused');
  for (const code of ['EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'EHOSTDOWN']) assert.equal(proxyErrorCode(coded(code)), 'unreachable', code);
  for (const code of ['ENOTFOUND', 'EAI_AGAIN']) assert.equal(proxyErrorCode(coded(code)), 'not_found', code);
  for (const code of ['ECONNRESET', 'EPIPE', 'PROXY_CLOSED']) assert.equal(proxyErrorCode(coded(code)), 'closed', code);
  assert.equal(proxyErrorCode(coded('PROXY_NO_ANSWER')), 'no_answer');
  assert.equal(proxyErrorCode(coded('PROXY_ENCRYPTED')), 'encrypted');
  assert.equal(proxyErrorCode(new Error('invalid_host')), 'invalid_host');
  assert.equal(proxyErrorCode(new Error('invalid_port')), 'invalid_port');
  for (const other of [new Error('something else'), coded('GATT_ERROR'), null, undefined, 'text']) assert.equal(proxyErrorCode(other), 'other');
});

test('each cause has a text in all thirteen locale files, with the address in it', () => {
  const target = { host: '192.168.1.50', port: 6053 };
  const causes = {
    refused: 'ECONNREFUSED', unreachable: 'EHOSTUNREACH', not_found: 'ENOTFOUND',
    no_answer: 'PROXY_NO_ANSWER', encrypted: 'PROXY_ENCRYPTED', closed: 'PROXY_CLOSED',
  };
  for (const language of LANGUAGES) {
    const homey = homeyIn(language);
    for (const [cause, code] of Object.entries(causes)) {
      const message = proxyErrorMessage(homey, Object.assign(new Error('raw English detail'), { code }), target);
      assert.notEqual(message, CAUSE_KEYS[cause], `${language}: ${cause} has no text`);
      assert.doesNotMatch(message, /\{\{/, `${language}: ${cause} keeps a placeholder`);
      assert.doesNotMatch(message, /raw English detail/);
      assert.match(message, /192\.168\.1\.50/, `${language}: ${cause} names the address`);
    }
    assert.match(proxyErrorMessage(homey, Object.assign(new Error('x'), { code: 'ECONNREFUSED' }), target), /6053/);
    assert.equal(proxyErrorMessage(homey, new Error('invalid_host'), target), homey.__('pair.proxy.invalidHost'));
    assert.equal(proxyErrorMessage(homey, new Error('invalid_port'), target), homey.__('pair.proxy.invalidPort'));
  }
  const english = homeyIn('en');
  // Something this module does not know keeps its own words: a detail beats a guess.
  assert.equal(proxyErrorMessage(english, new Error('GATT error on handle 3'), target), 'GATT error on handle 3');
  assert.equal(proxyErrorMessage(english, new Error(''), target), english.__('pair.proxy.failed'));
  // An address that is not known yet is a question mark, not an empty gap.
  assert.match(proxyErrorMessage(english, Object.assign(new Error('x'), { code: 'ECONNREFUSED' })), /^\? refused the connection on port \?/);
  const wrapped = localizedProxyError(english, Object.assign(new Error('raw'), { code: 'ENOTFOUND' }), { host: 'toilet.local', port: 6053 });
  assert.match(wrapped.message, /toilet\.local/);
  assert.equal(wrapped.cause.message, 'raw', 'the original stays for the log');
  assert.equal(wrapped.proxyCause, 'not_found');
  // Norwegian is written, not borrowed.
  assert.match(proxyErrorMessage(homeyIn('no'), Object.assign(new Error('x'), { code: 'EHOSTUNREACH' }), target), /^Ingenting svarer på 192\.168\.1\.50/);
});

// A TCP server on the loopback that behaves like one kind of unusable proxy.
const listen = (onConnection) => new Promise((resolve) => {
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    onConnection(socket);
  });
  server.listen(0, '127.0.0.1', () => resolve({
    port: server.address().port,
    close: () => new Promise((done) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => done());
    }),
  }));
});

const closedPort = async () => {
  const server = await listen(() => {});
  const { port } = server;
  await server.close();
  return port;
};

const connectError = async (port, timeoutMs = 3000) => {
  const client = new EsphomeApiClient({ host: '127.0.0.1', port });
  const emitted = [];
  client.on('error', (error) => emitted.push(error));
  const started = Date.now();
  const error = await client.connect({ timeoutMs }).then(() => null, (err) => err);
  await client.close().catch(() => {});
  return { error, emitted, took: Date.now() - started };
};

test('the proxy client says which way it failed, and at once when the node will never answer', async () => {
  // A node with API encryption answers the plaintext hello with a Noise frame.
  const encrypted = await listen((socket) => socket.on('data', () => socket.write(Buffer.from([0x01, 0x00, 0x00]))));
  // A node that hangs up as soon as it is spoken to.
  const hangsUp = await listen((socket) => socket.on('data', () => socket.end()));
  // Something that takes the connection and says nothing.
  const silent = await listen(() => {});
  try {
    const first = await connectError(encrypted.port);
    assert.equal(first.error && first.error.code, 'PROXY_ENCRYPTED');
    assert.ok(first.took < 2000, `not after the whole timeout (${first.took} ms)`);

    const second = await connectError(hangsUp.port);
    assert.equal(second.error && second.error.code, 'PROXY_CLOSED');
    assert.ok(second.took < 2000, `not after the whole timeout (${second.took} ms)`);

    const third = await connectError(silent.port, 200);
    assert.equal(third.error && third.error.code, 'PROXY_NO_ANSWER');
    assert.match(third.error.message, /127\.0\.0\.1/);

    const fourth = await connectError(await closedPort());
    assert.equal(fourth.error && fourth.error.code, 'ECONNREFUSED');
  } finally {
    await Promise.all([encrypted.close(), hangsUp.close(), silent.close()]);
  }
});

test('the proxy test of the settings page and of pairing answers in the language of the Homey', async () => {
  const encrypted = await listen((socket) => socket.on('data', () => socket.write(Buffer.from([0x01, 0x00, 0x00]))));
  try {
    const refusedPort = await closedPort();
    for (const language of ['en', 'no', 'de']) {
      const homey = homeyIn(language);
      const locale = json(`locales/${language}.json`).error.proxy;

      const refused = await api.testProxy({ homey, query: { host: '127.0.0.1', port: refusedPort } }).then(() => null, (err) => err);
      assert.equal(refused.message, fillTokens(locale.refused, { host: '127.0.0.1', port: refusedPort }));
      assert.doesNotMatch(refused.message, /ECONNREFUSED/);

      const secured = await api.testProxy({ homey, query: { host: '127.0.0.1', port: encrypted.port } }).then(() => null, (err) => err);
      assert.equal(secured.message, fillTokens(locale.encrypted, { host: '127.0.0.1', port: encrypted.port }));

      const badHost = await api.testProxy({ homey, query: { host: 'bad host!', port: 6053 } }).then(() => null, (err) => err);
      assert.equal(badHost.message, homey.__('pair.proxy.invalidHost'));
      const badPort = await api.testProxy({ homey, query: { host: '127.0.0.1', port: 70000 } }).then(() => null, (err) => err);
      assert.equal(badPort.message, homey.__('pair.proxy.invalidPort'));
    }
  } finally {
    await encrypted.close();
  }
});

const pairingSession = () => {
  const handlers = {};
  return { handlers, setHandler: (name, fn) => { handlers[name] = fn; } };
};

test('a pairing scan through a proxy that is not there says so in words, not in socket codes', async () => {
  const stored = { proxyHost: '10.0.0.9', proxyPort: 6053 };
  const logged = [];
  const failing = (error) => {
    const driver = Object.create(MeraComfortDriver.prototype);
    driver.log = () => {};
    driver.error = (...args) => logged.push(args.join(' '));
    driver.getDevices = () => [];
    driver.homey = homeyIn('en', {
      settings: { get: (key) => stored[key], set: async (key, value) => { stored[key] = value; } },
      app: { getBle: () => ({ discover: async () => { throw error; } }), pruneBleClients: () => {} },
    });
    return driver;
  };
  const refused = Object.assign(new Error('connect ECONNREFUSED 192.168.1.77:6053'), { code: 'ECONNREFUSED' });

  // The address typed in the pairing view is the one the message names.
  const driver = failing(refused);
  const session = pairingSession();
  await driver.onPair(session);
  await session.handlers.saveProxy({ host: '192.168.1.77', port: 6053 });
  const probe = await session.handlers.probe().then(() => null, (err) => err);
  assert.equal(probe.message, fillTokens(json('locales/en.json').error.proxy.refused, { host: '192.168.1.77', port: 6053 }));
  const listed = await session.handlers.list_devices().then(() => null, (err) => err);
  assert.equal(listed.message, probe.message);
  assert.ok(logged.some((line) => line.includes('ECONNREFUSED')), 'the raw error goes to the log');

  // Without a typed address the app-wide proxy is the one that was dialled.
  const other = failing(Object.assign(new Error('x'), { code: 'PROXY_NO_ANSWER' }));
  const otherSession = pairingSession();
  await other.onPair(otherSession);
  const silent = await otherSession.handlers.probe().then(() => null, (err) => err);
  assert.match(silent.message, /^10\.0\.0\.9 did not answer as an ESPHome device on port 6053/);

  // A message that is already in the user's language (no proxy configured) is kept.
  const unset = failing(new Error('unused'));
  unset.homey.app.getBle = () => { throw new Error(unset.homey.__('error.no_proxy')); };
  const unsetSession = pairingSession();
  await unset.onPair(unsetSession);
  const none = await unsetSession.handlers.probe().then(() => null, (err) => err);
  assert.equal(none.message, json('locales/en.json').error.no_proxy);

  // An address the view would have refused is refused in words here too.
  const typo = await session.handlers.saveProxy({ host: 'two words', port: 6053 }).then(() => null, (err) => err);
  assert.equal(typo.message, json('locales/en.json').pair.proxy.invalidHost);
  const port = await session.handlers.saveProxy({ host: '192.168.1.77', port: 0 }).then(() => null, (err) => err);
  assert.equal(port.message, json('locales/en.json').pair.proxy.invalidPort);

  // Called without the session (as the tests of the list do), a failure is passed on as it is.
  await assert.rejects(() => failing(refused).onPairListDevices(), /ECONNREFUSED/);
});

test('a failed lid calibration step reaches the repair view in the language of the Homey', async () => {
  const driver = Object.create(MeraComfortDriver.prototype);
  const logged = [];
  driver.log = () => {};
  driver.error = (...args) => logged.push(JSON.stringify(args));
  driver.homey = homeyIn('no');
  const device = Object.create(MeraComfortDevice.prototype);
  Object.assign(device, {
    homey: driver.homey,
    runLidCalibrationStep: async (step) => {
      if (step === 'start') throw Object.assign(new Error('AquaClean request timed out after 8000 ms.'), { code: 'AQUACLEAN_TIMEOUT' });
      if (step === 'raise') throw new Error('The connection to the Bluetooth proxy dropped.');
      return { step, code: 1, response: null, serviceState: 0 };
    },
  });
  const session = pairingSession();
  await driver.onRepair(session, device);
  const no = json('locales/no.json').error;
  const timeout = await session.handlers.calibrationStep({ step: 'start' }).then(() => null, (err) => err);
  assert.equal(timeout.message, no.timeout);
  const dropped = await session.handlers.calibrationStep({ step: 'raise' }).then(() => null, (err) => err);
  assert.equal(dropped.message, no.unreachable);
  assert.ok(logged.some((line) => line.includes('timed out after 8000 ms')), 'the technical detail goes to the log');
  assert.deepEqual(await session.handlers.calibrationStep({ step: 'lower' }), { step: 'lower', code: 1, response: null, serviceState: 0, lid: { stored: null, now: null } });
});
