'use strict';

// The option texts of the bridge firmware (by barloew), per build language.
//
// The firmware shows its selects and status sensors in the language it was built in:
// the orientation light mode reads "On approach", "Ved tilnærming" or "접근 시", and
// only the position in the list says which mode it is. lib/bridge-options.json
// (tools/gen-bridge-match.js) holds those lists for all 29 firmware languages, so this
// app can tell
//   - which list a select entity has (the light modes differ per toilet model), and
//     show its options in Homey's own language rather than the firmware's;
//   - where in its list the text of a status sensor is (first = idle, for descaling);
//   - which texts such a sensor can take, for the autocomplete of the Flow conditions.
// All of it works by position: a list has the same length and order in every language.

const TABLE = require('./bridge-options.json');

// Homey language -> firmware language file.
const FIRMWARE_LANG = { no: 'nb' };
const HOMEY_LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];

const langIndex = (homeyLang) => {
  const code = FIRMWARE_LANG[homeyLang] || homeyLang;
  const i = TABLE.langs.indexOf(code);
  return i >= 0 ? i : TABLE.langs.indexOf('en');
};

const norm = (v) => String(v === null || v === undefined ? '' : v).normalize('NFC').trim();
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Every list of the given option keys: [{ key, lang (index), list }]. */
function listsOf(keys) {
  const out = [];
  for (const key of keys || []) {
    const perLang = TABLE.lists[key];
    if (!perLang) continue;
    perLang.forEach((list, lang) => out.push({ key, lang, list }));
  }
  return out;
}

/**
 * Which of the firmware's lists an entity's option list is: { key, lang } (lang as an
 * index into TABLE.langs), or null when it is none of them (a newer firmware, say).
 * Several languages can share a list ("OK"...); the first is as good as any, because
 * only the key and the positions are used.
 */
function identify(keys, options) {
  if (!Array.isArray(options) || !options.length) return null;
  const mine = options.map(norm);
  const hit = listsOf(keys).find(({ list }) => same(list, mine));
  return hit ? { key: hit.key, lang: hit.lang } : null;
}

/**
 * The titles of an entity's options in Homey's 13 languages, by position:
 * [{ en, no, ... }]. A list the table does not know keeps the firmware's own texts in
 * every language.
 */
function titlesFor(keys, options) {
  const list = Array.isArray(options) ? options.map(norm) : [];
  const hit = identify(keys, list);
  return list.map((own, i) => {
    const title = {};
    for (const lang of HOMEY_LANGS) title[lang] = hit ? TABLE.lists[hit.key][langIndex(lang)][i] : own;
    return title;
  });
}

/**
 * The positions a text has in the lists of the given keys, in any language: a Set of
 * indexes, empty when the text is in none of them.
 */
function positionsOf(keys, text) {
  const value = norm(text);
  const out = new Set();
  if (!value) return out;
  for (const { list } of listsOf(keys)) {
    const i = list.indexOf(value);
    if (i >= 0) out.add(i);
  }
  return out;
}

/**
 * The texts a status sensor with these option keys can show, for an autocomplete:
 * the lists that contain its current value (so the firmware's own language, and every
 * model variant of the list in it), or without a value those in Homey's language and
 * in English. In list order, without repeats and without empty texts.
 * first: take only that many texts from the start of each list (the "no error" text of
 * the last-error sensor, whose other texts are parts of a message, not values).
 * langs: the languages (indexes) the firmware is known to speak, from languagesOf();
 * with them nothing has to be guessed from the value, which matters for a text like
 * "OK" that is the same in many languages.
 */
function candidates(keys, current, homeyLang = 'en', { first = Infinity, langs: known = null } = {}) {
  const all = listsOf(keys);
  const value = norm(current);
  const inList = ({ list }) => list.slice(0, first).includes(value);
  let lists = value ? all.filter(inList) : [];
  if (Array.isArray(known) && known.length) {
    lists = all.filter((l) => known.includes(l.lang));
  } else if (lists.length) {
    // The same text in several languages ("OK"): keep to the languages that have it.
    const langs = new Set(lists.map((l) => l.lang));
    lists = all.filter((l) => langs.has(l.lang));
  } else {
    const langs = new Set([langIndex(homeyLang), langIndex('en')]);
    lists = all.filter((l) => langs.has(l.lang));
    // Homey's language first.
    lists.sort((a, b) => (a.lang === langIndex(homeyLang) ? 0 : 1) - (b.lang === langIndex(homeyLang) ? 0 : 1));
  }
  const out = [];
  if (value) out.push(value);
  for (const { list } of lists) {
    for (const option of list.slice(0, first)) if (option && !out.includes(option)) out.push(option);
  }
  return out;
}

/**
 * The languages (indexes into TABLE.langs) a bridge may be built in, from the names of
 * its sub-devices: names is { session, toilet }, either may be missing. [] when no name
 * is given or none is known (a firmware built with sub_devices: false has no sub-devices).
 */
function languagesOf(names) {
  const given = Object.entries(names || {})
    .map(([group, name]) => [TABLE.devices[group], norm(name)])
    .filter(([perLang, name]) => Array.isArray(perLang) && name);
  if (!given.length) return [];
  return TABLE.langs.map((code, i) => i).filter((i) => given.every(([perLang, name]) => perLang[i] === name));
}

/** The list of a key in one Homey language (English when the language is unknown). */
function listIn(key, homeyLang = 'en') {
  const perLang = TABLE.lists[key];
  return perLang ? perLang[langIndex(homeyLang)] : null;
}

module.exports = {
  TABLE, HOMEY_LANGS, identify, titlesFor, positionsOf, candidates, languagesOf, listIn, listsOf,
};
