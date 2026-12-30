'use strict';

const { EsphomeApiClient } = require('./lib/esphome-api');
const { isValidHost, isValidPort, DEFAULT_PORT } = require('./lib/proxy-config');
const { localizedProxyError } = require('./lib/proxy-errors');

module.exports = {
  // Used by the settings page to confirm that the proxy answers before saving.
  async testProxy({ homey, query }) {
    const host = String(query.host || '').trim();
    const port = Number(query.port || DEFAULT_PORT);

    // Both views show the message of a rejection as it is, behind "Could not reach
    // the proxy:", so it is worded here, in the language of the Homey.
    const target = { host, port };
    if (!isValidHost(host)) throw localizedProxyError(homey, new Error('invalid_host'), target);
    if (!isValidPort(port)) throw localizedProxyError(homey, new Error('invalid_port'), target);

    const client = new EsphomeApiClient({
      host,
      port,
      clientInfo: 'homey-aquaclean-settings',
      log: (...args) => homey.app.log('[proxy-test]', ...args),
    });
    client.on('error', () => {});

    try {
      const hello = await client.connect({ timeoutMs: 8000 });
      const info = await client.deviceInfo(8000);
      return {
        name: info.name || hello.name,
        esphomeVersion: info.esphomeVersion,
        model: info.model,
        macAddress: info.macAddress,
        bluetoothProxy: Number(info.bluetoothProxyFeatureFlags) > 0,
      };
    } catch (error) {
      homey.app.log('[proxy-test] failed:', (error && error.message) || error);
      throw localizedProxyError(homey, error, target);
    } finally {
      await client.close().catch(() => {});
    }
  },
};
