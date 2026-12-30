'use strict';

// The project moved to another GitHub account. The pages of the old account
// (<old>.github.io and github.com/sponsors/<old>) answer 404 since then, so every link
// had to follow. One thing must NOT follow: the ESPHome project name of the Bluetooth
// proxy firmware, which keeps the old account as its namespace. It is an identifier
// inside firmware that is already flashed, and renaming it would only make new and old
// boards report two different names.
//
// These tests read the whole working tree, so the old account cannot come back in a
// link, and they run the real recognition code against a node that
// reports the old project name, so nothing can start to depend on that name either.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { EsphomeApiClient, MSG, decodeFields, encodeVarint } = require('../lib/esphome-api');

const ROOT = path.join(__dirname, '..');
const SELF = ['test/account-rename.test.js', 'test/release-languages.test.js'];
const OLD_ACCOUNT = 'torp93';
const ACCOUNT = 'thotorp';
const PROXY_PROJECT = `${OLD_ACCOUNT}.geberit_aquaclean_proxy`;

const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const app = JSON.parse(read('app.json'));
const pkg = JSON.parse(read('package.json'));

// Not sources: dependencies, git's own files, the build output of `homey app validate`,
// the ESPHome build folder (git-ignored) and local tool settings (git-ignored).
const SKIPPED = new Set(['node_modules', '.git', '.homeybuild', '.esphome', '.claude']);

function treeFiles(dir = '') {
  const out = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    if (SKIPPED.has(entry.name)) continue;
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...treeFiles(rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

// The only three places that still name the old account, and the one line of each. The
// firmware update looks at it to know the installer's own firmware.
const KEPT = {
  'esphome/webinstall/base.yaml': `    name: ${PROXY_PROJECT}`,
  'lib/firmware-update.js': `const PROXY_PROJECT = '${PROXY_PROJECT}';`,
  'webinstall/merge-manifests.mjs': `    // the ESPHome config is the namespaced project id (${OLD_ACCOUNT}.geberit_...),`,
};

test('the old account name is left only in the proxy firmware\'s project name', () => {
  const found = {};
  const files = treeFiles();
  assert.ok(files.length > 130, `files read: ${files.length}`);
  for (const file of files) {
    if (SELF.includes(file)) continue;
    // latin1: every byte is a character, so an image or a font cannot fail to decode.
    const content = fs.readFileSync(path.join(ROOT, file), 'latin1');
    if (!content.toLowerCase().includes(OLD_ACCOUNT)) continue;
    found[file] = content.split(/\r?\n/).filter((line) => line.toLowerCase().includes(OLD_ACCOUNT));
  }
  assert.deepEqual(found, Object.fromEntries(Object.entries(KEPT).map(([file, line]) => [file, [line]])));
});

test('the manifest, the package and the installer page point at the account the project lives under', () => {
  assert.equal(app.contributing.donate.githubSponsors.username, ACCOUNT);
  const repo = `https://github.com/${ACCOUNT}/homey-geberit-aquaclean`;
  assert.equal(app.homepage, repo);
  assert.equal(app.source, repo);
  assert.equal(app.support, `${repo}/issues`);
  assert.equal(app.bugs.url, `${repo}/issues`);
  assert.equal(pkg.repository.url, `${repo}.git`);

  // The installer page is published from webinstall/ by the firmware workflow.
  const page = read('webinstall/index.html');
  assert.ok(page.includes(`href="${repo}/blob/main/docs/ESP32_SETUP.md"`), 'the setup documentation link');
  assert.ok(fs.existsSync(path.join(ROOT, 'docs/ESP32_SETUP.md')), 'the file that link opens');

  // Every address under github.com or github.io that names this repository, or the
  // project the maintenance codes come from, with or without https:// in front, anywhere
  // in the tree.
  const owners = { 'homey-geberit-aquaclean': ACCOUNT, 'geberit-aquaclean-bridge-for-esp': 'barloew' };
  const pages = { [`${ACCOUNT}.github.io/homey-geberit-aquaclean`]: 0 };
  let links = 0;
  for (const file of treeFiles()) {
    if (!/\.(md|txt|json|html|js|mjs|ya?ml|svg|py)$/.test(file) || file === 'package-lock.json') continue;
    const content = read(file);
    for (const match of content.matchAll(/github\.com\/([a-z0-9-]+)\/(homey-geberit-aquaclean|geberit-aquaclean-bridge-for-esp)\b/gi)) {
      links += 1;
      assert.equal(match[1], owners[match[2]], `${file}: ${match[0]}`);
    }
    for (const match of content.matchAll(/([a-z0-9-]+)\.github\.io\/(homey-geberit-aquaclean|geberit-aquaclean-bridge-for-esp)\b/gi)) {
      links += 1;
      assert.equal(match[1], owners[match[2]], `${file}: ${match[0]}`);
      pages[match[0]] += 1;
    }
  }
  assert.ok(links >= 40, `project links found: ${links}`);
  for (const [address, count] of Object.entries(pages)) assert.ok(count >= 5, `${address}: ${count} links`);
});

// --- the project name that stays --------------------------------------------------------

function proxyProjectName() {
  const yaml = read('esphome/webinstall/base.yaml');
  const match = yaml.match(/^esphome:\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+project:\r?\n[ \t]+name:[ \t]*(\S+)/m);
  assert.ok(match, 'esphome.project.name in esphome/webinstall/base.yaml');
  return match[1];
}

// What a proxy flashed from the web installer answers to a DeviceInfoRequest. 63: the
// feature flags of bluetooth_proxy with active connections.
const varintField = (field, value) => Buffer.concat([encodeVarint(field * 8), encodeVarint(value)]);
const stringField = (field, value) => Buffer.concat([encodeVarint(field * 8 + 2), encodeVarint(Buffer.byteLength(value)), Buffer.from(value)]);
const proxyDeviceInfo = (project) => Buffer.concat([
  stringField(2, 'geberit-aquaclean-proxy'), stringField(3, 'AA:BB:CC:00:11:22'), stringField(4, '2026.11.0'),
  stringField(6, 'esp32-c3-devkitm-1'), stringField(8, project), stringField(9, '1.0'),
  stringField(13, 'Geberit AquaClean Proxy'), varintField(15, 63),
]);

test('the proxy firmware keeps its project name', () => {
  // Changing this name changes what every newly flashed proxy reports (and, because the
  // firmware cache of the workflow is keyed on esphome/webinstall/, rebuilds the firmware).
  assert.equal(proxyProjectName(), PROXY_PROJECT);
});

test('a proxy that reports the old project name is still a proxy to the proxy device type', async () => {
  // The project name is passed on for the firmware update only: the Bluetooth proxy feature flags decide (api.js: bluetoothProxy = flags > 0).
  const bytes = proxyDeviceInfo(proxyProjectName());
  const asked = [];
  const client = Object.create(EsphomeApiClient.prototype);
  client._request = async (type, payload, expectType) => { asked.push([type, expectType]); return decodeFields(bytes); };
  const info = await client.deviceInfo();
  assert.deepEqual(asked, [[MSG.DEVICE_INFO_REQ, MSG.DEVICE_INFO_RES]]);
  assert.deepEqual(info, {
    name: 'geberit-aquaclean-proxy',
    macAddress: 'AA:BB:CC:00:11:22',
    esphomeVersion: '2026.11.0',
    model: 'esp32-c3-devkitm-1',
    friendlyName: 'Geberit AquaClean Proxy',
    bluetoothProxyFeatureFlags: 63,
    projectName: PROXY_PROJECT,
    projectVersion: '1.0',
  });
  assert.match(read('api.js'), /bluetoothProxy: Number\(info\.bluetoothProxyFeatureFlags\) > 0/);
});
