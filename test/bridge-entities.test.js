'use strict';

// Covers the bridge path's pure matching core (lib/entity-map.js) and the integrity
// of its single source of truth (lib/bridge-entities.js). device.js only wires these
// to Homey, so the logic that can actually be wrong lives here. Fixtures are built from
// the real SPECS so the tests follow the data instead of hardcoding object ids.

const test = require('node:test');
const assert = require('node:assert/strict');

const { DERIVED_KINDS } = require('../lib/bridge-entities');
const {
  SPECS,
  CONTROL_KINDS,
  ESP_CLASS_BY_KIND,
  matchEntities,
  groupOfSpec,
  TABLE,
} = require('../lib/entity-map');

const KNOWN_KINDS = new Set([
  'button', 'switch', 'number', 'enum', 'binsensor', 'numsensor', 'textsensor', 'text', 'daycount',
  'light', 'timestamp', 'time', 'event', 'appstate',
]);
// What the device works out itself, and no entity ever backs.
const derived = (s) => DERIVED_KINDS.has(s.kind);

// An ESPHome entity as the bridge link lists it: a class and its config.
const ent = (type, name, deviceId = 0, extra = {}) => ({ type, config: { name, deviceId, key: 1, ...extra } });

// The sub-devices of an English firmware, as DeviceInfo lists them.
const EN_DEVICES = [
  { deviceId: 10, name: 'AquaClean Toilet' },
  { deviceId: 11, name: 'Active session' },
  { deviceId: 12, name: 'Physical maintenance' },
  ...[1, 2, 3, 4, 5, 6].map((p) => ({ deviceId: 20 + p, name: `User profile ${p}` })),
];
const NB_DEVICES = [
  { deviceId: 10, name: 'AquaClean Toalett' },
  { deviceId: 11, name: 'Aktiv økt' },
  { deviceId: 12, name: 'Fysisk vedlikehold' },
  ...[1, 2, 3, 4, 5, 6].map((p) => ({ deviceId: 20 + p, name: `Brukerprofil ${p}` })),
];

const caps = (report) => Object.fromEntries(report.bound.map((b) => [b.spec.cap, b.entity]));
const spec = (cap) => SPECS.find((s) => s.cap === cap);

// --- matchEntities: the name table ---------------------------------------------

test('an English firmware with sub-devices matches by sub-device and name', () => {
  const shower = ent('Button', 'Start or stop shower', 11);
  const model = ent('TextSensor', 'Model', 10);
  const problem = ent('BinarySensor', 'Bridge problem', 0);
  const report = matchEntities([shower, model, problem], EN_DEVICES);
  assert.equal(caps(report).aqc_shower, shower);
  assert.equal(caps(report).aqc_model, model);
  assert.equal(caps(report).aqc_bridge_problem, problem);
  assert.ok(report.bound.every((b) => b.via === 'table'));
  assert.equal(report.flat, false);
});

test('a Norwegian firmware matches as well: names and sub-devices are translated', () => {
  const intensity = ent('Number', 'Strålestyrke', 11);
  const seated = ent('BinarySensor', 'Bruker registrert', 11);
  const visits = ent('Sensor', 'Toalettbesøk totalt', 10);
  const report = matchEntities([intensity, seated, visits], NB_DEVICES);
  assert.equal(caps(report).aqc_spray_intensity, intensity);
  assert.equal(caps(report).aqc_user_present, seated);
  assert.equal(caps(report).aqc_stat_users, visits);
  assert.deepEqual(report.devices.find((d) => d.deviceId === 11), {
    deviceId: 11, name: 'Aktiv økt', group: 'session', via: 'name',
  });
});

test('every name in the table finds its spec on a sub-device of its group', () => {
  const deviceOfGroup = new Map();
  for (const [name, group] of Object.entries(TABLE.devices)) if (!deviceOfGroup.has(group)) deviceOfGroup.set(group, name);
  let checked = 0;
  for (const [name, target] of Object.entries(TABLE.names)) {
    for (const index of [].concat(target)) {
      const key = TABLE.keys[index];
      const expected = SPECS.find((s) => s.bridgeKey === key || (s.altKeys || []).includes(key));
      const group = TABLE.keyGroup[index];
      const devices = group === 0 ? [] : [{ deviceId: 7, name: deviceOfGroup.get(group) }];
      // One more entity on a sub-device, so the session is not taken for a flat build.
      const other = ent('Sensor', 'something else', 99);
      const e = ent(ESP_CLASS_BY_KIND[expected.kind], name, group === 0 ? 0 : 7);
      const report = matchEntities([e, other], [...devices, { deviceId: 99, name: 'Elsewhere' }]);
      assert.equal(report.bound.length, 1, `${JSON.stringify(name)} (${key}) did not match`);
      assert.equal(report.bound[0].spec, expected, `${JSON.stringify(name)} matched ${report.bound[0].spec.cap}`);
      assert.equal(report.bound[0].via, 'table');
      checked += 1;
    }
  }
  assert.ok(checked > 2500, `only ${checked} names checked`);
});

test('a Korean build shows translated names and matches (the object_id is not needed)', () => {
  const flush = Object.entries(TABLE.names).find(([name, t]) => TABLE.keys[t] === 'flush' && /[\uac00-\ud7af]/.test(name));
  const toilet = Object.entries(TABLE.devices).find(([name, g]) => TABLE.groups[g] === 'toilet' && /[\uac00-\ud7af]/.test(name));
  assert.ok(flush && toilet, 'the table has Korean names');
  const e = ent('Button', flush[0], 5);
  assert.equal(caps(matchEntities([e], [{ deviceId: 5, name: toilet[0] }])).aqc_flush, e);
});

test('a name in decomposed Unicode or with stray spaces still matches', () => {
  const e = ent('Number', ` ${'Strålestyrke'.normalize('NFD')} `, 11);
  assert.equal(caps(matchEntities([e], NB_DEVICES)).aqc_spray_intensity, e);
});

// --- matchEntities: sub-devices keep same-named entities apart ---------------------

test('a stored profile setting never takes the place of the live session control', () => {
  const session = ent('Number', 'Spray intensity', 11);
  const stored = [1, 2, 3].map((p) => ent('Number', 'Spray intensity', 20 + p));
  const defaults = ent('Number', 'Default spray intensity', 10);
  const stray = ent('Number', 'Spray intensity', 10); // not a real name on the toilet; must not bind
  for (const order of [[session, ...stored, defaults, stray], [...stored, stray, defaults, session]]) {
    const report = matchEntities(order, EN_DEVICES);
    assert.equal(caps(report).aqc_spray_intensity, session);
    // Each stored copy is its own Flow-only entity, told apart by its sub-device.
    for (const p of [1, 2, 3]) assert.equal(caps(report)[`aqc_profile_${p}_spray_intensity`], stored[p - 1]);
    assert.equal(caps(report).aqc_default_spray_intensity, defaults);
    assert.equal(report.bound.length, 5);
    assert.equal(report.duplicates.length, 0, 'entities of other sub-devices are not even candidates');
    assert.deepEqual(report.unmatched.map((u) => u.entity), [stray]);
  }
});

test('with only profile copies listed, the session capability stays unbound', () => {
  const report = matchEntities([ent('Switch', 'Dryer', 21), ent('Switch', 'Tørker', 22)], EN_DEVICES);
  assert.deepEqual(Object.keys(caps(report)).sort(), ['aqc_profile_1_dryer', 'aqc_profile_2_dryer']);
  assert.ok(report.missing.includes(spec('aqc_dryer')));
});

test('the six profiles keep their own Recognized, Seated, User and signal entities', () => {
  const entities = [];
  for (let p = 6; p >= 1; p--) { // listed in reverse, to show the order does not matter
    entities.push(ent('BinarySensor', 'Recognized', 20 + p), ent('BinarySensor', 'Seated', 20 + p));
    entities.push(ent('Text', 'User', 20 + p), ent('Sensor', `Device signal user profile ${p}`, 20 + p));
  }
  const bound = caps(matchEntities(entities, EN_DEVICES));
  for (let p = 1; p <= 6; p++) {
    assert.equal(bound[`aqc_profile_${p}_recognized`].config.deviceId, 20 + p);
    assert.equal(bound[`aqc_profile_${p}_seated`].config.deviceId, 20 + p);
    assert.equal(bound[`aqc_profile_${p}_name`].config.deviceId, 20 + p);
    assert.equal(bound[`aqc_profile_${p}_rssi`].config.deviceId, 20 + p);
  }
});

test('one capability binds to one entity; a second candidate is reported, not bound', () => {
  const first = ent('Button', 'Flush', 10);
  const second = ent('Button', 'Flush', 10, { key: 2 });
  const report = matchEntities([first, second], EN_DEVICES);
  assert.equal(caps(report).aqc_flush, first);
  assert.equal(report.bound.length, 1);
  assert.deepEqual(report.duplicates.map((d) => [d.spec.cap, d.entity, d.winner]), [['aqc_flush', second, first]]);
});

test('"Stop shower" (a toilet without dryer) and "Stop shower and dryer" share one capability', () => {
  const noDryer = ent('Button', 'Stop shower', 11);
  assert.equal(caps(matchEntities([noDryer], EN_DEVICES)).aqc_stop, noDryer);
  const withDryer = ent('Button', 'Stop shower and dryer', 11);
  const both = matchEntities([withDryer, noDryer], EN_DEVICES);
  assert.equal(caps(both).aqc_stop, withDryer);
  assert.equal(both.duplicates.length, 1);
});

test('the right name on the wrong ESPHome class is not bound', () => {
  const report = matchEntities([ent('Sensor', 'Flush', 10)], EN_DEVICES);
  assert.equal(report.bound.length, 0);
  assert.deepEqual(report.unmatched.map((u) => u.reason), ['wrong class']);
});

test('an entity of the ESP itself does not match a sub-device name while sub-devices are in use', () => {
  const report = matchEntities([ent('Button', 'Flush', 0), ent('Number', 'Spray intensity', 0), ent('Sensor', 'Showers total', 10)], EN_DEVICES);
  assert.deepEqual(Object.keys(caps(report)), ['aqc_stat_showers']);
});

// --- matchEntities: sub_devices false ------------------------------------------------

test('without sub-devices the session names are plain and the others carry a prefix', () => {
  const entities = [
    ent('Number', 'Spray intensity'),
    ent('Number', 'User profile 1 Spray intensity'),
    ent('TextSensor', 'AquaClean Toilet Model'),
    ent('BinarySensor', 'User profile 2 Recognized'),
    ent('Sensor', 'User profile 2 Device signal user profile 2'),
    ent('Button', 'Physical maintenance Start descaling'),
    ent('BinarySensor', 'Bridge problem'),
  ];
  const report = matchEntities(entities, []);
  assert.equal(report.flat, true);
  const bound = caps(report);
  assert.equal(bound.aqc_spray_intensity, entities[0]);
  assert.equal(bound.aqc_model, entities[2]);
  assert.equal(bound.aqc_profile_2_recognized, entities[3]);
  assert.equal(bound.aqc_profile_2_rssi, entities[4]);
  assert.equal(bound.aqc_descaling_start, entities[5]);
  assert.equal(bound.aqc_bridge_problem, entities[6]);
  assert.equal(bound.aqc_profile_1_spray_intensity, entities[1], 'the stored copy is the profile\'s, by its prefix');
  assert.deepEqual(report.unmatched, []);
});

test('without sub-devices a Norwegian firmware matches through its own prefixes', () => {
  const model = ent('TextSensor', 'AquaClean Toalett Modell');
  const recognized = ent('BinarySensor', 'Brukerprofil 2 Gjenkjent');
  const stored = ent('Number', 'Brukerprofil 2 Strålestyrke');
  const report = matchEntities([model, stored, recognized, ent('Number', 'Strålestyrke')], []);
  assert.equal(caps(report).aqc_model, model);
  assert.equal(caps(report).aqc_profile_2_recognized, recognized);
  assert.equal(caps(report).aqc_spray_intensity.config.name, 'Strålestyrke');
  assert.equal(caps(report).aqc_profile_2_spray_intensity, stored);
  assert.deepEqual(report.unmatched, []);
});

// --- matchEntities: a sub-device with an unknown name ---------------------------------

test('a profile sub-device with an unknown name is recognized by its signal entity, in any language', () => {
  const devices = [{ deviceId: 11, name: 'Aktiv økt' }, { deviceId: 33, name: 'Renamed profile' }];
  const rssi = ent('Sensor', 'Enhetssignal brukerprofil 3', 33);
  const signal = Object.entries(TABLE.names).find(([name, t]) => TABLE.keys[t] === 'profile_3_user_rssi' && name === rssi.config.name);
  assert.ok(signal, 'the Norwegian signal name is in the table');
  const recognized = ent('BinarySensor', 'Gjenkjent', 33);
  const stored = ent('Number', 'Strålestyrke', 33);
  const report = matchEntities([stored, recognized, rssi], devices);
  assert.deepEqual(report.devices.find((d) => d.deviceId === 33), {
    deviceId: 33, name: 'Renamed profile', group: 'profile_3', via: 'entities',
  });
  assert.equal(caps(report).aqc_profile_3_rssi, rssi);
  assert.equal(caps(report).aqc_profile_3_recognized, recognized);
  assert.equal(caps(report).aqc_spray_intensity, undefined, 'its stored setting is still not the session control');
  assert.equal(caps(report).aqc_profile_3_spray_intensity, stored);
});

test('a session sub-device that is missing from the device list is recognized by its entities', () => {
  const seated = ent('BinarySensor', 'User detected', 44);
  const intensity = ent('Number', 'Spray intensity', 44);
  const report = matchEntities([intensity, seated], []);
  assert.equal(report.devices[0].group, 'session');
  assert.equal(caps(report).aqc_spray_intensity, intensity);
});

test('nothing binds from a sub-device that cannot be identified', () => {
  const report = matchEntities([ent('Number', 'Spray intensity', 55), ent('Switch', 'Dryer', 55)], [{ deviceId: 55, name: 'Mystery' }]);
  assert.equal(report.bound.length, 0);
  assert.deepEqual(report.unmatched.map((u) => u.reason), ['unknown sub-device', 'unknown sub-device']);
});

// --- matchEntities: the English fallback -------------------------------------------

test('an altName the table does not know matches by English name, inside the spec\'s group', () => {
  const problem = spec('alarm_problem');
  assert.ok(problem.altNames.includes('Toilet problem'));
  const home = EN_DEVICES.find((d) => TABLE.devices[d.name] === groupOfSpec(problem));
  const e = ent('BinarySensor', 'toilet PROBLEM', home.deviceId);
  const report = matchEntities([e], EN_DEVICES);
  assert.equal(caps(report).alarm_problem, e);
  assert.equal(report.bound[0].via, 'english');
  const elsewhere = matchEntities([ent('BinarySensor', 'Toilet problem', 21)], EN_DEVICES);
  assert.equal(elsewhere.bound.length, 0, 'not from another sub-device');
});

test('an object_id still matches when a firmware sends one and renamed the entity', () => {
  const e = ent('Button', 'Spyl nå', 10, { objectId: 'FLUSH' });
  const report = matchEntities([e], EN_DEVICES);
  assert.equal(caps(report).aqc_flush, e);
  assert.equal(report.bound[0].via, 'english');
});

test('the table wins over the fallback, whatever the listing order', () => {
  const byId = ent('Button', 'Renamed', 10, { objectId: 'flush' });
  const byName = ent('Button', 'Flush', 10, { key: 2 });
  const report = matchEntities([byId, byName], EN_DEVICES);
  assert.equal(caps(report).aqc_flush, byName);
  assert.deepEqual(report.duplicates.map((d) => d.entity), [byId]);
});

test('an unknown entity is reported, and every spec without an entity is listed as missing', () => {
  const report = matchEntities([ent('Sensor', 'No such thing', 11)], EN_DEVICES);
  assert.deepEqual(report.unmatched.map((u) => [u.group, u.reason]), [['session', 'no spec']]);
  const backed = SPECS.filter((s) => !derived(s));
  assert.equal(report.missing.length, backed.length);
  assert.ok(!report.missing.some(derived), 'what the device works out never waits for an entity');
});

test('matchEntities copes with nothing at all', () => {
  const report = matchEntities(undefined, undefined);
  assert.equal(report.bound.length, 0);
  assert.equal(report.flat, true);
  assert.doesNotThrow(() => matchEntities([{ type: 'Sensor' }, { type: 'Light', config: {} }], [{}]));
});

// --- SPECS integrity --------------------------------------------------------

test('every capability id is unique', () => {
  const caps = SPECS.map((s) => s.cap);
  assert.equal(new Set(caps).size, caps.length, 'duplicate cap id in SPECS');
});

test('every spec has a known kind', () => {
  for (const s of SPECS) assert.ok(KNOWN_KINDS.has(s.kind), `${s.cap}: unknown kind ${s.kind}`);
});

test('every non-system kind maps to an ESPHome class, except the derived day counters and the odor status', () => {
  assert.deepEqual([...DERIVED_KINDS].sort(), ['appstate', 'daycount']);
  for (const s of SPECS) {
    if (s.system) continue;
    if (derived(s)) {
      assert.ok(!ESP_CLASS_BY_KIND[s.kind], `${s.cap}: a derived kind must never match an entity`);
      continue;
    }
    assert.ok(ESP_CLASS_BY_KIND[s.kind], `${s.cap}: kind ${s.kind} has no ESPHome class`);
  }
});

test('every day counter derives from a lifetime total and borrows a proxy title', () => {
  const app = require('../app.json');
  const counters = SPECS.filter((s) => s.kind === 'daycount');
  assert.equal(counters.length, 5);
  for (const s of counters) {
    const source = SPECS.find((x) => x.cap === s.from);
    assert.ok(source && source.kind === 'numsensor' && source.cat === 'statistics', `${s.cap} from ${s.from}`);
    assert.equal(s.objectId, undefined);
    assert.equal(s.bridgeKey, undefined);
    assert.ok(app.capabilities[s.i18nFrom], `${s.cap} borrows ${s.i18nFrom}`);
    // Borrowed in every language except the two the spec writes itself: the bridge
    // spells "odor" as the firmware does, the proxy "odour".
    assert.deepEqual(app.capabilities[s.cap].title, { ...app.capabilities[s.i18nFrom].title, ...s.title }, s.cap);
  }
  // The anal shower is called that on both device types (decided 2026-12-23), so its
  // count is the proxy's "Anal shower today" in every language. The toilet has a
  // "Showers today" of its own (the firmware's shower_count), which is another title.
  const LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];
  const own = app.capabilities.aqc_anal_today.title;
  assert.equal(SPECS.find((s) => s.cap === 'aqc_anal_today').i18nFrom, 'aquaclean_anal_today');
  assert.equal(own.en, 'Anal shower today');
  assert.equal(own.no, 'Analdusj i dag');
  for (const l of LANGS) {
    assert.ok(own[l], `aqc_anal_today title ${l}`);
    assert.notEqual(own[l], app.capabilities.aqc_showers_today.title[l], `${l}: the same title as the toilet's own counter`);
    assert.equal(own[l], app.capabilities.aquaclean_anal_today.title[l], `${l}: the proxy's title`);
    if (l !== 'en') assert.notEqual(own[l], own.en, `${l} is English`);
  }
});

// The names of the two showers, decided by the owner on 2026-12-23: "Anal shower" and
// "Lady shower", in Norwegian "Analdusj" and "Damedusj", the same words on both device
// types. The firmware still calls its entities "Shower" and "Lady shower": the names an
// entity is matched by (spec.name, lib/bridge-match.json) are not the titles.
test('the two showers are "Anal shower" / "Analdusj" and "Lady shower" / "Damedusj" on both device types', () => {
  const app = require('../app.json');
  const LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];
  const title = (cap) => app.capabilities[cap].title;
  assert.deepEqual([title('aqc_shower').en, title('aqc_shower').no], ['Anal shower', 'Analdusj']);
  assert.deepEqual([title('aqc_lady_shower').en, title('aqc_lady_shower').no], ['Lady shower', 'Damedusj']);
  assert.deepEqual([title('aquaclean_button_anal_shower').en, title('aquaclean_button_anal_shower').no], ['Anal shower', 'Analdusj']);
  assert.deepEqual([title('aquaclean_button_lady_shower').en, title('aquaclean_button_lady_shower').no], ['Lady shower', 'Damedusj']);
  // One word per language for each shower, whichever device type shows it.
  for (const l of LANGS) {
    assert.equal(title('aqc_shower')[l], title('aquaclean_anal_shower_running')[l], `anal shower ${l}`);
    assert.equal(title('aqc_lady_shower')[l], title('aquaclean_lady_shower_running')[l], `lady shower ${l}`);
    assert.notEqual(title('aqc_shower')[l], title('aqc_lady_shower')[l], l);
  }
  // Where the bridge has a tile for each shower, the anal shower's says which it is: in
  // every language it differs from the title it had as plain "shower" by more than case.
  const pairs = [['aqc_shower', 'aqc_lady_shower'], ['aqc_shower_active', 'aqc_lady_shower_active'],
    ['aqc_stat_showers', 'aqc_stat_lady_showers'], ['aqc_stat_oscillation', 'aqc_stat_lady_oscillation'],
    ['aqc_stat_last_shower', 'aqc_stat_last_lady'], ['aqc_stat_avg_shower', 'aqc_stat_avg_lady'], ['aqc_anal_today', 'aqc_lady_today']];
  const ANAL = {
    en: /anal/i, no: /anal/i, nl: /anale/i, de: /anal/i, fr: /anale/i, it: /anal/i, es: /anal/i, pl: /analn/i, da: /anal/i, sv: /anal/i, ru: /анальн/i, ko: /항문/, ar: /الشرجي|شرجي/,
  };
  for (const [anal, lady] of pairs) {
    for (const l of LANGS) {
      assert.match(title(anal)[l], ANAL[l], `${anal} ${l}: ${title(anal)[l]}`);
      assert.ok(!ANAL[l].test(title(lady)[l]), `${lady} ${l}: ${title(lady)[l]}`);
    }
  }
  // The level and the arm of each shower: the other languages say "spray", which is not
  // the name of a shower, but the Norwegian titles are built on "dusj" and so name theirs.
  for (const [anal, lady, noun] of [['aqc_spray_intensity', 'aqc_lady_spray_intensity', 'Styrke'], ['aqc_spray_arm_position', 'aqc_lady_spray_arm_position', 'Armposisjon']]) {
    assert.equal(title(anal).no, `${noun} analdusj`);
    assert.equal(title(lady).no, `${noun} damedusj`);
  }
  // So no Norwegian text of a bridge capability or Flow card has the old words for the
  // anal shower's level and arm (the remote's "Dusjarm bakover" moves either shower's arm).
  const bridgeNo = Object.entries(app.capabilities).filter(([id]) => id.startsWith('aqc_')).map(([, c]) => c.title.no);
  for (const kind of ['triggers', 'conditions', 'actions']) {
    for (const card of app.flow[kind].filter((c) => c.id.startsWith('bridge_'))) {
      for (const field of ['title', 'titleFormatted']) if (card[field]) bridgeNo.push(card[field].no);
      for (const arg of card.args || []) for (const value of arg.values || []) bridgeNo.push(value.label ? value.label.no : value.title.no);
    }
  }
  assert.ok(bridgeNo.length > 500, `${bridgeNo.length} Norwegian bridge texts`);
  for (const text of bridgeNo) assert.ok(!/dusjstyrke|dusjarmposisjon/i.test(text), text);
  // No Norwegian text of the app says "Ladydusj" any more, in any spelling.
  const norwegian = [];
  (function walk(v) {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) (k === 'no' && typeof x === 'string' ? norwegian.push(x) : walk(x));
  })(app);
  (function walk(v) {
    if (typeof v === 'string') norwegian.push(v);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  })(require('../locales/no.json'));
  assert.ok(norwegian.length > 1500, `${norwegian.length} Norwegian texts`);
  for (const text of norwegian) assert.ok(!/lady-?dusj|anal-dusj/i.test(text), text);
  // The entities are still found by the firmware's own names.
  assert.equal(SPECS.find((s) => s.cap === 'aqc_shower').name, 'Start or stop shower');
  assert.equal(SPECS.find((s) => s.cap === 'aqc_shower_active').name, 'Shower active');
  const TABLE = require('../lib/bridge-match.json');
  assert.ok(TABLE.names['Start eller stopp dusj'] !== undefined && TABLE.names['Start eller stopp ladydusj'] !== undefined, 'the firmware\'s Norwegian names');
});

test('day counters and the odor status are not candidates for entity matching', () => {
  const { STANDALONE, ENTITY_SPECS } = require('../lib/entity-map');
  assert.ok(STANDALONE.length > 0);
  assert.deepEqual(STANDALONE.filter(derived).map((s) => s.cap), []);
  assert.deepEqual(ENTITY_SPECS.filter(derived).map((s) => s.cap), []);
});

test('every entity-backed spec has a bridgeKey', () => {
  const missing = SPECS.filter((s) => !derived(s) && !s.bridgeKey).map((s) => s.cap);
  assert.deepEqual(missing, []);
});

test('the odor status is worked out by the device: a capability with a description, no entity, tied to the odor button', () => {
  const app = require('../app.json');
  const LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];
  const states = SPECS.filter((s) => s.kind === 'appstate');
  assert.deepEqual(states.map((s) => s.cap), ['aqc_odor_running']);
  const [odor] = states;
  assert.equal(odor.bridgeKey, undefined);
  assert.equal(odor.objectId, undefined);
  assert.equal(odor.flowOnly, undefined, 'a tile, with Insights');
  // It goes and comes with the button that tells the toilet has odor extraction.
  const source = SPECS.find((s) => s.cap === odor.from);
  assert.equal(source.bridgeKey, 'odor_toggle');
  const cap = app.capabilities.aqc_odor_running;
  assert.deepEqual([cap.type, cap.getable, cap.setable, cap.uiComponent, cap.insights], ['boolean', true, false, 'sensor', true]);
  assert.ok(app.drivers.find((d) => d.id === 'bridge').capabilities.includes('aqc_odor_running'));
  // The description says in every language that the app works it out, not the toilet.
  assert.equal(cap.desc.en, odor.desc.en);
  assert.equal(cap.desc.no, odor.desc.no);
  assert.match(cap.desc.en, /Worked out by this app, because the toilet does not report it/);
  for (const l of LANGS) {
    assert.ok(cap.title[l] && cap.desc[l], `aqc_odor_running lacks ${l}`);
    if (l !== 'en') {
      assert.notEqual(cap.desc[l], cap.desc.en, `${l}: the description is English`);
      assert.notEqual(cap.title[l], cap.title.en, `${l}: the title is English`);
    }
    assert.ok(!/\u2014| \u2013 /.test(cap.title[l] + cap.desc[l]), `${l}: a dash`);
    // Not the title of the session's switch or of the button: three different things.
    for (const other of ['aqc_odor', 'aqc_odor_toggle', 'aqc_odour_today']) {
      assert.notEqual(cap.title[l], app.capabilities[other].title[l], `${l}: the same title as ${other}`);
    }
  }
});

test('the raw status is read by the device only: a text sensor of the toilet with no tile and no Flow card', () => {
  const app = require('../app.json');
  const raw = SPECS.find((s) => s.cap === 'aqc_raw_status');
  assert.deepEqual([raw.kind, raw.flowOnly, raw.noCards, raw.bridgeKey], ['textsensor', true, true, 'raw_status']);
  assert.equal(TABLE.groups[groupOfSpec(raw)], 'toilet');
  assert.equal(app.capabilities.aqc_raw_status, undefined);
  assert.ok(!app.drivers.find((d) => d.id === 'bridge').capabilities.includes('aqc_raw_status'));
  const cards = [...app.flow.triggers, ...app.flow.conditions, ...app.flow.actions].filter((c) => /raw_status/.test(c.id));
  assert.deepEqual(cards, []);
  // On the toilet's sub-device, in the firmware's language; not on the ESP itself.
  const en = matchEntities([ent('TextSensor', 'Raw status', 10)], EN_DEVICES);
  assert.deepEqual(en.bound.map((b) => [b.spec.cap, b.via]), [['aqc_raw_status', 'table']]);
  const onEsp = matchEntities([ent('TextSensor', 'Raw status', 0), ent('BinarySensor', 'User detected', 11)], EN_DEVICES);
  assert.deepEqual(onEsp.bound.map((b) => b.spec.cap), ['aqc_user_present']);
  assert.deepEqual(matchEntities([ent('Sensor', 'Raw status', 10)], EN_DEVICES).bound, [], 'another class is another entity');
});

test('every non-system spec has an en/no title', () => {
  for (const s of SPECS) {
    if (s.system) continue;
    assert.ok(s.title && s.title.en && s.title.no, `${s.cap}: missing en/no title`);
  }
});

test('enum specs declare a non-empty options list', () => {
  for (const s of SPECS) {
    if (s.kind !== 'enum') continue;
    assert.ok(Array.isArray(s.options) && s.options.length, `${s.cap}: enum needs options`);
  }
});

test('settable number specs declare numeric min and max', () => {
  for (const s of SPECS) {
    if (s.kind !== 'number') continue;
    assert.equal(typeof s.min, 'number', `${s.cap}: min`);
    assert.equal(typeof s.max, 'number', `${s.cap}: max`);
    assert.ok(s.max > s.min, `${s.cap}: max must exceed min`);
  }
});

test('per-profile sibling specs carry a numeric profile and null object_id', () => {
  for (const s of SPECS) {
    if (s.objectId !== null) continue;
    assert.equal(typeof s.profile, 'number', `${s.cap}: sibling needs a profile number`);
  }
});

test('CONTROL_KINDS is a set of known, settable kinds', () => {
  for (const kind of CONTROL_KINDS) {
    assert.ok(KNOWN_KINDS.has(kind), `control kind ${kind} is not a known kind`);
  }
  assert.ok(CONTROL_KINDS.has('button') && CONTROL_KINDS.has('switch'));
});
