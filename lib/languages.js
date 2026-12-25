'use strict';

// The languages a Homey user can choose, and how this app picks a text for one.
//
// Homey reports its language as a two-letter code (homey.i18n.getLanguage()). The app
// has texts in all thirteen; anything that keeps its own table (the fault descriptions
// in lib/error-codes/, the timestamps on the device page) goes through here, so that
// every table falls back the same way: the user's language when the table has it,
// otherwise English. A table may therefore be incomplete without anything going blank.

const LANGUAGES = Object.freeze(['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar']);
const FALLBACK = 'en';

// How dates and times are written in each language. en-GB rather than en-US: 24-hour
// clock and day before month, which is what Homey shows elsewhere in Europe. Arabic
// keeps Western digits, like every other number the app shows (values, fault codes).
const LOCALES = Object.freeze({
  en: 'en-GB',
  no: 'nb-NO',
  nl: 'nl-NL',
  de: 'de-DE',
  fr: 'fr-FR',
  it: 'it-IT',
  es: 'es-ES',
  pl: 'pl-PL',
  da: 'da-DK',
  sv: 'sv-SE',
  ru: 'ru-RU',
  ko: 'ko-KR',
  ar: 'ar-u-nu-latn',
});

// Homey says "no"; a browser or a locale string says "nb" or "nn".
const ALIASES = Object.freeze({ nb: 'no', nn: 'no' });

/** One of LANGUAGES for whatever Homey (or a locale string such as "de-DE") says; English otherwise. */
function normalizeLanguage(value) {
  const code = String(value === null || value === undefined ? '' : value).trim().toLowerCase().split(/[-_]/)[0];
  const language = ALIASES[code] || code;
  return LANGUAGES.includes(language) ? language : FALLBACK;
}

/** The language of a Homey, as one of LANGUAGES. English when Homey cannot say. */
function languageOf(homey) {
  try {
    if (homey && homey.i18n && typeof homey.i18n.getLanguage === 'function') {
      return normalizeLanguage(homey.i18n.getLanguage());
    }
  } catch (error) {
    // English below.
  }
  return FALLBACK;
}

/** The date and time locale of a language. */
function localeOf(language) {
  return LOCALES[normalizeLanguage(language)];
}

/**
 * The text of a { en, no, ... } object in a language: that language when the object has
 * it, else English. undefined for an object with neither.
 */
function pick(texts, language) {
  if (!texts || typeof texts !== 'object') return undefined;
  const own = texts[normalizeLanguage(language)];
  return own === undefined || own === null || own === '' ? texts[FALLBACK] : own;
}

module.exports = {
  LANGUAGES, FALLBACK, LOCALES, normalizeLanguage, languageOf, localeOf, pick,
};
