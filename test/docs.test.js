'use strict';

// The documentation, the store text, the pairing guide and the app settings page say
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

// The firmware the maintenance codes come from is credited as its project, which is what its author asked for:
// "barloew" followed by anything but the rest of the repository name credits a person.
const PROJECT = 'barloew/geberit-aquaclean-bridge-for-esp';
const PROJECT_URL = `https://github.com/${PROJECT}`;
const PERSON = /barloew(?!(?:\.github\.io)?\/geberit-aquaclean-bridge-for-esp(?![\w-]))/i;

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

test('the pairing guide points at an installer and a guide that exist', () => {
  const start = read('drivers/mera_comfort/pair/start.html');
  assert.match(start, /href="https:\/\/thotorp\.github\.io\/homey-geberit-aquaclean"/);
  assert.match(start, /href="https:\/\/github\.com\/thotorp\/homey-geberit-aquaclean"/);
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
  const start = 'drivers/mera_comfort/pair/start.html';
  for (const files of [[start], [start, start]]) {
    const result = run(files);
    assert.deepEqual([result.listeners, result.popups], [1, ['https://example.org/installer']], files.join(' + '));
  }
  // No name of a view's script is left in the shared scope to collide with the next.
  for (const file of [start]) {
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

test('the settings page is in all 13 languages and names the installer', () => {
  const keys = fallbacks('settings/index.html').map(({ key }) => key);
  assert.ok(keys.includes('settings.proxy_title') && keys.includes('settings.proxy_hint'));
  for (const lang of LANGS) {
    const page = settingsPage({ lang, stored: { proxyHost: '10.0.0.5', proxyPort: 6054 } });
    assert.equal(page.state.ready, 1, `${lang}: Homey.ready()`);
    for (const el of page.translated) {
      assert.equal(el.textContent, text(lang, el.key), `${lang}: ${el.key}`);
      assert.notEqual(el.textContent, el.key);
    }
    assert.equal(page.byId.host.value, '10.0.0.5');
    assert.equal(page.byId.port.value, 6054);
    assert.match(text(lang, 'settings.proxy_hint'), /github\.io\/homey-geberit-aquaclean/, lang);
  }
  for (const key of ['settings.proxy_hint', 'settings.saved']) {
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

// --- README.md -------------------------------------------------

const README = read('README.md');
const NOTICES = read('THIRD_PARTY_NOTICES.md');

// GitHub's anchor of a heading.
const slug = (heading) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');
const headings = (markdown) => [...markdown.matchAll(/^#{1,6} +(.+?)\s*$/gm)].map((match) => slug(match[1]));
const links = (markdown) => [...markdown.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]);

test('every anchor and file link in the documentation leads somewhere', () => {
  for (const [file, markdown] of [['README.md', README], ['THIRD_PARTY_NOTICES.md', NOTICES],
    ...fs.readdirSync(path.join(ROOT, 'docs')).filter((name) => name.endsWith('.md')).map((name) => [`docs/${name}`, read(`docs/${name}`)])]) {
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

test('the README has a section for each part, and says what the app can do', () => {
  const sections = headings(README);
  for (const heading of ['install', 'screenshots', 'features', 'architecture', 'requirements', 'setup', 'maintenance', 'firmware-updates', 'faq', 'development', 'credits', 'license']) {
    assert.ok(sections.includes(heading), `README.md: section ${heading}`);
  }
  // The bridge device type is not in this version, so the README does not show it either.
  assert.doesNotMatch(README, /screenshots\/bridge-/);
});

test('the changelog begins with the version of the app, short, in 13 languages, about what is in it', () => {
  const changelog = json('.homeychangelog.json');
  assert.equal(app.version, pkg.version);
  assert.equal(json('package-lock.json').version, app.version);
  assert.deepEqual(Object.keys(changelog).slice(0, 2), [app.version, '1.17.3'], 'the newest entry comes first');
  const latest = changelog[app.version];
  assert.deepEqual(Object.keys(latest), LANGS);
  assert.equal(new Set(Object.values(latest)).size, LANGS.length, 'every language has its own text');
  for (const lang of LANGS) {
    assert.ok(latest[lang].length < 1650, `${lang}: short (${latest[lang].length} characters)`);
    // It names the pages as the app shows them.
    for (const page of ['lid', 'users', 'fault_log', 'guides']) {
      assert.ok(latest[lang].includes(text(lang, `repair.${page}.title`)), `${lang}: ${text(lang, `repair.${page}.title`)}`);
    }
    assert.match(latest[lang], /Wi-?Fi|WLAN/i, lang);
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

test('the first pairing screen has a heading, and its links stand beside the translated texts', () => {
  const start = read('drivers/mera_comfort/pair/start.html');
  assert.ok(start.includes('<h2 data-i18n="pair.start.heading">'));
  // Homey fills every data-i18n element itself, which would wipe out a link inside one.
  for (const url of ['https://thotorp.github.io/homey-geberit-aquaclean', 'https://github.com/thotorp/homey-geberit-aquaclean', 'https://homey.app/a/com.thomastorp.geberit-aquaclean/']) {
    assert.ok(start.includes(`<a href="${url}"`), url);
  }
  assert.ok(!/data-i18n="[^"]+"[^>]*>[^<]*<a /.test(start), 'no link inside a translated element');
  for (const lang of LANGS) {
    assert.match(text(lang, 'pair.start.title'), /AquaClean/, lang);
    // One line on a phone; the app's name, with Geberit in it, is right above.
    assert.ok(text(lang, 'pair.start.title').length <= 27, lang);
    for (const key of ['step_open', 'step_install', 'build_question', 'build_link']) assert.ok(!text(lang, `pair.start.${key}`).includes('http'), `${lang} ${key}`);
  }
});

test('the store text is two paragraphs without a link in every language, and says what it is tested on', () => {
  const en = read('README.txt');
  const no = read('README.no.txt');
  const owner = app.contributing.donate.githubSponsors.username;
  const paragraphs = (value) => value.trim().split(/\n\s*\n/);
  assert.equal(paragraphs(en).length, 2);
  assert.ok(storeTexts().includes('README.no.txt'));
  assert.equal(storeTexts().length, LANGS.length - 1, 'one store text per language');
  // The links the text may not carry are on the pairing screen, and the manifest has
  // the project page.
  assert.ok(read('drivers/mera_comfort/pair/start.html').includes(`href="https://${owner}.github.io/homey-geberit-aquaclean"`));
  for (const field of ['homepage', 'source', 'support']) assert.match(app[field], /^https:\/\/github\.com\//, field);
  // The credits are in the manifest: the firmware the maintenance codes come from as its
  // project (its author asked for that), with the project's address, and jens62 by GitHub handle.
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
    // Names of products, projects and boards stay as they are, in Latin letters.
    for (const word of ['ESP32', 'Mera Comfort', 'Geberit AG', 'ESPHome', 'Bluetooth', 'Homey', 'Geberit AquaClean']) {
      assert.ok(value.includes(word), `${file}: ${word}`);
    }
    assert.equal((value.match(/Mera Comfort/g) || []).length, 1, `${file}: the toilet it is tested on`);
  }
  // The app gets firmware from GitHub (lib/firmware-update.js), so no text may say that
  // nothing leaves the network; each says what the app goes online for instead.
  assert.ok(!/nothing leaves|own network/i.test(en) && !/ingenting forlater|eget nett/i.test(no));
  for (const file of ['README.txt', ...storeTexts()]) assert.match(read(file), /GitHub/, `${file}: where the firmware comes from`);
  assert.match(README, /\*\*Does anything go to the cloud\?\*\*\s+Nothing about you or your toilet\./);
  assert.match(en, /developed and tested on a Mera Comfort/);
  assert.match(no, /utviklet og testet på en Mera Comfort/);
  assert.match(pkg.description, /proxy/i);
});

// --- the credit for the project of the maintenance codes ----------------------------------------------------------

test('what a user reads credits the maintenance codes to the project barloew/geberit-aquaclean-bridge-for-esp, never as a person', () => {
  // Every string of the manifest and of the locale files, each with where it stands.
  const strings = [];
  const walk = (value, where) => {
    if (typeof value === 'string') strings.push([where, value]);
    else if (value && typeof value === 'object') for (const [key, inner] of Object.entries(value)) walk(inner, `${where}.${key}`);
  };
  walk(app, 'app.json');
  for (const lang of LANGS) walk(json(`locales/${lang}.json`), `locales/${lang}.json`);
  walk({ description: pkg.description }, 'package.json');
  for (const file of ['README.txt', ...storeTexts()]) strings.push([file, read(file)]);
  let named = 0;
  for (const [where, value] of strings) {
    if (!/barloew/i.test(value)) continue;
    named += 1;
    assert.ok(!PERSON.test(value), `${where}: credits "barloew" without the project name: ${value.slice(0, 160)}`);
  }
  // The manifest's contributor: name and address.
  assert.equal(named, 2, `strings that name the project: ${named}`);
  // The check itself tells the two apart.
  for (const bad of ['firmware by barloew (MIT)', "barloew's firmware", 'av barloew:', 'barloew/geberit-aquaclean-bridge-for-esphome', 'Barloew']) assert.ok(PERSON.test(bad), bad);
  for (const good of [PROJECT, PROJECT_URL, `the project ${PROJECT}.`, `(${PROJECT})`]) assert.ok(!PERSON.test(good), good);

  // The documents a reader opens say the same, with the link.
  for (const file of ['README.md', 'THIRD_PARTY_NOTICES.md', 'docs/PROTOCOL.md', 'docs/REMOTE_MENU.md']) {
    const value = read(file);
    assert.ok(value.includes(PROJECT_URL), `${file}: the project with its link`);
    assert.ok(!PERSON.test(value), `${file}: names the project, not its author`);
  }
  // The formal copyright line of the notices keeps its generic form.
  assert.match(NOTICES, /MIT License\s+\(Copyright \(c\) 2026 the geberit-aquaclean-bridge-for-esp authors\)\./);
});

// --- links (rank 15) ------------------------------------------------------------------------------------

// Every file a user reads or that ships in the app. webinstall/ and esphome/webinstall/
// are the proxy installer's own sources: a change there rebuilds and republishes the
// firmware, so they are not part of this check.
function userFacingFiles() {
  const out = ['README.md', 'README.txt', ...storeTexts(), 'THIRD_PARTY_NOTICES.md', 'app.json', 'package.json', 'settings/index.html'];
  for (const dir of ['docs', 'locales']) {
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
  assert.ok(pages >= 19, `installer links found: ${pages}`);
});

// --- THIRD_PARTY_NOTICES.md (rank 37) -------------------------------------------------------------------

test('nothing is bundled, and the notices and the README say so', () => {
  assert.deepEqual(pkg.dependencies || {}, {});
  const bundled = Object.entries(json('package-lock.json').packages).filter(([location, entry]) => location && !entry.dev);
  assert.deepEqual(bundled, [], 'a bundled package needs a line in the notices');
  assert.match(NOTICES, /The app has no npm dependencies/);
  assert.match(README, /no external\s+dependencies/);
});

test('the notices give every capability icon one source, the one its own file names', () => {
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
    const drawing = /graphics\/([A-Za-z_]+\.svg) from github\.com\/jens62\/geberit-aquaclean/.exec(svg);
    assert.ok(Boolean(glyph) !== Boolean(drawing), `${name}: exactly one source in the file`);
    assert.equal(rows.get(name), glyph ? glyph[1] : drawing[1], `${name}: source in the notices`);
    if (glyph) mdi += 1; else jens += 1;
  }
  assert.match(NOTICES, /Eleven files in/);
  assert.equal(mdi, 11);
  assert.equal(jens, 14);
  assert.match(NOTICES, /Fourteen files in/);
  for (const name of fs.readdirSync(path.join(ROOT, 'assets/capabilities'))) {
    if (!name.startsWith('mdi-')) {
      assert.ok(NOTICES.includes(`\`${name}\``) || /^profile[1-4]_uses\.svg$/.test(name), name);
      continue;
    }
    const glyph = /Material Design Icons "([a-z-]+)"/.exec(read(`assets/capabilities/${name}`));
    assert.equal(name, `mdi-${glyph && glyph[1]}.svg`);
    assert.ok(NOTICES.includes(`\`${glyph[1]}\``), name);
  }
  // The app icon and the driver icons are not Material Design glyphs, and the notices say so.
  assert.match(read('assets/icon.svg'), /Geberit corporate logo/);
  assert.match(NOTICES, /`assets\/icon\.svg`\) \| The Geberit logo/);
  assert.ok(!/The app icon, the driver icon, and the capability icons[^.]*are derived from \*\*Material Design Icons/.test(NOTICES.replace(/\s+/g, ' ')));
});

// --- packaging ---------------------------------------------------------------------------------------------

test('what .homeyignore leaves out of the app is not loaded by the app', () => {
  const ignored = read('.homeyignore').split(/\r?\n/).filter((line) => line && !line.startsWith('#'));
  for (const dir of ['docs/', 'test/', 'esphome/', 'webinstall/']) assert.ok(ignored.includes(dir), dir);
  const sources = ['app.js', 'api.js'];
  for (const dir of ['lib', 'drivers/mera_comfort']) {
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
  for (const dir of ['assets', 'docs', 'drivers', 'lib', 'locales', 'settings', 'test', 'webinstall']) walk(dir);
  for (const name of fs.readdirSync(path.join(ROOT, 'esphome'))) if (/\.ya?ml$/.test(name)) out.push(`esphome/${name}`);
  return out;
}

test('no em-dash and no spaced en-dash anywhere in the project text', () => {
  const files = textFiles();
  assert.ok(files.length > 100, `text files found: ${files.length}`);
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
