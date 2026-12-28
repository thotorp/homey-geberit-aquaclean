'use strict';

// Where the ESPHome BLE proxy lives.
//
// env.json is not delivered on Homey Pro (it arrives silently empty through
// `app run --remote`), so the value comes from the app settings, with a
// fallback here in lib/.

const SETTING_HOST = 'proxyHost';
const SETTING_PORT = 'proxyPort';

// Per-device overrides. A single toilet needs one proxy, but several toilets
// (typically on different floors) each get their own ESP32, so each device can
// name its own proxy. Left blank, a device falls back to the app-wide address
// above, which keeps every existing single-proxy install working untouched.
const DEVICE_SETTING_HOST = 'proxy_host';
const DEVICE_SETTING_PORT = 'proxy_port';

// No default host: every installation has its own proxy, and some other user's
// network must never be contacted by accident. Until the user has saved an
// address in the app settings, the app is deliberately unconfigured.
const DEFAULT_HOST = null;
const DEFAULT_PORT = 6053;

const isValidHost = (value) => {
  if (typeof value !== 'string') return false;
  const host = value.trim();
  if (!host || host.length > 253) return false;
  // IPv4 or host name: no scheme, path or port.
  return /^[a-zA-Z0-9._-]+$/.test(host);
};

const isValidPort = (value) => Number.isInteger(value) && value > 0 && value <= 65535;

// settings is a Homey ManagerSettings or any object with get().
function resolveProxyConfig(settings) {
  let host = DEFAULT_HOST;
  let port = DEFAULT_PORT;
  let source = 'unconfigured';

  if (settings && typeof settings.get === 'function') {
    const storedHost = settings.get(SETTING_HOST);
    if (isValidHost(storedHost)) {
      host = storedHost.trim();
      source = 'settings';
    }

    const storedPort = Number(settings.get(SETTING_PORT));
    if (isValidPort(storedPort)) port = storedPort;
  }

  return { host, port, source };
}

// Resolves the proxy a specific device should use: its own address if set,
// otherwise the app-wide default. `device` is a Homey Device (anything with
// getSetting()), `appSettings` the app ManagerSettings (anything with get()).
function resolveDeviceProxyConfig(device, appSettings) {
  if (device && typeof device.getSetting === 'function') {
    const deviceHost = device.getSetting(DEVICE_SETTING_HOST);
    if (isValidHost(deviceHost)) {
      let port = DEFAULT_PORT;
      const devicePort = Number(device.getSetting(DEVICE_SETTING_PORT));
      if (isValidPort(devicePort)) port = devicePort;
      return { host: deviceHost.trim(), port, source: 'device' };
    }
  }
  return resolveProxyConfig(appSettings);
}

module.exports = {
  DEFAULT_HOST,
  DEFAULT_PORT,
  SETTING_HOST,
  SETTING_PORT,
  DEVICE_SETTING_HOST,
  DEVICE_SETTING_PORT,
  isValidHost,
  isValidPort,
  resolveProxyConfig,
  resolveDeviceProxyConfig,
};
