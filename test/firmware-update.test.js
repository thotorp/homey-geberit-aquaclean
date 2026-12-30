'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { sendFirmware } = require('../lib/esphome-ota');
const fw = require('../lib/firmware-update');
const { fakeOta } = require('./fake-ota');

const ROOT = path.join(__dirname, '..');
const locale = (lang) => JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', `${lang}.json`), 'utf8'));
const lookup = (texts, key) => key.split('.').reduce((node, part) => (node ? node[part] : undefined), texts);
const EN = locale('en');
const tick = () => new Promise((resolve) => { setImmediate(resolve); });

function appImage(chip, bytes = 20000) {
  const image = crypto.randomBytes(bytes);
  image[0] = 0xe9;
  image.writeUInt16LE(chip, 12);
  return image;
}
const sum = (kind, data) => crypto.createHash(kind).update(data).digest('hex');

// --- the upload ---------------------------------------------------------------------------

test('ota: the image arrives whole, with either version of the protocol', async () => {
  for (const version of [1, 2]) {
    for (const bytes of [5, 8192, 20000]) {
      const node = await fakeOta({ version });
      const image = crypto.randomBytes(bytes);
      const progress = [];
      await sendFirmware({ host: '127.0.0.1', port: node.port, image, onProgress: (part) => progress.push(part) });
      await tick();
      assert.ok(image.equals(node.seen.image));
      assert.equal(progress.at(-1), 1);
      assert.equal(node.seen.features, 0x02);
      node.close();
    }
  }
});

test('ota: each way it can go wrong has its own code', async () => {
  const attempt = async (options, more = {}) => {
    const node = await fakeOta(options);
    try {
      await sendFirmware({ host: '127.0.0.1', port: node.port, image: crypto.randomBytes(20000), timeoutMs: 300, ...more });
      return 'ok';
    } catch (error) {
      return error.code;
    } finally {
      node.close();
    }
  };
  assert.equal(await attempt({ answers: { auth: 0x01 } }), 'OTA_LOCKED');
  assert.equal(await attempt({ answers: { auth: 0x02 } }), 'OTA_LOCKED');
  assert.equal(await attempt({ answers: { header: 0x94 } }), 'OTA_LOCKED');
  assert.equal(await attempt({ answers: { size: 0x89 } }), 'OTA_REFUSED');
  assert.equal(await attempt({ answers: { end: 0x8b } }), 'OTA_REFUSED');
  assert.equal(await attempt({ dropAt: 9000 }), 'OTA_LOST');
  assert.equal(await attempt({ silentAt: 'auth' }), 'OTA_LOST');
  // After the last byte the node may have taken it: not the same as a broken upload.
  assert.equal(await attempt({ version: 1, dropAt: 20000 }), 'OTA_UNCERTAIN');
  const closed = await fakeOta();
  closed.close();
  await assert.rejects(sendFirmware({ host: '127.0.0.1', port: closed.port, image: Buffer.alloc(10) }), { code: 'OTA_CONNECT' });
});

// --- versions, manifests, changelogs --------------------------------------------------------

test('versions and chips', () => {
  assert.deepEqual(fw.release('1.38.0'), [1, 38, 0]);
  assert.equal(fw.release('1.38.0-test10'), null);
  assert.equal(fw.release(''), null);
  assert.equal(fw.compare([1, 0], [1, 0, 0]), 0);
  assert.equal(fw.compare([1, 10], [1, 9]), 1);
  assert.equal(fw.chipOf('esp32-s3-devkitc-1'), 'ESP32-S3');
  assert.equal(fw.chipOf('esp32-c3-devkitm-1'), 'ESP32-C3');
  assert.equal(fw.chipOf('esp32-c6-devkitm-1'), 'ESP32-C6');
  assert.equal(fw.chipOf('esp32-c61-devkitc1-n8r2'), null);
  assert.equal(fw.chipOf('esp32dev'), 'ESP32');
  assert.equal(fw.chipOf('nodemcuv2'), null);
});

test('the proxy installer builds the boards this app takes a chip from, with the project it asks for', () => {
  const dir = path.join(ROOT, 'esphome', 'webinstall');
  const base = fs.readFileSync(path.join(dir, 'base.yaml'), 'utf8');
  assert.match(base, new RegExp(`name: "?${fw.PROXY_PROJECT.replace('.', '\\.')}"?`));
  // With only a variant ESPHome takes, and reports, a board of its own whose name has it.
  const chips = fs.readdirSync(dir).filter((file) => /^esp32\w*\.yaml$/.test(file))
    .map((file) => fw.chipOf(/^\s*(?:board|variant):\s*([\w-]+)/m.exec(fs.readFileSync(path.join(dir, file), 'utf8'))[1]));
  assert.deepEqual(chips.sort(), ['ESP32', 'ESP32-C3', 'ESP32-C6', 'ESP32-S3']);
});

test('a manifest entry has to be a plain file next to it', () => {
  const manifest = (ota) => ({ version: '1.1', builds: [{ chipFamily: 'ESP32', ota }] });
  const url = `${fw.PROXY_PAGE}firmware/manifest.json`;
  const md5 = 'a'.repeat(32);
  assert.equal(fw.imageOf(manifest({ path: 'x.ota.bin', md5 }), 'ESP32', url).url, `${fw.PROXY_PAGE}firmware/x.ota.bin`);
  for (const bad of ['../x.bin', 'https://example.com/x.bin', '//example.com/x.bin', 'a/b.bin', '']) {
    assert.throws(() => fw.imageOf(manifest({ path: bad, md5 }), 'ESP32', url), { code: 'NOT_PUBLISHED' });
  }
  assert.throws(() => fw.imageOf(manifest({ path: 'x.bin' }), 'ESP32', url), { code: 'NOT_PUBLISHED' });
  assert.throws(() => fw.imageOf(manifest({ path: 'x.bin', md5 }), 'ESP32-C3', url), { code: 'NOT_PUBLISHED' });
});

test('an image for another chip, or a damaged one, is not sent', () => {
  const image = appImage(9);
  const good = { md5: sum('md5', image), sha256: sum('sha256', image) };
  fw.checkImage(image, good, 'ESP32-S3');
  assert.throws(() => fw.checkImage(image, good, 'ESP32-C3'), { code: 'DAMAGED' });
  assert.throws(() => fw.checkImage(image, { ...good, md5: 'b'.repeat(32) }, 'ESP32-S3'), { code: 'DAMAGED' });
  assert.throws(() => fw.checkImage(image, { ...good, sha256: 'b'.repeat(64) }, 'ESP32-S3'), { code: 'DAMAGED' });
});

test('changelogs: what is later than the installed version, the newest first', () => {
  const json = { '1.0': { en: 'a' }, '1.1': { en: 'b', no: 'b no' }, '1.10': { en: 'c' }, '1.2': { en: 'd' }, 2: { en: 'later' } };
  assert.deepEqual(fw.notesFromJson(json, '1.0', '1.10', 'no').map((n) => [n.version, n.text]), [['1.10', 'c'], ['1.2', 'd'], ['1.1', 'b no']]);
});

test('the changelog of the proxy firmware has every language and is on the page', () => {
  const changelog = JSON.parse(fs.readFileSync(path.join(ROOT, 'webinstall', 'changelog.json'), 'utf8'));
  const version = /version:\s*"([\d.]+)"/.exec(fs.readFileSync(path.join(ROOT, 'esphome', 'webinstall', 'base.yaml'), 'utf8'))[1];
  assert.ok(changelog[version], `webinstall/changelog.json has nothing about ${version}`);
  const { LANGUAGES } = require('../lib/languages');
  for (const notes of Object.values(changelog)) for (const lang of LANGUAGES) assert.ok(notes[lang], lang);
  assert.match(fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'build-firmware.yml'), 'utf8'), /cp webinstall\/changelog\.json site\/changelog\.json/);
});

// --- looking and installing -----------------------------------------------------------------

function setup({
  info = {}, pages = {}, back, send, ready = () => {}, lang = 'en', host = '10.0.0.1', auto = null, now,
} = {}) {
  const running = {
    projectName: fw.PROXY_PROJECT,
    projectVersion: '1.0',
    model: 'esp32-c3-devkitm-1',
    ...info,
  };
  const fetched = [];
  const sent = [];
  const held = [];
  const updater = new fw.FirmwareUpdater({
    homey: {
      i18n: { getLanguage: () => lang },
      __: (key, tokens = {}) => String(lookup(EN, key)).replace(/\{\{(\w+)\}\}/g, (all, name) => tokens[name]),
    },
    board: {
      auto,
      host: () => host,
      info: async () => running,
      hold: async (on) => { held.push(on); },
      ready,
      back: back || (async () => ({ ...running, projectVersion: '1.1' })),
    },
    fetch: async (url) => {
      fetched.push(url);
      if (pages[url] === undefined) throw Object.assign(new Error('404'), { code: 'NOT_PUBLISHED' });
      if (pages[url] instanceof Error) throw pages[url];
      return Buffer.isBuffer(pages[url]) ? pages[url] : Buffer.from(typeof pages[url] === 'string' ? pages[url] : JSON.stringify(pages[url]));
    },
    send: send || (async ({ host: to, image, onProgress }) => { onProgress(1); sent.push([to, image]); }),
    ...(now ? { now } : {}),
  });
  const finished = async () => { while (updater.busy) await tick(); return updater.status().job; };
  return { updater, fetched, sent, held, finished };
}

const IMAGE = appImage(5);
const proxyPages = (version = '1.1', changes = {}) => ({
  [`${fw.PROXY_PAGE}firmware/manifest.json`]: { version, builds: [{ chipFamily: 'ESP32-C3', ota: { path: 'c3.ota.bin', md5: sum('md5', IMAGE) } }] },
  [`${fw.PROXY_PAGE}firmware/c3.ota.bin`]: IMAGE,
  [`${fw.PROXY_PAGE}changelog.json`]: { 1.1: { en: 'Better.', no: 'Bedre.' } },
  ...changes,
});

test('proxy: looking installs nothing; the update is sent when it is started', async () => {
  const s = setup({ pages: proxyPages(), lang: 'no' });
  assert.throws(() => s.updater.start(), { message: EN.repair.firmware.fail_look_first });
  const { found } = await s.updater.look();
  assert.deepEqual(found, { state: 'newer', installed: '1.0', latest: '1.1', notes: [{ version: '1.1', text: 'Bedre.' }], earlier: [] });
  assert.equal(s.fetched.some((url) => url.endsWith('.bin')), false);
  assert.equal(s.sent.length, 0);
  assert.equal(s.updater.start().job.phase, 'download');
  assert.deepEqual(await s.finished(), { phase: 'done', percent: 0, version: '1.1', message: null });
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0][0], '10.0.0.1');
  assert.ok(IMAGE.equals(s.sent[0][1]));
  assert.deepEqual(s.held, [true, false]);
});

test('proxy: no update, and what cannot be updated', async () => {
  const state = async (info, pages = proxyPages()) => (await setup({ info, pages }).updater.look()).found.state;
  assert.equal(await state({ projectVersion: '1.1' }), 'same');
  assert.equal(await state({ projectVersion: '1.2' }), 'ahead');
  assert.equal(await state({ projectName: '' }), 'own_build');
  assert.equal(await state({ projectName: 'somebody.else' }), 'own_build');
  assert.equal(await state({ projectVersion: '1.1-test1' }), 'test_build');
  assert.equal(await state({ model: 'nodemcuv2' }), 'chip');
  const ahead = setup({ info: { projectVersion: '1.2' }, pages: proxyPages() });
  await ahead.updater.look();
  assert.throws(() => ahead.updater.start());
});

test('a missing changelog does not stop an update; a missing page does, in words', async () => {
  const s = setup({ pages: proxyPages('1.1', { [`${fw.PROXY_PAGE}changelog.json`]: undefined }) });
  assert.deepEqual((await s.updater.look()).found.notes, []);
  const down = setup({ pages: { [`${fw.PROXY_PAGE}firmware/manifest.json`]: Object.assign(new Error('x'), { code: 'DOWNLOAD' }) } });
  await assert.rejects(down.updater.look(), { message: EN.repair.firmware.fail_download });
});

test('failures: worded, and the proxy is taken up again', async () => {
  const run = async (options) => {
    const s = setup({ pages: proxyPages(), ...options });
    await s.updater.look();
    s.updater.start();
    const job = await s.finished();
    return [job.phase, job.message, s.held];
  };
  const fail = (code) => async () => { throw Object.assign(new Error(code), { code }); };
  const words = EN.repair.firmware;
  assert.deepEqual(await run({ send: fail('OTA_LOST') }), ['failed', words.fail_lost, [true, false]]);
  assert.deepEqual(await run({ send: fail('OTA_LOCKED') }), ['failed', words.fail_locked, [true, false]]);
  assert.deepEqual(await run({ back: async () => { throw new Error('x'); } }), ['failed', words.fail_not_back, [true, false]]);
  assert.deepEqual(await run({ back: async () => ({ projectVersion: '1.0' }) }), ['failed', words.fail_not_updated, [true, false]]);
  // The answer to the last byte got lost, and the board does run the new version.
  assert.equal((await run({ send: fail('OTA_UNCERTAIN') }))[0], 'done');
  const other = appImage(9);
  const wrong = proxyPages('1.1', { [`${fw.PROXY_PAGE}firmware/c3.ota.bin`]: other });
  assert.deepEqual(await run({ pages: wrong }), ['failed', words.fail_damaged, []]);
});

test('not while someone is seated, also when they sit down during the download, and once per board', async () => {
  let calls = 0;
  const seated = () => { throw Object.assign(new Error('x'), { code: 'SEATED' }); };
  const first = setup({ pages: proxyPages(), ready: seated });
  await first.updater.look();
  assert.throws(() => first.updater.start(), { message: EN.repair.firmware.fail_seated });
  const later = setup({ pages: proxyPages(), ready: () => { calls += 1; if (calls === 2) seated(); } });
  await later.updater.look();
  later.updater.start();
  assert.equal((await later.finished()).message, EN.repair.firmware.fail_seated);
  assert.equal(later.sent.length, 0);

  let release;
  const slow = setup({ pages: proxyPages(), send: () => new Promise((resolve) => { release = resolve; }) });
  const twin = setup({ pages: proxyPages() });
  await slow.updater.look();
  await twin.updater.look();
  slow.updater.start();
  while (!release) await tick();
  assert.equal(slow.updater.start().job.phase, 'send');
  assert.throws(() => twin.updater.start(), { message: EN.repair.firmware.fail_busy });
  release();
  assert.equal((await slow.finished()).phase, 'done');
});

test('the firmware comes from this app\'s own page, and from nowhere else', () => {
  assert.equal(fw.PROXY_PAGE, 'https://thotorp.github.io/homey-geberit-aquaclean/');
  const source = fs.readFileSync(path.join(ROOT, 'lib', 'firmware-update.js'), 'utf8');
  assert.deepEqual(source.match(/https?:\/\/[^'"`\s]+/g), [fw.PROXY_PAGE]);
});

// --- the devices ----------------------------------------------------------------------------

test('the driver has the view, its handlers and a button to it', () => {
  const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
  const read = (file) => fs.readFileSync(path.join(ROOT, 'drivers', 'mera_comfort', file), 'utf8');
  assert.ok(app.drivers.find((d) => d.id === 'mera_comfort').repair.some((v) => v.id === 'firmware'));
  assert.match(read('repair/error_status.html'), /showView\('firmware'\)/);
  for (const name of ['getFirmware', 'lookForFirmware', 'startFirmware']) assert.ok(read('driver.js').includes(`setHandler('${name}'`));
  assert.match(read('device.js'), /new FirmwareUpdater\(/);
});

// --- the view -------------------------------------------------------------------------------

function view({ answer, lang = 'no', agree = true }) {
  const html = fs.readFileSync(path.join(ROOT, 'drivers', 'mera_comfort', 'repair', 'firmware.html'), 'utf8');
  const texts = locale(lang);
  const make = (attributes = '', own = '') => {
    const listeners = {};
    return {
      textContent: own,
      hidden: /\shidden(\s|$)/.test(attributes),
      disabled: false,
      className: '',
      value: '',
      style: {},
      children: [],
      key: (/data-i18n="([^"]+)"/.exec(attributes) || [])[1] || null,
      get firstChild() { return this.children[0]; },
      appendChild(child) { this.children.push(child); },
      removeChild(child) { this.children.splice(this.children.indexOf(child), 1); },
      getAttribute() { return this.key; },
      addEventListener(type, fn) { listeners[type] = fn; },
      fire(type) { if (!this.disabled) listeners[type](); },
    };
  };
  const byId = new Map();
  const translated = [];
  for (const [, attributes, own] of html.split('<script')[0].matchAll(/<(?:p|div|dl|dd|dt|button|select)\b([^>]*)>([^<]*)/g)) {
    const element = make(attributes, own);
    const id = (/\sid="([^"]+)"/.exec(attributes) || [])[1];
    if (id) byId.set(id, element);
    if (element.key) translated.push(element);
  }
  const calls = [];
  const confirms = [];
  let poll;
  vm.runInNewContext(/<script type="application\/javascript">([\s\S]*?)<\/script>/.exec(html)[1], {
    Homey: {
      __: (key) => lookup(texts, key) || key,
      setTitle() {},
      emit(event, data, callback) { calls.push(event); Promise.resolve().then(() => answer(event, data)).then((r) => callback(null, r), callback); },
      confirm(question, icon, callback) { confirms.push(question); callback(null, agree); },
    },
    document: {
      body: { contains: () => true }, querySelectorAll: () => translated, getElementById: (id) => byId.get(id), createElement: () => make(),
    },
    window: {},
    setInterval: (fn) => { poll = fn; return 1; },
    clearInterval() {},
  });
  const settle = async () => { for (let i = 0; i < 10; i += 1) await tick(); };
  return { $: (id) => byId.get(`aqf-${id}`), calls, confirms, settle, poll: async () => { poll(); await settle(); } };
}

test('view: looks when asked, shows what is new, and installs only after a yes', async () => {
  const no = locale('no').repair.firmware;
  const found = { state: 'newer', installed: '1.0', latest: '1.1', notes: [{ version: '1.1', text: 'Bedre <b>signal</b>.' }] };
  let current = { kind: 'proxy', found: null, job: null };
  const answer = (event) => {
    if (event === 'lookForFirmware') current = { kind: 'proxy', found, job: null };
    if (event === 'startFirmware') current = { kind: 'proxy', found, job: { phase: 'send', percent: 40, version: '1.1', message: null } };
    return current;
  };
  const refuse = view({ answer, agree: false });
  await refuse.settle();
  assert.deepEqual(refuse.calls, ['getFirmware']);
  assert.equal(refuse.$('go').hidden, true);
  refuse.$('look').fire('click');
  await refuse.settle();
  assert.equal(refuse.$('state').textContent, no.state_newer);
  assert.equal(refuse.$('installed').textContent, '1.0');
  assert.deepEqual(refuse.$('notes').children.map((c) => c.textContent), ['1.1', 'Bedre <b>signal</b>.']);
  assert.equal(refuse.$('install').textContent, no.install);
  refuse.$('install').fire('click');
  await refuse.settle();
  assert.equal(refuse.confirms[0], no.confirm.replace('{{version}}', '1.1'));
  assert.equal(refuse.calls.includes('startFirmware'), false);

  const v = view({ answer });
  await v.settle();
  v.$('look').fire('click');
  await v.settle();
  v.$('install').fire('click');
  await v.settle();
  assert.ok(v.calls.includes('startFirmware'));
  assert.equal(v.$('state').textContent, no.phase_send);
  assert.equal(v.$('fill').style.width, '40%');
  assert.equal(v.$('look').disabled, true);
  assert.equal(v.$('go').hidden, true);
  current = { kind: 'proxy', found: null, job: { phase: 'done', percent: 0, version: '1.1', message: null } };
  await v.poll();
  assert.equal(v.$('state').textContent, no.done.replace('{{version}}', '1.1'));
  assert.equal(v.$('look').disabled, false);
  assert.equal(v.$('installed').textContent, '1.1');
});

test('view: no update, a failure, and a newer version without notes', async () => {
  const no = locale('no').repair.firmware;
  const looks = [
    { found: { state: 'same', installed: '1.1', latest: '1.1', notes: [] }, job: null },
    new Error('Nope'),
    { found: { state: 'newer', installed: '1.1', latest: '1.2', notes: [] }, job: null },
  ];
  const v = view({ answer: (event) => {
    if (event !== 'lookForFirmware') return { found: null, job: null };
    const next = looks.shift();
    if (next instanceof Error) throw next;
    return next;
  } });
  const look = async () => { v.$('look').fire('click'); await v.settle(); };
  await v.settle();
  await look();
  assert.equal(v.$('state').textContent, no.state_same);
  assert.equal(v.$('news').hidden, true);
  assert.equal(v.$('install').textContent, no.reinstall);
  await look();
  assert.match(v.$('state').textContent, /Nope$/);
  assert.equal(v.$('go').hidden, true);
  assert.equal(v.$('look').disabled, false);
  await look();
  assert.equal(v.$('go').hidden, false);
  assert.equal(v.$('notes').children[0].textContent, no.no_notes);
});

test('view: an update that is called off while it downloads leaves the screen ready again', async () => {
  let state = { found: null, job: { phase: 'download', percent: 0, version: '1.3' }, auto: { on: true, hour: null } };
  const v = view({ answer: () => state });
  await v.settle();
  assert.equal(v.$('look').disabled, true);
  state = { found: null, job: null, auto: { on: false, hour: null } };
  await v.poll();
  assert.equal(v.$('look').disabled, false);
  assert.equal(v.$('state').textContent, '');
  assert.equal(v.$('bar').hidden, true);
});

// --- earlier versions, and updating by itself -------------------------------------------------

const OLD_IMAGE = appImage(5);
const archive = (version, listed, changes = {}) => proxyPages(version, {
  [`${fw.PROXY_PAGE}firmware/versions.json`]: { versions: listed },
  ...Object.fromEntries(['1.1', '1.0'].flatMap((v) => [
    [`${fw.PROXY_PAGE}firmware/${v}/manifest.json`, { version: v, builds: [{ chipFamily: 'ESP32-C3', ota: { path: 'c3.ota.bin', md5: sum('md5', OLD_IMAGE) } }] }],
    [`${fw.PROXY_PAGE}firmware/${v}/c3.ota.bin`, OLD_IMAGE],
  ])),
  [`${fw.PROXY_PAGE}changelog.json`]: { 1.2: { en: 'C' }, 1.1: { en: 'B', no: 'B no' }, '1.0': { en: 'A' } },
  ...changes,
});

test('proxy: earlier versions are listed with what they brought, and one can be gone back to', async () => {
  const s = setup({ info: { projectVersion: '1.1' }, pages: archive('1.2', ['1.2', '1.1', '1.0']), lang: 'no', back: async () => ({ projectVersion: '1.0' }) });
  const { found } = await s.updater.look();
  assert.deepEqual(found, {
    state: 'newer', installed: '1.1', latest: '1.2', notes: [{ version: '1.2', text: 'C' }],
    earlier: [{ version: '1.1', text: 'B no', installed: true, older: false }, { version: '1.0', text: 'A', installed: false, older: true }],
  });
  for (const version of ['0.9', '1.2', '../1.0']) assert.throws(() => s.updater.start({ version }), { message: EN.repair.firmware.fail_look_first });
  s.updater.start({ version: '1.0' });
  assert.deepEqual(await s.finished(), { phase: 'done', percent: 0, version: '1.0', message: null });
  assert.ok(OLD_IMAGE.equals(s.sent[0][1]));
});

test('proxy: a board on the newest version sees what it brought; a withdrawn version can be left', async () => {
  const same = (await setup({ info: { projectVersion: '1.2' }, pages: archive('1.2', ['1.2', '1.1']) }).updater.look()).found;
  assert.deepEqual([same.state, same.notes, same.earlier.map((e) => e.version)], ['same', [{ version: '1.2', text: 'C' }], ['1.1']]);
  const ahead = setup({ info: { projectVersion: '1.2' }, pages: archive('1.1', ['1.1', '1.0']), back: async () => ({ projectVersion: '1.1' }) });
  const { found } = await ahead.updater.look();
  assert.deepEqual([found.state, found.notes, found.earlier.map((e) => e.version)], ['ahead', [], ['1.1', '1.0']]);
  assert.throws(() => ahead.updater.start());
  ahead.updater.start({ version: '1.1' });
  assert.equal((await ahead.finished()).phase, 'done');
});

test('proxy: a kept version that is not whole is left out, and stops nothing', async () => {
  const listed = async (changes, versions = ['1.2', '1.1', '1.0']) => (await setup({ info: { projectVersion: '1.1' }, pages: archive('1.2', versions, changes) }).updater.look()).found.earlier.map((e) => e.version);
  const manifest = `${fw.PROXY_PAGE}firmware/1.1/manifest.json`;
  assert.deepEqual(await listed({ [manifest]: undefined }), ['1.0']);
  assert.deepEqual(await listed({ [manifest]: { version: '1.0', builds: [] } }), ['1.0']);
  assert.deepEqual(await listed({}, ['../../x', 7, null, '1.3', '1.0']), ['1.0']);
  assert.deepEqual(await listed({ [`${fw.PROXY_PAGE}firmware/versions.json`]: 'nonsense' }), []);
});

function autoSetup({ kept = { on: true, hour: null }, ...options } = {}) {
  const state = { kept, hour: 3, time: 1e12, inUse: false, told: [] };
  const s = setup({
    pages: archive('1.1', ['1.1', '1.0']),
    now: () => state.time,
    auto: {
      read: () => state.kept,
      write: (value) => { state.kept = value; },
      quiet: () => { if (state.inUse) throw Object.assign(new Error('in use'), { code: 'SEATED' }); },
      hour: () => state.hour,
      done: async (version) => { state.told.push(version); },
    },
    ...options,
  });
  return { ...s, state };
}

test('by itself: off until switched on, and then once an hour', async () => {
  const off = autoSetup({ kept: null });
  await off.updater.tick();
  assert.deepEqual([off.fetched, off.updater.status().auto], [[], { on: false, hour: null }]);
  off.updater.setAuto({ on: true, hour: 99 });
  assert.deepEqual(off.updater.status().auto, { on: true, hour: null });
  await off.updater.tick();
  assert.equal(off.sent.length, 1);
  assert.deepEqual(off.state.told, ['1.1']);

  const current = autoSetup({ info: { projectVersion: '1.1' } });
  await current.updater.tick();
  const looked = current.fetched.length;
  assert.ok(looked > 0);
  current.state.time += 59 * 60000;
  await current.updater.tick();
  assert.equal(current.fetched.length, looked);
  current.state.time += 60000;
  await current.updater.tick();
  assert.equal(current.fetched.length, looked * 2);
  assert.equal(current.sent.length, 0);
  // Without somewhere to keep the choice there is none, and nothing happens.
  assert.equal(setup().updater.status().auto, null);
  await setup().updater.tick();
});

function newsSetup({ kept = null, ...options } = {}) {
  const news = { kept, told: [] };
  const s = autoSetup({ kept: null, ...options });
  s.updater._board.news = {
    read: () => news.kept,
    write: (value) => { news.kept = value; },
    tell: async (version) => { news.told.push(version); },
  };
  const later = async (hours) => { s.state.time += hours * 3600000; await s.updater.tick(); };
  return { ...s, news, later };
}

test('news: told once per version while automatic updates are off, and nothing is installed', async () => {
  const s = newsSetup();
  await s.updater.tick();
  assert.deepEqual(s.news.told, ['1.1']);
  assert.deepEqual(s.news.kept, { at: 1e12, version: '1.1' });
  const looked = s.fetched.length;
  await s.later(23);
  assert.equal(s.fetched.length, looked, 'once a day');
  await s.later(1);
  assert.equal(s.fetched.length, looked * 2);
  assert.deepEqual([s.news.told, s.sent], [['1.1'], []]);

  // One that was told before a restart; one that is newer than that; one that was withdrawn.
  for (const [version, told] of [['1.1', []], ['1.0.5', ['1.1']], ['1.2', []]]) {
    const again = newsSetup({ kept: { at: 0, version } });
    await again.updater.tick();
    assert.deepEqual(again.news.told, told, version);
  }
});

test('news: none when it is up to date, is not ours, or updates by itself', async () => {
  for (const info of [{ projectVersion: '1.1' }, { projectVersion: '1.3' }, { projectVersion: '1.0-test2' }, { projectName: 'my.proxy' }]) {
    const s = newsSetup({ info });
    await s.updater.tick();
    assert.deepEqual([s.news.told, s.news.kept], [[], { at: 1e12, version: null }], JSON.stringify(info));
  }
  const auto = newsSetup();
  auto.updater.setAuto({ on: true });
  await auto.updater.tick();
  assert.deepEqual([auto.news.told, auto.news.kept, auto.state.told], [[], null, ['1.1']]);

  // Switched on while it looks.
  const change = newsSetup();
  const fetch = change.updater._fetch;
  change.updater._fetch = async (url, options) => { change.state.kept = { on: true, hour: 5 }; return fetch(url, options); };
  await change.updater.tick();
  assert.deepEqual([change.news.told, change.news.kept], [[], null]);
});

test('news: waits for the toilet and the view, tries again after an hour, and one of two toilets tells', async () => {
  const s = newsSetup();
  s.state.inUse = true;
  await s.updater.tick();
  s.state.inUse = false;
  s.updater.watch();
  await s.updater.tick();
  assert.deepEqual(s.fetched, []);
  await s.later(1);
  assert.deepEqual(s.news.told, ['1.1']);

  const down = newsSetup({ pages: {} });
  await down.updater.tick();
  const tried = down.fetched.length;
  assert.equal(down.news.kept, null);
  await down.later(0.5);
  assert.equal(down.fetched.length, tried);
  await down.later(0.5);
  assert.equal(down.fetched.length, tried * 2);

  const [a, b] = [newsSetup(), newsSetup()];
  b.updater._board.news = a.updater._board.news;
  await Promise.all([a.updater.tick(), b.updater.tick()]);
  await b.updater.tick();
  assert.deepEqual(a.news.told, ['1.1']);
});

test('news: a version left on purpose is not news again', async () => {
  const s = newsSetup({ info: { projectVersion: '1.1' }, back: async () => ({ projectVersion: '1.0' }) });
  await s.updater.look();
  s.updater.start({ version: '1.0' });
  await s.finished();
  assert.equal(s.news.kept.version, '1.1');
});

test('by itself: only at the chosen hour, and not while the toilet is in use', async () => {
  const s = autoSetup({ kept: { on: true, hour: 4 } });
  await s.updater.tick();
  assert.deepEqual(s.fetched, []);
  s.state.hour = 4;
  s.state.inUse = true;
  await s.updater.tick();
  assert.deepEqual(s.fetched, []);
  s.state.inUse = false;
  s.state.time += 5 * 60000;
  await s.updater.tick();
  assert.equal(s.sent.length, 1);
});

test('by itself: a version that fails three times is given up; a lost connection does not count', async () => {
  const code = { now: 'OTA_REFUSED' };
  let sends = 0;
  const s = autoSetup({ send: async () => { sends += 1; throw Object.assign(new Error('x'), { code: code.now }); } });
  const hour = async () => { s.state.time += 60 * 60000; await s.updater.tick(); };
  for (let i = 0; i < 5; i += 1) await hour();
  assert.equal(sends, 3);
  assert.deepEqual(s.state.kept.failed, { version: '1.1', count: 3 });
  s.updater.setAuto({ on: true });
  // The network: not counted, but tried again after 2, 4, 8 and then every 12 hours.
  code.now = 'OTA_CONNECT';
  sends = 0;
  for (let i = 0; i < 30 * 12; i += 1) { s.state.time += 5 * 60000; await s.updater.tick(); }
  assert.equal(sends, 5);
  assert.equal(s.state.kept.failed, null);
  assert.deepEqual(s.state.told, []);
});

test('by itself: not while the view is open, and not when the choice changed meanwhile', async () => {
  const watched = autoSetup();
  watched.updater.watch();
  await watched.updater.tick();
  assert.deepEqual(watched.fetched, []);
  watched.state.time += 60000;
  await watched.updater.tick();
  assert.equal(watched.sent.length, 1);

  // While it looks (the page), and while it downloads (the image).
  for (const at of ['manifest.json', 'c3.ota.bin']) {
    for (const change of [{ on: true, hour: 12 }, { on: false, hour: null }, 'sat down']) {
      const s = autoSetup({ kept: { on: true, hour: null } });
      const fetch = s.updater._fetch;
      s.updater._fetch = async (url, options) => {
        if (url.endsWith(at)) {
          if (change === 'sat down') s.state.inUse = true;
          else s.updater.setAuto(change);
        }
        return fetch(url, options);
      };
      await s.updater.tick();
      assert.equal(s.sent.length, 0, `${at} ${JSON.stringify(change)}`);
      assert.equal(s.updater.busy, false);
      if (change !== 'sat down') assert.equal(s.updater.status().job, null);
    }
  }
});

test('what was found long ago is neither shown nor installed; another version is refused during an update', async () => {
  const s = autoSetup();
  await s.updater.look();
  s.state.time += 11 * 60000;
  assert.equal(s.updater.status().found, null);
  assert.throws(() => s.updater.start(), { message: EN.repair.firmware.fail_look_first });

  const two = setup({ info: { projectVersion: '1.1' }, pages: archive('1.2', ['1.2', '1.1', '1.0']), back: async () => ({ projectVersion: '1.2' }) });
  await two.updater.look();
  two.updater.start();
  assert.throws(() => two.updater.start({ version: '1.0' }), { message: EN.repair.firmware.fail_busy });
  assert.equal((await two.finished()).version, '1.2');
});

test('going back to an earlier version switches updating by itself off; other installs do not', async () => {
  const s = autoSetup({ info: { projectVersion: '1.1' }, back: async () => ({ projectVersion: '1.0' }) });
  await s.updater.look();
  s.updater.start({ version: '1.0' });
  await s.finished();
  assert.equal(s.updater.status().auto.on, false);
  const again = autoSetup({ info: { projectVersion: '1.1' } });
  await again.updater.look();
  again.updater.start();
  await again.finished();
  assert.equal(again.updater.status().auto.on, true);
});

test('view: every version has its changes and a button; the choice of updating by itself is sent', async () => {
  const no = locale('no').repair.firmware;
  const calls = [];
  let auto = { on: false, hour: null };
  const found = {
    state: 'same', installed: '1.1', latest: '1.1', notes: [{ version: '1.1', text: 'B' }],
    earlier: [{ version: '1.0', text: 'A', installed: false, older: true }],
  };
  const v = view({ answer: (event, data) => {
    if (event !== 'getFirmware') calls.push([event, { ...data }]);
    if (event === 'setFirmwareAuto') auto = { ...data };
    return { found: event === 'getFirmware' ? null : found, job: null, auto };
  } });
  await v.settle();
  assert.equal(v.$('auto').hidden, false);
  assert.equal(v.$('auto-hour').hidden, true);
  assert.equal(v.$('auto-on').value, 'no');
  v.$('look').fire('click');
  await v.settle();
  assert.deepEqual(v.$('notes').children.map((c) => c.textContent), ['1.1', 'B']);
  const [version, text, button] = v.$('versions').children;
  assert.deepEqual([version.textContent, text.textContent, button.textContent], ['1.0', 'A', no.install_this.replace('{{version}}', '1.0')]);
  button.fire('click');
  await v.settle();
  assert.equal(v.confirms[0], no.confirm_back.replace('{{version}}', '1.0'));
  assert.deepEqual(calls.at(-1), ['startFirmware', { version: '1.0' }]);

  v.$('auto-on').value = 'yes';
  v.$('auto-on').fire('change');
  await v.settle();
  assert.deepEqual(calls.at(-1), ['setFirmwareAuto', { on: true, hour: null }]);
  assert.equal(v.$('auto-hour').hidden, false);
  assert.equal(v.$('auto-hour').children.length, 25);
  v.$('auto-hour').value = '4';
  v.$('auto-hour').fire('change');
  await v.settle();
  assert.deepEqual(calls.at(-1), ['setFirmwareAuto', { on: true, hour: 4 }]);
  // Asked again and again after an update: the list may be open, and a message stays.
  const options = v.$('auto-hour').children;
  const kept = [...options];
  v.$('auto-hour').value = '7';
  await v.poll();
  assert.ok(kept.every((option, index) => option === v.$('auto-hour').children[index]));
  assert.equal(v.$('auto-hour').value, '7');
  const without = view({ answer: () => ({ found: null, job: null, auto: null }) });
  await without.settle();
  assert.equal(without.$('auto').hidden, true);
});

test('the page keeps the last three versions, and is not published with one missing or damaged', async () => {
  const { keepVersions } = await import('../webinstall/keep-versions.mjs');
  const os = require('node:os');
  const page = 'https://x/firmware/';
  const image = appImage(5);
  const manifest = (version, body, chips = ['ESP32-C3']) => ({ name: 'P', version, builds: chips.map((chipFamily) => ({ chipFamily, ota: { path: 'c3.ota.bin', md5: sum('md5', body) }, parts: [{ path: 'c3.factory.bin', offset: 0 }] })) });
  const read = (...parts) => fs.readFileSync(path.join(...parts));
  const run = async (version, online, look = () => {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aqc-keep-'));
    try {
      fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest(version, image)));
      for (const name of ['c3.ota.bin', 'c3.factory.bin']) fs.writeFileSync(path.join(dir, name), image);
      const versions = await keepVersions({ dir, page, get: async (url) => {
        const value = online[url.slice(page.length)];
        return value === undefined ? null : (Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value)));
      } });
      for (const v of versions) {
        const kept = JSON.parse(read(dir, v, 'manifest.json'));
        assert.equal(kept.version, v);
        assert.equal(sum('md5', read(dir, v, 'c3.ota.bin')), kept.builds[0].ota.md5);
      }
      assert.deepEqual(JSON.parse(read(dir, 'versions.json')), { versions });
      look(dir);
      return versions;
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  };
  const online = { 'versions.json': { versions: ['1.10', '1.9', '1.8', '1.7'] } };
  for (const v of online['versions.json'].versions) {
    online[`${v}/c3.ota.bin`] = appImage(5);
    online[`${v}/manifest.json`] = manifest(v, online[`${v}/c3.ota.bin`]);
  }
  online['c3.ota.bin'] = online['1.10/c3.ota.bin'];
  online['c3.factory.bin'] = Buffer.concat([Buffer.alloc(16), online['c3.ota.bin']]);
  online['manifest.json'] = manifest('1.10', online['c3.ota.bin']);
  assert.deepEqual(await run('1.11', online, (dir) => assert.ok(read(dir, 'c3.ota.bin').equals(image))), ['1.11', '1.10', '1.9']);
  assert.deepEqual(await run('1.9', online), ['1.9', '1.8', '1.7'], 'a later version is withdrawn');
  // Built again, with another result: what is out stays what it is.
  assert.deepEqual(await run('1.10', online, (dir) => {
    for (const name of ['c3.ota.bin', 'c3.factory.bin']) assert.ok(read(dir, name).equals(online[name]));
    assert.equal(JSON.parse(read(dir, 'manifest.json')).builds[0].ota.md5, sum('md5', online['c3.ota.bin']));
  }), ['1.10', '1.9', '1.8']);
  await assert.rejects(run('1.11', { ...online, '1.10/c3.ota.bin': appImage(5, 0x200) }), /checksum/);
  for (const name of ['1.9/manifest.json', 'versions.json', 'manifest.json']) await assert.rejects(run('1.11', { ...online, [name]: undefined }), /not there/);
  await assert.rejects(run('1.11', { ...online, 'manifest.json': manifest('1.10', image, ['ESP32-C3', 'ESP32-C6']) }), /no build for ESP32-C6/);
});
