'use strict';

// Generates the bridge driver's capabilities in app.json from lib/bridge-entities.js
// (the single source of truth for the ESP32-bridge path by Barry Loewer).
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

const fs = require('fs');
const path = require('path');
const { SPECS } = require('../lib/bridge-entities');

const APP_JSON = path.join(__dirname, '..', 'app.json');

function iconPath(spec) {
  return spec.icon ? `/assets/capabilities/${spec.icon}` : undefined;
}

function buildCapability(spec) {
  const c = { type: 'boolean', title: spec.title };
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
        values: (spec.options || []).map((o) => ({ id: o, title: { en: o, no: o } })),
      });
      break;
    case 'binsensor':
      Object.assign(c, { type: 'boolean', getable: true, setable: false, uiComponent: 'sensor', insights: true });
      break;
    case 'numsensor':
      Object.assign(c, { type: 'number', getable: true, setable: false, uiComponent: 'sensor', insights: true, decimals: 0 });
      if (spec.unit) c.units = spec.unit;
      break;
    case 'textsensor':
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
    generated[spec.cap] = buildCapability(spec);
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
