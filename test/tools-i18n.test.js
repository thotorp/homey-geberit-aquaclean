'use strict';

// tools/i18n.js apply, on a copy of the app. A translation set is normally a partial
// one: most of the bridge, repair and settings texts were translated outside any set.
// Applying one must add to locales/<lang>.json and app.json, never turn what it does not
// mention back into English.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { doApply } = require('../tools/i18n');

const ROOT = path.join(__dirname, '..');
const LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];

const leaves = (node, prefix = '', out = {}) => {
  if (typeof node === 'string') out[prefix] = node;
  else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) leaves(v, prefix ? `${prefix}.${k}` : k, out);
  return out;
};
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** A copy of app.json and locales/ in a temp directory, and a translation set beside it. */
function workspace(t, strings, translations) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aquaclean-i18n-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'app');
  fs.mkdirSync(path.join(root, 'locales'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'app.json'), path.join(root, 'app.json'));
  for (const lang of LANGS) fs.copyFileSync(path.join(ROOT, 'locales', `${lang}.json`), path.join(root, 'locales', `${lang}.json`));
  const set = path.join(dir, 'set');
  fs.mkdirSync(path.join(set, 'translations'), { recursive: true });
  fs.writeFileSync(path.join(set, 'strings.json'), JSON.stringify(strings));
  for (const [lang, list] of Object.entries(translations)) fs.writeFileSync(path.join(set, 'translations', `${lang}.json`), JSON.stringify(list));
  return { root, set };
}

test('a translation set of one string changes that string and nothing else in a locale file', (t) => {
  const en = readJson(path.join(ROOT, 'locales', 'en.json'));
  const english = en.error.unreachable;
  const { root, set } = workspace(t, [english], { de: ['Der AquaClean ist nicht erreichbar (Test).'], ko: ['AquaClean에 연결할 수 없습니다(테스트).'] });
  const log = [];
  doApply(set, { root, log: (line) => log.push(line) });

  for (const lang of ['de', 'ko']) {
    const before = leaves(readJson(path.join(ROOT, 'locales', `${lang}.json`)));
    const after = leaves(readJson(path.join(root, 'locales', `${lang}.json`)));
    assert.deepEqual(Object.keys(after), Object.keys(leaves(en)), `${lang}: the keys and the order of the English file`);
    const changed = Object.keys(after).filter((key) => after[key] !== before[key]);
    const expected = Object.keys(leaves(en)).filter((key) => leaves(en)[key] === english);
    assert.deepEqual(changed, expected, `${lang}: only the keys whose English text is in the set`);
    assert.ok(changed.includes('error.unreachable'));
    // What used to happen: every key outside the set became its English text.
    const english11 = Object.keys(after).filter((key) => after[key] === leaves(en)[key]).length;
    const englishBefore = Object.keys(before).filter((key) => before[key] === leaves(en)[key]).length;
    assert.ok(english11 <= englishBefore, `${lang}: ${english11} strings equal to English after, ${englishBefore} before`);
  }
  assert.equal(readJson(path.join(root, 'locales', 'de.json')).error.unreachable, 'Der AquaClean ist nicht erreichbar (Test).');
  // The languages the set does not have are not touched at all, and app.json keeps
  // every translation the set does not mention.
  for (const lang of ['no', 'fr', 'ar']) {
    assert.equal(fs.readFileSync(path.join(root, 'locales', `${lang}.json`), 'utf8'), fs.readFileSync(path.join(ROOT, 'locales', `${lang}.json`), 'utf8'), lang);
  }
  assert.deepEqual(readJson(path.join(root, 'app.json')), readJson(path.join(ROOT, 'app.json')));
  assert.ok(log.some((line) => /^locales\/de\.json: \d+ from the translation set, \d+ kept as they were, 0 new keys left in English$/.test(line)), log.join('\n'));
});

test('a key that is new in a language gets the English text, and the tool says so', (t) => {
  const { root, set } = workspace(t, ['Entirely new text'], { de: ['Ganz neuer Text'] });
  const enFile = path.join(root, 'locales', 'en.json');
  const en = readJson(enFile);
  en.error.brand_new = 'Entirely new text';
  en.error.not_in_the_set = 'A text nobody has translated yet';
  fs.writeFileSync(enFile, JSON.stringify(en, null, 2));
  const log = [];
  doApply(set, { root, log: (line) => log.push(line) });
  const de = readJson(path.join(root, 'locales', 'de.json'));
  assert.equal(de.error.brand_new, 'Ganz neuer Text');
  assert.equal(de.error.not_in_the_set, 'A text nobody has translated yet');
  assert.equal(de.error.unreachable, readJson(path.join(ROOT, 'locales', 'de.json')).error.unreachable);
  assert.ok(log.some((line) => /locales\/de\.json: 1 from the translation set, \d+ kept as they were, 1 new keys left in English \(translate them\)/.test(line)), log.join('\n'));
});

// tools/gen-app-json.js writes some texts of the bridge capabilities in all 13 languages
// from other sources: the firmware's own option lists, the capability's title, a proxy
// capability. A translation set must neither be handed those nor write over them.
test('what tools/gen-app-json.js owns of a bridge capability is neither extracted nor applied', (t) => {
  const { collectAppStrings, walkAppI18n, generatedCapabilityKeys } = require('../tools/i18n');
  const app = readJson(path.join(ROOT, 'app.json'));
  assert.deepEqual(generatedCapabilityKeys('aqc_light_color'), ['insightsTitleTrue', 'insightsTitleFalse', 'values']);
  assert.deepEqual(generatedCapabilityKeys('aqc_light_activation'), ['insightsTitleTrue', 'insightsTitleFalse', 'values'], 'a neutral enum');
  assert.deepEqual(generatedCapabilityKeys('aqc_visits_today'), ['insightsTitleTrue', 'insightsTitleFalse', 'title'], 'a borrowed title');
  assert.deepEqual(generatedCapabilityKeys('aqc_user_present'), ['insightsTitleTrue', 'insightsTitleFalse']);
  assert.deepEqual(generatedCapabilityKeys('aquaclean_user_sitting'), [], 'the proxy capabilities are hand-maintained');

  // "Blue" is a colour of the proxy's settings and the first option of the bridge's
  // light colour, whose word is the firmware's.
  const blue = app.capabilities.aqc_light_color.values[0];
  assert.equal(blue.title.en, 'Blue');
  const visited = [];
  walkAppI18n(app, (obj) => visited.push(obj));
  assert.ok(!visited.includes(blue.title), 'the firmware\'s option titles are not walked');
  assert.ok(!visited.includes(app.capabilities.aqc_user_present.insightsTitleTrue), 'nor the Insights titles');
  assert.ok(!visited.includes(app.capabilities.aqc_visits_today.title), 'nor a borrowed title');
  assert.ok(visited.includes(app.capabilities.aqc_user_present.title), 'a bridge title is: its 11 languages are kept in app.json');
  assert.ok(visited.includes(app.capabilities.aquaclean_visits_today.title), 'the proxy capability it is borrowed from is');
  const proxyBlue = visited.filter((obj) => obj.en === 'Blue');
  assert.ok(proxyBlue.length > 0, 'the proxy has a "Blue" of its own');
  const strings = [];
  collectAppStrings(app, strings);
  assert.ok(!strings.includes(app.capabilities.aqc_user_present.insightsTitleTrue.en), 'not handed to a translator');

  const insights = app.capabilities.aqc_user_present.insightsTitleTrue.en;
  const { root, set } = workspace(t, ['Blue', insights], { da: ['Blaa (test)', 'Noget andet (test)'] });
  const log = [];
  doApply(set, { root, log: (line) => log.push(line) });
  const after = readJson(path.join(root, 'app.json'));
  assert.deepEqual(after.capabilities.aqc_light_color, app.capabilities.aqc_light_color, 'the bridge picker keeps the firmware\'s words');
  assert.deepEqual(after.capabilities.aqc_user_present, app.capabilities.aqc_user_present);
  // The same word in the Flow autocomplete, which apply never touched.
  const flowMap = readJson(path.join(ROOT, 'lib', 'bridge-flow.json'));
  const option = flowMap.find((c) => c.id === 'bridge_light_color_set').options.find((o) => o.id === 'Blue');
  assert.equal(option.name.da, after.capabilities.aqc_light_color.values[0].title.da);
  // The proxy's own "Blue" did get the translation.
  let applied = 0;
  walkAppI18n(after, (obj) => { if (obj.en === 'Blue') { assert.equal(obj.da, 'Blaa (test)'); applied += 1; } });
  assert.equal(applied, proxyBlue.length);
  assert.ok(log.some((line) => /tools\/gen-app-json\.js\s+and then\s+node tools\/gen-bridge-flow\.js/.test(line)), 'the tool says what to run next');
  // Everything else of app.json is as it was, apart from those strings.
  for (const key of Object.keys(app.capabilities)) {
    if (key.startsWith('aqc_')) assert.deepEqual(after.capabilities[key], app.capabilities[key], key);
  }
});
