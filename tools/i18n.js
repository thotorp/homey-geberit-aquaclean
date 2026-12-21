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
// Only Homey-supported languages should be provided. en and no are left untouched.

const fs = require('fs');
const path = require('path');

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

function walkAppI18n(app, fn) {
  for (const [key, value] of Object.entries(app)) {
    if (key === 'flow' && value && typeof value === 'object') {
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

function mapLocale(node, mapFn) {
  if (typeof node === 'string') return mapFn(node);
  if (Array.isArray(node)) return node.map((v) => mapLocale(v, mapFn));
  if (node && typeof node === 'object') {
    const out = {};
    for (const k of Object.keys(node)) out[k] = mapLocale(node[k], mapFn);
    return out;
  }
  return node;
}

function doApply(inDir) {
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

  const tr = (lang, s) => {
    const v = maps[lang].get(s);
    return (v === undefined || v === null || v === '') ? s : v; // fall back to English
  };

  // 1. locales/<lang>.json
  const en = JSON.parse(fs.readFileSync(EN_LOCALE, 'utf8'));
  for (const lang of langs) {
    const localized = mapLocale(en, (s) => tr(lang, s));
    fs.writeFileSync(path.join(ROOT, 'locales', `${lang}.json`), `${JSON.stringify(localized, null, 2)}\n`);
  }

  // 2. app.json inline i18n objects/arrays. A string the translation set does not know
  //    keeps the translation it already has, rather than turning into English.
  const app = JSON.parse(fs.readFileSync(APP_JSON, 'utf8'));
  const known = (lang, s) => maps[lang].has(s) && maps[lang].get(s);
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
  fs.writeFileSync(APP_JSON, `${JSON.stringify(app, null, 2)}\n`);

  console.log(`Applied ${langs.length} languages (${langs.join(', ')}) to locales/ and app.json`);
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

module.exports = { walkAppI18n, collectAppStrings };
