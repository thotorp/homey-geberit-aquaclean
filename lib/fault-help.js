'use strict';

// Possible causes of a fault code and what the service manual does about them.
//
// codes.json says which pairs of cause and measure belong to a code: { "040D": [["c1",
// "a1"]] }. The texts are in <language>.json, one file per Homey language, and each is
// written once however many codes use it. They are this app's own short wording after
// Geberit's maintenance manual 967.006.00.0(05), "Fault clearance by error code"; work
// on the 230 V side is always "contact service".

const fs = require('fs');
const path = require('path');
const { FALLBACK, normalizeLanguage } = require('./languages');

const DIRECTORY = path.join(__dirname, 'fault-help');
const cache = new Map();

const read = (name) => {
  if (!cache.has(name)) {
    let table = {};
    try {
      table = JSON.parse(fs.readFileSync(path.join(DIRECTORY, `${name}.json`), 'utf8'));
    } catch (error) { /* the list of faults works without */ }
    cache.set(name, table);
  }
  return cache.get(name);
};

/** [{ cause, action }] for a code as the manual writes it ("040D"); [] when it has none. */
function helpFor(hex, language) {
  const own = read(normalizeLanguage(language));
  const text = (id) => own[id] || read(FALLBACK)[id];
  return (read('codes')[hex] || [])
    .map(([cause, action]) => ({ cause: text(cause), action: text(action) }))
    .filter(({ cause, action }) => cause && action);
}

module.exports = { helpFor };
