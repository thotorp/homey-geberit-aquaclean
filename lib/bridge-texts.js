'use strict';

// The texts the bridge firmware (by barloew) reports as values, in Homey's language.
//
// The firmware sends them in the language it was built in: "No error", "Private",
// "Nobody", "User profile 1", "Shower (pressed)". Homey shows them in its own language.
// The device keeps the firmware's text for everything it decides on (lib/bridge-faults.js,
// lib/bridge-service.js, the "changed" triggers); only what is shown goes through show().
//
// A Flow may hold a text in any language: one made before the translation says
// "No error", and Homey's language can change. So a comparison asks same(), which looks
// at what two texts stand for. A text that is not in the firmware's lists (the name a
// person gave a user profile, a text of a newer firmware) is shown and compared as it is.

const { TABLE, listIn } = require('./bridge-options');
const { faultOf } = require('./bridge-faults');
const { SPECS } = require('./bridge-entities');
const REMOTE_LABELS = (require('./bridge-flow.json').find((c) => c.labels) || {}).labels || {};

const norm = (v) => String(v === null || v === undefined ? '' : v).normalize('NFC').trim();
const fold = (v) => norm(v).toLowerCase();

// The product name in front of the model: a tile has room for about 17 characters, and
// "AquaClean Mera Comfort" was cut off.
const MODEL_PREFIX = /^AquaClean\s+(?=\S)/i;

/** text (folded) -> the ids "<key>:<position>" it has in the given lists, in any language. */
function indexOf(keys) {
  const index = new Map();
  for (const key of keys) {
    for (const list of TABLE.lists[key] || []) {
      list.forEach((option, i) => {
        if (!option) return;
        const at = fold(option);
        if (!index.has(at)) index.set(at, new Set());
        index.get(at).add(`${key}:${i}`);
      });
    }
  }
  return index;
}

/** The texts of plain option lists: a status, or who is seated. */
function listed(keys) {
  const index = indexOf(keys);
  return {
    ids: (text) => index.get(fold(text)) || new Set(),
    show(text, language) {
      const [id] = this.ids(text);
      if (!id) return null;
      const [key, i] = id.split(':');
      return listIn(key, language)[Number(i)] || null;
    },
  };
}

/** "No error", or "Error code 040B (Shower unit)". */
const fault = {
  ids(text) {
    // What a person types in a Flow need not have the capitals of the firmware.
    if ((this.modules.get(fold(text)) || new Set()).has('last_error_text:0')) return new Set(['fault:0']);
    const found = faultOf(text) || faultOf(norm(text).toUpperCase());
    return new Set(found ? [`fault:${found.code}`] : []);
  },
  modules: indexOf(['last_error_text']),
  show(text, language) {
    const found = faultOf(text);
    if (!found) return null;
    const words = listIn('last_error_text', language);
    if (!found.present) return words[0];
    const hex = found.code.toString(16).toUpperCase().padStart(4, '0');
    const own = /\(([^()]*)\)\s*$/.exec(norm(text));
    if (!own) return `${words[1]} ${hex}`;
    const [id] = this.modules.get(fold(own[1])) || [];
    return `${words[1]} ${hex} (${(id && words[Number(id.split(':')[1])]) || own[1]})`;
  },
};

// "Shower (pressed)": a key of the remote control and what was done with it. The keys
// are named as in the Flow card of the remote control, so the showers have the same
// names everywhere in the app. The firmware calls the dryer key "Dryer" in one version
// and "Warm-air dryer" in another: button_dryer has the second name.
const remote = {
  keys: indexOf(['buttons', 'button_dryer']),
  states: indexOf(['button_states']),
  labels: new Map(),
  parse(text) {
    const m = /^(.*\S)\s*\(([^()]*)\)$/.exec(norm(text));
    if (!m) return null;
    const [state] = this.states.get(fold(m[2])) || [];
    if (!state) return null;
    const name = fold(m[1]);
    const [id] = this.keys.get(name) || [];
    let key = null;
    if (id) key = id.startsWith('button_dryer:') ? 'dryer' : TABLE.button_keys[Number(id.split(':')[1])];
    else key = this.labels.get(name) || null;
    return key ? { key, state: Number(state.split(':')[1]) } : null;
  },
  ids(text) {
    const press = this.parse(text);
    return new Set(press ? [`${press.key}:${press.state}`] : []);
  },
  show(text, language) {
    const press = this.parse(text);
    if (!press) return null;
    const label = REMOTE_LABELS[press.key] || {};
    const name = label[language] || listIn('buttons', language)[TABLE.button_keys.indexOf(press.key)];
    return `${name} (${listIn('button_states', language)[press.state]})`;
  },
};
for (const key of TABLE.button_keys) {
  for (const label of Object.values(REMOTE_LABELS[key] || {})) remote.labels.set(fold(label), key);
}

const model = {
  ids: (text) => new Set([fold(norm(text).replace(MODEL_PREFIX, ''))]),
  show: (text) => norm(text).replace(MODEL_PREFIX, ''),
};

const seated = listed(['nobody', 'user_profiles']);
const TEXTS = new Map([
  ['aqc_model', model],
  ['aqc_last_error', fault],
  ['aqc_recognized_user', seated],
  ['aqc_active_user', seated],
  ['aqc_remote_last_button', remote],
]);
for (const spec of SPECS) {
  if (spec.kind === 'textsensor' && spec.optionKeys) TEXTS.set(spec.cap, listed(spec.optionKeys));
}

/** How the text of a capability is shown in a Homey language; the text itself when it is not a known one. */
function show(cap, text, language = 'en') {
  const texts = typeof text === 'string' && text !== '' ? TEXTS.get(cap) : null;
  return (texts && texts.show(text, language)) || text;
}

/** Whether two texts of a capability stand for the same, whatever language each is in. */
function same(cap, a, b) {
  if (fold(a) === fold(b)) return true;
  const texts = TEXTS.get(cap);
  if (!texts) return false;
  const ids = texts.ids(b);
  return [...texts.ids(a)].some((id) => ids.has(id));
}

module.exports = { show, same, TEXTS };
