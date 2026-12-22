'use strict';

// The project moved to another GitHub account. The pages of the old account
// (<old>.github.io and github.com/sponsors/<old>) answer 404 since then, so every link
// had to follow. One thing must NOT follow: the ESPHome project name of the Bluetooth
// proxy firmware, which keeps the old account as its namespace. It is an identifier
// inside firmware that is already flashed, and renaming it would only make new and old
// boards report two different names.
//
// These tests read the whole working tree, so the old account cannot come back in a
// link, and they run the real recognition code of both device types against a node that
// reports the old project name, so nothing can start to depend on that name either.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { pb } = require('@2colors/esphome-native-api/lib/utils/messages');
const { BridgeDriver } = require('./bridge-harness');
const { assessBridge, BRIDGE_PROJECT } = require('../lib/bridge-report');
const { EsphomeApiClient, MSG, decodeFields } = require('../lib/esphome-api');
const { translate } = require('../lib/i18n');

const ROOT = path.join(__dirname, '..');
const SELF = 'test/account-rename.test.js';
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

// The only two places that still name the old account, and the one line of each.
const KEPT = {
  'esphome/webinstall/base.yaml': `    name: ${PROXY_PROJECT}`,
  'webinstall/merge-manifests.mjs': `    // the ESPHome config is the namespaced project id (${OLD_ACCOUNT}.geberit_...),`,
};

test('the old account name is left only in the proxy firmware\'s project name', () => {
  const found = {};
  const files = treeFiles();
  assert.ok(files.length > 150, `files read: ${files.length}`);
  for (const file of files) {
    if (file === SELF) continue;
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

  // Every address under github.com or github.io that names one of the two repositories
  // of the project, with or without https:// in front, anywhere in the tree. The bridge
  // firmware is a fork, so its repository may also be named under its author.
  const owners = { 'homey-geberit-aquaclean': [ACCOUNT], 'geberit-aquaclean-bridge-for-esp': [ACCOUNT, 'barloew'] };
  const pages = { [`${ACCOUNT}.github.io/homey-geberit-aquaclean`]: 0, [`${ACCOUNT}.github.io/geberit-aquaclean-bridge-for-esp`]: 0 };
  let links = 0;
  for (const file of treeFiles()) {
    if (!/\.(md|txt|json|html|js|mjs|ya?ml|svg|py)$/.test(file) || file === 'package-lock.json') continue;
    const content = read(file);
    for (const match of content.matchAll(/github\.com\/([a-z0-9-]+)\/(homey-geberit-aquaclean|geberit-aquaclean-bridge-for-esp)\b/gi)) {
      links += 1;
      assert.ok(owners[match[2]].includes(match[1]), `${file}: ${match[0]}`);
    }
    for (const match of content.matchAll(/([a-z0-9-]+)\.github\.io\/(homey-geberit-aquaclean|geberit-aquaclean-bridge-for-esp)\b/gi)) {
      links += 1;
      assert.equal(match[1], ACCOUNT, `${file}: ${match[0]}`);
      pages[match[0]] += 1;
    }
  }
  assert.ok(links >= 60, `project links found: ${links}`);
  for (const [address, count] of Object.entries(pages)) assert.ok(count >= 5, `${address}: ${count} links`);
});

// --- the project name that stays --------------------------------------------------------

function proxyProjectName() {
  const yaml = read('esphome/webinstall/base.yaml');
  const match = yaml.match(/^esphome:\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+project:\r?\n[ \t]+name:[ \t]*(\S+)/m);
  assert.ok(match, 'esphome.project.name in esphome/webinstall/base.yaml');
  return match[1];
}

// What a proxy flashed from the web installer answers to a DeviceInfoRequest, encoded by
// the ESPHome library itself. 63: the feature flags of bluetooth_proxy with active
// connections.
function proxyDeviceInfo(project) {
  const message = new pb.DeviceInfoResponse();
  message.setName('geberit-aquaclean-proxy');
  message.setFriendlyName('Geberit AquaClean Proxy');
  message.setMacAddress('AA:BB:CC:00:11:22');
  message.setEsphomeVersion('2026.11.0');
  message.setModel('esp32-c3-devkitm-1');
  message.setProjectName(project);
  message.setProjectVersion('1.0');
  message.setBluetoothProxyFeatureFlags(63);
  return message;
}

function driver() {
  const en = JSON.parse(read('locales/en.json'));
  const drv = Object.create(BridgeDriver.prototype);
  drv.logs = [];
  drv.log = (...args) => drv.logs.push(args.join(' '));
  drv.error = (...args) => drv.logs.push(args.join(' '));
  drv.homey = { __: (key) => key.split('.').reduce((node, part) => node && node[part], en), setTimeout, clearTimeout };
  drv.getDevices = () => [];
  return drv;
}

test('the proxy firmware keeps its project name, and the bridge firmware has another', () => {
  // Changing this name changes what every newly flashed proxy reports (and, because the
  // firmware cache of the workflow is keyed on esphome/webinstall/, rebuilds the firmware).
  assert.equal(proxyProjectName(), PROXY_PROJECT);
  assert.notEqual(PROXY_PROJECT.toLowerCase(), BRIDGE_PROJECT);
  assert.ok(!BRIDGE_PROJECT.includes(OLD_ACCOUNT) && !BRIDGE_PROJECT.includes(ACCOUNT), 'the bridge is recognized by the name its author gave it');
});

test('a proxy that reports the old project name is still a proxy to the proxy device type', async () => {
  // lib/esphome-api.js decodes the answer itself and never looks at the project name:
  // the Bluetooth proxy feature flags decide (api.js: bluetoothProxy = flags > 0).
  const bytes = Buffer.from(proxyDeviceInfo(proxyProjectName()).serializeBinary());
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
  });
  assert.ok(!Object.values(info).some((value) => String(value).includes(OLD_ACCOUNT)), 'the project name is not read at all');
  assert.match(read('api.js'), /bluetoothProxy: Number\(info\.bluetoothProxyFeatureFlags\) > 0/);
});

test('the bridge pairing tells a proxy from a bridge whatever project name the proxy reports', async () => {
  const { looksLikeBridge } = BridgeDriver;
  const key = Buffer.alloc(32, 7).toString('base64');
  // Already flashed boards report the old name. A later build could report any other.
  for (const project of [proxyProjectName(), PROXY_PROJECT.toUpperCase(), `${ACCOUNT}.geberit_aquaclean_proxy`, '']) {
    const deviceInfo = proxyDeviceInfo(project).toObject();
    assert.equal(deviceInfo.projectName, project);
    const session = { deviceInfo, devices: [], entities: [] };

    const verdict = assessBridge(session);
    assert.deepEqual([verdict.ok, verdict.reason, verdict.project], [false, 'proxy', project], `project "${project}"`);

    // mDNS discovery: the proxy is not offered in the bridge's list.
    assert.equal(looksLikeBridge({ project, names: ['geberit-aquaclean-proxy.local', deviceInfo.friendlyName] }), false, `project "${project}"`);

    const drv = driver();
    await assert.rejects(
      drv._probe({ host: '192.168.1.13', key }, async () => session),
      (err) => {
        assert.equal(err.message, translate(drv.homey, 'error.bridge.is_proxy', { name: 'Geberit AquaClean Proxy' }));
        assert.match(err.message, /^Geberit AquaClean Proxy is an ESPHome Bluetooth proxy, not the AquaClean bridge\./);
        return true;
      },
    );
    assert.ok(drv.logs.some((line) => line.includes('refused Geberit AquaClean Proxy (proxy)')), 'the refusal is logged');
  }
});
