'use strict';

// The repair view "Fault codes and log": reading what the toilet has stored
// (lib/toilet-log.js), and the page.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const log = require('../lib/toilet-log');
const { helpFor } = require('../lib/fault-help');
const { LANGUAGES } = require('../lib/languages');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const json = (file) => JSON.parse(read(file));

const NOW = Date.UTC(2026, 2, 15, 17, 0, 0);
const AHEAD = 10 * 60;
const at = (iso) => Date.parse(iso) / 1000 + AHEAD;
const le32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const fault = (seconds, code) => Buffer.concat([le32(seconds), Buffer.from([code & 0xff, code >> 8])]);
const PAGES = {
  '4d:0': Buffer.concat([fault(at('2026-03-14T10:00:00Z'), 0x040b), fault(at('2026-03-14T09:30:00Z'), 0x0128), Buffer.from([0])]),
  '4d:1': Buffer.concat([fault(at('2026-03-08T08:00:00Z'), 0x0133), fault(at('2026-03-14T09:55:00Z'), 0x040b), fault(0, 0), Buffer.from([1])]),
  '4c:0,0': Buffer.concat([le32(at('2025-10-10T10:00:00Z')), Buffer.from([1, 0])]),
  '57:19': Buffer.concat([Buffer.from([0x13]), le32(NOW / 1000 + AHEAD)]),
};
const asker = (answers) => {
  const asked = [];
  const ask = async (procedure, args) => {
    const key = `${procedure.toString(16)}:${[...args].join(',')}`;
    asked.push(key);
    if (!answers[key]) throw new Error(`refused ${key}`);
    return answers[key];
  };
  return { asked, ask };
};
const optional = (fn) => fn().catch(() => null);
const readAll = (answers) => log.readToiletLog(asker(answers).ask, { optional, now: () => NOW });
const show = (raw, more) => log.presentToiletLog(raw, { language: 'en', timeZone: 'Europe/Oslo', now: NOW, ...more });

test('every page is read until the last one says so, and nothing but these procedures', async () => {
  const { asked, ask } = asker(PAGES);
  const raw = await log.readToiletLog(ask, { optional, now: () => NOW });
  assert.deepEqual(asked, ['4d:0', '4d:1', '4c:0,0', '57:19']);
  assert.equal(raw.faults.length, 4, 'an empty record is no fault');
  assert.equal(raw.ahead, AHEAD * 1000);
  // A toilet that never says "last" is not asked for ever.
  const endless = asker(new Proxy({}, { get: () => Buffer.concat([fault(at('2026-03-01T00:00:00Z'), 0x040b), Buffer.from([0])]) }));
  await log.readToiletLog(endless.ask, { optional, now: () => NOW });
  assert.equal(endless.asked.filter((key) => key.startsWith('4d')).length, log.MAX_PAGES);
});

test('a malformed answer is an error, and a toilet without the extras still shows its faults', async () => {
  for (const bad of [Buffer.alloc(0), Buffer.alloc(6)]) assert.throws(() => log.decodeFaults(bad), { code: 'AQUACLEAN_UNEXPECTED_ANSWER' });
  assert.throws(() => log.decodeDescalings(Buffer.alloc(1)), /unexpected/);
  assert.throws(() => log.decodeClock(Buffer.from([11, 0, 0, 0, 0]), NOW), /unexpected/);
  assert.equal(log.decodeClock(Buffer.concat([Buffer.from([0x13]), le32(12345)]), NOW), null, 'seconds in use are no time');
  await assert.rejects(readAll({}), /refused 4d:0/);
  const raw = await readAll({ '4d:0': Buffer.from([1]) });
  assert.deepEqual([raw.faults, raw.descalings, raw.ahead], [[], [], null]);
  const shown = show(raw);
  assert.deepEqual([shown.faults, shown.days, shown.newest, shown.clockMinutes], [[], [], null, null]);
});

test('faults are grouped, dated in the user\'s language and corrected for the toilet\'s clock', async () => {
  const shown = show(await readAll(PAGES), { language: 'no' });
  assert.deepEqual(shown.faults.map((f) => [f.hex, f.count, f.last]), [
    ['040B', 2, 'i går 11:00'], ['0128', 1, 'i går 10:30'], ['0133', 1, '8. mars 09:00'],
  ]);
  assert.equal(shown.faults[0].text, json('lib/error-codes/no.json').codes['040B'], 'the whole text');
  assert.equal(shown.faults[0].help.length, 4);
  assert.deepEqual(shown.days.map((d) => [d.day, d.entries.map((e) => `${e.time} ${e.hex}`)]), [
    ['I går', ['11:00 040B', '10:55 040B', '10:30 0128']],
    ['8. mars', ['09:00 0133']],
    ['10. oktober 2025', ['12:00 null']],
  ]);
  assert.deepEqual([shown.total, shown.clockMinutes, shown.newest], [4, 10, { hex: '040B', last: 'i går 11:00' }]);
  // Without the clock the times are the toilet's own, and the view is told so.
  const uncorrected = show(await readAll({ ...PAGES, '57:19': null }), { language: 'no' });
  assert.deepEqual([uncorrected.newest.last, uncorrected.clockMinutes], ['i går 11:10', null]);
  // Asked for as a list when the first request gives nothing.
  const listed = asker({ ...PAGES, '57:19': null, '59:1,19': Buffer.concat([Buffer.from([1]), PAGES['57:19'], Buffer.alloc(5)]) });
  assert.equal((await log.readToiletLog(listed.ask, { optional, now: () => NOW })).ahead, AHEAD * 1000);
  assert.deepEqual(listed.asked.slice(-2), ['57:19', '59:1,19']);
  assert.equal((await readAll({ ...PAGES, '57:19': null, '59:1,19': Buffer.from([0]) })).ahead, null);
  // A Tuma Classic counts seconds in use: no time rather than 1970.
  const counted = show(await readAll({ '4d:0': Buffer.concat([fault(4000, 0x040b), Buffer.from([1])]) }));
  assert.deepEqual([counted.faults[0].last, counted.days[0].day, counted.days[0].entries[0].time], [null, null, null]);
  for (const language of LANGUAGES) assert.ok(show(await readAll(PAGES), { language }).newest.last, language);
});

test('a reading is kept for a while, and two who ask at once share one', async () => {
  let reads = 0;
  const keeper = new log.ToiletLogKeeper(async () => { reads += 1; return { readAt: Date.now() }; });
  await Promise.all([keeper.get(), keeper.get({ refresh: false })]);
  await keeper.get({ refresh: false });
  assert.equal(reads, 1);
  await keeper.get({ refresh: true });
  assert.equal(reads, 2);
  const failing = new log.ToiletLogKeeper(async () => { reads += 1; throw new Error('gone'); });
  await assert.rejects(failing.get());
  await assert.rejects(failing.get({ refresh: false }), /gone/, 'asked again after a failure');
  assert.equal(reads, 4);
});

test('every fault code has causes and measures, in all thirteen languages', () => {
  const codes = json('lib/fault-help/codes.json');
  assert.deepEqual(Object.keys(codes).sort(), Object.keys(json('lib/error-codes/en.json').codes).sort());
  const used = new Set(Object.values(codes).flat(2));
  const english = json('lib/fault-help/en.json');
  assert.deepEqual(Object.keys(english).sort(), [...used].sort());
  for (const language of LANGUAGES) {
    const own = json(`lib/fault-help/${language}.json`);
    assert.deepEqual(Object.keys(own), Object.keys(english), language);
    for (const [id, text] of Object.entries(own)) {
      assert.ok(text && !/\u2014| \u2013 |\.$/.test(text), `${language} ${id}`);
      if (language !== 'en') assert.notEqual(text, english[id], `${language} ${id} is English`);
    }
  }
  assert.deepEqual(helpFor('FFFF', 'no'), []);
});

/** Runs the page in a small stand-in for a browser. */
function page({ answer, share, copy = true, timers = [] }) {
  const html = read('drivers/mera_comfort/repair/fault_log.html');
  const make = (tag) => ({
    tag, children: [], own: '', hidden: false, className: '', on: {},
    get textContent() { return this.own + this.children.map((c) => c.textContent).join(' '); },
    set textContent(text) { this.own = String(text); this.children = []; },
    appendChild(child) { this.children.push(child); },
    addEventListener(type, fn) { this.on[type] = fn; },
    blur() {}, select() {},
  });
  const elements = new Map([...html.matchAll(/\sid="([^"]+)"/g)].map(([, id]) => [id, make('div')]));
  const listeners = {};
  const copied = [];
  const emitted = [];
  vm.runInNewContext(/<script type="application\/javascript">([\s\S]*?)<\/script>/.exec(html)[1], {
    document: {
      body: { contains: () => true },
      getElementById: (id) => elements.get(id), querySelectorAll: () => [], createElement: make,
      addEventListener: (type, fn) => { listeners[type] = fn; }, removeEventListener: () => {},
      execCommand() {
        if (!copy) return false;
        listeners.copy({ clipboardData: { setData: (type, text) => copied.push(text) }, preventDefault() {} });
        return true;
      },
    },
    navigator: share ? { share } : {},
    setTimeout: (fn, ms) => timers.push({ fn, ms }),
    clearTimeout: (id) => { if (id) timers[id - 1] = null; },
    Homey: {
      __: (key) => key.split('.').reduce((node, part) => node && node[part], json('locales/no.json')) || key,
      setTitle() {},
      emit: (name, data, done) => { emitted.push([name, { ...data }]); try { done(null, answer()); } catch (error) { done(error); } },
    },
  });
  return { $: (id) => elements.get(`aql-${id}`), copied, emitted };
}

test('the page shows whole texts, and shares or copies what it shows', async () => {
  const shown = show(await readAll(PAGES), { language: 'no', model: 'Mera Comfort' });
  const p = page({ answer: () => shown });
  assert.deepEqual(p.emitted, [['getToiletLog', { refresh: false }]]);
  assert.equal(p.$('state').hidden, true);
  assert.ok(p.$('faults').textContent.includes(shown.faults[0].text));
  assert.ok(p.$('faults').textContent.includes('2 ganger, sist i går 11:00'));
  assert.ok(p.$('faults').textContent.includes(shown.faults[0].help[0].action));
  assert.match(p.$('clock').textContent, /10 minutter foran/);
  assert.equal(p.$('share').textContent, 'Kopier hele lista');
  p.$('share').onclick();
  assert.match(p.copied[0], /^Geberit AquaClean, Mera Comfort\n/);
  p.$('tab-log').on.click();
  assert.deepEqual([p.$('faults').hidden, p.$('days').hidden, p.$('share').textContent], [true, false, 'Kopier loggen']);
  assert.ok(p.$('days').textContent.includes('Avkalking fullført'));
  p.$('share').onclick();
  assert.match(p.copied[1], /\n\nI går\n11:00 040B /);

  const texts = [];
  const phone = page({ answer: () => shown, share: async ({ text }) => { texts.push(text); } });
  assert.equal(phone.$('share').textContent, 'Del hele lista');
  phone.$('share').onclick();
  assert.equal(texts.length, 1);
  // A share menu that is refused falls back to copying; one the user closes does not.
  const refused = page({ answer: () => shown, share: async () => { throw Object.assign(new Error('x'), { name: 'NotAllowedError' }); } });
  refused.$('share').onclick();
  await new Promise((done) => setImmediate(done));
  assert.equal(refused.copied.length, 1);
  const closed = page({ answer: () => shown, share: async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }); } });
  closed.$('share').onclick();
  await new Promise((done) => setImmediate(done));
  assert.equal(closed.copied.length, 0);
});

test('the page says so when nothing is stored, and when it could not be read', async () => {
  const empty = page({ answer: () => show({ faults: [], descalings: [], ahead: null, readAt: NOW }) });
  assert.equal(empty.$('state').textContent, 'Toalettet har ikke lagret noen feil.');
  assert.equal(empty.$('share').hidden, true);
  const failed = page({ answer: () => { throw new Error('Borte.'); } });
  assert.deepEqual([failed.$('state').className, failed.$('state').textContent], ['bad', 'Fikk ikke hentet lista fra toalettet. Borte.']);
  assert.equal(failed.$('reload').disabled, false);
});

test('the clock on the tab "Log": how it stands, and minus and plus until the app knows', () => {
  const reading = { faults: log.decodeFaults(PAGES['4d:0']).events, descalings: [], ahead: null, readAt: NOW };
  const store = {};
  const { ToiletClock } = require('../lib/toilet-clock');
  const clock = new ToiletClock({ getStoreValue: (key) => store[key], setStoreValue: async (key, value) => { store[key] = value; } });
  const timers = [];
  const p = page({ answer: () => show(reading, { language: 'no', clock }), timers });
  assert.match(p.$('clock').textContent, /hver sin klokke/);
  assert.equal(p.$('time').hidden, true, 'not on the first tab');
  p.$('tab-log').on.click();
  assert.deepEqual([p.$('time').hidden, p.$('time-row').hidden, p.$('clock').hidden], [false, false, true]);
  const sentence = () => p.$('time-text').textContent;
  assert.equal(sentence(), 'Klokken går 0 min foran');
  assert.match(p.$('time-state').textContent, /neste nye feil\. Du kan også stille klokken selv\.$/);
  // Held down: one at once, then more; sent once it rests.
  const fire = (ms) => { const at = timers.findIndex((timer) => timer && timer.ms === ms); const { fn } = timers[at]; timers[at] = null; fn(); };
  p.$('time-more').on.pointerdown();
  fire(500); fire(90);
  p.$('time-more').on.pointerup();
  assert.equal(sentence(), 'Klokken går 3 min foran');
  clock.set(3);
  fire(600);
  assert.deepEqual(p.emitted.slice(1), [['setToiletClock', { minutes: 3 }]]);
  assert.match(p.$('time-state').textContent, /^Du har stilt klokken selv/);
  assert.equal(timers.filter((timer) => timer && timer.ms !== 2000).length, 0);
  for (let i = 0; i < 4; i += 1) { p.$('time-less').on.pointerdown(); p.$('time-less').on.pointerup(); }
  assert.equal(sentence(), 'Klokken går 1 min etter');
  assert.equal(p.$('time-number').value, '1');
  // Typed: the direction stays. An emptied field sends nothing, and left so it goes back.
  const type = (value) => { p.$('time-number').value = value; p.$('time-number').on.input(); };
  type('40');
  assert.equal(sentence(), 'Klokken går 40 min etter');
  type('');
  assert.equal(timers.some((timer) => timer && timer.ms === 600), false, 'the digits on the way are not kept');
  type('40');
  assert.equal(sentence(), 'Klokken går 40 min etter');
  type('');
  p.$('time-number').on.blur();
  assert.equal(sentence(), 'Klokken går 3 min foran');
  for (let i = 0; i < 4; i += 1) { p.$('time-less').on.pointerdown(); p.$('time-less').on.pointerup(); }
  type('40');
  // A reading that answers meanwhile does not take the wish away.
  p.$('reload').on.click();
  assert.equal(sentence(), 'Klokken går 40 min etter');
  fire(600);
  assert.deepEqual(p.emitted.at(-1), ['setToiletClock', { minutes: -40 }]);
  assert.equal(sentence(), 'Klokken går 3 min foran', 'the page follows what the app answered');
  type('25x');
  assert.equal(sentence(), 'Klokken går 25 min foran');
  fire(600);
  // Worked out: no more to set.
  store.toiletClock = { ahead: AHEAD * 1000, by: 'homey' };
  p.$('reload').on.click();
  assert.deepEqual([p.$('time').hidden, p.$('time-row').hidden], [false, true]);
  assert.equal(p.$('time-state').textContent, 'Toalettets klokke går 10 minutter foran. Tidene er rettet.');
});

test('the page is reached from the status', () => {
  for (const id of ['mera_comfort']) {
    assert.ok(json('app.json').drivers.find((d) => d.id === id).repair.some((view) => view.id === 'fault_log'));
    assert.match(read(`drivers/${id}/repair/error_status.html`), /showView\('fault_log'\)/);
    assert.match(read(`drivers/${id}/driver.js`), /setHandler\('getToiletLog'/);
    assert.match(read(`drivers/${id}/driver.js`), /setHandler\('setToiletClock'/);
  }
});
