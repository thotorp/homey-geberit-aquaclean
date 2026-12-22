'use strict';

// Localization helper for adding languages to the app.
//
//   node tools/i18n.js extract <out-dir>
//       Writes <out-dir>/strings.json: the ordered, de-duplicated list of English
//       strings that need translating (from locales/en.json leaf values and every
//       inline i18n object/array in app.json).
//
//   node tools/i18n.js apply <in-dir>
//       Reads <in-dir>/strings.json and <in-dir>/translations/<lang>.json (each an
//       array aligned to strings.json) and:
//         - writes locales/<lang>.json mirroring locales/en.json
//         - injects <lang> into every inline i18n object/array in app.json
//       for every language present in <in-dir>/translations.
//
//       A string the translation set does not know KEEPS the translation it already
//       has, in locales/<lang>.json as in app.json. Most of the bridge, repair and
//       settings texts were translated outside any translation set, so a set is
//       normally a partial one: applying it must add to the files, never turn what it
//       does not mention back into English. Only a key that is new in a language gets
//       the English text, and the tool says how many did.
//
// Only Homey-supported languages should be provided. en and no are left untouched.
//
// What the generators own is neither extracted nor applied:
//   - the bridge_* Flow cards (tools/gen-bridge-flow.js);
//   - of the bridge's aqc_* capabilities (tools/gen-app-json.js): the Insights titles of
//     a boolean, the value titles of an enum that takes them from the firmware's own
//     option lists (optionKeys, neutral), and a title borrowed from a proxy capability
//     (i18nFrom).
// A translation written over those would be gone at the next generator run, and until
// then the picker of a tile would say one word and the autocomplete of its Flow cards
// (lib/bridge-flow.json, which apply does not touch) another.
// AFTER apply, run  node tools/gen-app-json.js  and then  node tools/gen-bridge-flow.js
// <upstream-homey-dir>: the Insights titles and the cards are built from the capability
// titles this tool may just have changed.

const fs = require('fs');
const path = require('path');

const { SPECS } = require('../lib/bridge-entities');

const ROOT = path.join(__dirname, '..');
const APP_JSON = path.join(ROOT, 'app.json');
const EN_LOCALE = path.join(ROOT, 'locales', 'en.json');

// --- collect english strings -----------------------------------------------

function collectLocaleLeaves(node, out) {
  if (typeof node === 'string') { out.push(node); return; }
  if (Array.isArray(node)) { node.forEach((v) => collectLocaleLeaves(v, out)); return; }
  if (node && typeof node === 'object') {
    for (const k of Object.keys(node)) collectLocaleLeaves(node[k], out);
  }
}

// Walk app.json, calling fn(obj) on every inline i18n object (has string "en")
// and i18n array object (has array "en"). fn may read or mutate.
function walkI18n(node, fn) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((v) => walkI18n(v, fn)); return; }
  if (typeof node.en === 'string' || (Array.isArray(node.en) && node.en.every((v) => typeof v === 'string'))) {
    fn(node);
    // Still recurse into non-language children (e.g. nothing meaningful, but safe).
    return;
  }
  for (const k of Object.keys(node)) walkI18n(node[k], fn);
}

// The Bridge device type's Flow cards (ids bridge_*) carry the bridge firmware project's
// own translations and are rewritten by tools/gen-bridge-flow.js. Leave them out of
// extract and apply, so neither re-translates nor overwrites them.
const isGeneratedBridgeCard = (card) => card && typeof card.id === 'string' && card.id.startsWith('bridge_');

// The keys of a capability definition that tools/gen-app-json.js writes in all 13
// languages from another source (see the header): never extracted, never applied.
const SPEC_BY_CAP = new Map(SPECS.map((spec) => [spec.cap, spec]));
function generatedCapabilityKeys(id) {
  if (!String(id).startsWith('aqc_')) return [];
  const spec = SPEC_BY_CAP.get(id);
  const keys = ['insightsTitleTrue', 'insightsTitleFalse'];
  if (spec && (spec.optionKeys || spec.neutral)) keys.push('values');
  if (spec && spec.i18nFrom) keys.push('title');
  return keys;
}

function walkAppI18n(app, fn) {
  for (const [key, value] of Object.entries(app)) {
    if (key === 'capabilities' && value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [id, definition] of Object.entries(value)) {
        const generated = generatedCapabilityKeys(id);
        if (!definition || typeof definition !== 'object' || !generated.length) { walkI18n(definition, fn); continue; }
        for (const [field, part] of Object.entries(definition)) {
          if (!generated.includes(field)) walkI18n(part, fn);
        }
      }
    } else if (key === 'flow' && value && typeof value === 'object') {
      for (const section of Object.values(value)) {
        if (Array.isArray(section)) section.filter((c) => !isGeneratedBridgeCard(c)).forEach((c) => walkI18n(c, fn));
        else walkI18n(section, fn);
      }
    } else {
      walkI18n(value, fn);
    }
  }
}

function collectAppStrings(app, out) {
  walkAppI18n(app, (obj) => {
    if (Array.isArray(obj.en)) obj.en.forEach((s) => out.push(s));
    else out.push(obj.en);
  });
}

function uniqueOrdered(arr) {
  const seen = new Set();
  const out = [];
  for (const s of arr) {
    if (typeof s !== 'string') continue;
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function buildStringList() {
  const en = JSON.parse(fs.readFileSync(EN_LOCALE, 'utf8'));
  const app = JSON.parse(fs.readFileSync(APP_JSON, 'utf8'));
  const all = [];
  collectLocaleLeaves(en, all);
  collectAppStrings(app, all);
  return uniqueOrdered(all);
}

// --- extract ----------------------------------------------------------------

function doExtract(outDir) {
  const strings = buildStringList();
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'strings.json'), `${JSON.stringify(strings, null, 2)}\n`);
  console.log(`Wrote ${strings.length} unique English strings to ${path.join(outDir, 'strings.json')}`);
}

// --- apply ------------------------------------------------------------------

// locales/en.json walked together with what locales/<lang>.json holds now. The result
// has the keys and the order of the English file. Per string: the translation of the
// set when it has one, else the string the language already has for that key, else the
// English text. counts: { translated, kept, english }.
function mergeLocale(enNode, existing, translate, counts) {
  if (typeof enNode === 'string') {
    const translated = translate(enNode);
    if (translated) { counts.translated += 1; return translated; }
    if (typeof existing === 'string' && existing !== '') { counts.kept += 1; return existing; }
    counts.english += 1;
    return enNode;
  }
  if (Array.isArray(enNode)) {
    const before = Array.isArray(existing) && existing.length === enNode.length ? existing : [];
    return enNode.map((v, i) => mergeLocale(v, before[i], translate, counts));
  }
  if (enNode && typeof enNode === 'object') {
    const before = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {};
    const out = {};
    for (const k of Object.keys(enNode)) out[k] = mergeLocale(enNode[k], before[k], translate, counts);
    return out;
  }
  return enNode;
}

// root: the app directory to change (the tests apply to a copy).
function doApply(inDir, { root = ROOT, log = console.log } = {}) {
  const appJson = path.join(root, 'app.json');
  const localeOf = (lang) => path.join(root, 'locales', `${lang}.json`);
  const strings = JSON.parse(fs.readFileSync(path.join(inDir, 'strings.json'), 'utf8'));
  const trDir = path.join(inDir, 'translations');
  const langs = fs.readdirSync(trDir).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));

  // Build per-language map: english -> translation.
  const maps = {};
  for (const lang of langs) {
    const arr = JSON.parse(fs.readFileSync(path.join(trDir, `${lang}.json`), 'utf8'));
    if (arr.length !== strings.length) {
      throw new Error(`${lang}: expected ${strings.length} translations, got ${arr.length}`);
    }
    const m = new Map();
    strings.forEach((s, i) => m.set(s, arr[i]));
    maps[lang] = m;
  }

  // The translation of the set for an English string, or '' when it has none.
  const known = (lang, s) => {
    const v = maps[lang].get(s);
    return typeof v === 'string' && v !== '' ? v : '';
  };

  // 1. locales/<lang>.json: a string the translation set does not know keeps the
  //    translation the file already has. It used to be rebuilt from the English file,
  //    which turned every text outside the set into English, in every language given.
  const en = JSON.parse(fs.readFileSync(localeOf('en'), 'utf8'));
  for (const lang of langs) {
    if (lang === 'en') continue; // the source itself
    const existing = fs.existsSync(localeOf(lang)) ? JSON.parse(fs.readFileSync(localeOf(lang), 'utf8')) : {};
    const counts = { translated: 0, kept: 0, english: 0 };
    const localized = mergeLocale(en, existing, (s) => known(lang, s), counts);
    fs.writeFileSync(localeOf(lang), `${JSON.stringify(localized, null, 2)}\n`);
    log(`locales/${lang}.json: ${counts.translated} from the translation set, ${counts.kept} kept as they were, `
      + `${counts.english} new keys left in English${counts.english ? ' (translate them)' : ''}`);
  }

  // 2. app.json inline i18n objects/arrays, by the same rule.
  const app = JSON.parse(fs.readFileSync(appJson, 'utf8'));
  walkAppI18n(app, (obj) => {
    for (const lang of langs) {
      if (Array.isArray(obj.en)) {
        const keep = Array.isArray(obj[lang]) && obj[lang].length === obj.en.length;
        obj[lang] = obj.en.map((s, i) => known(lang, s) || (keep ? obj[lang][i] : s));
      } else {
        obj[lang] = known(lang, obj.en) || (typeof obj[lang] === 'string' ? obj[lang] : obj.en);
      }
    }
  });
  fs.writeFileSync(appJson, `${JSON.stringify(app, null, 2)}\n`);

  log(`Applied ${langs.length} languages (${langs.join(', ')}) to locales/ and app.json`);
  log('Now run  node tools/gen-app-json.js  and then  node tools/gen-bridge-flow.js <upstream-homey-dir>:'
    + ' the Insights titles and the Flow cards of the bridge are built from the capability titles.');
}

// --- cli --------------------------------------------------------------------

if (require.main === module) {
  const [cmd, dir] = process.argv.slice(2);
  if (cmd === 'extract' && dir) doExtract(dir);
  else if (cmd === 'apply' && dir) doApply(dir);
  else {
    console.error('usage: node tools/i18n.js extract <out-dir> | apply <in-dir>');
    process.exit(1);
  }
}

module.exports = {
  walkAppI18n, collectAppStrings, doApply, mergeLocale, generatedCapabilityKeys,
};
