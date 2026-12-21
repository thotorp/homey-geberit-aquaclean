#!/usr/bin/env node
'use strict';

// Generates the Flow cards of the Bridge device type.
//
// The cards, and their titles in all 13 languages, come from the Homey app that ships
// with the bridge firmware by barloew (https://github.com/barloew/geberit-aquaclean-bridge-for-esp,
// MIT): homey/lib/entities.json says which cards each firmware entity gets, and
// homey/drivers/aquaclean/driver.flow.compose.json holds the cards themselves. This tool
// keeps the cards whose entity is one of our aqc_* capabilities (lib/bridge-entities.js),
// and for this app:
//   - prefixes every card id with "bridge_" and adds the device argument
//     (filter driver_id=bridge), since our flow lives in app.json, not in a compose file;
//   - writes the condition inversion as Homey's !{{a|b}} (the source uses !{a|b});
//   - gives a capability the source has no card item for "changed"/"equals" cards built
//     from a template card of the same kind, with the source's localized entity name
//     swapped for our capability title (taken from app.json, all 13 languages);
//   - adds this app's own threshold and visit-length cards, cloned from the ESPHome
//     proxy's cards in app.json (FROM_PROXY). Re-run after changing those proxy cards.
// It replaces only the bridge_* cards in app.json, leaving the proxy's aquaclean_* cards
// alone, and writes lib/bridge-flow.json, the card -> capability map lib/bridge-flows.js
// registers its listeners from.
//
// Usage: node tools/gen-bridge-flow.js <upstream-homey-dir>
// where the directory holds lib/entities.json and drivers/aquaclean/driver.flow.compose.json
// from the upstream repo. The current cards come from commit e7167b1:
//   B=https://raw.githubusercontent.com/barloew/geberit-aquaclean-bridge-for-esp/e7167b14597675377fabc90fc60bae1c4e6f0a66/homey
//   curl --create-dirs -o up/lib/entities.json "$B/lib/entities.json"
//   curl --create-dirs -o up/drivers/aquaclean/driver.flow.compose.json "$B/drivers/aquaclean/driver.flow.compose.json"
//   node tools/gen-bridge-flow.js up
// Run tools/gen-app-json.js first if capabilities changed (this tool reads their titles).

const fs = require('fs');
const path = require('path');
const { SPECS, DERIVED_KINDS } = require('../lib/bridge-entities');

const ROOT = path.join(__dirname, '..');
const APP_JSON = path.join(ROOT, 'app.json');
const MAP_JSON = path.join(ROOT, 'lib', 'bridge-flow.json');
const PREFIX = 'bridge_';
const LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];

const TRIGGER_KINDS = new Set(['on', 'off', 'changed', 'below', 'visit']);

// This app's own cards, which the source has no equivalent of: cloned from the ESPHome
// proxy's cards in app.json (all 13 languages, hints and tokens included) and pointed at
// the bridge's capability with the same meaning. lib/bridge-flows.js knows these kinds.
const FROM_PROXY = [
  { from: 'aquaclean_visit_longer_than', id: 'visit_longer_than', kind: 'visit', cap: 'aqc_user_present' },
  { from: 'aquaclean_days_until_descaling_below', id: 'days_until_descaling_below', kind: 'below', cap: 'aqc_descaling_days' },
  { from: 'aquaclean_days_until_filter_below', id: 'days_until_filter_below', kind: 'below', cap: 'aqc_filter_days' },
];
const CONDITION_KINDS = new Set(['is_on', 'above', 'equals']);
const ACTION_KINDS = new Set(['press', 'turn_on', 'turn_off', 'toggle', 'set']);

// Template card item per spec kind, for capabilities the source has no card item for.
const TEMPLATE_BY_KIND = { textsensor: 'descaling_state' };

// Event-like sensors: the firmware publishes them on every event, even with an unchanged
// value (remote_link.cpp publishes "<button> (<state>)" on each press), so their
// "changed" card fires on every update. See lib/bridge-flows.js onState.
const EVERY_UPDATE = new Set(['aqc_remote_last_button']);

function fail(msg) {
  console.error(`gen-bridge-flow: ${msg}`);
  process.exit(1);
}

const clone = (v) => JSON.parse(JSON.stringify(v));

// Apply fn to every string in a JSON value.
function mapStrings(v, fn) {
  if (typeof v === 'string') return fn(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, fn));
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = mapStrings(x, fn);
    return out;
  }
  return v;
}

// Homey's condition inversion is !{{a|b}}; the source writes !{a|b}.
const fixInversion = (s) => s.replace(/!\{(?!\{)([^{}]*)\}/g, '!{{$1}}');

const DEVICE_ARG = { name: 'device', type: 'device', filter: 'driver_id=bridge' };

function sectionOf(kind) {
  if (TRIGGER_KINDS.has(kind)) return 'triggers';
  if (CONDITION_KINDS.has(kind)) return 'conditions';
  if (ACTION_KINDS.has(kind)) return 'actions';
  return null;
}

function main() {
  const upDir = process.argv[2];
  if (!upDir) fail('usage: node tools/gen-bridge-flow.js <upstream-homey-dir>');
  const { items } = JSON.parse(fs.readFileSync(path.join(upDir, 'lib', 'entities.json'), 'utf8'));
  const upFlow = JSON.parse(fs.readFileSync(path.join(upDir, 'drivers', 'aquaclean', 'driver.flow.compose.json'), 'utf8'));
  const upCard = new Map();
  for (const section of ['triggers', 'conditions', 'actions']) {
    for (const c of upFlow[section] || []) upCard.set(c.id, c);
  }

  const app = JSON.parse(fs.readFileSync(APP_JSON, 'utf8'));
  const specByKey = new Map(SPECS.filter((s) => s.bridgeKey).map((s) => [s.bridgeKey, s]));

  const out = { triggers: [], conditions: [], actions: [] };
  const map = [];
  const covered = new Set();
  const skippedItems = [];

  function addCard(source, id, kind, target, spec) {
    const section = sectionOf(kind);
    if (!section) fail(`unknown card kind "${kind}" (${id})`);
    const card = mapStrings(clone(source), fixInversion);
    card.id = PREFIX + id;
    const args = card.args || [];
    if (args.some((a) => a.type === 'device')) fail(`${id} already has a device argument`);
    card.args = [DEVICE_ARG, ...args];
    out[section].push(card);

    const entry = { id: card.id, kind, ...target };
    const token = (card.tokens || [])[0];
    if (token) entry.token = token.type;
    if (kind === 'changed' && target.cap && EVERY_UPDATE.has(target.cap)) entry.everyUpdate = true;
    if ((card.args || []).some((a) => a.type === 'autocomplete')) {
      if (!spec.options || !spec.options.length) fail(`${id}: autocomplete card for ${spec.cap} without options`);
      entry.options = spec.options;
    }
    map.push(entry);
  }

  // 1. The source's cards for every entity we have a capability for.
  for (const item of items) {
    let target;
    let spec;
    if (item.profiles) {
      const profiles = {};
      for (const [p, key] of Object.entries(item.profiles)) {
        const s = specByKey.get(key);
        if (s) profiles[p] = s.cap;
      }
      const n = Object.keys(profiles).length;
      if (!n) { skippedItems.push(item.id); continue; }
      if (n !== Object.keys(item.profiles).length) fail(`${item.id}: only ${n} of its profile entities are capabilities`);
      target = { profiles };
      spec = specByKey.get(Object.values(item.profiles)[0]);
      Object.values(profiles).forEach((c) => covered.add(c));
    } else {
      spec = specByKey.get(item.key);
      if (!spec) { skippedItems.push(item.id); continue; }
      // A Homey system capability (alarm_problem) already gets Homey's own Flow cards.
      if (spec.system) { skippedItems.push(`${item.id} (Homey's own ${spec.cap} cards)`); continue; }
      target = { cap: spec.cap };
      covered.add(spec.cap);
    }
    if (item.timestamp) fail(`${item.id}: timestamp items are not supported by lib/bridge-flows.js`);
    for (const kind of item.cards) {
      const source = upCard.get(`${item.id}_${kind}`);
      if (!source) fail(`source card ${item.id}_${kind} is missing`);
      addCard(source, `${item.id}_${kind}`, kind, target, spec);
    }
  }

  // 2. Capabilities the source has no card item for: build from a template card.
  for (const spec of SPECS) {
    if (covered.has(spec.cap) || DERIVED_KINDS.has(spec.kind) || spec.system) continue;
    if (!spec.bridgeKey) fail(`${spec.cap} has no bridgeKey`);
    const templateId = TEMPLATE_BY_KIND[spec.kind];
    if (!templateId) fail(`${spec.cap} (${spec.kind}) has no source card item and no template`);
    const template = items.find((i) => i.id === templateId);
    const capTitle = (app.capabilities[spec.cap] || {}).title || {};
    const missing = LANGS.filter((l) => !capTitle[l]);
    if (missing.length) fail(`${spec.cap} title lacks ${missing.join(',')}; run tools/i18n.js first`);
    // The source's localized entity name is what precedes the inversion in the template's
    // equals title (ko puts the verb last and separates the name with a colon instead).
    const eq = upCard.get(`${templateId}_equals`);
    if (!eq) fail(`template ${templateId} has no equals card to read its name from`);
    const names = {};
    for (const l of LANGS) {
      const t = eq.title && eq.title[l];
      if (typeof t !== 'string') fail(`template ${templateId}_equals lacks title.${l}`);
      const name = (l === 'ko' ? t.split(': ')[0] : t.split(' !{')[0]).trim();
      if (!name || name === t) fail(`cannot find the entity name in ${templateId}_equals title.${l}: "${t}"`);
      names[l] = name;
    }
    for (const kind of template.cards) {
      const source = upCard.get(`${templateId}_${kind}`);
      if (!source) fail(`template card ${templateId}_${kind} is missing`);
      const card = clone(source);
      for (const field of ['title', 'titleFormatted']) {
        if (!card[field]) continue;
        for (const l of LANGS) {
          const s = card[field][l];
          if (typeof s !== 'string') fail(`${templateId}_${kind}: ${field}.${l} is missing`);
          const count = s.split(names[l]).length - 1;
          if (count !== 1) fail(`${templateId}_${kind}: ${field}.${l} contains "${names[l]}" ${count} times, expected once`);
          card[field][l] = s.replace(names[l], () => capTitle[l]);
        }
      }
      addCard(card, `${spec.bridgeKey}_${kind}`, kind, { cap: spec.cap }, spec);
    }
    covered.add(spec.cap);
  }

  // 2b. This app's own cards, cloned from the proxy's.
  const proxyTriggers = (app.flow.triggers || []).filter((c) => !c.id.startsWith(PREFIX));
  for (const own of FROM_PROXY) {
    const source = proxyTriggers.find((c) => c.id === own.from);
    if (!source) fail(`proxy card ${own.from} not found in app.json`);
    const spec = SPECS.find((s) => s.cap === own.cap);
    if (!spec) fail(`${own.id}: capability ${own.cap} is not a bridge capability`);
    const card = clone(source);
    card.args = (card.args || []).filter((a) => a.type !== 'device');
    addCard(card, own.id, own.kind, { cap: own.cap }, spec);
  }

  // 3. Checks before writing.
  const ids = new Set();
  for (const section of Object.keys(out)) {
    for (const c of out[section]) {
      if (ids.has(c.id)) fail(`duplicate card id ${c.id}`);
      ids.add(c.id);
      for (const field of ['title', 'titleFormatted']) {
        if (!c[field]) continue;
        const missing = LANGS.filter((l) => typeof c[field][l] !== 'string' || !c[field][l]);
        if (missing.length) fail(`${c.id}.${field} lacks ${missing.join(',')}`);
        for (const l of LANGS) {
          if (/!\{(?!\{)/.test(c[field][l])) fail(`${c.id}.${field}.${l} has a single-brace inversion`);
          if (c[field][l].includes('\u2014')) fail(`${c.id}.${field}.${l} has an em-dash`);
        }
      }
      const named = (c.args || []).filter((a) => a.type !== 'device').map((a) => a.name);
      if (named.length && !c.titleFormatted) fail(`${c.id} has arguments but no titleFormatted`);
      for (const name of named) {
        for (const l of LANGS) {
          if (!c.titleFormatted[l].includes(`[[${name}]]`)) fail(`${c.id}.titleFormatted.${l} lacks [[${name}]]`);
        }
      }
    }
  }
  for (const section of Object.keys(out)) {
    for (const c of app.flow[section] || []) {
      if (!c.id.startsWith(PREFIX) && ids.has(c.id)) fail(`id clash with existing card ${c.id}`);
    }
  }
  const uncovered = SPECS.filter((s) => !DERIVED_KINDS.has(s.kind) && !s.system && !covered.has(s.cap)).map((s) => s.cap);
  if (uncovered.length) fail(`capabilities without cards: ${uncovered.join(', ')}`);

  // 4. Write: replace only our own cards.
  for (const section of Object.keys(out)) {
    app.flow[section] = [...(app.flow[section] || []).filter((c) => !c.id.startsWith(PREFIX)), ...out[section]];
  }
  fs.writeFileSync(APP_JSON, `${JSON.stringify(app, null, 2)}\n`);
  fs.writeFileSync(MAP_JSON, `${JSON.stringify(map, null, 2)}\n`);

  console.log(`Wrote ${out.triggers.length} triggers, ${out.conditions.length} conditions, ${out.actions.length} actions`
    + ` for ${covered.size} capabilities`);
  console.log(`Skipped ${skippedItems.length} source entities that are not capabilities of this app:`);
  console.log(`  ${skippedItems.join(', ')}`);
}

main();
