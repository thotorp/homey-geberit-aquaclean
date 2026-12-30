'use strict';

// The documentation, the store text, the pairing guides and the app settings page say
// what the app does and where things are. These tests read the real files, and run the
// real script of the settings page, so that a link to a host that no longer exists, a
// guide step that is missing in one language, an icon credited to two sources or a
// dependency the notices deny cannot come back unnoticed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];

const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const json = (file) => JSON.parse(read(file));
const exists = (file) => fs.existsSync(path.join(ROOT, file));

const flatten = (object, prefix = '', out = {}) => {
  for (const [key, value] of Object.entries(object)) {
    if (value && typeof value === 'object') flatten(value, `${prefix}${key}.`, out);
    else out[`${prefix}${key}`] = value;
  }
  return out;
};

const LOCALES = Object.fromEntries(LANGS.map((lang) => [lang, flatten(json(`locales/${lang}.json`))]));
const text = (lang, key) => LOCALES[lang][key];
const app = json('app.json');
const pkg = json('package.json');

const EM_DASH = '\u2014';
const SPACED_EN_DASH = ' \u2013 ';

// The bridge firmware is credited as its project, which is what its author asked for:
// "barloew" followed by anything but the rest of the repository name credits a person.
const PROJECT = 'barloew/geberit-aquaclean-bridge-for-esp';
const PROJECT_URL = `https://github.com/${PROJECT}`;
const PERSON = /barloew(?!\/geberit-aquaclean-bridge-for-esp(?![\w-]))/i;

// --- the locale files, all thirteen ---------------------------------------------------------------

test('all 13 locale files carry the same keys, none empty, with the same placeholders', () => {
  const holders = (value) => (String(value).match(/\{\{\s*\w+\s*\}\}/g) || [])
    .map((token) => token.replace(/[{}\s]/g, '')).sort();
  const keys = Object.keys(LOCALES.en);
  for (const lang of LANGS) {
    assert.deepEqual(Object.keys(LOCALES[lang]).filter((key) => !(key in LOCALES.en)), [], `${lang}: keys English lacks`);
    for (const key of keys) {
      const value = text(lang, key);
      assert.ok(typeof value === 'string' && value.trim().length > 0, `${lang}: ${key} is missing or empty`);
      assert.deepEqual(holders(value), holders(text('en', key)), `${lang}: ${key} fills in other placeholders`);
    }
  }
});

test('Polish and Russian use one word for the bridge', () => {
  // "bridge'a" and "бридж" stood beside "mostek" and "мост" (the driver name) before.
  for (const [key, value] of Object.entries(LOCALES.pl)) {
    assert.ok(!/(?<![-\w])bridge'/i.test(value), `pl ${key}: ${value}`);
  }
  for (const [key, value] of Object.entries(LOCALES.ru)) assert.ok(!/бридж/i.test(value), `ru ${key}: ${value}`);
  const bridge = app.drivers.find((driver) => driver.id === 'bridge');
  assert.match(bridge.name.pl, /mostek/);
  assert.match(bridge.name.ru, /мост/);
  const cards = JSON.stringify([app.flow.triggers, app.flow.conditions, app.flow.actions]
    .map((list) => list.filter((card) => card.id.startsWith('bridge_'))));
  assert.ok(!/бридж/i.test(cards), 'Russian bridge cards');
  assert.ok(!/(?<![-\w])bridge'/i.test(cards), 'Polish bridge cards');
});

// --- the bridge pairing guide (rank 21) --------------------------------------------------------------

const GUIDE = {
  'pair.bridge_guide.step_hardware': [/ESP32-S3/, /8/, /AtomS3 Lite/, /T-Dongle-S3/],
  'pair.bridge_guide.step_flash': [/Native API/, /MQTT/, /AquaClean Setup/, /Install/],
  'pair.bridge_guide.step_key': [/http:\/\/aquaclean-xxxxxx\.local\/setup/, /http:\/\/192\.168\.4\.1\/setup/, /Generate random key/, /Save to bridge/],
  'pair.bridge_guide.step_models': [/Sela/, /Mera/, /Tuma/, /Cama/, /AquaClean 4000/, /Alba/],
  'pair.bridge_guide.step_maintenance': [/\/maintenance/, /60/],
  'pair.bridge_guide.step_one_path': [/ESP32/, /Bluetooth/, /Homey/],
  'pair.bridge_connect.subtitle': [/\/setup/, /44/],
  'pair.start.step_bridge_hint': [/ESP32-S3/, /AquaClean/],
};

test('the bridge guide names the route, the /setup page, the hotspot and the unsupported models, in all 13 languages', () => {
  for (const [key, patterns] of Object.entries(GUIDE)) {
    for (const lang of LANGS) {
      for (const pattern of patterns) assert.match(text(lang, key), pattern, `${lang}: ${key}`);
    }
    assert.equal(new Set(LANGS.map((lang) => text(lang, key))).size, LANGS.length, `${key}: translated, not copied`);
  }
  // The key comes from the bridge's /setup page; the installer never shows one.
  assert.ok(!/web installer/i.test(text('en', 'pair.bridge_connect.subtitle')));
  // The language advice after the matching work: any firmware language is recognized.
  assert.match(text('en', 'pair.bridge_guide.step_flash'), /any language/);
  assert.equal(require('../lib/bridge-options.json').langs.length, 29, 'the name tables still cover every firmware language');
});

// What each view shows when Homey.__ fails: the English in the markup. It must be the
// English of locales/en.json, or the two drift apart and nobody sees it.
const unescape = (html) => html.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const squeeze = (value) => value.replace(/\s+/g, ' ').trim();

function fallbacks(file) {
  const out = [];
  const re = /data-i18n="([^"]+)"[^>]*>([^<]*)</g;
  const html = read(file);
  for (let match = re.exec(html); match; match = re.exec(html)) out.push({ key: match[1], text: squeeze(unescape(match[2])) });
  return out;
}

const VIEWS = [
  'drivers/bridge/pair/guide.html',
  'drivers/bridge/pair/connect.html',
  'drivers/mera_comfort/pair/start.html',
  'settings/index.html',
];

test('the English written into the views is the English of locales/en.json', () => {
  for (const file of VIEWS) {
    const list = fallbacks(file);
    assert.ok(list.length >= 5, `${file}: data-i18n elements`);
    for (const { key, text: fallback } of list) {
      for (const lang of LANGS) assert.ok(text(lang, key), `${file}: ${key} has no text in ${lang}`);
      assert.equal(fallback, squeeze(text('en', key)), `${file}: fallback of ${key}`);
    }
  }
});

test('both pairing guides point at the other device type and at installers that exist', () => {
  const guide = read('drivers/bridge/pair/guide.html');
  const start = read('drivers/mera_comfort/pair/start.html');
  const keysOf = (html) => [...html.matchAll(/<li data-i18n="([^"]+)"/g)].map((match) => match[1]);
  // What to know before buying or flashing anything is a plain list above the steps
  // ("check your model" stood after flashing, "remove the proxy device first" was
  // step 8); the numbered list is the steps in the order they are done.
  const before = /<ul class="aq-before">([\s\S]*?)<\/ul>/.exec(guide);
  const steps = /<ol>([\s\S]*?)<\/ol>/.exec(guide);
  assert.ok(before && steps && before.index < steps.index, 'the plain list comes first');
  assert.deepEqual(keysOf(before[1]), ['pair.bridge_guide.step_models', 'pair.bridge_guide.step_one_path', 'pair.bridge_guide.step_proxy_hint']);
  assert.deepEqual(keysOf(steps[1]), [
    'pair.bridge_guide.step_hardware', 'pair.bridge_guide.step_flash', 'pair.bridge_guide.step_key',
    'pair.bridge_guide.step_setup', 'pair.bridge_guide.step_maintenance',
  ]);
  assert.equal((guide.match(/<ol>/g) || []).length, 1);
  assert.ok(keysOf(start).includes('pair.start.step_bridge_hint'), 'the proxy guide mentions the bridge type');
  assert.match(guide, /href="https:\/\/[a-z0-9]+\.github\.io\/geberit-aquaclean-bridge-for-esp\/"/);
  assert.match(guide, /href="https:\/\/github\.com\/barloew\/geberit-aquaclean-bridge-for-esp"/);
  assert.match(start, /href="https:\/\/[a-z0-9]+\.github\.io\/homey-geberit-aquaclean"/);
});

// The views of one pairing session share one document and one script scope. The link
// handler is a listener on that document: every view that registered its own made a
// tap on a link open it once more.
test('the pairing views open a link once, however many of them were shown, and can be shown twice', () => {
  const vm = require('node:vm');
  const scriptOf = (file) => /<script type="application\/javascript">([\s\S]*?)<\/script>/.exec(read(file))[1];
  const run = (files) => {
    const listeners = [];
    const popups = [];
    const element = () => ({
      textContent: '', placeholder: '', value: '', dataset: {}, selectedOptions: [], disabled: false,
      addEventListener() {}, appendChild() {}, dispatchEvent() {}, getAttribute: () => null,
    });
    const elements = new Map();
    const document = {
      addEventListener: (type, fn) => { if (type === 'click') listeners.push(fn); },
      getElementById: (id) => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); },
      querySelectorAll: () => [],
      createElement: () => element(),
    };
    const window = {};
    const context = vm.createContext({
      document,
      window,
      Event: function Event() {},
      Homey: {
        __: (key) => key, setTitle() {}, popup: (url) => popups.push(url), emit: async () => [], createDevice: async () => {}, done() {},
      },
    });
    // One scope for all of them, as in Homey: a script is evaluated in the same context.
    for (const file of files) vm.runInContext(scriptOf(file), context, { filename: file });
    const link = { href: 'https://example.org/installer' };
    const event = { target: { closest: (selector) => (selector === 'a[href^="http"]' ? link : null) }, preventDefault() {} };
    for (const fn of listeners) fn(event);
    return { listeners: listeners.length, popups };
  };
  const guide = 'drivers/bridge/pair/guide.html';
  const connect = 'drivers/bridge/pair/connect.html';
  const start = 'drivers/mera_comfort/pair/start.html';
  for (const files of [[guide], [connect], [start], [guide, connect], [guide, connect, guide, connect], [start, start]]) {
    const result = run(files);
    assert.deepEqual([result.listeners, result.popups], [1, ['https://example.org/installer']], files.join(' + '));
  }
  // No name of a view's script is left in the shared scope to collide with the next.
  for (const file of [guide, connect, start]) {
    const script = scriptOf(file).trim();
    assert.ok(script.includes('(function () {') && script.endsWith('})();'), `${file} is wrapped in an IIFE`);
    assert.ok(!/^\s{0,2}(const|let|function)\s/m.test(script.slice(0, script.indexOf('(function () {'))), `${file}: nothing is declared outside it`);
    assert.match(script, /if \(!window\.aqcLinkHandler\) \{\s*window\.aqcLinkHandler = true;/);
  }
});

// --- the app settings page (rank 30) ---------------------------------------------------------------

// Runs the page's own script against a recording DOM and a Homey that translates from
// the given locale (or fails, or knows no key at all, to see the fallback).
function settingsPage({ lang, broken = false, missing = false, stored = {}, api } = {}) {
  const html = read('settings/index.html');
  const scripts = [...html.matchAll(/<script type="text\/javascript">([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  assert.equal(scripts.length, 1, 'one inline script');

  const element = (extra = {}) => {
    const listeners = {};
    return {
      textContent: '', className: '', value: '', disabled: false, ...extra,
      addEventListener(type, fn) { listeners[type] = fn; },
      click() { return listeners.click.call(this); },
    };
  };
  const translated = fallbacks('settings/index.html').map(({ key, text: fallback }) => ({
    key, textContent: fallback, getAttribute: () => key,
  }));
  const byId = { host: element(), port: element(), result: element(), test: element(), save: element() };
  const state = { ready: 0, saved: {}, apiCalls: [] };
  const Homey = {
    __(key) {
      if (broken) throw new Error('no translations');
      if (missing) return key; // what Homey gives back for a key it does not have
      const value = LOCALES[lang][key];
      return value === undefined ? key : value;
    },
    get(name, callback) { callback(null, stored[name]); },
    set(name, value, callback) { state.saved[name] = value; callback(null); },
    api(method, url, body, callback) { state.apiCalls.push(`${method} ${url}`); api(callback); },
    ready() { state.ready += 1; },
  };
  const context = vm.createContext({
    document: {
      querySelectorAll: (selector) => (selector === '[data-i18n]' ? translated : []),
      getElementById: (id) => byId[id],
    },
    encodeURIComponent,
  });
  vm.runInContext(scripts[0], context);
  context.onHomeyReady(Homey);
  return { translated, byId, state };
}

test('the settings page is in all 13 languages and says that bridge devices are set up per device', () => {
  const keys = fallbacks('settings/index.html').map(({ key }) => key);
  assert.ok(keys.includes('settings.proxy_title') && keys.includes('settings.bridge_title') && keys.includes('settings.bridge_hint'));
  for (const lang of LANGS) {
    const page = settingsPage({ lang, stored: { proxyHost: '10.0.0.5', proxyPort: 6054 } });
    assert.equal(page.state.ready, 1, `${lang}: Homey.ready()`);
    for (const el of page.translated) {
      assert.equal(el.textContent, text(lang, el.key), `${lang}: ${el.key}`);
      assert.notEqual(el.textContent, el.key);
    }
    assert.equal(page.byId.host.value, '10.0.0.5');
    assert.equal(page.byId.port.value, 6054);
    // What the bridge block must say, in every language: not here, in the device settings.
    assert.match(text(lang, 'settings.bridge_hint'), /ESP32-S3/, lang);
    assert.match(text(lang, 'settings.bridge_hint'), /API/, lang);
    assert.match(text(lang, 'settings.proxy_hint'), /github\.io\/homey-geberit-aquaclean/, lang);
  }
  for (const key of ['settings.proxy_hint', 'settings.bridge_hint', 'settings.saved']) {
    assert.equal(new Set(LANGS.map((lang) => text(lang, key))).size, LANGS.length, `${key}: translated, not copied`);
  }
});

test('the settings page shows its messages in the language of Homey', () => {
  // An invalid address, then a valid one that is saved.
  const page = settingsPage({ lang: 'de' });
  assert.equal(page.byId.port.value, 6053, 'the default port');
  page.byId.host.value = 'not a host!';
  page.byId.save.click();
  assert.equal(page.byId.result.textContent, text('de', 'pair.proxy.invalidHost'));
  assert.equal(page.byId.result.className, 'bad');
  assert.deepEqual(page.state.saved, {});
  page.byId.host.value = ' 192.168.1.50 ';
  page.byId.port.value = '70000';
  page.byId.save.click();
  assert.equal(page.byId.result.textContent, text('de', 'pair.proxy.invalidPort'));
  page.byId.port.value = '6053';
  page.byId.save.click();
  assert.deepEqual(page.state.saved, { proxyHost: '192.168.1.50', proxyPort: 6053 });
  assert.equal(page.byId.result.textContent, text('de', 'settings.saved'));
  assert.equal(page.byId.result.className, 'ok');

  // The test button: a device without bluetooth_proxy, a failure, and a proxy.
  const info = { name: 'esp', esphomeVersion: '2026.10.0', model: 'esp32-c3', macAddress: 'AA:BB', bluetoothProxy: false };
  const noProxy = settingsPage({ lang: 'ko', api: (callback) => callback(null, info) });
  noProxy.byId.host.value = 'proxy.local';
  noProxy.byId.test.click();
  assert.deepEqual(noProxy.state.apiCalls, ['GET /testProxy?host=proxy.local&port=6053']);
  assert.ok(noProxy.byId.result.textContent.endsWith(text('ko', 'pair.proxy.noProxy')));
  assert.equal(noProxy.byId.test.disabled, false, 'the button is enabled again');

  const failed = settingsPage({ lang: 'ar', api: (callback) => callback(new Error('ECONNREFUSED')) });
  failed.byId.host.value = 'proxy.local';
  failed.byId.test.click();
  assert.equal(failed.byId.result.textContent, `${text('ar', 'pair.proxy.failed')}: ECONNREFUSED`);

  const good = settingsPage({ lang: 'no', api: (callback) => callback(null, { ...info, bluetoothProxy: true }) });
  good.byId.host.value = 'proxy.local';
  good.byId.test.click();
  assert.match(good.byId.result.textContent, /esp32-c3/);
  assert.equal(good.byId.result.className, 'ok');
});

test('the settings page falls back to readable English when the translation call fails', () => {
  const page = settingsPage({ broken: true });
  assert.equal(page.state.ready, 1);
  for (const el of page.translated) assert.equal(el.textContent, squeeze(text('en', el.key)), el.key);
  page.byId.save.click();
  assert.equal(page.byId.result.textContent, text('en', 'pair.proxy.invalidHost'));
  page.byId.host.value = 'proxy.local';
  page.byId.save.click();
  assert.equal(page.byId.result.textContent, text('en', 'settings.saved'));
  // A key Homey does not know comes back as the key itself. It must never be shown.
  const unknown = settingsPage({ missing: true });
  for (const el of unknown.translated) assert.equal(el.textContent, squeeze(text('en', el.key)), el.key);
  unknown.byId.save.click();
  assert.equal(unknown.byId.result.textContent, text('en', 'pair.proxy.invalidHost'));
  // Every text the script asks for has an English fallback that equals locales/en.json.
  const script = read('settings/index.html');
  const asked = [...script.matchAll(/\bt\('([^']+)'\)/g)].map((match) => match[1]);
  assert.ok(asked.length >= 6);
  const fallback = vm.runInNewContext(`(${/const FALLBACK = (\{[\s\S]*?\});/.exec(script)[1]})`);
  for (const key of asked) assert.equal(fallback[key], text('en', key), `FALLBACK of ${key}`);
});

test('the address setting of a bridge device says that the device follows the bridge', () => {
  const bridge = app.drivers.find((driver) => driver.id === 'bridge');
  const host = bridge.settings.flatMap((group) => group.children || []).find((child) => child.id === 'host');
  assert.deepEqual(Object.keys(host.hint).sort(), [...LANGS].sort());
  assert.match(host.hint.en, /follows the bridge by itself when its IP address changes/);
  assert.equal(new Set(Object.values(host.hint)).size, LANGS.length, 'translated, not copied');
  for (const lang of LANGS) {
    assert.match(host.hint[lang], /aquaclean-xxxxxx\.local/, lang);
    assert.match(host.hint[lang], /Homey/, lang);
  }
  // What makes that true: Homey's mDNS discovery of the bridge by its MAC address.
  assert.equal(bridge.discovery, 'esphome');
  assert.equal(app.discovery.esphome.id, '{{txt.mac}}');
});

// --- README.md, firmware/README.md (ranks 19, 20, 21) -------------------------------------------------

const README = read('README.md');
const FIRMWARE = read('firmware/README.md');
const NOTICES = read('THIRD_PARTY_NOTICES.md');

// GitHub's anchor of a heading.
const slug = (heading) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');
const headings = (markdown) => [...markdown.matchAll(/^#{1,6} +(.+?)\s*$/gm)].map((match) => slug(match[1]));
const links = (markdown) => [...markdown.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]);

test('every anchor and file link in the documentation leads somewhere', () => {
  for (const [file, markdown] of [['README.md', README], ['firmware/README.md', FIRMWARE], ['THIRD_PARTY_NOTICES.md', NOTICES]]) {
    const anchors = new Set(headings(markdown));
    for (const link of links(markdown)) {
      if (/^https?:/.test(link)) continue;
      if (link.startsWith('#')) {
        assert.ok(anchors.has(link.slice(1)), `${file}: no heading for ${link}`);
        continue;
      }
      const target = path.posix.join(path.posix.dirname(file), link.split('#')[0]);
      assert.ok(exists(target), `${file}: ${link} does not exist`);
    }
  }
});

test('the README explains proxy or bridge, sets up both and answers questions about both', () => {
  const sections = headings(README);
  for (const heading of ['proxy-or-bridge', 'setup-esphome-proxy', 'setup-esp32-s3-bridge', 'maintenance-functions', 'faq']) {
    assert.ok(sections.includes(heading), `README.md: section ${heading}`);
  }
  const mustSay = [
    /One path per toilet, never both/, // not both against one toilet
    /Nothing carries over between the two device types/, // capability ids and Flows
    /`aquaclean_\*`/, /`aqc_\*`/,
    /cannot run\s+the bridge firmware/, // which boards work
    /at least 8 MB flash/,
    /Route: Native API/, /AquaClean Setup/, /192\.168\.4\.1\/setup/, /Generate random key/,
    /AquaClean 4000/, /Alba/, /\/maintenance/,
    /one first run on real hardware/, // honest about the bridge: one run, and what it showed
    /the toilet refused to pair with the bridge/, /the remote control could\s+not be passed through to the toilet/,
    // The remote control paired with the bridge: what it did, what it cost, and the way out.
    /the bridge itself carried out the keys it knows/,
    /lost the toilet\s+every few seconds for several minutes/, /press \*\*Forget the remote control\*\* on the repair\s+screen \*\*Pairing\*\*/,
    /orientation light cannot be switched on a\s+Mera Comfort/, /hung once after\s+moving to another Wi-Fi access point/,
    /Most of the driver has still not been looked\s+at on hardware/,
    /\*\*Proxy: /, /\*\*Bridge: /, // the FAQ covers both
  ];
  for (const pattern of mustSay) assert.match(README, pattern);
  // The comparison table has one row per line, each with the two device types.
  const table = README.split('\n').filter((line) => line.startsWith('| ') && !line.startsWith('| File'));
  assert.ok(table.length >= 10, 'the comparison table');
  for (const row of table) assert.equal(row.split('|').length, 5, row);
});

test('the firmware guide gives the route, the language advice, the key, the hotspot, the models and the maintenance gate', () => {
  for (const pattern of [
    /Route: Native API/, /an MQTT image cannot be added to Homey/, /Any language works/,
    /aquaclean-xxxxxx\.local\/setup/, /192\.168\.4\.1\/setup/, /AquaClean Setup/,
    /AquaClean 4000/, /Alba/, /\/maintenance/, /can only be switched off/,
    /One path per toilet/, /Apple HomeKit is compiled into every web-installer image/,
  ]) assert.match(FIRMWARE, pattern);
  // HomeKit is a switch of the running firmware, which the app has; not a compile-time option only.
  assert.ok(!/HomeKit is a\s+compile-time option/.test(FIRMWARE));
  assert.ok(app.capabilities.aqc_homekit && app.capabilities.aqc_homekit_code, 'the switch and the code the guide describes');
});

test('nothing in the documentation overstates what the bridge driver covers', () => {
  const changelog = json('.homeychangelog.json');
  for (const text_ of [README, FIRMWARE, read('README.txt'), read('README.no.txt'), ...Object.values(changelog['1.15.0']), ...Object.values(changelog['1.15.2']), ...Object.values(changelog['1.16.0']), ...Object.values(changelog['1.16.1']), ...Object.values(changelog['1.16.2'])]) {
    // The first hardware run was one toilet, one board and one test build.
    assert.ok(!/\b(fully|now) (verified|tested|confirmed) on real hardware/i.test(text_), 'verified on real hardware');
    assert.ok(!/every (bridge )?function/i.test(text_), 'every function');
    assert.ok(!/hver funksjon mappes|alle bridge-funksjoner/i.test(text_));
    assert.ok(!/no external dependencies/i.test(text_));
  }
  // What the README says is not offered is really not there, and the remote control's
  // buttons, which it does promise, are.
  const { SPECS } = require('../lib/bridge-entities');
  const keys = new Set(SPECS.flatMap((spec) => [spec.bridgeKey, ...(spec.altKeys || [])]));
  for (const key of ['demo_mode', 'profile_1_irk_show', 'profile_1_user_ha_device']) {
    assert.ok(!keys.has(key), `${key} is documented as not offered`);
  }
  assert.match(README, /Not offered from Homey on the bridge/);
  // The lifetime counters that were "a few extra statistics" are mapped now, so neither
  // file lists statistics as left out.
  for (const key of ['stat_oscillation', 'stat_lady_oscillation', 'stat_cleaning', 'stat_system_flush']) assert.ok(keys.has(key), key);
  assert.ok(!/extra\s+statistics/.test(README) && !/extra\s+statistics/.test(FIRMWARE));
  // 1.16.0 said "Commands now reach every function on the toilet", in 13 languages.
  assert.deepEqual(Object.keys(changelog['1.16.0']).sort(), [...LANGS].sort());
  const claimed = ['reach every function', 'når nå alle funksjonene', 'bereiken nu elke functie', 'erreichen jetzt jede Funktion',
    'atteignent désormais toutes les fonctions', 'raggiungono tutte le funzioni', 'a todas las funciones', 'do każdej funkcji',
    'når nu alle toilettets funktioner', 'når nu alla funktioner', 'до всех функций', '모든 기능에 전달', 'إلى كل وظائف'];
  for (const lang of LANGS) {
    for (const claim of claimed) assert.ok(!changelog['1.16.0'][lang].includes(claim), `1.16.0 ${lang}: ${claim}`);
  }
  assert.match(changelog['1.16.0'].en, /arrive at the toilet for the functions the app has/);
  assert.match(changelog['1.16.0'].no, /for funksjonene appen har/);
  assert.ok(app.flow.triggers.some((card) => card.id === 'bridge_remote_button_any'), 'the remote button trigger');
  assert.equal(app.version, pkg.version);
  assert.ok(Object.keys(changelog).includes(app.version), 'no entry was added or removed for the current version');
  // 1.16.4: one sentence in 13 languages, on the light tile of a toilet that does not report its light.
  assert.equal(app.version, '1.16.6');
  assert.deepEqual(Object.keys(changelog).slice(0, 3), ['1.16.6', '1.16.5', '1.16.4'], 'the newest entry comes first');
  assert.deepEqual(Object.keys(changelog['1.16.4']), LANGS);
  // 1.16.6: the bridge's texts in Homey's language, and the proxy's icons and button names.
  assert.deepEqual(Object.keys(changelog['1.16.6']), LANGS);
  assert.equal(new Set(Object.values(changelog['1.16.6'])).size, LANGS.length, 'every language has its own text');
  // 1.16.5: the bridge has the proxy's icon.
  assert.deepEqual(Object.keys(changelog['1.16.5']), LANGS);
  assert.equal(new Set(Object.values(changelog['1.16.5'])).size, LANGS.length, 'every language has its own text');
  for (const lang of LANGS) {
    const entry = changelog['1.16.4'][lang];
    assert.match(entry, /Mera Comfort/, `1.16.4 ${lang}`);
    if (lang !== 'en') assert.notEqual(entry, changelog['1.16.4'].en, `1.16.4 ${lang} is English`);
    assert.match(entry, /^[^.!?。]+\.$/, `1.16.4 ${lang}: one sentence`);
    assert.ok(!/\u2014| \u2013 /.test(entry), `1.16.4 ${lang}: a dash`);
  }
  // 1.16.3: one sentence in 13 languages, on how the bridge firmware is credited.
  assert.deepEqual(Object.keys(changelog['1.16.3']), LANGS);
  assert.equal(changelog['1.16.3'].en, `The bridge firmware is now credited as the project ${PROJECT}, at its author's request.`);
  assert.match(changelog['1.16.3'].no, /krediteres nå som prosjektet barloew\/geberit-aquaclean-bridge-for-esp, etter ønske fra forfatteren\.$/);
  for (const lang of LANGS) {
    const entry = changelog['1.16.3'][lang];
    assert.ok(entry.includes(PROJECT) && !PERSON.test(entry), `1.16.3 ${lang}: names the project`);
    if (lang !== 'en') assert.notEqual(entry, changelog['1.16.3'].en, `1.16.3 ${lang} is English`);
    assert.match(entry, /^[^.!?。]+\.$/, `1.16.3 ${lang}: one sentence`);
    assert.ok(!/\u2014| \u2013 /.test(entry), `1.16.3 ${lang}: a dash`);
  }
  // 1.16.2: what the second hardware run led to, in 13 languages, as a short entry.
  assert.deepEqual(Object.keys(changelog['1.16.2']).sort(), [...LANGS].sort());
  const latest = changelog['1.16.2'];
  assert.match(latest.en, /second run on real hardware, on the same Mera Comfort/);
  assert.match(latest.en, /"Anal shower" and "Lady shower"/);
  assert.match(latest.no, /«Analdusj» og «Damedusj»/);
  assert.match(latest.en, /dryer, odor extraction and fourth profile keys.*for bridge firmware that reports them/);
  assert.match(latest.en, /Geberit Home app and for Apple Home/);
  assert.match(latest.en, /"Exit maintenance" button/);
  const view = (lang, key) => text(lang, key);
  for (const lang of LANGS) {
    assert.ok(latest[lang].includes('Mera Comfort') && latest[lang].includes('ESP32-S3'), `1.16.2 ${lang}: names the toilet and the board`);
    if (lang !== 'en') assert.notEqual(latest[lang], latest.en, `1.16.2 ${lang} is English`);
    assert.ok(latest[lang].length < changelog['1.16.1'][lang].length, `1.16.2 ${lang}: a short entry`);
    assert.ok(!/\u2014| \u2013 /.test(latest[lang]), `1.16.2 ${lang}: a dash`);
    // It names the showers, the status, the views and the button as the app shows them.
    for (const word of [app.capabilities.aqc_shower.title[lang], app.capabilities.aqc_lady_shower.title[lang], app.capabilities.aqc_odor_running.title[lang],
      view(lang, 'repair.pairing.title'), view(lang, 'repair.lid.title'), view(lang, 'repair.lid.maintenance_off'), 'Geberit Home', 'Apple Home']) {
      assert.ok(latest[lang].includes(word), `1.16.2 ${lang}: ${word}`);
    }
  }
  // 1.16.1: what the first hardware run showed, the bad news included, in 13 languages.
  assert.deepEqual(Object.keys(changelog['1.16.1']).sort(), [...LANGS].sort());
  const news = changelog['1.16.1'];
  assert.match(news.en, /first run on real hardware, on one Mera Comfort with a test build of the bridge firmware/);
  assert.match(news.en, /the toilet refused to pair with the bridge, so the remote control could not be passed through to the toilet/);
  assert.match(news.en, /the bridge can hang after moving to another Wi-Fi access point/);
  assert.match(news.no, /nektet toalettet å koble seg sammen med bridgen, så fjernkontrollen kunne ikke sendes videre til toalettet/);
  for (const lang of LANGS) {
    assert.ok(news[lang].includes('Mera Comfort') && news[lang].includes('ESP32-S3'), `1.16.1 ${lang}: names the toilet and the board`);
    if (lang !== 'en') assert.notEqual(news[lang], news.en, `1.16.1 ${lang} is English`);
    assert.ok(news[lang].length < changelog['1.16.0'][lang].length, `1.16.1 ${lang}: a short entry`);
  }
});

// --- fix round 2: what the README says the app presses, sets and has checked -------------------------

test('the README does not say the app presses the clear-cache button, which is a factory reset', () => {
  assert.ok(!/presses them to recover/.test(README));
  assert.match(README, /\*\*clear-cache\*\* button is only ever pressed by you/);
  assert.match(README, /never factory-resets the proxy on its own/);
  assert.match(read('docs/ESP32_SETUP.md'), /the app never presses it on\s+its own/);
  // And the code agrees: the breaker and the Flow card only ever name the restart button.
  const device = read('drivers/mera_comfort/device.js');
  assert.match(device, /deliberately never presses the factory-reset/);
  assert.ok(!/pressProxyButton\('clear_ble_cache'\)/.test(device) && !/pressProxyButton\('clear_ble_cache'\)/.test(read('app.js')));
});

test('the bridge time zone is kept equal to Homey\'s by a device setting, can be set from the repair screen, and both guides say so', () => {
  const setting = app.drivers.find((driver) => driver.id === 'bridge').settings
    .flatMap((group) => group.children || []).find((child) => child.id === 'sync_timezone');
  for (const [file, markdown] of [['README.md', README], ['firmware/README.md', FIRMWARE]]) {
    assert.ok(!/Homey cannot set it/.test(markdown), `${file}: no longer true`);
    assert.ok(!/Homey never changes it by\s+itself/.test(markdown), `${file}: no longer true since the device setting`);
    assert.match(markdown, /Use Homey's time zone/, file);
    assert.match(markdown, /Europe\/Amsterdam/, file);
    // The setting the guides name is the one in the device settings, by its label.
    assert.ok(markdown.replace(/\s+/g, ' ').includes(`**${setting.label.en}**`), `${file}: names the setting`);
    assert.match(markdown, /on by default/, file);
  }
  assert.equal(setting.value, true);
  assert.ok(!read('drivers/bridge/repair/error_status.html').includes('never by itself'));
  // The button the guides name is the one in the view, in the words of the locale file.
  assert.equal(text('en', 'repair.bridge_status.tz_set'), "Use Homey's time zone");
  assert.ok(read('drivers/bridge/repair/error_status.html').includes('data-i18n="repair.bridge_status.tz_set"'));
});

test('the hardware checks of the bridge driver are in the repository, linked, and quote the app as it is', () => {
  const plan = read('docs/BRIDGE_TEST_PLAN.md');
  assert.ok(links(README).includes('docs/BRIDGE_TEST_PLAN.md'), 'linked from the README');
  assert.ok(links(FIRMWARE).includes('../docs/BRIDGE_TEST_PLAN.md'), 'linked from the firmware guide');
  // Its own links lead somewhere, the anchor in PROTOCOL.md included.
  for (const link of links(plan)) {
    if (/^https?:/.test(link)) continue;
    const [file, anchor] = link.split('#');
    assert.ok(exists(path.posix.join('docs', file)), link);
    if (anchor) assert.ok(headings(read(path.posix.join('docs', file))).includes(anchor), link);
  }
  for (const section of ['Pairing and key errors', 'Session summary and values', 'Controls of the visit in progress',
    'Toilet link and maintenance', 'Calibrate lid', 'Users, profiles and linking', 'Pairing view',
    'Capabilities the model does not have', 'Address changes, unplugging and restarting', 'Dates and counters']) {
    assert.match(plan, new RegExp(`^## \\d+\\. ${section}`, 'm'), section);
  }
  // The credit names the project, with its link, and no person.
  assert.match(plan, /bridge firmware of the open source project\s+\[barloew\/geberit-aquaclean-bridge-for-esp\]\(https:\/\/github\.com\/barloew\/geberit-aquaclean-bridge-for-esp\)/);
  assert.ok(!PERSON.test(plan), 'the test plan names the project, not its author');

  // The log lines it tells a tester to look for are lines the app writes.
  const source = ['drivers/bridge/device.js', 'drivers/bridge/driver.js', 'lib/bridge-report.js', 'lib/bridge-link.js']
    .map(read).join('\n');
  const flat = plan.replace(/\s+/g, ' ');
  for (const line of ['---- bridge session summary ----', 'entities listed: ', 'capabilities that take an entity',
    'bound capabilities got a state', 'options from the entity', 'time zone: the bridge lists a time zone select',
    'time zone: the bridge was set from', 'the bridge has no connection to the toilet',
    'capabilities whose entity the bridge lists now', 'lid: sent "',
    'lid: the repair view was closed with the opening angle open: saved the position',
    'device link: the bridge waits', 'pairing: the bridge was told to forget its toilet and search for a nearby one',
    'pairing: the bridge was told to discover the toilet', 'capabilities this toilet has no entity for',
    'entities matched: not removing any capability', 'the bridge had not identified the toilet when this session started',
    'mDNS: the bridge is at', 'following it', 'than the one this device was paired with',
    'is neither a fault code nor a known "no error"']) {
    assert.ok(flat.includes(line), `the plan names: ${line}`);
    assert.ok(source.includes(line.replace(/"/g, '\\"')) || source.includes(line), `the app logs: ${line}`);
  }
  // The messages it quotes are the English of the locale file.
  for (const key of ['error.bridge.key_wrong', 'error.bridge.not_seated', 'warning.bridge.toilet_not_connected',
    'error.bridge.disconnected']) {
    assert.ok(flat.includes(text('en', key)), key);
  }
  for (const key of ['error.bridge.key_invalid', 'error.bridge.key_required', 'error.bridge.key_unexpected',
    'error.bridge.maintenance_off', 'error.bridge.maintenance_remote_only', 'error.bridge.toilet_not_connected',
    'error.bridge.lid_seated']) {
    const quoted = /"([^"]+?) \.\.\."/g;
    const starts = [...flat.matchAll(quoted)].map((match) => match[1]);
    assert.ok(starts.some((start) => text('en', key).startsWith(start)), `${key} is quoted by its first words`);
  }
  for (const title of ['A remote control button was pressed', 'The connection to the bridge is lost',
    'The connection to the bridge is restored', 'Restart the bridge', 'Set a profile level', 'Start the anal shower', 'Stop the anal shower']) {
    assert.ok(flat.includes(`"${title}"`), title);
    assert.ok([...app.flow.triggers, ...app.flow.actions].some((card) => card.id.startsWith('bridge_') && card.title.en === title), title);
  }

  // The time-outs it states are the ones in the code.
  const { PING_INTERVAL_MS, PING_ATTEMPTS } = require('../lib/bridge-link');
  assert.equal(PING_INTERVAL_MS, 5000);
  assert.equal(PING_ATTEMPTS, 3);
  assert.match(plan, /pings the bridge every 5 s and gives up after three unanswered\s+pings/);
  assert.match(plan, /about 20 to 25 s/);
  const bridgeDevice = read('drivers/bridge/device.js');
  assert.match(bridgeDevice, /const LINK_LOST_AFTER_MS = 60 \* 1000;/);
  assert.match(bridgeDevice, /const PRUNE_DELAY_MS = 3 \* 60 \* 1000;/);
  assert.match(bridgeDevice, /const VALUE_CHECK_MS = 30 \* 1000;/);
  assert.match(bridgeDevice, /const TOILET_WARNING_DELAY_MS = 20 \* 1000;/);
  assert.equal(require('../lib/bridge-match.json').firmware.version, '1.38.0');
  assert.match(plan, /shows 1\.38\.0/);

  // Both device types get the open cross-check of the descaling date.
  assert.match(plan, /Last descaling, both device types/);
  assert.match(read('docs/PROTOCOL.md'), /Last descaling, both device types/);
});

// --- the store text (rank 38) -------------------------------------------------------------------------

// Homey shows README.txt to everyone and README.<language>.txt to a user of that
// language. English and Norwegian are written here; the other languages are translations
// of them (test/i18n-complete.test.js says which must exist).
//
// Homey's App Store guidelines (1.3, Readme) set its shape, and the app was sent back
// for it once: "one to two paragraphs tops", "URLs in the readme are not allowed", no
// list of features, capabilities and Flow cards, and "give credit to contributors in
// your App Manifest instead of your readme". The validator does not check any of it.
const storeTexts = () => LANGS.filter((lang) => lang !== 'en' && exists(`README.${lang}.txt`)).map((lang) => `README.${lang}.txt`);

test('the store text is two paragraphs without a link in every language, and says which path is the tested one', () => {
  const en = read('README.txt');
  const no = read('README.no.txt');
  const owner = app.contributing.donate.githubSponsors.username;
  const paragraphs = (value) => value.trim().split(/\n\s*\n/);
  assert.equal(paragraphs(en).length, 2);
  assert.ok(storeTexts().includes('README.no.txt'));
  assert.equal(storeTexts().length, LANGS.length - 1, 'one store text per language');
  // The links the text may not carry are where it says they are: on the pairing
  // screens, and the manifest has the project page.
  assert.ok(read('drivers/mera_comfort/pair/start.html').includes(`href="https://${owner}.github.io/homey-geberit-aquaclean"`));
  assert.ok(read('drivers/bridge/pair/guide.html').includes(`href="https://${owner}.github.io/geberit-aquaclean-bridge-for-esp/"`));
  for (const field of ['homepage', 'source', 'support']) assert.match(app[field], /^https:\/\/github\.com\//, field);
  // The credits are in the manifest: the bridge firmware as its project (its author asked
  // for that, 1.16.3), with the project's address, and jens62 by GitHub handle.
  assert.deepEqual(app.contributors.developers, [
    { name: PROJECT, website: PROJECT_URL },
    { name: 'jens62' },
  ]);
  for (const name of fs.readdirSync(ROOT)) {
    const match = /^README\.(.+)\.txt$/.exec(name);
    if (match) assert.ok(LANGS.includes(match[1]) && match[1] !== 'en', `${name} is not a language Homey reads`);
  }
  for (const file of ['README.txt', ...storeTexts()]) {
    const value = read(file);
    assert.ok(!/https?:|www\.|github\.(com|io)/i.test(value), `${file}: no URL in a store text`);
    assert.equal(paragraphs(value).length, 2, `${file}: two paragraphs`);
    assert.ok(value.length < 1800, `${file}: short (${value.length} characters)`);
    assert.ok(!/\*\*|\]\(|^#|`/m.test(value), `${file}: plain text, no Markdown`);
    assert.ok(!/jens62/.test(value), `${file}: credits belong in the manifest`);
    // Names of products, projects and boards stay as they are, in Latin letters.
    for (const word of [PROJECT, 'ESP32-S3', 'ESP32', 'Mera Comfort', 'Geberit AG', 'ESPHome', 'Bluetooth', 'Homey', 'Geberit AquaClean']) {
      assert.ok(value.includes(word), `${file}: ${word}`);
    }
    assert.equal((value.match(/barloew/g) || []).length, 1, `${file}: the firmware is named once, as its project`);
    assert.ok(!PERSON.test(value), `${file}: the project, not its author`);
  }
  assert.match(en, /never both/);
  assert.match(no, /aldri begge/);
  // One run on one toilet, and what a buyer of a board has to know from it.
  assert.match(en, /it has had one first run on real hardware, on a Mera Comfort, where the toilet refused to pair with the bridge, so the remote control could not be passed through to the toilet/);
  assert.match(no, /én første kjøring på ekte maskinvare, på en Mera Comfort, der toalettet nektet å koble seg sammen med bridgen, så fjernkontrollen ikke kunne sendes videre til toalettet/);
  for (const file of ['README.txt', ...storeTexts()]) {
    assert.equal((read(file).match(/Mera Comfort/g) || []).length, 2, `${file}: the proxy's toilet and the bridge's first run`);
  }
  assert.ok(!/not yet verified/.test(en) && !/ikke verifisert/.test(no));
  // The pairing guide says the same, right before a bridge is added.
  assert.equal(text('en', 'pair.bridge_guide.note'), 'This path is experimental. With this app it has had one first run on real hardware, '
    + 'on a Mera Comfort, where the toilet refused to pair with the bridge, so the remote control could not be passed through to the toilet. '
    + 'Continue and Homey will connect to the bridge.');
  assert.ok(read('drivers/bridge/pair/guide.html').includes(text('en', 'pair.bridge_guide.note')));
  for (const lang of LANGS) {
    assert.ok(text(lang, 'pair.bridge_guide.note').includes('Mera Comfort'), `${lang}: the pairing note names the toilet of the first run`);
    if (lang !== 'en') assert.notEqual(text(lang, 'pair.bridge_guide.note'), text('en', 'pair.bridge_guide.note'), lang);
  }
  assert.match(pkg.description, /proxy/i);
  assert.match(pkg.description, /bridge firmware of the open source project barloew\/geberit-aquaclean-bridge-for-esp\./);
});

// --- the credit for the bridge firmware (1.16.3) ----------------------------------------------------------

test('what a user reads credits the bridge firmware as the project barloew/geberit-aquaclean-bridge-for-esp, never as a person', () => {
  // Every string of the manifest and of the locale files, each with where it stands.
  const strings = [];
  const walk = (value, where) => {
    if (typeof value === 'string') strings.push([where, value]);
    else if (value && typeof value === 'object') for (const [key, inner] of Object.entries(value)) walk(inner, `${where}.${key}`);
  };
  walk(app, 'app.json');
  for (const lang of LANGS) walk(json(`locales/${lang}.json`), `locales/${lang}.json`);
  walk({ description: pkg.description }, 'package.json');
  // The store texts, and the views of the bridge driver as a user sees them: without
  // the comments and the scripts, which are the app's own notes and code.
  for (const file of ['README.txt', ...storeTexts()]) strings.push([file, read(file)]);
  const views = [];
  for (const folder of ['pair', 'repair']) {
    for (const name of fs.readdirSync(path.join(ROOT, 'drivers', 'bridge', folder))) views.push(`drivers/bridge/${folder}/${name}`);
  }
  assert.ok(views.length >= 6, `bridge views found: ${views.length}`);
  for (const file of views) {
    strings.push([file, read(file).replace(/<!--[\s\S]*?-->/g, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '')]);
  }
  let named = 0;
  for (const [where, value] of strings) {
    if (!/barloew/i.test(value)) continue;
    named += 1;
    assert.ok(!PERSON.test(value), `${where}: credits "barloew" without the project name: ${value.slice(0, 160)}`);
  }
  // 3 texts in 13 locale files, 13 store texts, the views' English fallbacks, the
  // manifest's contributor (name and address) and the package description.
  assert.ok(named >= 3 * LANGS.length + LANGS.length + 4 + 2 + 1, `strings that name the project: ${named}`);
  // The check itself tells the two apart.
  for (const bad of ['firmware by barloew (MIT)', "barloew's firmware", 'av barloew:', 'barloew/geberit-aquaclean-bridge-for-esphome', 'Barloew']) assert.ok(PERSON.test(bad), bad);
  for (const good of [PROJECT, PROJECT_URL, `the project ${PROJECT}.`, `(${PROJECT})`]) assert.ok(!PERSON.test(good), good);

  // The link is where a link is allowed: on the pairing guide, opened through Homey.popup.
  const guide = read('drivers/bridge/pair/guide.html');
  assert.ok(guide.includes(`<a id="lnk-upstream" href="${PROJECT_URL}" data-i18n="pair.bridge_guide.link_upstream">${text('en', 'pair.bridge_guide.link_upstream')}</a>`));
  assert.match(guide, /Homey\.popup\(a\.href\)/);
  assert.equal(text('en', 'pair.bridge_guide.link_upstream'), `Original bridge firmware: the project ${PROJECT} (open source, MIT)`);
  assert.equal(text('no', 'pair.bridge_guide.link_upstream'), `Original bridge-firmware: prosjektet ${PROJECT} (åpen kildekode, MIT)`);
  for (const lang of LANGS) {
    for (const key of ['pair.bridge_guide.link_upstream', 'repair.pairing.app_remote_only', 'repair.lid.unlock_key']) {
      assert.ok(text(lang, key).includes(PROJECT), `${lang}: ${key} names the project`);
      if (lang !== 'en') assert.notEqual(text(lang, key), text('en', key), `${lang}: ${key} is English`);
    }
    assert.ok(text(lang, 'pair.bridge_guide.link_upstream').includes('MIT'), `${lang}: the licence`);
  }
  // The documents a reader opens say the same, with the link.
  for (const file of ['README.md', 'firmware/README.md', 'THIRD_PARTY_NOTICES.md', 'docs/BRIDGE_TEST_PLAN.md', 'docs/PROTOCOL.md', 'docs/REMOTE_MENU.md']) {
    const value = read(file);
    assert.ok(value.includes(`[${PROJECT}](${PROJECT_URL})`), `${file}: the project with its link`);
    assert.ok(!PERSON.test(value), `${file}: names the project, not its author`);
  }
  // The formal copyright line of the notices keeps its generic form.
  assert.match(NOTICES, /^### barloew\/geberit-aquaclean-bridge-for-esp\r?$/m);
  assert.match(NOTICES, /MIT License \(Copyright \(c\) 2026 the geberit-aquaclean-bridge-for-esp authors\)\./);
});

// --- links (rank 15) ------------------------------------------------------------------------------------

// Every file a user reads or that ships in the app. webinstall/ and esphome/webinstall/
// are the proxy installer's own sources: a change there rebuilds and republishes the
// firmware, so they are not part of this check.
function userFacingFiles() {
  const out = ['README.md', 'README.txt', ...storeTexts(), 'THIRD_PARTY_NOTICES.md', 'app.json', 'package.json', 'settings/index.html'];
  for (const dir of ['docs', 'firmware', 'locales']) {
    for (const name of fs.readdirSync(path.join(ROOT, dir))) if (/\.(md|json|ya?ml)$/.test(name)) out.push(`${dir}/${name}`);
  }
  for (const driver of fs.readdirSync(path.join(ROOT, 'drivers'))) {
    for (const folder of ['pair', 'repair']) {
      const dir = path.join(ROOT, 'drivers', driver, folder);
      if (fs.existsSync(dir)) for (const name of fs.readdirSync(dir)) out.push(`drivers/${driver}/${folder}/${name}`);
    }
  }
  return out;
}

test('every link to the project uses the GitHub account the project lives under', () => {
  // A renamed account keeps redirecting github.com, but its github.io pages answer 404:
  // both installers were unreachable from every link in the app for that reason.
  const owner = app.contributing.donate.githubSponsors.username;
  assert.match(app.source, new RegExp(`^https://github\\.com/${owner}/homey-geberit-aquaclean$`));
  assert.equal(app.homepage, app.source);
  assert.equal(app.support, `${app.source}/issues`);
  assert.equal(app.bugs.url, app.support);
  assert.equal(pkg.repository.url, `${app.source}.git`);
  const OWN = ['homey-geberit-aquaclean', 'geberit-aquaclean-bridge-for-esp'];
  let pages = 0;
  for (const file of userFacingFiles()) {
    const content = read(file);
    for (const match of content.matchAll(/([a-z0-9-]+)\.github\.io\/([a-z0-9-]+)/gi)) {
      if (!OWN.includes(match[2])) continue;
      pages += 1;
      const allowed = match[2] === 'geberit-aquaclean-bridge-for-esp' ? [owner, 'barloew'] : [owner];
      assert.ok(allowed.includes(match[1]), `${file}: ${match[0]}`);
    }
    for (const match of content.matchAll(/github\.com\/([a-z0-9-]+)\/([a-z0-9-]+)/gi)) {
      if (match[2] === 'homey-geberit-aquaclean') assert.equal(match[1], owner, `${file}: ${match[0]}`);
      if (match[2] === 'geberit-aquaclean-bridge-for-esp') assert.ok([owner, 'barloew'].includes(match[1]), `${file}: ${match[0]}`);
    }
  }
  assert.ok(pages >= 30, `installer links found: ${pages}`);
});

// --- THIRD_PARTY_NOTICES.md (rank 37) -------------------------------------------------------------------

test('the notices name every bundled package with its licence, and the README agrees', () => {
  const direct = Object.keys(pkg.dependencies);
  assert.deepEqual(direct, ['@2colors/esphome-native-api'], 'one direct runtime dependency');
  assert.match(NOTICES, /exactly one direct runtime dependency/);
  assert.ok(!/No third-party runtime code or dependency is bundled/.test(NOTICES));
  const lock = json('package-lock.json');
  const licenceWords = (licence) => String(licence).replace(/[()]/g, '').split(/\s+(?:AND|OR)\s+/i);
  let bundled = 0;
  for (const [location, entry] of Object.entries(lock.packages)) {
    if (!location || entry.dev) continue;
    bundled += 1;
    const name = location.replace(/^.*node_modules\//, '');
    const line = NOTICES.split(/\r?\n/).find((candidate) => candidate.includes(`\`${name}\``));
    assert.ok(line, `${name} is bundled but not in THIRD_PARTY_NOTICES.md`);
    const installed = json(`${location}/package.json`);
    const where = name === direct[0] ? NOTICES : line;
    for (const word of licenceWords(installed.license)) assert.ok(where.includes(word), `${name}: licence ${word}`);
  }
  assert.equal(bundled, 7, 'a new bundled package needs a line in the notices');
  assert.match(NOTICES, new RegExp(`\`@2colors/esphome-native-api\`\\]\\([^)]+\\)\\s+${lock.packages['node_modules/@2colors/esphome-native-api'].version.replace(/\./g, '\\.')}`));
  assert.match(README, /one runtime dependency/);
  assert.match(README, /@2colors\/esphome-native-api/);
});

test('the notices give every proxy capability icon one source, the one its own file names', () => {
  const dir = 'assets/capability-icons';
  const rows = new Map();
  for (const line of NOTICES.split(/\r?\n/)) {
    const cells = line.split('|').map((cell) => cell.trim());
    const file = /^`([a-z-]+\.svg)`$/.exec(cells[1] || '');
    if (!file) continue;
    assert.ok(!rows.has(file[1]), `${file[1]} is credited twice`);
    rows.set(file[1], (cells[2] || '').replace(/`/g, ''));
  }
  const files = fs.readdirSync(path.join(ROOT, dir)).filter((name) => name.endsWith('.svg'));
  assert.deepEqual([...rows.keys()].sort(), [...files].sort(), 'one table row per icon file');
  let mdi = 0;
  let jens = 0;
  for (const name of files) {
    const svg = read(`${dir}/${name}`);
    const glyph = /Material Design Icons "([a-z-]+)"/.exec(svg);
    const drawing = /graphics\/([A-Za-z_]+\.svg) fra github\.com\/jens62\/geberit-aquaclean/.exec(svg);
    assert.ok(Boolean(glyph) !== Boolean(drawing), `${name}: exactly one source in the file`);
    assert.equal(rows.get(name), glyph ? glyph[1] : drawing[1], `${name}: source in the notices`);
    if (glyph) mdi += 1; else jens += 1;
  }
  assert.match(NOTICES, /Eleven files in/);
  assert.equal(mdi, 11);
  assert.equal(jens, 14);
  assert.match(NOTICES, /Fourteen files in/);
  assert.match(README, /fourteen of the proxy's capability icons/);
  // The app icon and the driver icons are not Material Design glyphs, and the notices say so.
  assert.match(read('assets/icon.svg'), /Geberit corporate logo/);
  assert.match(NOTICES, /`assets\/icon\.svg`\) \| The Geberit logo/);
  assert.ok(!/The app icon, the driver icon, and the capability icons[^.]*are derived from \*\*Material Design Icons/.test(NOTICES.replace(/\s+/g, ' ')));
});

// --- Norwegian titles of the bridge's enum values --------------------------------------------------------

test('the values of the bridge enums are in Norwegian, not English, in the Norwegian app', () => {
  const { SPECS, isCapability } = require('../lib/bridge-entities');
  const enums = SPECS.filter((spec) => isCapability(spec) && spec.kind === 'enum' && !spec.neutral);
  assert.deepEqual(enums.map((spec) => spec.cap), ['aqc_light_color', 'aqc_light_run_on', 'aqc_auto_flush', 'aqc_water_hardness']);
  for (const spec of enums) {
    assert.equal(spec.optionsNo.length, spec.options.length, `${spec.cap}: one Norwegian title per option`);
    const values = app.capabilities[spec.cap].values;
    assert.deepEqual(values.map((value) => value.id), spec.options);
    values.forEach((value, i) => {
      assert.equal(value.title.en, spec.options[i]);
      assert.equal(value.title.no, spec.optionsNo[i], `${spec.cap} ${value.id}: run tools/gen-app-json.js`);
      assert.deepEqual(Object.keys(value.title).sort(), [...LANGS].sort(), `${spec.cap} ${value.id}`);
    });
  }
  const no = (cap) => app.capabilities[cap].values.map((value) => value.title.no);
  assert.deepEqual(no('aqc_light_color'), ['Blå', 'Turkis', 'Magenta', 'Oransje', 'Gul', 'Varmhvit', 'Hvit']);
  assert.deepEqual(no('aqc_auto_flush'), ['Av', 'På', 'Forspyling']);
  // The same words the firmware itself uses in Norwegian.
  const firmware = require('../lib/bridge-options').listIn('welcome_light', 'no');
  for (const colour of no('aqc_light_color')) assert.ok(firmware.includes(colour), colour);
});

// --- packaging ---------------------------------------------------------------------------------------------

test('what .homeyignore leaves out of the app is not loaded by the app', () => {
  const ignored = read('.homeyignore').split(/\r?\n/).filter((line) => line && !line.startsWith('#'));
  for (const dir of ['docs/', 'test/', 'tools/', 'firmware/', 'esphome/', 'webinstall/']) assert.ok(ignored.includes(dir), dir);
  const sources = ['app.js', 'api.js'];
  for (const dir of ['lib', 'drivers/bridge', 'drivers/mera_comfort']) {
    for (const name of fs.readdirSync(path.join(ROOT, dir))) if (name.endsWith('.js')) sources.push(`${dir}/${name}`);
  }
  for (const file of sources) {
    for (const match of read(file).matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      if (!match[1].startsWith('.')) continue;
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1]));
      assert.ok(!ignored.some((dir) => target.startsWith(dir)), `${file} requires ${match[1]}, which is not packaged`);
    }
  }
  // What the views and the manifest point at is packaged.
  for (const dir of ['settings/', 'locales/', 'assets/', 'lib/', 'drivers/']) assert.ok(!ignored.includes(dir), dir);
});

// --- dashes (hard rule) -----------------------------------------------------------------------------------

// Every text file of the project except two whose change would rebuild and republish
// the proxy firmware (.github/workflows/build-firmware.yml and
// esphome/webinstall/base.yaml, which each keep a dash in a comment).
function textFiles() {
  const out = [];
  const isText = (name) => /\.(js|mjs|json|md|txt|html|svg|ya?ml|py)$/.test(name) || name === '.homeyignore';
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(rel);
      else if (isText(entry.name)) out.push(rel);
    }
  };
  for (const entry of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (entry.isFile() && isText(entry.name) && entry.name !== 'package-lock.json') out.push(entry.name);
  }
  for (const dir of ['assets', 'docs', 'drivers', 'firmware', 'lib', 'locales', 'settings', 'test', 'tools', 'webinstall']) walk(dir);
  for (const name of fs.readdirSync(path.join(ROOT, 'esphome'))) if (/\.ya?ml$/.test(name)) out.push(`esphome/${name}`);
  return out;
}

test('no em-dash and no spaced en-dash anywhere in the project text', () => {
  const files = textFiles();
  assert.ok(files.length > 150, `text files found: ${files.length}`);
  for (const must of ['README.md', 'README.txt', 'app.json', '.homeychangelog.json', 'locales/ar.json', 'settings/index.html', 'drivers/mera_comfort/device.js', 'esphome/geberit-aquaclean-proxy.yaml']) {
    assert.ok(files.includes(must), `${must} is checked`);
  }
  const found = [];
  for (const file of files) {
    const lines = read(file).split('\n');
    lines.forEach((line, i) => {
      if (line.includes(EM_DASH) || line.includes(SPACED_EN_DASH)) found.push(`${file}:${i + 1}`);
    });
  }
  assert.deepEqual(found, []);
});
