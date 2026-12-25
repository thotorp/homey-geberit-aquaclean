'use strict';

// Every error code from the official Geberit AquaClean Mera service manual,
// 967.008.00.0(04) (05-2023), sections "Tableaux des codes erreur". The manual
// displays codes as four hex digits (040B, 050F) and so does the remote
// control's display: the app shows the same format so a code can be compared
// against Geberit's own screens without conversion.
//
// The toilet reports the code as a plain number over BLE (system parameter 6):
// 0x040B arrives as 1035. formatErrorCode() turns that number back into the
// manual's notation and attaches the manual's description of what is wrong.
//
// Verified live: LAST_ERROR read 1035 while the Geberit app showed 040B for
// the same fault (2026-08-18, spray arm drive on a Mera Comfort).
//
// Descriptions name the functional module and the fault. Causes and repair
// measures stay in the manual and docs/ERROR_CODES.md: the app answers
// "what is wrong", not "how to repair it".
//
// The texts live in lib/error-codes/<language>.json, one file per Homey language:
//     { "none": "No error", "unknown": "Unknown error ...", "codes": { "040B": "..." } }
// en.json is the reference and defines which codes exist. A language whose file is
// missing, or a code its file leaves out, reads in English. The first two digits of a
// code name the module:
//     01 main control        06 dryer module            0B proximity sensor (Mera Comfort)
//     03 odour extraction    07 hot water production    0C orientation light (Mera Comfort)
//     04 shower unit         08 seat heating            0D interface module
//     05 lid lever           09 lateral control panel   0E dryer assembly (2020)
//                            0A user detection          0F instantaneous water heater
// The manual prints the code of one 0Axx row as a second "0A01"; the row itself
// ("Capteur / Détection permanente") follows the x08 pattern every other module uses,
// so it is mapped to 0A08. Whichever number the device actually reports, both answers
// are sensible.

const fs = require('fs');
const path = require('path');
const { LANGUAGES, FALLBACK, normalizeLanguage } = require('./languages');

const DIRECTORY = path.join(__dirname, 'error-codes');

// The manual's notation: four uppercase hex digits.
const toHex = code => Number(code).toString(16).toUpperCase().padStart(4, '0');

const readTable = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/**
 * Reads the tables of a directory. English is required. Every other language is used
 * when its file is there and can be read: a damaged translation must not stop the app,
 * it only reads in English (test/i18n-complete.test.js is what reports it).
 */
function loadCatalog(directory = DIRECTORY) {
  const tables = { [FALLBACK]: readTable(path.join(directory, `${FALLBACK}.json`)) };
  for (const language of LANGUAGES) {
    if (language === FALLBACK) continue;
    const file = path.join(directory, `${language}.json`);
    try {
      if (!fs.existsSync(file)) continue;
      const table = readTable(file);
      if (table && typeof table === 'object') tables[language] = table;
    } catch (error) {
      // English for this language.
    }
  }

  // CODES[1035] = { en: '...', no: '...', ... }: every language that describes the code.
  const CODES = {};
  for (const hex of Object.keys(tables[FALLBACK].codes)) {
    const entry = {};
    for (const [language, table] of Object.entries(tables)) {
      const text = table.codes && table.codes[hex];
      if (typeof text === 'string' && text.trim()) entry[language] = text;
    }
    CODES[parseInt(hex, 16)] = Object.freeze(entry);
  }
  Object.freeze(CODES);

  const common = (key) => {
    const texts = {};
    for (const [language, table] of Object.entries(tables)) {
      if (typeof table[key] === 'string' && table[key].trim()) texts[language] = table[key];
    }
    return Object.freeze(texts);
  };
  const NO_ERROR = common('none');
  const UNKNOWN = common('unknown');

  /**
   * The text of a code in a language: that language's when it has one, else English.
   * undefined for a code the manual does not list.
   */
  const describeErrorCode = (code, language) => {
    const entry = CODES[Number(code)];
    if (!entry) return undefined;
    return entry[normalizeLanguage(language)] || entry[FALLBACK];
  };

  // language: Homey's i18n language string. A language without a text of its own
  // falls back to English, which mirrors how the rest of the app localizes.
  const formatErrorCode = (code, language) => {
    const lang = normalizeLanguage(language);
    const value = Number(code);

    if (!Number.isFinite(value)) return null;
    if (value === 0) {
      const none = NO_ERROR[lang] || NO_ERROR[FALLBACK];
      return { hex: '0000', description: none, text: none };
    }

    const hex = toHex(value);
    const description = describeErrorCode(value, lang) || UNKNOWN[lang] || UNKNOWN[FALLBACK];
    return { hex, description, text: `${hex}: ${description}` };
  };

  /** The languages that have a table of their own; the others read in English. */
  const describedLanguages = () => Object.keys(tables);

  return {
    CODES, formatErrorCode, describeErrorCode, describedLanguages,
  };
}

const catalog = loadCatalog();

module.exports = {
  CODES: catalog.CODES,
  formatErrorCode: catalog.formatErrorCode,
  describeErrorCode: catalog.describeErrorCode,
  describedLanguages: catalog.describedLanguages,
  loadCatalog,
  toHex,
};
