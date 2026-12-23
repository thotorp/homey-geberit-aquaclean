'use strict';

// Generates lib/bridge-match.json: the names the bridge firmware by barloew
// (https://github.com/barloew/geberit-aquaclean-bridge-for-esp, MIT) gives its entities
// and sub-devices in each of its 29 build languages, reduced to the entities this app
// has a capability for (lib/bridge-entities.js: bridgeKey and altKeys).
//
//   node tools/gen-bridge-match.js <upstream homey dir> [<upstream lang dir>]
//                                  [--firmware=<version>] [--commit=<sha>]
//
//   <upstream homey dir>  a checkout of the firmware repo's homey/ folder; only its
//                         lib/entities.json is read (the "match" table of the firmware's
//                         own Homey app: "<sub-device name>\u0001<entity name>" -> key).
//   <upstream lang dir>   optional: components/geberit_aquaclean/lang (xx.yaml). Needed
//                         for the keys in EXTRA, which the upstream table leaves out
//                         (without it their names are carried over from the existing
//                         lib/bridge-match.json), and for lib/bridge-options.json, which
//                         is only written when the directory is given. A key in
//                         EXTRA_NAMES needs neither: no lang file names it yet.
//   --firmware, --commit  the firmware version the names were taken from (project
//                         version in packages/provisioning.yaml of that checkout) and
//                         its commit. Written into the table ("firmware"), so the app
//                         can say that a bridge runs a newer firmware than the name
//                         table knows (lib/bridge-service.js). Kept from the existing
//                         table when not given; give both when moving to a newer one.
//
// It also writes lib/bridge-options.json (lib/bridge-options.js reads it): the option
// lists the firmware shows its select and status entities with, per build language, for
// the lists named by a spec's `optionKeys` plus the fault texts. That is how this app
// knows which light modes a toilet has, that "Inaktiv" means the descaling is idle, and
// what "no error" reads like in Korean.
//
// Re-run after adding a spec with a new bridgeKey (test/bridge-match.test.js fails until
// then) and after moving to a newer firmware version.
//
// Why not ship entities.json itself: it is 1.2 MB, most of it Flow card texts and the
// names of entities this app does not use. The table written here is about a tenth.
//
// Output (lib/entity-map.js reads it):
//   firmware  { version, commit } of the firmware the names come from (see above)
//   groups    the firmware's entity groups; '' is the ESP itself (no sub-device)
//   keys      firmware entity keys, in SPECS order
//   keyGroup  the group (index) each key belongs to
//   anchorKeys  keys (index) whose names exist in their own group only, in the whole
//             firmware; they tell which group a sub-device with an unknown name is
//   devices   sub-device name in any language -> group index
//   names     entity name in any language -> key index, or a list of them when the same
//             name is used in several groups (the six "Recognized" sensors, say)
// With sub_devices: false the firmware prefixes the names outside the session with the
// sub-device name ("User profile 1 Recognized"). Those are not stored: the matcher
// strips a known sub-device name instead.

const fs = require('fs');
const path = require('path');
const { SPECS } = require('../lib/bridge-entities');

const OUT = path.join(__dirname, '..', 'lib', 'bridge-match.json');
const OPTIONS_OUT = path.join(__dirname, '..', 'lib', 'bridge-options.json');
// Option lists every build needs, whatever the specs say: the texts of the last-error
// sensor ("no error", "error code", the module names), read by lib/bridge-faults.js.
// The others are the texts lib/bridge-texts.js shows in Homey's language.
const ALWAYS_OPTIONS = ['last_error_text', 'nobody', 'user_profiles', 'buttons', 'button_dryer', 'button_states'];
const SEP = '\u0001';

// The English sub-device names (packages/aquaclean.yaml), which tell the groups apart.
const GROUPS = ['', 'session', 'toilet', 'maintenance', 'profile_1', 'profile_2', 'profile_3', 'profile_4', 'profile_5', 'profile_6'];
const ENGLISH_DEVICES = {
  'Active session': 'session',
  'AquaClean Toilet': 'toilet',
  'Physical maintenance': 'maintenance',
  'User profile 1': 'profile_1',
  'User profile 2': 'profile_2',
  'User profile 3': 'profile_3',
  'User profile 4': 'profile_4',
  'User profile 5': 'profile_5',
  'User profile 6': 'profile_6',
};

// Entities the firmware creates disabled by default. Its own Homey app leaves them out
// of the match table, but they are listed over the API all the same. key -> group.
const EXTRA = {
  remote_last_button: 'session',
  shower_restricted_in: 'toilet',
  raw_status: 'toilet',
  lid_offset: 'maintenance',
  search_toilet: '',
  rediscover: 'toilet',
  refresh_settings: 'toilet',
  // Only the owner's own builds of the firmware have these two (1.38.0-mera3 and later;
  // lib/bridge-entities.js OWN_BUILD_SPECS). The group is where this table files them:
  // the matcher takes them on any sub-device (spec.anyGroup).
  app_pairing: '',
  maintenance_exit: '',
};

// Keys of EXTRA that no lang file of the firmware names: their one name, the English
// one (those builds are English). Used when the lang directory has no name for the key
// in any language, or is not given; once the lang files name the key, theirs are taken.
const EXTRA_NAMES = {
  app_pairing: 'Add Geberit Home app',
  maintenance_exit: 'Exit maintenance',
};

// Entities that are not the component's own, so no lang file names them: ESPHome
// platforms set up in the firmware's YAML (packages/aquaclean.yaml), whose name is the
// same English word in every build language. key -> { group, name }.
const FIXED = {
  restart: { group: '', name: 'Restart' },
};

function fail(message) {
  console.error(`gen-bridge-match: ${message}`);
  process.exit(1);
}

// The firmware's lang files are flat: a section line ("names:") followed by indented
// `key: "value"` lines. This reads the two sections needed here and nothing else.
// A YAML flow sequence of scalars on one line: ["Off", "On", Automatic, 'a, b'].
function parseList(text, where) {
  const body = text.trim();
  if (!body.startsWith('[') || !body.endsWith(']')) fail(`${where}: not a list: ${text}`);
  const out = [];
  let i = 1;
  const end = body.length - 1;
  while (i < end) {
    while (i < end && /[\s,]/.test(body[i])) i += 1;
    if (i >= end) break;
    let j;
    if (body[i] === '"') {
      j = i + 1;
      while (j < end && body[j] !== '"') j += body[j] === '\\' ? 2 : 1;
      out.push(JSON.parse(body.slice(i, j + 1)));
      j += 1;
    } else if (body[i] === "'") {
      j = i + 1;
      while (j < end && !(body[j] === "'" && body[j + 1] !== "'")) j += body[j] === "'" ? 2 : 1;
      out.push(body.slice(i + 1, j).replace(/''/g, "'"));
      j += 1;
    } else {
      j = i;
      while (j < end && body[j] !== ',') j += 1;
      out.push(body.slice(i, j).trim());
    }
    i = j;
  }
  return out;
}

function readLang(file) {
  const out = { devices: {}, names: {}, options: {}, buttons: {}, features: {}, texts: {}, button_states: null };
  let section = null;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const top = /^([a-z_]+):\s*(.*?)\s*$/.exec(line);
    if (top) {
      section = top[1];
      if (section === 'button_states') out.button_states = parseList(top[2], `${path.basename(file)} button_states`);
      continue;
    }
    if (!out[section]) continue;
    const m = /^\s+([A-Za-z0-9_]+):\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    let value = m[2];
    if (section === 'options') {
      out.options[m[1]] = parseList(value, `${path.basename(file)} options.${m[1]}`);
      continue;
    }
    if (value.startsWith('"')) value = JSON.parse(value);
    else if (value.startsWith("'")) value = value.slice(1, -1).replace(/''/g, "'");
    out[section][m[1]] = value;
  }
  return out;
}

function main() {
  const args = process.argv.slice(2);
  const [homeyDir, langDir] = args.filter((a) => !a.startsWith('--'));
  const option = (name) => {
    const arg = args.find((a) => a.startsWith(`--${name}=`));
    return arg ? arg.slice(name.length + 3).trim() : null;
  };
  if (!homeyDir) fail('usage: node tools/gen-bridge-match.js <upstream homey dir> [<upstream lang dir>] [--firmware=<version>] [--commit=<sha>]');
  const upstream = JSON.parse(fs.readFileSync(path.join(homeyDir, 'lib', 'entities.json'), 'utf8'));
  if (!upstream.match) fail('lib/entities.json has no "match" table');

  const entries = Object.entries(upstream.match).map(([id, key]) => {
    const at = id.indexOf(SEP);
    return { dev: id.slice(0, at), name: id.slice(at + 1), key };
  });

  // Every firmware key lives in one group; the English sub-device names say which.
  const groupOfKey = new Map();
  for (const { dev, key } of entries) {
    const group = ENGLISH_DEVICES[dev];
    if (group === undefined) continue;
    if (groupOfKey.has(key) && groupOfKey.get(key) !== group) fail(`${key} is in two groups`);
    groupOfKey.set(key, group);
  }
  for (const { key } of entries) if (!groupOfKey.has(key)) groupOfKey.set(key, '');

  // So every sub-device name, in any language, belongs to the group of its entities.
  const groupOfDevice = new Map();
  for (const { dev, key } of entries) {
    if (!dev) continue;
    const group = groupOfKey.get(key);
    if (groupOfDevice.has(dev) && groupOfDevice.get(dev) !== group) fail(`sub-device name ${JSON.stringify(dev)} is used for two groups`);
    groupOfDevice.set(dev, group);
  }

  // (group, name) -> key over the WHOLE upstream table, not only the keys used here: a
  // name that means two different entities in one group (in two languages) could bind a
  // capability to the wrong one, so that must fail here rather than on someone's toilet.
  const byGroupName = new Map();
  for (const { dev, name, key } of entries) {
    if (!dev) continue; // the sub_devices: false form; derived at runtime
    const id = `${groupOfDevice.get(dev)}${SEP}${name}`;
    if (byGroupName.has(id) && byGroupName.get(id) !== key) {
      fail(`${JSON.stringify(name)} in group ${groupOfDevice.get(dev)} names both ${byGroupName.get(id)} and ${key}`);
    }
    byGroupName.set(id, key);
  }
  for (const { dev, name, key } of entries) {
    if (dev || groupOfKey.get(key) !== '') continue; // entities of the ESP itself
    const id = `${SEP}${name}`;
    if (byGroupName.has(id) && byGroupName.get(id) !== key) fail(`${JSON.stringify(name)} names both ${byGroupName.get(id)} and ${key}`);
    byGroupName.set(id, key);
  }

  // The keys this app uses, in SPECS order.
  const keys = [];
  for (const spec of SPECS) {
    for (const key of [spec.bridgeKey, ...(spec.altKeys || [])]) {
      if (key && !keys.includes(key)) keys.push(key);
    }
  }

  const previous = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
  const namesOfKey = new Map(keys.map((key) => [key, new Set()]));
  for (const [id, key] of byGroupName) {
    if (namesOfKey.has(key)) namesOfKey.get(key).add(id.slice(id.indexOf(SEP) + 1));
  }

  for (const key of keys) {
    if (namesOfKey.get(key).size) continue;
    if (FIXED[key]) {
      const { group, name } = FIXED[key];
      const id = `${group}${SEP}${name}`;
      if (byGroupName.has(id) && byGroupName.get(id) !== key) fail(`${JSON.stringify(name)} already names ${byGroupName.get(id)}`);
      groupOfKey.set(key, group);
      byGroupName.set(id, key);
      namesOfKey.get(key).add(name);
      continue;
    }
    const group = EXTRA[key];
    if (group === undefined) fail(`${key} is not in the upstream match table; add it to EXTRA with its group`);
    groupOfKey.set(key, group);
    const ownName = EXTRA_NAMES[key];
    const files = langDir ? fs.readdirSync(langDir).filter((f) => f.endsWith('.yaml')).sort() : [];
    const named = files.some((file) => readLang(path.join(langDir, file)).names[key]);
    if (ownName && !named) {
      const id = `${group}${SEP}${ownName}`;
      if (byGroupName.has(id) && byGroupName.get(id) !== key) fail(`${JSON.stringify(ownName)} already names ${byGroupName.get(id)}`);
      byGroupName.set(id, key);
      namesOfKey.get(key).add(ownName);
      console.log(`${key}: no lang file names it; its name is ${JSON.stringify(ownName)} (EXTRA_NAMES)`);
      continue;
    }
    if (langDir) {
      for (const file of fs.readdirSync(langDir).filter((f) => f.endsWith('.yaml')).sort()) {
        const lang = readLang(path.join(langDir, file));
        const name = lang.names[key];
        if (!name) fail(`${file} has no name for ${key}`);
        if (group && groupOfDevice.get(lang.devices[group]) !== group) fail(`${file}: sub-device name of ${group} differs from the upstream table`);
        const id = `${group}${SEP}${name}`;
        if (byGroupName.has(id) && byGroupName.get(id) !== key) fail(`${file}: ${JSON.stringify(name)} already names ${byGroupName.get(id)}`);
        byGroupName.set(id, key);
        namesOfKey.get(key).add(name);
      }
    } else if (previous && previous.keys.includes(key)) {
      const index = previous.keys.indexOf(key);
      for (const [name, target] of Object.entries(previous.names)) {
        if (![].concat(target).includes(index)) continue;
        namesOfKey.get(key).add(name);
        // Counted like every other name when the anchors are worked out below.
        if (!byGroupName.has(`${group}${SEP}${name}`)) byGroupName.set(`${group}${SEP}${name}`, key);
      }
      console.log(`${key}: names carried over from the existing table (no lang dir given)`);
    }
    if (!namesOfKey.get(key).size) fail(`${key}: no names found; pass the upstream lang dir as the second argument`);
  }

  const names = {};
  for (const key of keys) {
    const index = keys.indexOf(key);
    for (const name of namesOfKey.get(key)) {
      if (names[name] === undefined) names[name] = index;
      else names[name] = [].concat(names[name], index);
    }
  }
  // One name, several keys: fine across groups (the matcher picks by sub-device), a
  // wrong binding within one group.
  for (const [name, target] of Object.entries(names)) {
    if (!Array.isArray(target)) continue;
    const groups = target.map((i) => groupOfKey.get(keys[i]));
    if (new Set(groups).size !== groups.length) fail(`${JSON.stringify(name)} names two used keys in one group`);
  }

  // Names that exist in one group only, counted over every entity of the firmware.
  const groupsOfName = new Map();
  for (const id of byGroupName.keys()) {
    const at = id.indexOf(SEP);
    const name = id.slice(at + 1);
    if (!groupsOfName.has(name)) groupsOfName.set(name, new Set());
    groupsOfName.get(name).add(id.slice(0, at));
  }
  const anchorKeys = keys
    .map((key, index) => ({ key, index }))
    .filter(({ key }) => groupOfKey.get(key) !== '' && [...namesOfKey.get(key)].every((name) => groupsOfName.get(name).size === 1))
    .map(({ index }) => index);

  const devices = {};
  for (const [dev, group] of [...groupOfDevice].sort((a, b) => (a[0] < b[0] ? -1 : 1))) devices[dev] = GROUPS.indexOf(group);

  // Which firmware this is: as given, else as the existing table says.
  const before = (previous && previous.firmware) || {};
  const firmware = { version: option('firmware') || before.version || null, commit: option('commit') || before.commit || null };
  if (firmware.version !== null && !/^\d+(\.\d+){1,3}$/.test(firmware.version)) fail(`--firmware: "${firmware.version}" is not a version like 1.38.0`);
  if (firmware.version === null) console.log('WARNING: no firmware version known; pass --firmware=<version> (packages/provisioning.yaml, project version)');

  const sortedNames = Object.keys(names).sort();
  const lines = [
    '{',
    `  "_": ${JSON.stringify('Generated by tools/gen-bridge-match.js from the entity names of the bridge firmware by barloew (MIT). Do not edit.')},`,
    `  "firmware": ${JSON.stringify(firmware)},`,
    `  "groups": ${JSON.stringify(GROUPS)},`,
    `  "keys": ${JSON.stringify(keys)},`,
    `  "keyGroup": ${JSON.stringify(keys.map((key) => GROUPS.indexOf(groupOfKey.get(key))))},`,
    `  "anchorKeys": ${JSON.stringify(anchorKeys)},`,
    `  "devices": ${JSON.stringify(devices)},`,
    '  "names": {',
    ...sortedNames.map((name, i) => `    ${JSON.stringify(name)}: ${JSON.stringify(names[name])}${i < sortedNames.length - 1 ? ',' : ''}`),
    '  }',
    '}',
    '',
  ];
  fs.writeFileSync(OUT, lines.join('\n'), 'utf8');
  writeOptions(langDir);
  console.log(`Wrote ${path.relative(process.cwd(), OUT)}: ${keys.length} keys (${anchorKeys.length} anchors), ${sortedNames.length} names, ${Object.keys(devices).length} sub-device names, ${Buffer.byteLength(lines.join('\n'))} bytes`);
}

// lib/bridge-options.json: { langs: [code], devices: { <group>: [name per lang] },
// button_keys: [the firmware's key of each entry of the list "buttons"],
// lists: { <option key>: [[option, ...] per lang] } }. The sub-device names are there to
// tell which language a bridge speaks.
function writeOptions(langDir) {
  if (!langDir) {
    console.log('lib/bridge-options.json left as it is (no lang dir given)');
    return;
  }
  const wanted = [...ALWAYS_OPTIONS];
  for (const spec of SPECS) {
    for (const key of spec.optionKeys || []) if (!wanted.includes(key)) wanted.push(key);
  }
  const files = fs.readdirSync(langDir).filter((f) => f.endsWith('.yaml')).sort();
  const langs = files.map((f) => f.replace(/\.yaml$/, ''));
  const lists = Object.fromEntries(wanted.map((key) => [key, []]));
  const devices = { session: [], toilet: [] };
  let buttonKeys = null;
  for (const file of files) {
    const lang = readLang(path.join(langDir, file));
    for (const group of Object.keys(devices)) {
      if (!lang.devices[group]) fail(`${file} has no sub-device name for ${group}`);
      devices[group].push(lang.devices[group].normalize('NFC').trim());
    }
    // The texts of the sensors that say who is seated and which key of the remote control
    // was pressed are not option lists in the firmware; they are used by position here too
    // (lib/bridge-texts.js).
    const keys = Object.keys(lang.buttons);
    if (!buttonKeys) buttonKeys = keys;
    if (!keys.length || keys.join() !== buttonKeys.join()) fail(`${file}: the buttons differ from those of ${files[0]}`);
    Object.assign(lang.options, {
      nobody: [lang.texts.nobody],
      user_profiles: [1, 2, 3, 4, 5, 6].map((p) => lang.devices[`profile_${p}`]),
      buttons: keys.map((key) => lang.buttons[key]),
      button_dryer: [lang.features.dryer],
      button_states: lang.button_states,
    });
    for (const key of wanted) {
      const list = lang.options[key];
      if (!Array.isArray(list) || !list.length) fail(`${file} has no option list ${key}`);
      for (const option of list) {
        if (typeof option !== 'string') fail(`${file} options.${key}: not a string`);
        if (option.includes('\u2014')) fail(`${file} options.${key}: has an em-dash`);
      }
      lists[key].push(list.map((option) => option.normalize('NFC').trim()));
    }
  }
  // A list has the same length in every language: positions are what carry the meaning.
  for (const key of wanted) {
    const lengths = new Set(lists[key].map((list) => list.length));
    if (lengths.size !== 1) fail(`option list ${key} differs in length between languages`);
  }
  const text = [
    '{',
    `  "_": ${JSON.stringify('Generated by tools/gen-bridge-match.js from the option texts of the bridge firmware by barloew (MIT). Do not edit.')},`,
    `  "langs": ${JSON.stringify(langs)},`,
    '  "devices": {',
    ...Object.keys(devices).map((group, i, all) => `    ${JSON.stringify(group)}: ${JSON.stringify(devices[group])}${i < all.length - 1 ? ',' : ''}`),
    '  },',
    `  "button_keys": ${JSON.stringify(buttonKeys)},`,
    '  "lists": {',
    ...wanted.map((key, i) => [
      `    ${JSON.stringify(key)}: [`,
      ...lists[key].map((list, j) => `      ${JSON.stringify(list)}${j < lists[key].length - 1 ? ',' : ''}`),
      `    ]${i < wanted.length - 1 ? ',' : ''}`,
    ].join('\n')),
    '  }',
    '}',
    '',
  ].join('\n');
  fs.writeFileSync(OPTIONS_OUT, text, 'utf8');
  console.log(`Wrote ${path.relative(process.cwd(), OPTIONS_OUT)}: ${wanted.length} option lists in ${langs.length} languages, ${Buffer.byteLength(text)} bytes`);
}

main();
