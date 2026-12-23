'use strict';

// Generates the bridge driver's capabilities in app.json from lib/bridge-entities.js
// (the single source of truth for the ESP32-bridge path by barloew).
//
//   node tools/gen-app-json.js
//
// MERGE semantics: this only manages the `aqc_*` capability definitions and the
// `bridge` driver's capability list. The existing `aquaclean_*` capabilities, the
// `mera_comfort` (C3 proxy) driver, and the flow cards are left completely untouched.
// The `bridge` driver object itself (name, pairing, settings, images) is maintained by
// hand in app.json; this script only fills its `capabilities` array.
//
// Re-run after editing lib/bridge-entities.js, AFTER tools/gen-bridge-match.js (which
// writes the option lists this tool takes the titles of a "neutral" enum from) and
// BEFORE tools/gen-bridge-flow.js (which reads the capability titles written here).
// System capabilities (spec.system, e.g. alarm_problem) are added to the driver list but
// not redefined in the capabilities block. Flow-only specs (spec.flowOnly) are not
// capabilities at all and are skipped.
//
// TRANSLATIONS ARE PRESERVED: bridge-entities.js carries only en/no, but app.json also
// holds the other 11 languages of every title, description (spec.desc), unit and (for an
// enum without optionKeys) value title, written there by hand or by tools/i18n.js apply. Re-running merges those
// languages back (en/no stay the source of truth), so the generator is idempotent and
// never strips translations. If you change an English title, its translations are stale
// until they are written anew in app.json; then run this tool again, and
// tools/gen-bridge-flow.js after it, since the Insights titles and the Flow cards are
// built from the titles.
//
// Three things are written in all 13 languages here, with nothing to preserve, and are
// therefore left alone by tools/i18n.js (generatedCapabilityKeys there):
//   - a title borrowed from a proxy capability (spec.i18nFrom);
//   - the values of an enum with `optionKeys`: the firmware's own option texts
//     (lib/bridge-options.json), so the picker of a tile, the autocomplete of its Flow
//     cards and the token of its "changed" card all show one and the same word;
//   - insightsTitleTrue / insightsTitleFalse of every boolean that is logged in Insights
//     (INSIGHTS_STATE), so its timeline says more than the bare title for both states.

const fs = require('fs');
const path = require('path');
const { SPECS, isCapability } = require('../lib/bridge-entities');
const options = require('../lib/bridge-options');

const APP_JSON = path.join(__dirname, '..', 'app.json');

// How the two states of a boolean read in the Insights timeline, after the capability's
// title: "<title>: yes" for a sensor, "<title>: on" for a switch. Only words that do not
// have to agree with the title's gender (Italian and Spanish have none for on/off, so
// they say yes/no there too). French puts a space before the colon.
const LANGS = options.HOMEY_LANGS;
const perLang = (...texts) => Object.fromEntries(LANGS.map((lang, i) => [lang, texts[i]]));
// en, no, nl, de, fr, it, es, pl, da, sv, ru, ko, ar
const INSIGHTS_STATE = {
  sensor: {
    yes: perLang('yes', 'ja', 'ja', 'ja', 'oui', 'sì', 'sí', 'tak', 'ja', 'ja', 'да', '예', 'نعم'),
    no: perLang('no', 'nei', 'nee', 'nein', 'non', 'no', 'no', 'nie', 'nej', 'nej', 'нет', '아니요', 'لا'),
  },
  switch: {
    yes: perLang('on', 'på', 'aan', 'an', 'marche', 'sì', 'sí', 'wł.', 'til', 'på', 'вкл.', '켜짐', 'تشغيل'),
    no: perLang('off', 'av', 'uit', 'aus', 'arrêt', 'no', 'no', 'wył.', 'fra', 'av', 'выкл.', '꺼짐', 'إيقاف'),
  },
};
const COLON = { fr: ' : ' };

function insightsTitles(spec, title) {
  const words = INSIGHTS_STATE[spec.kind === 'binsensor' || spec.kind === 'appstate' ? 'sensor' : 'switch'];
  const of = (state) => {
    const out = {};
    for (const lang of LANGS) {
      if (typeof title[lang] !== 'string' || !title[lang]) {
        throw new Error(`${spec.cap}: title lacks ${lang}; a boolean with Insights needs its title in all 13 languages (run tools/i18n.js first)`);
      }
      out[lang] = `${title[lang]}${COLON[lang] || ': '}${words[state][lang]}`;
    }
    return out;
  };
  return { insightsTitleTrue: of('yes'), insightsTitleFalse: of('no') };
}

// The values of an enum whose option list the firmware has in every language
// (spec.optionKeys, one list): the ids are the English options, the titles the option
// in each of Homey's languages. SPECS must agree with the firmware's lists.
function listedValues(spec) {
  if (spec.optionKeys.length !== 1) throw new Error(`${spec.cap}: an enum that is not neutral takes one option list`);
  const [key] = spec.optionKeys;
  const lists = Object.fromEntries(LANGS.map((lang) => [lang, options.listIn(key, lang)]));
  const same = (a, b) => Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i]);
  if (!same(lists.en, spec.options)) {
    throw new Error(`${spec.cap}: options do not match the firmware's English list "${key}" (run tools/gen-bridge-match.js with the lang directory first)`);
  }
  if (spec.optionsNo && !same(lists.no, spec.optionsNo)) {
    throw new Error(`${spec.cap}: optionsNo does not match the firmware's Norwegian list "${key}"`);
  }
  return spec.options.map((id, i) => ({
    id,
    title: Object.fromEntries(LANGS.map((lang) => {
      if (!Array.isArray(lists[lang]) || lists[lang].length !== spec.options.length || !lists[lang][i]) {
        throw new Error(`${spec.cap}: the firmware's list "${key}" has no option ${i + 1} in ${lang}`);
      }
      return [lang, lists[lang][i]];
    })),
  }));
}

function iconPath(spec) {
  if (!spec.icon) return undefined;
  return spec.icon.startsWith('/') ? spec.icon : `/assets/capabilities/${spec.icon}`;
}

// Keep every language already present in `existing`, but let the generated en/no win.
// Returns `generated` unchanged when either side is not an i18n object.
function mergeI18n(generated, existing) {
  if (!generated || typeof generated !== 'object' || Array.isArray(generated)) return generated;
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return generated;
  return { ...existing, ...generated };
}

// The static values of an enum whose options differ per toilet model (spec.neutral): one
// value per position, titled with what that position means in each of the firmware's
// lists ("Automatic / On approach"), in all 13 languages. The device replaces them with
// the titles of the list its own toilet has (drivers/bridge/device.js).
function neutralValues(spec) {
  return spec.options.map((id, i) => {
    const title = {};
    for (const lang of options.HOMEY_LANGS) {
      const texts = [];
      for (const key of spec.optionKeys || []) {
        const list = options.listIn(key, lang);
        if (!list || list.length !== spec.options.length) throw new Error(`${spec.cap}: option list ${key} does not have ${spec.options.length} options`);
        if (!texts.includes(list[i])) texts.push(list[i]);
      }
      if (!texts.length) throw new Error(`${spec.cap}: a neutral enum needs optionKeys`);
      title[lang] = texts.join(' / ');
    }
    return { id, title };
  });
}

// borrowed: the capability named by spec.i18nFrom (a proxy capability with the same
// meaning); its title in every language is reused, so it needs no translation of its own.
function buildCapability(spec, existing, borrowed) {
  const title = borrowed && borrowed.title ? borrowed.title : existing && existing.title;
  const c = { type: 'boolean', title: mergeI18n(spec.title, title) };
  const icon = iconPath(spec);

  switch (spec.kind) {
    case 'button':
      Object.assign(c, { type: 'boolean', getable: false, setable: true, uiComponent: 'button' });
      break;
    case 'switch':
    case 'light': // an ESPHome light, of which only on/off is used
      Object.assign(c, { type: 'boolean', getable: true, setable: true, uiComponent: 'toggle', insights: true });
      break;
    case 'number':
      Object.assign(c, {
        type: 'number', getable: true, setable: true, uiComponent: 'slider', insights: true,
        min: spec.min, max: spec.max, step: spec.step || 1, decimals: 0,
      });
      break;
    case 'enum':
      Object.assign(c, {
        type: 'enum', getable: true, setable: true, uiComponent: 'picker',
        // The option id is the firmware's English option text and so the English title;
        // spec.optionsNo carries the Norwegian one. The other languages are kept.
        // eslint-disable-next-line no-nested-ternary
        values: spec.neutral ? neutralValues(spec) : spec.optionKeys ? listedValues(spec) : (spec.options || []).map((o, i) => {
          const prev = existing && Array.isArray(existing.values)
            ? existing.values.find((v) => v && v.id === o) : null;
          if (!spec.optionsNo || spec.optionsNo.length !== spec.options.length) {
            throw new Error(`${spec.cap}: optionsNo must give a Norwegian title for each of the ${spec.options.length} options`);
          }
          return { id: o, title: mergeI18n({ en: o, no: spec.optionsNo[i] }, prev && prev.title) };
        }),
      });
      break;
    case 'binsensor':
    case 'appstate': // worked out by the device, no ESPHome entity; shown like a sensor of the toilet
      Object.assign(c, { type: 'boolean', getable: true, setable: false, uiComponent: 'sensor', insights: true });
      break;
    case 'numsensor':
      Object.assign(c, { type: 'number', getable: true, setable: false, uiComponent: 'sensor', insights: true, decimals: 0 });
      if (spec.unit) c.units = mergeI18n(spec.unit, existing && existing.units);
      break;
    case 'daycount': // derived by the device, no ESPHome entity; charted like the proxy's counters
      Object.assign(c, {
        type: 'number', getable: true, setable: false, uiComponent: 'sensor', insights: true,
        chartType: 'stepLine', decimals: 0, min: 0,
      });
      break;
    case 'textsensor':
    case 'timestamp': // a moment in time, shown as a local date
    case 'time': // a writable ESPHome Time ("HH:MM"), read-only in the Homey UI (written from Flow)
    case 'text': // a writable ESPHome Text, but read-only in the Homey UI (written from Flow)
      Object.assign(c, { type: 'string', getable: true, setable: false, uiComponent: 'sensor' });
      break;
    default:
      throw new Error(`Unknown kind ${spec.kind} for ${spec.cap}`);
  }

  if (c.type === 'boolean' && c.insights) {
    Object.assign(c, insightsTitles(spec, c.title));
    if (!c.insightsTitleTrue || !c.insightsTitleFalse) throw new Error(`${spec.cap}: a boolean with Insights needs insightsTitleTrue and insightsTitleFalse`);
  }
  if (spec.desc) {
    // Like a title: en/no from the spec, the other languages as app.json has them. A
    // description that is not in all 13 languages would show English beside a
    // translated title.
    c.desc = mergeI18n(spec.desc, existing && existing.desc);
    const missing = LANGS.filter((lang) => typeof c.desc[lang] !== 'string' || !c.desc[lang]);
    if (missing.length) throw new Error(`${spec.cap}: desc lacks ${missing.join(', ')}; write them in app.json first`);
  }
  if (icon) c.icon = icon;
  return c;
}

function main() {
  const app = JSON.parse(fs.readFileSync(APP_JSON, 'utf8'));
  app.capabilities = app.capabilities || {};

  const generated = {};
  const driverCaps = [];
  const missingIcons = [];

  for (const spec of SPECS.filter(isCapability)) {
    driverCaps.push(spec.cap);
    if (spec.system) continue; // built-in capability, not redefined
    let borrowed;
    if (spec.i18nFrom) {
      borrowed = app.capabilities[spec.i18nFrom];
      if (!borrowed) throw new Error(`${spec.cap}: i18nFrom capability ${spec.i18nFrom} not found`);
    }
    generated[spec.cap] = buildCapability(spec, app.capabilities[spec.cap], borrowed);
    if (spec.icon) {
      const abs = path.join(__dirname, '..', iconPath(spec));
      if (!fs.existsSync(abs)) missingIcons.push(spec.icon);
    }
  }

  // Merge: drop stale aqc_* caps, refresh managed ones, keep everything else (aquaclean_*).
  for (const key of Object.keys(app.capabilities)) {
    if (key.startsWith('aqc_') && !(key in generated)) delete app.capabilities[key];
  }
  Object.assign(app.capabilities, generated);

  const driver = (app.drivers || []).find((d) => d.id === 'bridge');
  if (!driver) {
    throw new Error('bridge driver not found in app.json - add the bridge driver skeleton first');
  }
  driver.capabilities = driverCaps;

  fs.writeFileSync(APP_JSON, `${JSON.stringify(app, null, 2)}\n`, 'utf8');

  const nonSystem = SPECS.filter((s) => isCapability(s) && !s.system).length;
  console.log(`Merged ${nonSystem} aqc_* capabilities (+${driverCaps.length - nonSystem} system) into app.json`);
  console.log(`Driver "bridge" now lists ${driverCaps.length} capabilities`);
  if (missingIcons.length) {
    const uniq = [...new Set(missingIcons)];
    console.log(`WARNING: ${uniq.length} referenced icon file(s) missing:`);
    console.log(`  ${uniq.join(', ')}`);
  }
}

main();
