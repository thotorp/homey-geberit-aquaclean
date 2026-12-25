'use strict';

// 1.14.1 ships the proxy app in all thirteen Homey languages, with links to the
// renamed GitHub account and without the bridge device type.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { LANGUAGES } = require('../lib/languages');

const root = path.join(__dirname, '..');
const text = file => fs.readFileSync(path.join(root, file), 'utf8');
const json = file => JSON.parse(text(file));
const tokens = s => (s.match(/\{\{[^}]*\}\}|\[\[[^\]]*\]\]/g) || [])
  .map(x => (x.includes('|') ? '{{|}}' : x)).sort();

function check(texts, where) {
  for (const l of LANGUAGES) {
    assert.ok(typeof texts[l] === 'string' && texts[l].trim(), `${where}: ${l} is missing`);
    assert.deepEqual(tokens(texts[l]), tokens(texts.en), `${where}: ${l} has other placeholders`);
    assert.ok(!texts[l].includes('\u2014'), `${where}: ${l} has an em-dash`);
  }
}

function walk(value, where, visit) {
  if (!value || typeof value !== 'object') return;
  if (typeof value.en === 'string') { visit(value, where); return; }
  for (const [key, child] of Object.entries(value)) walk(child, `${where}.${key}`, visit);
}

test('every text in app.json and the changelog is in all languages', () => {
  for (const file of ['app.json', '.homeychangelog.json']) {
    let count = 0;
    walk(json(file), file, (texts, where) => { count += 1; check(texts, where); });
    assert.ok(count > 50);
  }
});

test('every locale file has the keys and placeholders of the English one', () => {
  const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object'
    ? flat(v, `${p}${k}.`) : [[`${p}${k}`, v]]));
  const tables = Object.fromEntries(LANGUAGES.map(l => [l, Object.fromEntries(flat(json(`locales/${l}.json`)))]));
  for (const l of LANGUAGES) assert.deepEqual(Object.keys(tables[l]), Object.keys(tables.en), l);
  for (const key of Object.keys(tables.en)) {
    check(Object.fromEntries(LANGUAGES.map(l => [l, tables[l][key]])), key);
  }
});

test('every fault and the store text are in all languages', () => {
  const { CODES } = require('../lib/aquaclean-error-codes');
  for (const [code, entry] of Object.entries(CODES)) check(entry, code);
  check(Object.fromEntries(LANGUAGES.map(l => [l, text(l === 'en' ? 'README.txt' : `README.${l}.txt`)])), 'README');
});

test('no old account links, and no bridge', () => {
  const files = ['app.json', 'settings/index.html', 'drivers/mera_comfort/pair/start.html',
    ...LANGUAGES.map(l => `locales/${l}.json`),
    ...LANGUAGES.map(l => (l === 'en' ? 'README.txt' : `README.${l}.txt`))];
  for (const file of files) {
    assert.ok(!/torp93/.test(text(file)), `${file} names the old account`);
    assert.ok(!/bridge|barloew/i.test(text(file)), `${file} names the bridge`);
  }
  assert.deepEqual(json('app.json').drivers.map(d => d.id), ['mera_comfort']);
  assert.equal(json('app.json').version, json('package.json').version);
});
