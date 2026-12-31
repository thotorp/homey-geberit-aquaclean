'use strict';

// Is the app complete in a language? locales/ and app.json are checked elsewhere
// (test/docs.test.js, test/locales.test.js): every one of the thirteen languages has
// every key there. This file covers the texts that live in other places:
//
//   lib/error-codes/<language>.json   the fault descriptions (the service manual's table)
//   .homeychangelog.json              what each version brought, per language
//   README.txt, README.<language>.txt the description in the Homey App Store
//   locales/<language>.json           the keys in PENDING_KEYS, which were written in
//                                     English and Norwegian first and held the English
//                                     text in the other files until they were translated
//
// COMPLETE lists the languages that must have all of it, and since 1.16.0 that is every
// language of Homey: the first test fails when one is taken off the list, so a new
// version, a new fault code or a new paragraph of the store text has to be written in
// all thirteen before the suite passes again. Half a table is a mistake, not a state.
//
// The tests at the end of the file look at the same places, and at app.json, from the
// other side: nothing in them is left in English, written in the wrong script, or
// carries an em-dash or a spaced en-dash.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { LANGUAGES } = require('../lib/languages');

const COMPLETE = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];

// Locale keys added with the texts above. For a complete language they are translated,
// which is to say: not the English text.
const PENDING_KEYS = [
  'error.proxy.invalid_address',
  'error.proxy.refused',
  'error.proxy.unreachable',
  'error.proxy.not_found',
  'error.proxy.no_answer',
  'error.proxy.encrypted',
  'error.proxy.closed',
];

const ROOT = path.join(__dirname, '..');
const exists = (file) => fs.existsSync(path.join(ROOT, file));
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const json = (file) => JSON.parse(read(file));
const readmeOf = (language) => (language === 'en' ? 'README.txt' : `README.${language}.txt`);
const tableOf = (language) => `lib/error-codes/${language}.json`;
const at = (object, key) => key.split('.').reduce((node, part) => (node && typeof node === 'object' ? node[part] : undefined), object);

const changelog = json('.homeychangelog.json');
const versions = Object.keys(changelog);
const english = json(tableOf('en'));

// What a language has of each kind: 'all', 'none' or 'part'.
const state = (have, total) => (have === 0 ? 'none' : have === total ? 'all' : 'part');
const has = {
  table: (language) => (exists(tableOf(language)) ? 'all' : 'none'),
  changelog: (language) => state(versions.filter((version) => typeof changelog[version][language] === 'string').length, versions.length),
  readme: (language) => (exists(readmeOf(language)) ? 'all' : 'none'),
  locale: (language) => {
    if (language === 'en') return 'all';
    const en = json('locales/en.json');
    const own = json(`locales/${language}.json`);
    return state(PENDING_KEYS.filter((key) => at(own, key) !== at(en, key)).length, PENDING_KEYS.length);
  },
};

test('every language of Homey is complete: all thirteen, none taken off the list', () => {
  for (const language of COMPLETE) assert.ok(LANGUAGES.includes(language), language);
  assert.equal(new Set(COMPLETE).size, COMPLETE.length);
  assert.ok(COMPLETE.includes('en') && COMPLETE.includes('no'), 'the two languages the texts are written in');
  assert.equal(LANGUAGES.length, 13);
  assert.deepEqual([...COMPLETE].sort(), [...LANGUAGES].sort(), 'the app is translated into every language of Homey: do not take one off COMPLETE');
  const en = json('locales/en.json');
  for (const key of PENDING_KEYS) assert.equal(typeof at(en, key), 'string', `${key} is in locales/en.json`);
});

test('a complete language has everything, and no language has half of something', () => {
  for (const language of LANGUAGES) {
    const found = Object.fromEntries(Object.entries(has).map(([kind, of]) => [kind, of(language)]));
    for (const [kind, value] of Object.entries(found)) {
      assert.notEqual(value, 'part', `${language}: the ${kind} texts are there for some entries and missing for others`);
      if (COMPLETE.includes(language)) assert.equal(value, 'all', `${language} is listed as complete but has no ${kind} texts`);
    }
    if (!COMPLETE.includes(language)) {
      assert.ok(Object.values(found).some((value) => value !== 'all'),
        `${language} has everything: add it to COMPLETE in test/i18n-complete.test.js`);
    }
  }
});

// The numbers of a text ("24 V", "230 V", "2020"): a translation keeps them, in Western digits.
const numbers = (text) => (text.match(/\d+/g) || []).sort().join(' ');
const count = (text, pattern) => (text.match(pattern) || []).length;

test('every fault table has exactly the codes of the English one, each with a text that fits it', () => {
  assert.deepEqual(Object.keys(english).sort(), ['codes', 'none', 'unknown']);
  assert.ok(Object.keys(english.codes).length >= 149, 'the whole table of the service manual');
  const tables = fs.readdirSync(path.join(ROOT, 'lib', 'error-codes')).map((name) => name.replace(/\.json$/, ''));
  for (const language of tables) {
    assert.ok(LANGUAGES.includes(language), `lib/error-codes/${language}.json is not a language of Homey`);
    const table = json(tableOf(language));
    assert.deepEqual(Object.keys(table).sort(), ['codes', 'none', 'unknown'], language);
    assert.deepEqual(Object.keys(table.codes), Object.keys(english.codes), `${language}: the same codes in the same order`);
    for (const key of ['none', 'unknown']) {
      assert.ok(typeof table[key] === 'string' && table[key].trim() === table[key] && table[key], `${language}: ${key}`);
    }
    const seen = new Map();
    for (const [hex, source] of Object.entries(english.codes)) {
      const text = table.codes[hex];
      const where = `${language} ${hex}`;
      assert.ok(typeof text === 'string' && text && text.trim() === text, `${where}: a text without spaces around it`);
      assert.ok(!/[\r\n\t]/.test(text), `${where}: one line`);
      assert.ok(!/\{\{|\}\}/.test(text), `${where}: no placeholder`);
      assert.equal(numbers(text), numbers(source), `${where}: the same numbers as "${source}"`);
      // "Module: fault" stays "module: fault", and a bracketed cause stays in brackets.
      assert.equal(/[:\uFF1A]/.test(text), source.includes(':'), `${where}: the colon of "${source}"`);
      assert.equal(count(text, /[(\uFF08]/g), count(source, /\(/g), `${where}: the brackets of "${source}"`);
      // The text is shown on a device tile behind its code: it cannot be much longer.
      assert.ok(text.length <= Math.max(source.length * 2.5, source.length + 30), `${where}: ${text.length} characters for ${source.length} in English`);
      assert.ok(!seen.has(text), `${where}: the same text as ${seen.get(text)}`);
      seen.set(text, hex);
      if (language !== 'en' && /[a-z]{4}/i.test(source)) assert.notEqual(text, source, `${where}: still in English`);
    }
  }
});

test('the changelog has every version in English and Norwegian, and whole languages beyond that', () => {
  for (const version of versions) {
    const entry = changelog[version];
    for (const language of Object.keys(entry)) {
      assert.ok(LANGUAGES.includes(language), `${version}: ${language} is not a language of Homey`);
      const text = entry[language];
      assert.ok(typeof text === 'string' && text.trim() === text && text, `${version} ${language}: a text`);
      assert.ok(!/[\r\t]/.test(text) && !/\n{3}/.test(text), `${version} ${language}: whole paragraphs`);
      // Homey shows an empty line as two: from 1.17.5 there is one line break between paragraphs.
      if (version === versions[0]) assert.ok(!/\n\n/.test(text), `${version} ${language}: no empty line`);
      else assert.ok(!/[^\n]\n[^\n]/.test(text), `${version} ${language}: an empty line between paragraphs`);
      assert.ok(!/\{\{|\}\}/.test(text), `${version} ${language}: no placeholder`);
      if (language === 'en') continue;
      // A translation of a paragraph is a paragraph of about that size.
      const ratio = text.length / entry.en.length;
      if (entry.en.length >= 60) assert.ok(ratio > 0.25 && ratio < 2.5, `${version} ${language}: ${text.length} characters for ${entry.en.length} in English`);
      if (entry.en.length >= 60) assert.notEqual(text, entry.en, `${version} ${language}: still in English`);
    }
    for (const language of COMPLETE) assert.ok(entry[language], `${version} has no ${language} text`);
  }
  assert.equal(versions[0], json('app.json').version, 'the current version is the first entry');
});

test('the store description exists for every complete language', () => {
  for (const language of COMPLETE) assert.ok(exists(readmeOf(language)), readmeOf(language));
  const paragraphs = (value) => value.trim().split(/\n\s*\n/);
  const en = paragraphs(read('README.txt'));
  for (const language of LANGUAGES) {
    if (language === 'en' || !exists(readmeOf(language))) continue;
    const own = paragraphs(read(readmeOf(language)));
    assert.equal(own.length, en.length, `${readmeOf(language)}: the paragraphs of README.txt`);
    own.forEach((paragraph, i) => {
      assert.notEqual(paragraph, en[i], `${readmeOf(language)}: paragraph ${i + 1} is still in English`);
      const ratio = paragraph.length / en[i].length;
      assert.ok(ratio > 0.3 && ratio < 2.2, `${readmeOf(language)}: paragraph ${i + 1} has ${paragraph.length} characters for ${en[i].length} in English`);
    });
  }
  // The files reach the Homey App Store: nothing leaves them out of the package.
  const ignored = read('.homeyignore').split(/\r?\n/).filter((line) => line && !line.startsWith('#'));
  assert.ok(!ignored.some((line) => /README/i.test(line) || line === '*.txt'), 'README files are packaged');
});

test('the locale texts that were added in two languages are translated in every complete language', () => {
  const en = json('locales/en.json');
  for (const language of LANGUAGES) {
    if (language === 'en') continue;
    const own = json(`locales/${language}.json`);
    for (const key of PENDING_KEYS) {
      const text = at(own, key);
      assert.ok(typeof text === 'string' && text, `${language}: ${key}`);
      if (COMPLETE.includes(language)) assert.notEqual(text, at(en, key), `${language}: ${key} is still the English text`);
    }
  }
});

// --- the same places from the other side: thirteen languages, each in its own words ---------------

const EM_DASH = '\u2014';
const SPACED_EN_DASH = /\s\u2013\s/;
// Languages that do not write in Latin letters, and the letters they do write in.
const SCRIPTS = { ru: /[\u0400-\u04FF]/, ko: /[\uAC00-\uD7AF]/, ar: /[\u0600-\u06FF]/ };
// What stays as it is in every language: product, project and protocol names, units,
// host names, and the placeholders of a Flow card. A text that is nothing else has
// nothing to translate.
const NAMES = /Geberit|AquaClean|Apple Home|HomeKit|Mera Comfort|ESPHome|ESP32-S3|ESP32|Bluetooth|proxy|bridge|Homey|Native API|dBm|[\w-]+(?:\.[\w-]+)+|\[\[\w+\]\]|\{\{[^}]*\}\}/gi;
const isOnlyNames = (text) => !/\p{L}{4}/u.test(text.replace(NAMES, ' '));
// A translated text: not the English sentence, and in the script of its language.
function assertTranslated(language, text, source, where) {
  assert.ok(typeof text === 'string' && text.trim(), `${where}: a text`);
  assert.ok(!text.includes(EM_DASH), `${where}: an em-dash`);
  assert.ok(!SPACED_EN_DASH.test(text), `${where}: a spaced en-dash`);
  assert.ok(!/[\u0660-\u0669\u06F0-\u06F9]/.test(text), `${where}: Western digits, as everywhere else in the app`);
  if (language === 'en' || isOnlyNames(source)) return;
  if (source.length >= 25) assert.notEqual(text, source, `${where}: still the English text`);
  // A card title may be nothing but its arguments in a language ("[[movement]] [[state]]").
  if (SCRIPTS[language] && /\p{L}/u.test(text.replace(NAMES, ' '))) {
    assert.ok(SCRIPTS[language].test(text), `${where}: not written in the script of "${language}": ${text}`);
  }
}

test('the tables, the changelog and the store text hold exactly the thirteen languages', () => {
  const tables = fs.readdirSync(path.join(ROOT, 'lib', 'error-codes')).filter((name) => name.endsWith('.json')).map((name) => name.replace(/\.json$/, ''));
  assert.deepEqual(tables.sort(), [...LANGUAGES].sort(), 'lib/error-codes has one table per language');
  for (const version of versions) {
    assert.deepEqual(Object.keys(changelog[version]), [...LANGUAGES], `${version}: the thirteen languages, in the order of lib/languages.js`);
  }
  const readmes = fs.readdirSync(ROOT).filter((name) => /^README(\.[a-z]{2})?\.txt$/.test(name));
  assert.deepEqual(readmes.sort(), LANGUAGES.map(readmeOf).sort(), 'one store text per language, and no other');
  for (const language of LANGUAGES) {
    const body = read(readmeOf(language));
    assert.ok(!body.includes('\r') && body.endsWith('\n') && !body.startsWith('\uFEFF'), `${readmeOf(language)}: plain UTF-8 with LF line endings`);
  }
});

test('the app describes a fault in each of the thirteen languages, from that language\'s own table', () => {
  const { describeErrorCode, formatErrorCode, describedLanguages } = require('../lib/aquaclean-error-codes');
  assert.deepEqual([...describedLanguages()].sort(), [...LANGUAGES].sort());
  const seen = new Set();
  for (const language of LANGUAGES) {
    const table = json(tableOf(language));
    for (const hex of Object.keys(english.codes)) {
      assert.equal(describeErrorCode(parseInt(hex, 16), language), table.codes[hex], `${language} ${hex}`);
    }
    assert.equal(formatErrorCode(0, language).text, table.none, `${language}: no error`);
    assert.equal(formatErrorCode(0xFFFF, language).description, table.unknown, `${language}: an unknown code`);
    const sample = formatErrorCode(0x040B, language).text;
    assert.ok(sample.startsWith('040B: '), sample);
    assert.ok(!seen.has(sample), `${language}: the text of 040B is that of another language`);
    seen.add(sample);
  }
});

test('every boolean capability that is logged in Insights names its two states in the thirteen languages', () => {
  // Homey's Insights timeline shows these for a boolean; without them both states
  // read as the bare title.
  const { capabilities } = json('app.json');
  let checked = 0;
  for (const [id, capability] of Object.entries(capabilities)) {
    if (capability.type !== 'boolean' || !capability.insights) continue;
    for (const field of ['insightsTitleTrue', 'insightsTitleFalse']) {
      assert.ok(capability[field], `${id}.${field}`);
      assert.deepEqual(Object.keys(capability[field]).sort(), [...LANGUAGES].sort(), `${id}.${field}`);
      for (const language of LANGUAGES) assertTranslated(language, capability[field][language], capability[field].en, `${id}.${field}.${language}`);
    }
    checked += 1;
  }
  assert.ok(checked >= 9, `booleans checked: ${checked}`);
});

test('every fault text, changelog entry, store paragraph and pending message is translated, in its own script, without dashes', () => {
  const en = json('locales/en.json');
  const englishParagraphs = read('README.txt').trim().split(/\n\s*\n/);
  let checked = 0;
  for (const language of LANGUAGES) {
    const table = json(tableOf(language));
    assertTranslated(language, table.none, english.none, `${tableOf(language)} none`);
    assertTranslated(language, table.unknown, english.unknown, `${tableOf(language)} unknown`);
    for (const [hex, source] of Object.entries(english.codes)) {
      assertTranslated(language, table.codes[hex], source, `${tableOf(language)} ${hex}`);
      checked += 1;
    }
    for (const version of versions) {
      assertTranslated(language, changelog[version][language], changelog[version].en, `changelog ${version} ${language}`);
      checked += 1;
    }
    const paragraphs = read(readmeOf(language)).trim().split(/\n\s*\n/);
    assert.equal(paragraphs.length, englishParagraphs.length, readmeOf(language));
    paragraphs.forEach((paragraph, i) => assertTranslated(language, paragraph, englishParagraphs[i], `${readmeOf(language)} paragraph ${i + 1}`));
    const own = json(`locales/${language}.json`);
    for (const key of PENDING_KEYS) assertTranslated(language, at(own, key), at(en, key), `locales/${language}.json ${key}`);
    checked += paragraphs.length + PENDING_KEYS.length;
  }
  // 149 fault texts, the changelog entries, the two paragraphs of the store text, the pending keys.
  assert.ok(checked >= LANGUAGES.length * (149 + versions.length + 2 + PENDING_KEYS.length), `texts checked: ${checked}`);
});

test('no message of a locale file is left in English or in the wrong script', () => {
  const flatten = (object, prefix = '', out = {}) => {
    for (const [key, value] of Object.entries(object)) {
      if (value && typeof value === 'object') flatten(value, `${prefix}${key}.`, out);
      else out[`${prefix}${key}`] = value;
    }
    return out;
  };
  const en = flatten(json('locales/en.json'));
  assert.ok(Object.keys(en).length > 190, `keys in locales/en.json: ${Object.keys(en).length}`);
  for (const language of LANGUAGES) {
    const own = flatten(json(`locales/${language}.json`));
    assert.deepEqual(Object.keys(own).sort(), Object.keys(en).sort(), `locales/${language}.json has the keys of en.json`);
    for (const [key, source] of Object.entries(en)) assertTranslated(language, own[key], source, `locales/${language}.json ${key}`);
  }
});

// Every { en: ..., xx: ... } object of the manifest: titles, hints, labels, units, enum
// values, Flow card texts, setting texts, the app's name, description and tags.
function manifestTexts() {
  const found = [];
  (function walk(node, where) {
    if (Array.isArray(node)) { node.forEach((value, i) => walk(value, `${where}[${value && value.id ? value.id : i}]`)); return; }
    if (!node || typeof node !== 'object') return;
    const keys = Object.keys(node);
    if (keys.includes('en') && keys.every((key) => /^[a-z]{2}$/.test(key))) { found.push({ where, texts: node }); return; }
    for (const [key, value] of Object.entries(node)) walk(value, `${where}.${key}`);
  })(json('app.json'), 'app.json');
  return found;
}

test('every text of app.json is in all thirteen languages, with the arguments of the English, without dashes', () => {
  const found = manifestTexts();
  assert.ok(found.length > 440, `texts found in app.json: ${found.length}`);
  for (const where of ['app.json.name', 'app.json.description', 'app.json.tags']) {
    assert.ok(found.some((entry) => entry.where === where), `${where} is checked`);
  }
  const tokens = (text, pattern) => (text.match(pattern) || []).sort().join(' ');
  for (const { where, texts } of found) {
    for (const language of Object.keys(texts)) assert.ok(LANGUAGES.includes(language), `${where}: ${language} is not a language of Homey`);
    if (Array.isArray(texts.en)) {
      // The search words of the store listing.
      for (const language of LANGUAGES) {
        assert.ok(Array.isArray(texts[language]) && texts[language].length >= texts.en.length - 1, `${where}: ${language}`);
        for (const word of texts[language]) assert.ok(typeof word === 'string' && word.trim() && !word.includes(EM_DASH), `${where} ${language}: ${word}`);
      }
      continue;
    }
    assert.equal(typeof texts.en, 'string', where);
    // A bare number (the "0" shown in an empty number field) is the same everywhere.
    if (!/\p{L}/u.test(texts.en)) continue;
    for (const language of LANGUAGES) {
      const text = texts[language];
      assertTranslated(language, text, texts.en, `${where} ${language}`);
      assert.equal(tokens(text, /\[\[\w+\]\]/g), tokens(texts.en, /\[\[\w+\]\]/g), `${where} ${language}: the [[arguments]] of the English`);
      assert.equal(tokens(text, /\{\{\s*\w+\s*\}\}/g), tokens(texts.en, /\{\{\s*\w+\s*\}\}/g), `${where} ${language}: the {{placeholders}} of the English`);
      assert.equal((text.match(/!\{\{[^}]*\|[^}]*\}\}/g) || []).length, (texts.en.match(/!\{\{[^}]*\|[^}]*\}\}/g) || []).length, `${where} ${language}: the !{{is|is not}} of the English`);
    }
  }
});

test('Danish says douche, not the Norwegian dusj', () => {
  // The Danish texts this app wrote itself carried the Norwegian word beside the
  // firmware's own Danish ("Douche", "Ladydouche"). One word for one thing.
  const danish = [read('locales/da.json'), read('README.da.txt'), read(tableOf('da'))];
  for (const version of versions) danish.push(changelog[version].da);
  for (const { texts } of manifestTexts()) danish.push([].concat(texts.da || []).join(' '));
  for (const text of danish) assert.ok(!/dusj/i.test(text), text.slice(Math.max(0, text.search(/dusj/i) - 40), text.search(/dusj/i) + 40));
});
