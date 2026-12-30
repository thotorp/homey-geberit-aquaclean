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

test('every page is read until the last one says so, and nothing but these three procedures', async () => {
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
function page({ answer, share, copy = true }) {
  const html = read('drivers/mera_comfort/repair/fault_log.html');
  const make = (tag) => ({
    tag, children: [], own: '', hidden: false, className: '', on: {},
    get textContent() { return this.own + this.children.map((c) => c.textContent).join(' '); },
    set textContent(text) { this.own = String(text); this.children = []; },
    appendChild(child) { this.children.push(child); },
    addEventListener(type, fn) { this.on[type] = fn; },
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
    setTimeout: () => 0,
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

test('the page is reached from the status', () => {
  for (const id of ['mera_comfort']) {
    assert.ok(json('app.json').drivers.find((d) => d.id === id).repair.some((view) => view.id === 'fault_log'));
    assert.match(read(`drivers/${id}/repair/error_status.html`), /showView\('fault_log'\)/);
    assert.match(read(`drivers/${id}/driver.js`), /setHandler\('getToiletLog'/);
  }
});
