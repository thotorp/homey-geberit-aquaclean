'use strict';

// Pairs with the Geberit AquaClean bridge by barloew:
// https://github.com/barloew/geberit-aquaclean-bridge-for-esp (MIT).

const Homey = require('homey');
const { Discovery } = require('@2colors/esphome-native-api');
const { BridgeLink } = require('../../lib/bridge-link');
const { assessBridge, sessionSummary, BRIDGE_PROJECT } = require('../../lib/bridge-report');
const {
  cleanEncryptionKey, isValidEncryptionKey, linkErrorMessage, invalidKeyMessage,
} = require('../../lib/bridge-errors');
const { patchEsphomeMessageIds } = require('../../lib/esphome-patch');
const { translate } = require('../../lib/i18n');

const PROBE_TIMEOUT_MS = 20000;
const SCAN_MS = 4000;

const macOf = (value) => String(value === null || value === undefined ? '' : value).replace(/[^0-9a-f]/gi, '').toLowerCase();

/**
 * Whether an ESPHome node found by mDNS is likely the bridge firmware. project: its
 * ESPHome project name (TXT project_name; only the web-installer builds have one),
 * names: its host name and friendly name. A node with the project name is the bridge
 * whatever it is called. Without one the name decides: the firmware's example YAML calls
 * the node "geberit-aquaclean", and this app's own Bluetooth proxy, the other device
 * type, is "geberit-aquaclean-proxy".
 */
function looksLikeBridge({ project, names }) {
  if (String(project || '').trim().toLowerCase() === BRIDGE_PROJECT) return true;
  const text = (names || []).filter(Boolean).join(' ').toLowerCase();
  return text.includes('aquaclean') && !text.includes('proxy');
}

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

  /**
   * The repair views (drivers/bridge/repair). It opens on the status, as the proxy
   * device type's does: the fault, the health of the bridge, whether it reaches the
   * toilet, and the toilet's identity. From there: calibrating the lid, users and
   * profiles, and pairing the bridge with the toilet and the remote control. What the
   * views show and what they can do is the device's (serviceStatus, serviceCommand,
   * lidOverview, lidCommand, setupOverview, setupCommand). A setup request is logged by its action
   * and profile only: one of them carries a device key.
   */
  async onRepair(session, device) {
    session.setHandler('getStatus', async () => device.serviceStatus());
    // Makes the bridge list everything and send every state again. The view keeps
    // asking for the status meanwhile, so nothing is waited for here.
    session.setHandler('reconnect', async () => {
      this.log('repair: reconnect');
      device.reconnectBridge();
      return device.serviceStatus();
    });

    // Restarting the bridge, making it read the toilet's settings again, giving it
    // Homey's time zone, or leaving physical maintenance. An error reaches the view as
    // the device worded it.
    session.setHandler('service', async (data) => {
      const action = String((data && data.action) || '').slice(0, 20);
      this.log(`repair: service ${action || '?'}`);
      await device.serviceCommand(action);
      return device.serviceStatus();
    });

    session.setHandler('getLid', async () => device.lidOverview());
    // One step of a lid routine, or switching physical maintenance off afterwards. An
    // error reaches the view as the device worded it, in the user's language.
    session.setHandler('lid', async (data) => {
      const step = String((data && data.step) || '').slice(0, 20);
      this.log(`repair: lid ${step || '?'}`);
      if (step === 'maintenance_off') await device.endMaintenance();
      else await device.lidCommand(step);
      return device.lidOverview();
    });
    // Homey's close button is always there, so nobody can be kept in the view until
    // the opening angle is saved. The device saves it on the way out instead, and
    // shows a warning if it cannot (finishLidRoutine never throws).
    session.setHandler('disconnect', async () => {
      const done = await device.finishLidRoutine();
      if (!done) this.error('repair: closed with the lid opening angle open, and it could not be saved');
    });

    session.setHandler('getSetup', async () => device.setupOverview());
    session.setHandler('setup', async (data) => {
      const request = data && typeof data === 'object' ? data : {};
      const profile = Number.isFinite(Number(request.profile)) && request.profile !== undefined ? ` (profile ${Number(request.profile)})` : '';
      this.log(`repair: ${String(request.action || '?').slice(0, 20)}${profile}`);
      await device.setupCommand(request);
      return device.setupOverview();
    });
  }

  /**
   * The bridges on the network, for the list in the pairing view: [{ name, host, port }].
   * Homey's own mDNS discovery (app.json, discovery "esphome") comes first: it runs all
   * the time and needs no socket of this app. Only when it knows no bridge does the
   * app scan for a few seconds itself. Never throws; no result means typing the address.
   */
  async _discover() {
    try {
      const known = this._discoveredByHomey();
      if (known.length) return known;
    } catch (err) {
      this.log('discovery: could not read Homey\'s mDNS results:', (err && err.message) || err);
    }
    return this._scan();
  }

  /** The likely bridges among the ESPHome nodes Homey's mDNS discovery has seen. */
  _discoveredByHomey() {
    const strategy = typeof this.getDiscoveryStrategy === 'function' ? this.getDiscoveryStrategy() : null;
    const results = strategy ? Object.values(strategy.getDiscoveryResults() || {}) : [];
    const found = new Map();
    for (const r of results) {
      const txt = (r && r.txt) || {};
      const host = String((r && r.address) || '').trim();
      if (!host) continue;
      if (!looksLikeBridge({ project: txt.project_name, names: [r.host, r.name, txt.friendly_name] })) continue;
      found.set(macOf(r.id) || host, {
        name: String(txt.friendly_name || r.name || r.host || host),
        host,
        port: Number(r.port) || 6053,
      });
    }
    return [...found.values()];
  }

  /**
   * One mDNS scan with the library's own socket (UDP 5353). The socket is closed on
   * every path, and its errors are listened to: multicast-dns reports a socket it cannot
   * bind (EADDRINUSE, EACCES) as an 'error' event, and an 'error' event nobody listens
   * to is thrown, from a socket callback where nothing can catch it.
   * DiscoveryClass: replaced in tests.
   */
  _scan(ms = SCAN_MS, DiscoveryClass = Discovery) {
    return new Promise((resolve) => {
      const found = new Map();
      let discovery = null;
      let timer = null;
      let done = false;
      const finish = (why) => {
        if (done) return;
        done = true;
        if (timer) this.homey.clearTimeout(timer);
        if (why) this.log('discovery: scan stopped:', why);
        try {
          if (discovery) discovery.destroy();
        } catch (err) { /* already closed */ }
        resolve([...found.values()]);
      };
      const failed = (err) => finish((err && err.message) || String(err));
      try {
        discovery = new DiscoveryClass();
        discovery.on('error', failed);
        discovery.on('info', (d) => {
          try {
            const host = (d && (d.address || d.host)) || '';
            if (!host) return;
            const label = String(d.friendly_name || d.host || host);
            if (!looksLikeBridge({ project: d.project_name, names: [d.host, d.friendly_name] })) return;
            found.set(macOf(d.mac) || host, { name: label, host, port: Number(d.port) || 6053 });
          } catch (err) {
            this.log('discovery: ignored an answer:', (err && err.message) || err);
          }
        });
        discovery.run();
        if (discovery.mdns && typeof discovery.mdns.on === 'function') {
          discovery.mdns.on('error', failed);
          discovery.mdns.on('warning', (err) => this.log('discovery: mDNS warning:', (err && err.message) || err));
        }
        timer = this.homey.setTimeout(() => finish(), ms);
      } catch (err) {
        failed(err);
      }
    });
  }

  /**
   * Connects once to the address the user gave, checks that the node really is the
   * bridge firmware and is not added already, and returns the device to create.
   * probe: the connection function, replaced in tests.
   */
  async _probe({ host, port, key }, probe = BridgeLink.probe) {
    const h = String(host || '').trim();
    const k = cleanEncryptionKey(key);
    const p = Number(port) || 6053;
    if (!h) throw new Error(translate(this.homey, 'error.bridge.address_required'));
    // Checked here: the library throws on a key that is not 32 bytes of base64.
    if (!isValidEncryptionKey(k)) throw new Error(invalidKeyMessage(this.homey));

    let session;
    try {
      session = await probe(
        { host: h, port: p, encryptionKey: k },
        { timeoutMs: PROBE_TIMEOUT_MS, timers: this.homey },
      );
    } catch (err) {
      this.log(`pairing: ${h}:${p} did not answer as an ESPHome node:`, (err && err.message) || err);
      // The cause in the user's language: nothing there, refused, a wrong or missing key.
      throw new Error(linkErrorMessage(this.homey, err, { host: h, port: p }));
    }

    const info = session.deviceInfo || {};
    const name = info.friendlyName || info.name || h;
    const verdict = assessBridge(session);
    // The same summary a paired device logs, so a refused pairing can be diagnosed too.
    try {
      for (const line of sessionSummary(session, verdict.report)) this.log(`pairing: ${line}`);
    } catch (err) {
      this.error('pairing: could not write the summary:', err.message);
    }
    if (!verdict.ok) {
      this.log(`pairing: refused ${name} (${verdict.reason}): ${verdict.matched} of ${verdict.total} entities recognized`);
      if (verdict.reason === 'proxy') throw new Error(translate(this.homey, 'error.bridge.is_proxy', { name }));
      throw new Error(translate(this.homey, 'error.bridge.not_bridge', {
        name,
        project: verdict.project || '?',
        matched: verdict.matched,
        total: verdict.total,
      }));
    }

    const id = String(info.macAddress || '').replace(/[^0-9a-f]/gi, '').toLowerCase() || h;
    const paired = this.getDevices().some((device) => device.getData().id === id);
    if (paired) throw new Error(translate(this.homey, 'pair.result.already_added', { name }));

    return {
      name: info.friendlyName || info.name || 'AquaClean (Bridge)',
      data: { id },
      settings: { host: h, port: p, encryption_key: k },
    };
  }

}

BridgeDriver.looksLikeBridge = looksLikeBridge;

module.exports = BridgeDriver;
