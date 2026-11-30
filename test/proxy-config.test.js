'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_PORT,
  SETTING_HOST,
  SETTING_PORT,
  DEVICE_SETTING_HOST,
  DEVICE_SETTING_PORT,
  resolveProxyConfig,
  resolveDeviceProxyConfig,
} = require('../lib/proxy-config');

const makeSettings = (map) => ({ get: (k) => map[k] });
const makeDevice = (map) => ({ getSetting: (k) => map[k] });

test('exported constants carry the expected keys and default port', () => {
  assert.equal(DEFAULT_PORT, 6053);
  assert.equal(SETTING_HOST, 'proxyHost');
  assert.equal(SETTING_PORT, 'proxyPort');
  assert.equal(DEVICE_SETTING_HOST, 'proxy_host');
  assert.equal(DEVICE_SETTING_PORT, 'proxy_port');
});

test('resolveProxyConfig reads a valid host and port from settings', () => {
  const settings = makeSettings({ proxyHost: '  esp32.local  ', proxyPort: 1234 });
  assert.deepEqual(resolveProxyConfig(settings), {
    host: 'esp32.local',
    port: 1234,
    source: 'settings',
  });
});

test('resolveProxyConfig defaults the port to 6053 when invalid', () => {
  const settings = makeSettings({ proxyHost: '10.0.0.5', proxyPort: 70000 });
  const result = resolveProxyConfig(settings);
  assert.equal(result.host, '10.0.0.5');
  assert.equal(result.port, DEFAULT_PORT);
  assert.equal(result.source, 'settings');
});

test('resolveProxyConfig is unconfigured when the host is missing', () => {
  assert.deepEqual(resolveProxyConfig(makeSettings({})), {
    host: null,
    port: DEFAULT_PORT,
    source: 'unconfigured',
  });
});

test('device proxy overrides app settings entirely', () => {
  const device = makeDevice({ proxy_host: 'floor2.local', proxy_port: 6054 });
  const appSettings = makeSettings({ proxyHost: 'app.local', proxyPort: 1000 });
  assert.deepEqual(resolveDeviceProxyConfig(device, appSettings), {
    host: 'floor2.local',
    port: 6054,
    source: 'device',
  });
});

test('device port defaults to 6053 when unset or invalid', () => {
  const unset = makeDevice({ proxy_host: 'floor2.local' });
  assert.equal(resolveDeviceProxyConfig(unset, makeSettings({})).port, DEFAULT_PORT);

  const invalid = makeDevice({ proxy_host: 'floor2.local', proxy_port: 0 });
  assert.equal(resolveDeviceProxyConfig(invalid, makeSettings({})).port, DEFAULT_PORT);
});

test('device host whitespace is trimmed', () => {
  const device = makeDevice({ proxy_host: '  192.168.1.9  ', proxy_port: 6053 });
  assert.equal(resolveDeviceProxyConfig(device, makeSettings({})).host, '192.168.1.9');
});

test('invalid device host falls back to app settings', () => {
  const device = makeDevice({ proxy_host: 'bad host!!', proxy_port: 6054 });
  const appSettings = makeSettings({ proxyHost: 'app.local', proxyPort: 2000 });
  assert.deepEqual(resolveDeviceProxyConfig(device, appSettings), {
    host: 'app.local',
    port: 2000,
    source: 'settings',
  });
});

test('empty device host falls back to app settings', () => {
  const device = makeDevice({ proxy_host: '   ' });
  const appSettings = makeSettings({ proxyHost: 'app.local' });
  const result = resolveDeviceProxyConfig(device, appSettings);
  assert.equal(result.host, 'app.local');
  assert.equal(result.source, 'settings');
});

test('undefined device host falls back to the app default', () => {
  const device = makeDevice({});
  const appSettings = makeSettings({ proxyHost: '172.16.0.4', proxyPort: 6053 });
  assert.deepEqual(resolveDeviceProxyConfig(device, appSettings), {
    host: '172.16.0.4',
    port: 6053,
    source: 'settings',
  });
});

test('device blank and app unset yields an unconfigured result', () => {
  const device = makeDevice({ proxy_host: '' });
  assert.deepEqual(resolveDeviceProxyConfig(device, makeSettings({})), {
    host: null,
    port: DEFAULT_PORT,
    source: 'unconfigured',
  });
});
