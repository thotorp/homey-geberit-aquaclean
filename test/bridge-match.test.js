'use strict';

// Integrity of lib/bridge-match.json, the generated table of the firmware's entity and
// sub-device names (tools/gen-bridge-match.js), against lib/bridge-entities.js. A spec
// added without regenerating the table would silently never bind on a real bridge.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { SPECS, DERIVED_KINDS } = require('../lib/bridge-entities');
const TABLE = require('../lib/bridge-match.json');

const FILE = path.join(__dirname, '..', 'lib', 'bridge-match.json');
const targets = (name) => [].concat(TABLE.names[name] === undefined ? [] : TABLE.names[name]);
const namesOf = (index) => Object.keys(TABLE.names).filter((name) => targets(name).includes(index));

test('every firmware key a spec names is in the table, with names (re-run tools/gen-bridge-match.js)', () => {
  for (const spec of SPECS) {
    if (DERIVED_KINDS.has(spec.kind)) continue;
    for (const key of [spec.bridgeKey, ...(spec.altKeys || [])]) {
      const index = TABLE.keys.indexOf(key);
      assert.ok(index >= 0, `${spec.cap}: ${key} is not in lib/bridge-match.json`);
      // Languages often share a name ("Model", "Apple Home"), so one name can be all there is.
      assert.ok(namesOf(index).length >= 1, `${spec.cap}: ${key} has no names`);
    }
  }
});

test('the table holds nothing but the keys the specs use', () => {
  const used = new Set(SPECS.flatMap((s) => [s.bridgeKey, ...(s.altKeys || [])]).filter(Boolean));
  assert.deepEqual(TABLE.keys.filter((key) => !used.has(key)), []);
  assert.equal(new Set(TABLE.keys).size, TABLE.keys.length);
});

test('the English name of every spec leads to its own key', () => {
  for (const spec of SPECS) {
    if (DERIVED_KINDS.has(spec.kind)) continue;
    const index = TABLE.keys.indexOf(spec.bridgeKey);
    assert.ok(targets(spec.name).includes(index), `${spec.cap}: ${JSON.stringify(spec.name)} is not a name of ${spec.bridgeKey}`);
  }
});

test('groups, sub-device names and anchors are consistent', () => {
  assert.equal(TABLE.groups[0], '');
  assert.deepEqual(TABLE.groups.slice(1, 4), ['session', 'toilet', 'maintenance']);
  assert.equal(TABLE.keyGroup.length, TABLE.keys.length);
  for (const group of TABLE.keyGroup) assert.ok(TABLE.groups[group] !== undefined);
  for (const [name, group] of Object.entries(TABLE.devices)) {
    assert.ok(group >= 1 && group < TABLE.groups.length, `${name}: group ${group}`);
  }
  // Nine sub-devices in every language; some languages share a name.
  assert.ok(Object.keys(TABLE.devices).length > 200);
  assert.equal(TABLE.devices['Active session'], TABLE.groups.indexOf('session'));
  assert.equal(TABLE.devices['Aktiv økt'], TABLE.groups.indexOf('session'));
  assert.equal(TABLE.devices['Brukerprofil 4'], TABLE.groups.indexOf('profile_4'));
  for (const index of TABLE.anchorKeys) assert.ok(TABLE.keyGroup[index] > 0, `${TABLE.keys[index]} is an anchor outside a sub-device`);
  // What tells a profile apart is its signal sensor; a setting that every profile and
  // the session share can never be an anchor.
  for (let p = 1; p <= 6; p++) assert.ok(TABLE.anchorKeys.includes(TABLE.keys.indexOf(`profile_${p}_user_rssi`)));
  assert.ok(!TABLE.anchorKeys.includes(TABLE.keys.indexOf('spray_intensity')));
  assert.ok(!TABLE.anchorKeys.includes(TABLE.keys.indexOf('profile_1_user_recognized')));
});

test('a name never stands for two keys of the same group', () => {
  for (const [name, target] of Object.entries(TABLE.names)) {
    const list = [].concat(target);
    for (const index of list) assert.ok(TABLE.keys[index] !== undefined, `${name}: key ${index}`);
    const groups = list.map((index) => TABLE.keyGroup[index]);
    assert.equal(new Set(groups).size, groups.length, `${JSON.stringify(name)} is ambiguous inside a group`);
  }
});

test('the table covers the non-Latin firmware languages and stays small', () => {
  const names = Object.keys(TABLE.names).join('\n');
  for (const [script, pattern] of [
    ['Korean', /[\uac00-\ud7af]/], ['Arabic', /[\u0600-\u06ff]/], ['Cyrillic', /[\u0400-\u04ff]/],
    ['Chinese', /[\u4e00-\u9fff]/], ['Hebrew', /[\u0590-\u05ff]/],
  ]) assert.match(names, pattern, `no ${script} names`);
  // The firmware's own table is 1.2 MB; only what matching needs may ship. About 150 kB
  // of it is the capabilities, the rest the stored settings and what sets up the users.
  assert.ok(fs.statSync(FILE).size < 220 * 1024, 'lib/bridge-match.json grew past 220 kB');
});
