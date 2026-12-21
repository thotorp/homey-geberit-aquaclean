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
// Re-run after editing lib/bridge-entities.js. System capabilities (spec.system, e.g.
// alarm_problem) are added to the driver list but not redefined in the capabilities block.
//
// TRANSLATIONS ARE PRESERVED: bridge-entities.js carries only en/no, but app.json also
// holds the 11 languages that tools/i18n.js apply injected. Re-running merges those extra
// languages back onto each title/unit/enum-value (en/no stay the source of truth), so the
// generator is idempotent and never strips translations. If you change an English string,
// its stale translations carry over until you re-run tools/i18n.js apply to refresh them.

const fs = require('fs');
const path = require('path');
const { SPECS } = require('../lib/bridge-entities');

const APP_JSON = path.join(__dirname, '..', 'app.json');

function iconPath(spec) {
  return spec.icon ? `/assets/capabilities/${spec.icon}` : undefined;
}

// Keep every language already present in `existing`, but let the generated en/no win.
// Returns `generated` unchanged when either side is not an i18n object.
function mergeI18n(generated, existing) {
  if (!generated || typeof generated !== 'object' || Array.isArray(generated)) return generated;
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return generated;
  return { ...existing, ...generated };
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
        values: (spec.options || []).map((o) => {
          const prev = existing && Array.isArray(existing.values)
            ? existing.values.find((v) => v && v.id === o) : null;
          return { id: o, title: mergeI18n({ en: o, no: o }, prev && prev.title) };
        }),
      });
      break;
    case 'binsensor':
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
    case 'text': // a writable ESPHome Text, but read-only in the Homey UI (written from Flow)
      Object.assign(c, { type: 'string', getable: true, setable: false, uiComponent: 'sensor' });
      break;
    default:
      throw new Error(`Unknown kind ${spec.kind} for ${spec.cap}`);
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

  for (const spec of SPECS) {
    driverCaps.push(spec.cap);
    if (spec.system) continue; // built-in capability, not redefined
    let borrowed;
    if (spec.i18nFrom) {
      borrowed = app.capabilities[spec.i18nFrom];
      if (!borrowed) throw new Error(`${spec.cap}: i18nFrom capability ${spec.i18nFrom} not found`);
    }
    generated[spec.cap] = buildCapability(spec, app.capabilities[spec.cap], borrowed);
    if (spec.icon) {
      const abs = path.join(__dirname, '..', 'assets', 'capabilities', spec.icon);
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

  const nonSystem = SPECS.filter((s) => !s.system).length;
  console.log(`Merged ${nonSystem} aqc_* capabilities (+${SPECS.length - nonSystem} system) into app.json`);
  console.log(`Driver "bridge" now lists ${driverCaps.length} capabilities`);
  if (missingIcons.length) {
    const uniq = [...new Set(missingIcons)];
    console.log(`WARNING: ${uniq.length} referenced icon file(s) missing in assets/capabilities/:`);
    console.log(`  ${uniq.join(', ')}`);
  }
}

main();
