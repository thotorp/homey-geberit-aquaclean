'use strict';

// The repair view "Guides": which of Geberit's manuals it links to, and the view itself.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { guidesFor, MANUALS, MODEL_OF } = require('../lib/manuals');
const { LANGUAGES } = require('../lib/languages');
const { MODEL_TILES } = require('../drivers/mera_comfort/tiles');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
const MERA_COMFORT = '146.21x.xx.1';

test('the manuals are in the language of the app, or in English where Geberit has none', () => {
  const url = (article, language, id) => (guidesFor(article, language).find(guide => guide.id === id) || {}).url;
  const { use, maintenance } = MANUALS.meraComfort;
  for (const language of LANGUAGES) {
    for (const [id, editions] of [['use', use], ['maintenance', maintenance]]) {
      assert.equal(url(MERA_COMFORT, language, id), `https://cdn.data.geberit.com/documents/${editions[language] || editions.en}.pdf`);
    }
  }
  // Only these get the English one on a Mera Comfort.
  assert.deepEqual(LANGUAGES.filter(l => !use[l]).sort(), ['ar', 'ko']);
  assert.deepEqual(LANGUAGES.filter(l => !maintenance[l]).sort(), ['ar', 'ko', 'sv']);
  assert.notEqual(use.no, use.en);
  assert.equal(url(MERA_COMFORT, 'no', 'parts'), 'https://catalog.geberit.no/');
  assert.equal(url(MERA_COMFORT, 'de', 'parts'), 'https://catalog.geberit.com/');
});

test('every model has its own manuals, and an unknown one the spare parts only', () => {
  const ids = article => guidesFor(article, 'en').map(guide => guide.id);
  for (const [prefix, model] of Object.entries(MODEL_OF)) {
    assert.match(prefix, /^146\.\d\d$/);
    assert.ok(MANUALS[model].use.en, model);
    assert.deepEqual(ids(`${prefix}0.00.1`), ['use', ...(MANUALS[model].maintenance ? ['maintenance'] : []), 'parts']);
  }
  assert.deepEqual(Object.keys(MANUALS).sort(), [...new Set(Object.values(MODEL_OF))].sort());
  // The articles the tiles know are known here as well.
  for (const { models } of Object.values(MODEL_TILES)) for (const prefix of models) assert.ok(MODEL_OF[prefix], prefix);
  for (const unknown of [null, undefined, '', '999.99']) assert.deepEqual(ids(unknown), ['parts']);
  for (const editions of Object.values(MANUALS).flatMap(Object.values)) {
    for (const [language, number] of Object.entries(editions)) {
      assert.ok(LANGUAGES.includes(language), language);
      assert.match(number, /^\d{3}\.\d{3}\.00\.0_\d\d$/);
    }
  }
});

test('the view is reached from Maintenance, and has its texts in every language', () => {
  const view = read('drivers/mera_comfort/repair/guides.html');
  for (const driver of ['mera_comfort']) {
    // From the Maintenance view, from the status right after the way to the fault log, and from the log.
    assert.match(read(`drivers/${driver}/repair/calibrate_lid.html`), /showView\('guides'\)/);
    const status = read(`drivers/${driver}/repair/error_status.html`);
    assert.match(status, /showView\('guides'\)/);
    assert.match(read(`drivers/${driver}/repair/fault_log.html`), /\$\('log-guides'\)\.addEventListener\('click', \(\) => Homey\.showView\('guides'\)\)/);
    assert.match(status, /to-log"[\s\S]*?<\/button>\s*<button id="(aqs-)?to-guides"/);
  }
  const english = JSON.parse(read('locales/en.json')).repair.guides;
  for (const language of LANGUAGES) {
    const texts = JSON.parse(read(`locales/${language}.json`)).repair.guides;
    assert.deepEqual(Object.keys(texts).sort(), ['maintenance', 'parts', 'title', 'use', 'web']);
    if (language !== 'en') assert.notEqual(texts.web, english.web, language);
  }
  for (const [, key, text] of view.matchAll(/'repair\.guides\.(\w+)': '([^']+)'/g)) assert.equal(text, english[key]);
});
