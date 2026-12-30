'use strict';

// The two pages of the proxy firmware: the installer (webinstall/) and the board's own
// (esphome/webinstall/web_server.js, which translates what ESPHome draws).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { LANGUAGES } = require('../lib/languages');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const OTHERS = LANGUAGES.filter((lang) => lang !== 'en');
const html = read('webinstall/index.html');
const strings = JSON.parse(read('webinstall/strings.json'));
const yaml = read('esphome/webinstall/base.yaml').replace(/"\n\s+"/g, '');
const script = read('esphome/webinstall/web_server.js');
const { TEXTS, ORDER, HELP } = new Function(`${script.slice(script.indexOf('const ORDER'), script.indexOf('const STORED'))}
  return { TEXTS, ORDER, HELP };`)();

const english = Object.fromEntries([...html.matchAll(/<(\w+)[^>]*\sdata-i18n="(\w+)"[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => [m[2], m[3]]));
Object.assign(english, new Function(`return ${/const ENGLISH = (\{[\s\S]*?\n {6}\});/.exec(html)[1]}`)());

test('the installer page has every text in every language, with the same markup', () => {
  assert.ok(Object.keys(english).length > 40);
  assert.deepEqual(Object.keys(strings).sort(), [...OTHERS].sort());
  const marks = (text) => (text.match(/<[^>]+>|\{\w+\}/g) || []).sort();
  for (const lang of OTHERS) {
    assert.deepEqual(Object.keys(strings[lang]).sort(), Object.keys(english).sort(), lang);
    for (const [key, text] of Object.entries(english)) {
      assert.deepEqual(marks(strings[lang][key]), marks(text), `${lang} ${key}`);
      assert.doesNotMatch(strings[lang][key], /\u2014| \u2013 /, `${lang} ${key}`);
    }
  }
});

test('every text the installer page asks for exists', () => {
  const asked = [...html.matchAll(/say\('(\w+)'/g)].map((m) => m[1]);
  assert.ok(asked.length > 8);
  for (const key of asked) assert.ok(english[key], key);
});

test('the build puts the texts on the page, and stops when a version has no changelog entry', async () => {
  const workflow = read('.github/workflows/build-firmware.yml');
  assert.match(workflow, /cp webinstall\/strings\.json site\/strings\.json/);
  assert.match(workflow, /node webinstall\/check-version\.mjs/);
  const { checkVersion } = await import('../webinstall/check-version.mjs');
  const changelog = JSON.parse(read('webinstall/changelog.json'));
  const base = read('esphome/webinstall/base.yaml');
  const version = checkVersion(base, changelog);
  assert.equal(checkVersion(base.replace(/\n/g, '\r\n'), changelog), version);
  delete changelog[version];
  assert.throws(() => checkVersion(base, changelog), /no entry/);
  assert.throws(() => checkVersion('esphome:\n', changelog), /no project version/);
});

test('the board\'s page has every row and heading in every language', () => {
  assert.deepEqual([...ORDER].sort(), [...OTHERS].sort());
  for (const [text, translations] of Object.entries(TEXTS)) {
    assert.equal(translations.length, ORDER.length, text);
    for (const translation of translations) {
      assert.ok(translation.trim(), text);
      assert.doesNotMatch(translation, /\u2014| \u2013 /);
      assert.deepEqual(translation.match(/\{\w+\}/g), text.match(/\{\w+\}/g), translation);
    }
  }
  const names = [...yaml.matchAll(/^ +name: "([^"]+)"/gm)].map((m) => m[1]).filter((name) => name !== '1.3');
  assert.ok(names.length > 30, `names found: ${names.length}`);
  for (const name of names) assert.ok(TEXTS[name], name);
});

test('every row of the board\'s page has an icon', () => {
  // ESPHome gives these one itself.
  const theirs = ['Proxy Free Heap', 'Proxy Max Free Block', 'Proxy Lowest Free Heap', 'Proxy Uptime', 'Proxy Running For',
    'Proxy Reset Reason', 'Proxy ESPHome Version', 'Restart AquaClean Proxy', 'Clear Bluetooth Cache'];
  const rows = yaml.slice(yaml.indexOf('\nupdate:')).replace(/\n {4}- id: \w+\n {6}name: "[^"]+"/g, '');
  const parts = rows.split(/^ +name: "/m).slice(1);
  assert.ok(parts.length > 20);
  for (const part of parts) {
    const name = part.slice(0, part.indexOf('"'));
    assert.ok(/^ +icon: "mdi:[a-z-]+"$/m.test(part) || theirs.includes(name), name);
  }
});

test('the board\'s page never offers an older version as an update', () => {
  const part = script.slice(script.indexOf('const isNewer'), script.indexOf('const press'));
  const state = (text, installed, published) => new Function('installed', 'published', 'text', `${part}; return updateState(text);`)(installed, published, text);
  assert.equal(state('UPDATE AVAILABLE', '1.3', '1.2'), 'NO UPDATE');
  assert.equal(state('UNKNOWN', '1.3', '1.3'), 'NO UPDATE');
  assert.equal(state('UNKNOWN', '1.9', '1.10'), 'UPDATE AVAILABLE');
  assert.equal(state('INSTALLING', '1.3', '1.4'), 'INSTALLING');
  assert.equal(state('UNKNOWN', '1.3', ''), 'UNKNOWN', 'no internet in the browser');
});

test('the note on the board\'s page is the text that is translated, and fits', () => {
  assert.ok(yaml.includes(`{"${HELP}"}`), 'the same text in base.yaml');
  assert.ok(HELP.length <= 255);
  assert.match(yaml, /ssid: "AquaClean Proxy Setup"/);
  assert.match(yaml, /ap_timeout: 3min/);
  for (const text of [HELP, english.wifiBody, ...TEXTS[HELP], ...OTHERS.map((lang) => strings[lang].wifiBody)]) {
    assert.ok(text.includes('AquaClean Proxy Setup') && text.includes('3'), text);
  }
});

test('the page reads the toilets as the firmware writes them', () => {
  const header = read('esphome/webinstall/toilets.h');
  for (const words of ['" dBm, "', '" ago"', '", connected now"', '" ("', '" | "', '"No toilet heard yet"']) assert.ok(header.includes(words), words);
  const heard = new Function(`return ${/const HEARD = (\/.*\/);/.exec(script)[1]}`)();
  assert.deepEqual([...heard.exec('Geberit AC PRO -74 dBm, 18s ago (F9:A0:BE:00:00:01)')].slice(1), ['Geberit AC PRO', '-74', '18', 's', 'F9:A0:BE:00:00:01']);
  assert.deepEqual([...heard.exec('AquaClean, connected now (F9:A0:BE:00:00:01)')].slice(1), ['AquaClean', undefined, undefined, undefined, 'F9:A0:BE:00:00:01']);
  assert.ok(TEXTS['No toilet heard yet']);
});
