'use strict';

// Pairs with the Geberit AquaClean bridge by Barry Loewer:
// https://github.com/barloew/geberit-aquaclean-bridge-for-esp (MIT).

const Homey = require('homey');
const { Client, Discovery } = require('@2colors/esphome-native-api');
const { patchEsphomeMessageIds } = require('../../lib/esphome-patch');
const { translate } = require('../../lib/i18n');

class BridgeDriver extends Homey.Driver {

  async onInit() {
    patchEsphomeMessageIds((message) => this.log(message));
  }

  onPair(session) {
    // Optional mDNS discovery; the form also allows manual host entry.
    session.setHandler('discover', async () => this._discover());
    // Validate a bridge and return a device descriptor the view then creates.
    session.setHandler('connect', async (data) => this._probe(data));
  }

  _discover() {
    return new Promise((resolve) => {
      const found = new Map();
      let discovery;
      try {
        discovery = new Discovery();
      } catch (err) {
        this.log('discovery unavailable:', err.message);
        return resolve([]);
      }
      discovery.on('info', (d) => {
        const host = d.address || d.host;
        if (!host) return;
        const label = String(d.host || host);
        const haystack = `${label} ${d.project_name || ''}`.toLowerCase();
        // Only list actual bridges. Exclude the ESPHome Bluetooth proxy (the other
        // device type): connecting the bridge driver to a proxy would find no entities.
        const isAquaClean = haystack.includes('aquaclean');
        const isProxy = haystack.includes('proxy');
        if (isAquaClean && !isProxy) {
          found.set(host, { name: label, host, port: Number(d.port) || 6053 });
        }
      });
      try {
        discovery.run();
      } catch (err) {
        this.log('discovery run failed:', err.message);
        return resolve([]);
      }
      this.homey.setTimeout(() => {
        try { discovery.destroy(); } catch (err) { /* ignore */ }
        resolve([...found.values()]);
      }, 4000);
    });
  }

  _probe({ host, port, key }) {
    return new Promise((resolve, reject) => {
      const p = Number(port) || 6053;
      if (!host) return reject(new Error(translate(this.homey, 'error.bridge.address_required')));

      let client;
      let done = false;
      const finish = (fn) => {
        if (done) return;
        done = true;
        try { if (client) client.disconnect(); } catch (err) { /* ignore */ }
        fn();
      };

      try {
        client = new Client({
          host,
          port: p,
          encryptionKey: key || '',
          clientInfo: 'Homey AquaClean Bridge',
          reconnect: false,
          clearSession: true,
        });
      } catch (err) {
        return reject(err);
      }

      client.on('error', (err) => finish(() => reject(new Error((err && err.message) || translate(this.homey, 'error.bridge.connection_failed')))));
      client.on('initialized', () => {
        const info = client.deviceInfo || {};
        const mac = String(info.macAddress || '').replace(/:/g, '').toLowerCase() || host;
        finish(() => resolve({
          name: info.friendlyName || info.name || 'AquaClean (Bridge)',
          data: { id: mac },
          settings: { host, port: p, encryption_key: key || '' },
        }));
      });

      try {
        client.connect();
      } catch (err) {
        return finish(() => reject(err));
      }
      this.homey.setTimeout(() => finish(() => reject(new Error(translate(this.homey, 'error.bridge.timeout')))), 20000);
    });
  }

}

module.exports = BridgeDriver;
