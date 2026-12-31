'use strict';

const Homey = require('homey');
const { translate } = require('../../lib/i18n');
const {
  isValidHost, isValidPort, resolveProxyConfig, resolveDeviceProxyConfig, SETTING_HOST, SETTING_PORT, DEFAULT_PORT
} = require('../../lib/proxy-config');
const { localizedProxyError } = require('../../lib/proxy-errors');
const { CAPABILITY_ICON_VERSION, pairingOrder } = require('./tiles');
const { guidesFor } = require('../../lib/manuals');
const { languageOf } = require('../../lib/languages');
const { PROXY_PROJECT } = require('../../lib/firmware-update');
const api = require('../../api');

const AQUACLEAN_SERVICE_UUID = '00003ea000001000800000805f9b34fb';

const normalizeUuid = value => String(value || '')
  .toLowerCase()
  .replace(/[^a-f0-9]/g, '');

const isAquaClean = advertisement => {
  const name = String(advertisement.localName || '').toLowerCase();
  const serviceUuids = advertisement.serviceUuids || [];

  return name.includes('geberit')
    || name.includes('ac pro')
    || name.includes('aquaclean')
    || serviceUuids.some(uuid => normalizeUuid(uuid) === AQUACLEAN_SERVICE_UUID);
};

// Devices whose lid adjustment could not be closed when the repair view was.
const leftOpen = new WeakSet();

class MeraComfortDriver extends Homey.Driver {
  // Overriding onPair means the list_devices template no longer finds
  // onPairListDevices by itself: it is wired up explicitly below.
  async onPair(session) {
    // The proxy entered on the pairing screen. It is always what the scan dials.
    // Whether it also becomes the app-wide default, and whether it is pinned
    // onto the paired device, depends on how it relates to the existing default
    // (see saveProxy): a single-proxy install keeps tracking the app-wide
    // address, and only a genuinely different proxy produces a per-device pin.
    let scanProxy = null;
    let pinDevice = false;

    session.setHandler('getProxy', async () => {
      const saved = resolveProxyConfig(this.homey.settings);
      const found = this.freeProxies(saved);
      const { host, port } = found.find(board => board.host === saved.host) || found[0] || saved;
      return { host: host || '', port, found };
    });

    session.setHandler('testProxy', async ({ host, port }) =>
      api.testProxy({ homey: this.homey, query: { host, port } }));

    session.setHandler('saveProxy', async ({ host, port }) => {
      const address = String(host || '').trim();
      const number = Number(port);
      const entered = { host: address, port: number };
      if (!isValidHost(address)) throw localizedProxyError(this.homey, new Error('invalid_host'), entered);
      if (!isValidPort(number)) throw localizedProxyError(this.homey, new Error('invalid_port'), entered);

      // The scan always dials exactly what was entered.
      scanProxy = { host: address, port: number };

      const prior = resolveProxyConfig(this.homey.settings);
      if (!prior.host) {
        // Fresh install: this becomes the app-wide default and the device
        // tracks it (no pin), so a later change in app settings still moves it.
        await this.homey.settings.set(SETTING_HOST, address);
        await this.homey.settings.set(SETTING_PORT, number);
        pinDevice = false;
      } else if (prior.host === address && prior.port === number) {
        // Same as the existing default: the device tracks the default, unpinned.
        pinDevice = false;
      } else {
        // A different proxy: a second toilet behind its own ESP32. Pin this
        // device to it and leave the app-wide default alone so the first toilet
        // keeps its address.
        pinDevice = true;
      }
      this.log('Proxy address set during pairing', { host: address, port: number, pinned: pinDevice });
      return true;
    });

    // Called by the proxy step before moving on, so a scan that finds nothing
    // usable is answered on a page that still has the address field and the
    // buttons, rather than in Homey's device list, which offers only "Close".
    // A proxy that cannot be reached makes the scan itself fail. The view shows the
    // message of that rejection as it is, so it is worded for the user here.
    const dialled = () => scanProxy || resolveProxyConfig(this.homey.settings);
    const explained = (error) => {
      this.error('The pairing scan failed', (error && error.message) || error);
      return localizedProxyError(this.homey, error, dialled());
    };

    session.setHandler('probe', async () => {
      const result = await this.scanForAquaCleans(scanProxy).catch((error) => { throw explained(error); });
      this.log('Pairing probe', { outcome: result.outcome, fresh: result.fresh.length });
      return { outcome: result.outcome, message: result.message };
    });

    session.setHandler('list_devices', () => this.onPairListDevices(scanProxy, pinDevice, explained));

    // A scan builds a client for the entered address. If the pairing is
    // cancelled, or the address was a typo, no device ends up on that endpoint,
    // so clean up any client no device needs once the pairing view closes.
    session.setHandler('disconnect', () => {
      const app = this.homey.app;
      if (app && typeof app.pruneBleClients === 'function') app.pruneBleClients();
    });
  }

  // Unlike onPair, this one is handed the paired device, so the calibration
  // buttons reach the existing protocol machinery directly. Homey labels the
  // entry point "Repair"; the view sets its own title.
  async onRepair(session, device) {
    // Command 33 opens a service mode on the toilet and there is no command
    // that merely leaves it: while it is open, user detection stops, odour
    // extraction and system flush stop responding, and the toilet's own remote
    // is locked out. On a Mera Comfort it has lasted for several minutes after
    // the view was closed without saving, and then ended by itself. What ended
    // it is not known: either the mode times out or something the driver sent
    // cleared it.
    //
    // Homey's close button is always there, so the view cannot prevent someone
    // walking away mid-routine. The session tracks it instead and finishes the
    // routine on the way out.
    //
    // The device knows whether the routine is open: also when the answer to "start" was
    // lost, or when another repair session opened it. This session closes what it opened or
    // had a hand in, and what an earlier one had to leave open.
    let mine = false;
    const takeOver = () => {
      if (open() && leftOpen.delete(device)) mine = true;
    };
    let step = Promise.resolve();
    const open = () => device.lidRoutineOpen();

    // The repair screen opens on the fault status: what is wrong right now,
    // in words, without looking a code up in a table.
    session.setHandler('getErrorStatus', async ({ refresh = true } = {}) =>
      device.getErrorStatus({ refresh }));

    // The view "Fault codes and log": what the toilet has stored itself.
    session.setHandler('getToiletLog', async ({ refresh = true } = {}) => device.getToiletLog({ refresh }));
    session.setHandler('setToiletClock', async (data) => device.setToiletClock(data || {}));

    // The view "Guides": links to Geberit's own manuals.
    session.setHandler('getGuides', async () => guidesFor(device.getCapabilityValue('aqc_article'), languageOf(this.homey)));

    // What a user means by "restart the app": drop the BLE session and the
    // proxy client, clear the backoff, and start over. An app cannot restart
    // itself through the SDK, but this is the part a restart actually fixes:
    // the same reset the circuit breaker reaches for after repeated failures.
    session.setHandler('resetConnection', async () => {
      this.log('Connection reset requested from the repair view');
      await device.resetTransport();
      return device.getErrorStatus({ refresh: true });
    });

    // What stood under Maintenance on the settings page. The cache is only ever cleared
    // here, by the user: on some firmware that is a factory reset of the proxy.
    session.setHandler('readInformation', async () => {
      await device.refreshSettingsAndMaintenance({ forceInformation: true }).catch((error) => {
        this.error('Reading the device information failed', error);
        throw device.userFacingError(error);
      });
      // That reading has no fault code in it, and the page says what it is: asked as well.
      return device.getErrorStatus({ refresh: true });
    });
    session.setHandler('proxyButton', async ({ button }) => {
      if (!['restart_ble_proxy', 'clear_ble_cache'].includes(button)) throw new Error('unknown button');
      // The routine on the toilet has to be finished through the proxy first.
      if (open()) throw new Error(this.homey.__('repair.firmware.fail_maintenance'));
      await device.pressProxyButton(button).catch((error) => {
        this.error('Pressing a button of the proxy failed', { button, message: error && error.message });
        throw device.userFacingError(error);
      });
    });

    // The view "Users and profiles": what each profile stores. A change is written at once.
    session.setHandler('getProfile', async ({ profile } = {}) => device.readProfile(
      Number.isInteger(profile) ? profile : device.getViewedProfileId()
    ));
    session.setHandler('setProfile', async (change) => device.writeProfile(change || {}));

    // The view "Firmware update": looking is one step, installing another. The update
    // runs in the device, so the view may be closed meanwhile.
    session.setHandler('getFirmware', async () => device.firmwareUpdater().watch());
    session.setHandler('setFirmwareAuto', async (choice) => device.firmwareUpdater().setAuto(choice || {}));
    session.setHandler('lookForFirmware', async (choice) => device.firmwareUpdater().look(choice));
    session.setHandler('startFirmware', async (choice) => {
      // The routine on the toilet has to be finished through the proxy first.
      if (open()) throw new Error(this.homey.__('repair.firmware.fail_maintenance'));
      this.log('repair: firmware update started');
      return device.firmwareUpdater().start(choice || {});
    });

    // The view "Maintenance". The maximum position of the lid is a routine of several
    // steps (calibrationStep below); everything else is one command.
    session.setHandler('getMaintenance', async (options) => {
      takeOver();
      return { ...await device.getMaintenance(options || {}), open: open() };
    });
    session.setHandler('maintenanceStep', async ({ step: name }) => {
      // The toilet does one thing at a time.
      if (open()) throw new Error(this.homey.__('error.maintenance.lid_angle_open'));
      await device.runMaintenanceStep(name).catch((error) => {
        this.error('Maintenance step failed', { step: name, message: error && error.message });
        throw device.userFacingError(error);
      });
      return { ...await device.getMaintenance({ refresh: true }), open: false };
    });

    session.setHandler('getDemoMode', async () => device.getDemoMode());
    session.setHandler('setDemoMode', async ({ on }) => {
      if (open()) throw new Error(this.homey.__('error.maintenance.lid_angle_open'));
      return device.setDemoMode(on === true).catch((error) => {
        this.error('Switching demo mode failed', { on, message: error && error.message });
        throw device.userFacingError(error);
      });
    });

    session.setHandler('calibrationStep', async ({ step: name }) => {
      mine = true;
      leftOpen.delete(device);
      const running = device.runLidCalibrationStep(name);
      step = running.catch(() => {});
      // The view shows the message of a failed step as it is.
      const result = await running.catch((error) => {
        this.error('Lid calibration step failed', { step: name, message: error && error.message });
        // A step the toilet answered and refused (it is not in the routine, say)
        // comes out of getUserErrorMessage as a refusal with its status, not as
        // "could not reach": the view's log is the only place that shows whether
        // a step reached the toilet.
        throw device.userFacingError(error);
      });
      return {
        step: result.step,
        code: result.code,
        response: result.response,
        serviceState: result.serviceState,
        lid: device.lidPosition()
      };
    });

    session.setHandler('disconnect', async () => {
      // A step that is still on its way decides whether there is anything to close.
      await step;
      if (!mine || !open()) return;
      // Saving commits the position currently shown on the toilet. If the user
      // never pressed Raise or Lower that is the position it already had, so
      // this writes nothing new, and it is in any case the lesser harm next to
      // leaving the toilet unusable until someone finds the fuse.
      this.log('Repair view closed mid-calibration; closing the routine on the toilet');
      const result = await device.runLidCalibrationStep('save').catch(error => {
        this.error('Could not close the calibration routine; the toilet may stay in service mode', error);
        // The next time the repair view is opened it is that session's to close.
        leftOpen.add(device);
        return null;
      });
      // Whether saving is what ends the mode is still unproven, and nothing
      // the toilet reports is known to answer it. Parameter 7 was once taken
      // for that; it is the arm cleaning status as far as anyone knows (see
      // docs/PROTOCOL.md). Its value is logged as what it is, for the record.
      if (result) {
        this.log('Calibration routine closed on the way out', { parameter7: result.serviceState });
      }
    });
  }

  /**
   * This app's proxy boards on the network, as Homey's mDNS discovery has seen them:
   * [{ name, host, port, hostname }]. Only boards that say they are one: by the project name of the
   * browser installer's firmware, or by their name, which is what the ESPHome
   * configuration on GitHub gives them. Any other ESPHome node is somebody's lamp or bed.
   */
  proxiesFound() {
    const found = new Map();
    try {
      const results = this.homey.discovery.getStrategy('esphome').getDiscoveryResults();
      for (const result of Object.values(results || {})) {
        const txt = (result && result.txt) || {};
        const host = String((result && result.address) || '').trim();
        if (!isValidHost(host)) continue;
        const name = String(txt.friendly_name || result.name || result.host || host);
        const names = [result.host, result.name, txt.friendly_name].filter(Boolean).join(' ').toLowerCase();
        const ours = String(txt.project_name || '').trim().toLowerCase() === PROXY_PROJECT
          || (names.includes('aquaclean') && names.includes('proxy'));
        if (!ours) continue;
        const port = Number(result.port);
        found.set(host, {
          name, host, port: isValidPort(port) ? port : DEFAULT_PORT,
          hostname: String(result.host || result.name || '').trim().toLowerCase().replace(/\.local\.?$/, '')
        });
      }
    } catch (error) {
      this.log('Could not read the ESPHome nodes Homey has found', (error && error.message) || error);
    }
    return [...found.values()];
  }

  /**
   * The boards found that no toilet in Homey uses yet: [{ name, host, port }]. One that
   * serves another toilet is left out, so that it is not offered for a second one. An
   * address may have been typed as the board's name (geberit-aquaclean-proxy.local);
   * that counts as this board when only one board has the name. The saved address keeps
   * the way it was typed: another spelling would pin the device to it (see saveProxy).
   */
  freeProxies(saved) {
    const found = this.proxiesFound();
    const is = (board, address) => {
      const typed = String(address || '').trim().toLowerCase();
      if (!typed) return false;
      if (typed === board.host.toLowerCase()) return true;
      return typed.replace(/\.local$/, '') === board.hostname
        && found.filter(other => other.hostname === board.hostname).length === 1;
    };
    let used = [];
    try {
      used = this.getDevices().map(device => resolveDeviceProxyConfig(device, this.homey.settings).host);
    } catch (error) {
      this.log('Could not read the addresses in use', (error && error.message) || error);
    }
    return found.filter(board => !used.some(address => is(board, address)))
      .map(board => ({ name: board.name, ...(is(board, saved.host) ? { host: saved.host, port: saved.port } : { host: board.host, port: board.port }) }));
  }

  // Returns what the scan saw, without deciding what to do about it: probe()
  // reports it inside the pairing step, onPairListDevices() throws.
  async scanForAquaCleans(proxy) {
    const ble = proxy && proxy.host
      ? this.homey.app.getBle(proxy.host, proxy.port)
      : this.homey.app.getBle();
    const advertisements = await ble.discover();
    const devices = advertisements.filter(isAquaClean);
    const paired = new Set(this.getDevices().map(device => device.getData().id));
    const fresh = devices.filter(advertisement => !paired.has(advertisement.uuid));

    if (devices.length > 0 && fresh.length === 0) {
      const [first] = devices;
      return {
        outcome: 'already_added',
        message: translate(this.homey, 'pair.result.already_added', {
          name: first.localName || 'Geberit AC PRO'
        }),
        fresh
      };
    }
    if (devices.length === 0) {
      return {
        outcome: advertisements.length === 0 ? 'proxy_silent' : 'none_advertising',
        message: advertisements.length === 0
          ? translate(this.homey, 'pair.result.proxy_silent')
          : translate(this.homey, 'pair.result.none_advertising', { count: advertisements.length }),
        fresh
      };
    }
    return { outcome: 'ok', message: null, fresh };
  }

  // explain: turns a failed scan into the error to show; the pairing session passes
  // the one that words it for the user.
  async onPairListDevices(proxy, pin = false, explain = error => error) {
    const ble = proxy && proxy.host
      ? this.homey.app.getBle(proxy.host, proxy.port)
      : this.homey.app.getBle();
    const advertisements = await ble.discover().catch((error) => { throw explain(error); });
    const devices = advertisements.filter(isAquaClean);

    this.log(
      `BLE scan returned ${advertisements.length} advertisement(s); `
      + `found ${devices.length} AquaClean candidate(s)`,
    );

    devices.forEach(advertisement => {
      this.log('AquaClean candidate', {
        localName: advertisement.localName || null,
        uuid: advertisement.uuid,
        rssi: advertisement.rssi,
        serviceUuids: advertisement.serviceUuids || []
      });
    });

    // Homey silently drops already-paired devices from the list, leaving
    // "no devices found", which points the user at signal strength and the
    // proxy when the real answer is that the toilet is already added.
    const paired = new Set(this.getDevices().map(device => device.getData().id));
    const fresh = devices.filter(advertisement => !paired.has(advertisement.uuid));

    if (devices.length > 0 && fresh.length === 0) {
      const [first] = devices;
      throw new Error(translate(this.homey, 'pair.result.already_added', {
        name: first.localName || 'Geberit AC PRO'
      }));
    }

    if (devices.length === 0) {
      // Nothing at all means the proxy itself is the suspect; plenty of other
      // devices but no AquaClean means the toilet is asleep or already busy.
      throw new Error(advertisements.length === 0
        ? this.homey.__('pair.result.proxy_silent')
        : translate(this.homey, 'pair.result.none_advertising', { count: advertisements.length }));
    }

    return fresh.map(advertisement => ({
      name: advertisement.localName || 'Geberit AC PRO',
      data: {
        id: advertisement.uuid
      },
      store: {
        peripheralUuid: advertisement.uuid,
        address: advertisement.address || null,
        // Made from the definitions of today: nothing to re-create at the first start.
        capabilityIconVersion: CAPABILITY_ICON_VERSION
      },
      // The capabilities of the manifest, in the order the page shows them. A hardcoded list here used to hand out the LEGACY
      // button.* ids, which every fresh pairing immediately migrated away
      // from, and the migration decided the page order, not the manifest.
      ...(this.manifest && Array.isArray(this.manifest.capabilities)
        ? { capabilities: pairingOrder(this.manifest.capabilities) }
        : {}),
      settings: {
        advertisedName: advertisement.localName || '',
        serviceUuids: (advertisement.serviceUuids || []).join(', '),
        anal_status_parameter: '1',
        // Pin this toilet to the proxy it was found through only when it is a
        // genuinely different proxy (a second toilet). A single-proxy install is
        // left unpinned so it keeps tracking the app-wide address.
        ...(pin && proxy && proxy.host
          ? { proxy_host: proxy.host, proxy_port: proxy.port }
          : {})
      }
    }));
  }
}

module.exports = MeraComfortDriver;
