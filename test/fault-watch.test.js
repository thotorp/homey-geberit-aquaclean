'use strict';

// New faults in the list the toilet keeps itself (lib/fault-watch.js): the tile, the line in
// the timeline and the Flow card.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { TILE, MOST, tileText, watchFaults } = require('../lib/fault-watch');
const { faultMoment } = require('../lib/toilet-log');
const { LANGUAGES } = require('../lib/languages');

const originalLoad = Module._load;
Module._load = function loadWithHomeyMock(request, parent, isMain) {
  if (request === 'homey') return { Device: class Device {} };
  return originalLoad.call(this, request, parent, isMain);
};
const P = require('../drivers/mera_comfort/device').prototype;
Module._load = originalLoad;

const app = require('../app.json');
const at = (iso) => Date.parse(iso) / 1000;
const ARM = { seconds: at('2026-03-14T10:00:00Z'), code: 0x040b };
const HEATER = { seconds: at('2026-03-15T09:00:00Z'), code: 0x0128 };
const reading = (...faults) => ({ faults, descalings: [], ahead: null, readAt: Date.now() });

function homeyDevice({ store = {}, language = 'no' } = {}) {
  const dev = { tile: null, notes: [], cards: [], errors: [], store };
  Object.assign(dev, {
    getName: () => 'Toalett',
    hasCapability: (cap) => cap === TILE,
    getCapabilityValue: () => dev.tile,
    setCapabilityValue: async (cap, value) => { dev.tile = value; },
    getStoreValue: (key) => dev.store[key],
    setStoreValue: async (key, value) => { dev.store[key] = JSON.parse(JSON.stringify(value)); },
    error: (...args) => dev.errors.push(args.join(' ')),
    homey: {
      __: (key) => key.split('.').reduce((node, part) => node[part], require(`../locales/${language}.json`)),
      notifications: { createNotification: async (note) => { dev.notes.push(note.excerpt); } },
    },
  });
  dev.read = (raw, more) => watchFaults(dev, raw, {
    language, timeZone: 'Europe/Oslo', fire: async (tokens) => { dev.cards.push(tokens); }, ...more,
  });
  return dev;
}

test('the first reading fills the tile and tells of nothing; a new fault is told of once', async () => {
  const dev = homeyDevice();
  await dev.read(reading(ARM));
  assert.equal(dev.tile, '040B Dusjenhet');
  assert.deepEqual([dev.notes, dev.cards], [[], []]);
  await dev.read(reading(HEATER, ARM));
  await dev.read(reading(ARM, HEATER));
  assert.match(dev.tile, /^0128 /);
  const { description } = dev.cards[0];
  assert.deepEqual(dev.cards, [{ code: 0x0128, hex: '0128', description, time: '15. mars 10:00' }]);
  assert.deepEqual(dev.notes, [`Toalett: ny feil i loggen. 0128 ${description} (15. mars 10:00)`]);
  // The same fault again is a new entry.
  await dev.read(reading({ ...HEATER, seconds: HEATER.seconds + 60 }, HEATER, ARM));
  assert.equal(dev.cards.length, 2);
  assert.deepEqual(dev.errors, []);
});

test('an empty list, and a list that has been emptied', async () => {
  const dev = homeyDevice();
  await dev.read(reading());
  assert.equal(dev.tile, 'Ingen feil');
  await dev.read(reading(ARM));
  assert.equal(dev.cards.length, 1, 'the first fault ever is news');
  await dev.read(reading());
  assert.equal(dev.tile, 'Ingen feil');
  assert.equal(dev.cards.length, 1);
});

test('another toilet starts over; a serial number that is not known yet changes nothing', async () => {
  const dev = homeyDevice();
  await dev.read(reading(ARM));
  await dev.read(reading(ARM), { serial: 'A' });
  await dev.read(reading(ARM), { serial: null });
  assert.equal(dev.store.toiletFaults.serial, 'A');
  await dev.read(reading(HEATER), { serial: 'B' });
  assert.deepEqual(dev.cards, []);
  await dev.read(reading(HEATER, ARM), { serial: 'B' });
  assert.equal(dev.cards.length, 1);
});

test('many at once: the newest, oldest first, and one that fails stops nothing', async () => {
  const dev = homeyDevice({ store: { toiletFaults: { serial: null, keys: [] } } });
  dev.homey.notifications.createNotification = async () => { throw new Error('no'); };
  const many = Array.from({ length: MOST + 5 }, (_, i) => ({ seconds: ARM.seconds + i, code: 0x0400 + i }));
  await dev.read(reading(...many.reverse()));
  assert.deepEqual(dev.cards.map((c) => c.code), Array.from({ length: MOST }, (_, i) => 0x0405 + i));
  assert.equal(dev.errors.length, MOST);
});

test('a time that is none is left out, and the toilet\'s clock is corrected for', async () => {
  const dev = homeyDevice({ store: { toiletFaults: { serial: null, keys: [] } } });
  await dev.read(reading({ seconds: 4000, code: 0x040b }));
  assert.equal(dev.cards[0].time, '');
  assert.ok(!/\)$/.test(dev.notes[0]) || dev.notes[0].endsWith(dev.cards[0].description), dev.notes[0]);
  const raw = { ...reading(), ahead: 10 * 60 * 1000 };
  assert.equal(faultMoment(raw, HEATER.seconds, { language: 'no', timeZone: 'Europe/Oslo' }), '15. mars 09:50');
});

test('every language: the tile, the timeline and the cards', () => {
  const card = (id) => app.flow.triggers.find((c) => c.id === id);
  const proxy = card('aquaclean_new_log_fault');
  assert.deepEqual(proxy.tokens.map((x) => x.name), ['code', 'hex', 'description', 'time']);
  for (const language of LANGUAGES) {
    const text = require(`../locales/${language}.json`).timeline.new_fault;
    assert.ok(text.includes('{{device}}') && text.includes('{{fault}}'), language);
    assert.match(tileText(0x040b, language), /^040B [^:]+$/, language);
    for (const words of [proxy.title, proxy.hint, proxy.tokens[3].title, app.capabilities[TILE].title]) assert.ok(words[language], language);
    if (language !== 'en') assert.notEqual(proxy.hint[language], proxy.hint.en);
  }
  for (const id of ['mera_comfort']) assert.ok(app.drivers.find((d) => d.id === id).capabilities.includes(TILE), id);
});

// ---- the device ----

function proxy(run) {
  const dev = Object.setPrototypeOf(homeyDevice(), P);
  dev.homey.flow = { getDeviceTriggerCard: (id) => ({ trigger: async (d, tokens) => { dev.cards.push([id, tokens.hex]); } }) };
  Object.assign(dev, {
    _language: 'no', _timeZone: 'Europe/Oslo', _faultLogDueAt: 0, _optionalReads: null, _optionalReadsThrew: new Map(),
    log() {}, getSetting: () => null, runProtocolOperation: run,
    isToiletInUse: () => false,
  });
  return dev;
}

test('the device reads the list in the background and tells of what is new', async () => {
  let raw = reading(ARM);
  const options = [];
  const dev = proxy(async (operation) => { options.push(operation.keepWarm); return raw; });
  assert.equal(dev.isFaultLogDue(), true);
  await dev.refreshFaultLog();
  assert.equal(dev.isFaultLogDue(), false, 'for an hour');
  assert.equal(dev.tile, '040B Dusjenhet');
  raw = reading(HEATER, ARM);
  await dev.refreshFaultLog();
  assert.deepEqual(dev.cards, [['aquaclean_new_log_fault', '0128']]);
  assert.deepEqual(options, [false, false], 'the connection is let go');
  assert.deepEqual(dev.errors, []);
});

test('a toilet without the list is left alone after three refusals, and no refusal is a lost connection', async () => {
  const dev = proxy(async () => { throw Object.assign(new Error('refused'), { code: 'AQUACLEAN_PROCEDURE' }); });
  for (let i = 0; i < 3; i += 1) await dev.refreshFaultLog();
  dev._faultLogDueAt = 0;
  assert.equal(dev.isFaultLogDue(), false);
  const silent = proxy(async () => { throw Object.assign(new Error('silent'), { code: 'AQUACLEAN_TIMEOUT' }); });
  await assert.rejects(silent.refreshFaultLog(), /silent/);
  assert.equal(silent._optionalReadsThrew.has('fault_log'), true);
  assert.equal(silent.isFaultLogDue(), false, 'not again at once');
});
