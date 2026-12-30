'use strict';

// Drop-in replacement for Homey's `homey.ble`, except that all BLE goes through
// an ESPHome bluetooth_proxy instead of Homey's own radio.
//
// The surface is deliberately identical to the part of Homey BLE that device.js
// uses:
//   ble.discover() / ble.find()
//   advertisement.{uuid,localName,rssi,connectable,serviceUuids}, .connect()
//   peripheral.{isConnected}, .discoverServices(), .disconnect(), on('disconnect')
//   service.{uuid,characteristics}, .discoverCharacteristics()
//   characteristic.{uuid,properties}, .write(), .subscribeToNotifications(),
//                                     .unsubscribeFromNotifications()
//
// That way drivers written against Homey BLE can be reused with no logic changes.

const { EventEmitter } = require('node:events');
const { EsphomeApiClient, addressToMac } = require('./esphome-api');

const normalizeUuid = (value) => String(value).toLowerCase().replace(/[^a-f0-9]/g, '');
const uuidToMac = (uuid) => normalizeUuid(uuid).match(/.{2}/g).join(':').toUpperCase();

// Homey reports properties as an array of strings; ESPHome gives a bit mask.
function propertiesFromMask(mask) {
  const out = [];
  if (mask & 0x01) out.push('broadcast');
  if (mask & 0x02) out.push('read');
  if (mask & 0x04) out.push('writeWithoutResponse');
  if (mask & 0x08) out.push('write');
  if (mask & 0x10) out.push('notify');
  if (mask & 0x20) out.push('indicate');
  return out;
}

class EsphomeCharacteristic {
  constructor(peripheral, service, descriptor) {
    this._peripheral = peripheral;
    this._service = service;
    this.uuid = descriptor.uuid;
    this.handle = descriptor.handle;
    this.cccdHandle = descriptor.cccdHandle;
    this.properties = propertiesFromMask(descriptor.properties);
    this._propertyMask = descriptor.properties;
    this._notifyListener = null;
  }

  get serviceUuid() { return this._service.uuid; }

  async write(data) {
    this._peripheral._assertConnected();
    // The channels have both write and write-no-resp. We use write with response
    // so that a rejected write is actually reported instead of vanishing.
    await this._peripheral._client.gattWrite(this._peripheral.address, this.handle, data);
    return this;
  }

  async read() {
    this._peripheral._assertConnected();
    return this._peripheral._client.gattRead(this._peripheral.address, this.handle);
  }

  async subscribeToNotifications(listener) {
    this._peripheral._assertConnected();
    this._notifyListener = listener;
    this._peripheral._registerNotifyHandler(this.handle, listener);
    // enableNotifications also writes the CCCD; ESPHome does not do that itself.
    await this._peripheral._client.enableNotifications(this._peripheral.address, {
      handle: this.handle,
      cccdHandle: this.cccdHandle,
    });
    return this;
  }

  async unsubscribeFromNotifications() {
    this._notifyListener = null;
    this._peripheral._unregisterNotifyHandler(this.handle);
    if (!this._peripheral.isConnected) return this;
    try {
      await this._peripheral._client.gattWriteDescriptor(
        this._peripheral.address,
        this.cccdHandle ?? this.handle + 1,
        Buffer.from([0x00, 0x00]),
      );
      await this._peripheral._client.gattNotify(this._peripheral.address, this.handle, false);
    } catch {
      // The device may already be gone; unsubscribing is then a no-op anyway.
    }
    return this;
  }
}

class EsphomeService {
  constructor(peripheral, descriptor) {
    this._peripheral = peripheral;
    this.uuid = descriptor.uuid;
    this._raw = descriptor;
    this.characteristics = [];
  }

  async discoverCharacteristics(uuids) {
    const wanted = uuids && uuids.length ? uuids.map(normalizeUuid) : null;
    this.characteristics = this._raw.characteristics
      .filter((c) => !wanted || wanted.includes(normalizeUuid(c.uuid)))
      .map((c) => new EsphomeCharacteristic(this._peripheral, this, c));
    return this.characteristics;
  }
}

class EsphomePeripheral extends EventEmitter {
  constructor(ble, advertisement) {
    super();
    this._ble = ble;
    this._client = ble._client;
    this.address = advertisement.address;
    this.uuid = advertisement.uuid;
    this.isConnected = false;
    this.services = [];
    this._notifyHandlers = new Map();
    this._servicesRaw = null;
  }

  _assertConnected() {
    if (!this.isConnected) {
      const error = new Error('The Bluetooth device is not connected.');
      error.code = 'BLE_NOT_CONNECTED';
      throw error;
    }
  }

  _registerNotifyHandler(handle, listener) { this._notifyHandlers.set(handle, listener); }
  _unregisterNotifyHandler(handle) { this._notifyHandlers.delete(handle); }

  _handleNotify(handle, data) {
    const listener = this._notifyHandlers.get(handle);
    if (listener) listener(data);
  }

  _handleDisconnect(error) {
    if (!this.isConnected) return;
    this.isConnected = false;
    this._notifyHandlers.clear();
    this.emit('disconnect', error);
  }

  async connect() {
    if (this.isConnected) return this;
    // The constructor snapshots ble._client, which is null whenever the TCP
    // link to the proxy is down, and an advertisement is routinely turned into
    // a peripheral in exactly that window during a reconnect. Take the client
    // _ensureClient just produced rather than the stale snapshot, or the first
    // call below throws "Cannot read properties of null".
    this._client = await this._ble._ensureClient();
    await this._client.bleConnect(this.address);
    this.isConnected = true;
    this._ble._attachPeripheral(this);
    return this;
  }

  async discoverServices(uuids) {
    this._assertConnected();
    if (!this._servicesRaw) {
      this._servicesRaw = await this._client.getServices(this.address);
    }
    const wanted = uuids && uuids.length ? uuids.map(normalizeUuid) : null;
    this.services = this._servicesRaw
      .filter((s) => !wanted || wanted.includes(normalizeUuid(s.uuid)))
      .map((s) => new EsphomeService(this, s));
    return this.services;
  }

  async discoverAllServicesAndCharacteristics() {
    const services = await this.discoverServices();
    for (const service of services) await service.discoverCharacteristics();
    return services;
  }

  async disconnect() {
    if (!this.isConnected) return this;
    this.isConnected = false;
    this._notifyHandlers.clear();
    try {
      this._client.bleDisconnect(this.address);
    } catch {
      // Already down, nothing to do.
    }
    this._ble._detachPeripheral(this);
    this.emit('disconnect');
    return this;
  }
}

class EsphomeAdvertisement {
  constructor(ble, { address, rssi, localName = '', serviceUuids = [] }) {
    this._ble = ble;
    this.address = address;
    this.uuid = normalizeUuid(address);
    this.id = this.uuid;
    this.localName = localName;
    this.rssi = rssi;
    this.connectable = true;
    this.serviceUuids = serviceUuids;
  }

  async connect() {
    const peripheral = new EsphomePeripheral(this._ble, this);
    await peripheral.connect();
    return peripheral;
  }
}

// The sensor of the proxy firmware (esphome/webinstall/base.yaml) with the temperature of the
// ESP32 itself. It reports once a minute; a reading older than this is not shown any more.
const CHIP_TEMPERATURE_NAME = /chip temperature$/i;
const CHIP_TEMPERATURE_FRESH_MS = 5 * 60 * 1000;

class EsphomeBle {
  constructor({ host, port = 6053, log = () => {} } = {}) {
    if (!host) throw new TypeError('EsphomeBle requires the proxy host');
    this.host = host;
    this.port = port;
    this._log = log;
    this._client = null;
    this._peripherals = new Set();
    this._connecting = null;
    this._chip = null;
    this._chipSensor = null;
  }

  async _ensureClient() {
    if (this._client && this._client.isConnected) return this._client;
    if (this._connecting) return this._connecting;

    this._connecting = (async () => {
      const client = new EsphomeApiClient({
        host: this.host,
        port: this.port,
        clientInfo: 'homey-esphome-ble',
        log: this._log,
      });

      client.on('notify', ({ mac, handle, data }) => {
        for (const peripheral of this._peripherals) {
          if (peripheral.address === mac) peripheral._handleNotify(handle, data);
        }
      });

      client.on('bleDisconnected', ({ mac, error }) => {
        for (const peripheral of [...this._peripherals]) {
          if (peripheral.address === mac) {
            this._peripherals.delete(peripheral);
            peripheral._handleDisconnect(
              error ? new Error(`The Bluetooth connection dropped (error=${error})`) : undefined,
            );
          }
        }
      });

      client.on('close', () => {
        for (const peripheral of [...this._peripherals]) {
          this._peripherals.delete(peripheral);
          peripheral._handleDisconnect(new Error('The connection to the Bluetooth proxy dropped.'));
        }
        if (this._client === client) this._client = null;
      });

      // Without an error listener, EventEmitter throws on 'error'.
      client.on('error', (err) => this._log('esphome-ble', err.message));

      await client.connect();
      client.subscribeAdvertisements();
      this._client = client;
      this._watchChip(client);
      return client;
    })();

    try {
      return await this._connecting;
    } finally {
      this._connecting = null;
    }
  }

  // Listens to the chip temperature, if the proxy has it: firmware of another make, or an
  // old one, does not. Nothing waits for it, and nothing else depends on it.
  async _watchChip(client) {
    try {
      const { sensors } = await client.listEntities();
      const sensor = [...sensors.values()].find(({ name }) => CHIP_TEMPERATURE_NAME.test(name));
      if (this._client !== client) return;
      this._chipSensor = Boolean(sensor);
      if (!sensor) {
        this._chip = null;
        return;
      }
      client.on('sensorState', ({ key, value, missing }) => {
        if (key === sensor.key) this._chip = !missing && Number.isFinite(value) ? { value, at: Date.now() } : null;
      });
      client.subscribeStates();
    } catch (error) {
      this._log('esphome-ble', `no chip temperature: ${error.message}`);
    }
  }

  /** Whether the proxy's firmware measures it; null as long as it has not said. */
  get chipSensor() { return this._chipSensor; }

  /** The temperature of the proxy's ESP32 in degrees, or null when it is not known now. */
  get chipTemperature() {
    return this._chip && Date.now() - this._chip.at < CHIP_TEMPERATURE_FRESH_MS ? this._chip.value : null;
  }

  // An ESP32 that lost its power (moved to another room, say) never closes the
  // connection, and a scan only listens: it would hear nothing for its whole time and
  // the user would be told that the proxy is silent. So a kept connection is asked for a
  // sign of life: before a scan while pairing, and when a known toilet was not heard
  // (find), so that the next scan already runs over a new connection.
  async _dropDeadClient() {
    const client = this._client;
    if (!client || !client.isConnected || this._peripherals.size) return;
    try {
      await client.deviceInfo(3000);
    } catch (error) {
      this._log('esphome-ble', `the connection to the proxy is dead, making a new one: ${error.message}`);
      if (this._client === client) this._client = null;
      await client.close().catch(() => {});
    }
  }

  _attachPeripheral(peripheral) { this._peripherals.add(peripheral); }
  _detachPeripheral(peripheral) { this._peripherals.delete(peripheral); }

  // Collects everything that advertises within the time window.
  // targetUuid: finish as soon as this device is seen instead of burning the
  // whole timeout. A reconnect looks for one known toilet, not for everything
  // nearby. Without targetUuid (pairing) the full time is still used.
  async discover({ targetUuid = null, timeout = 10000 } = {}) {
    if (!targetUuid) await this._dropDeadClient();
    const client = await this._ensureClient();
    const seen = new Map();
    // Callers pass the peripheral uuid ('aabbccddeeff'); the scan sees
    // colon-MACs. Compare in the same normalized form as the advertisements.
    const wanted = targetUuid ? normalizeUuid(targetUuid) : null;
    let foundTarget = () => {};

    const off = client._collect((type, fields) => {
      for (const entry of client._addressesFromAdvertisement(type, fields)) {
        const mac = addressToMac(entry.address);
        const existing = seen.get(mac);
        if (existing) {
          // The name and service UUIDs often arrive in SCAN_RSP, a later packet
          // than ADV_IND, so keep what we have seen so far.
          existing.rssi = entry.rssi;
          if (entry.localName) existing.localName = entry.localName;
          if (entry.serviceUuids && entry.serviceUuids.length) {
            existing.serviceUuids = [
              ...new Set([...existing.serviceUuids, ...entry.serviceUuids]),
            ];
          }
        } else {
          seen.set(mac, new EsphomeAdvertisement(this, {
            address: mac,
            rssi: entry.rssi,
            localName: entry.localName || '',
            serviceUuids: entry.serviceUuids || [],
          }));
        }
        if (wanted && normalizeUuid(mac) === wanted) foundTarget();
      }
    });

    await new Promise((resolve) => {
      const timer = setTimeout(resolve, timeout);
      foundTarget = () => { clearTimeout(timer); resolve(); };
    });
    off();
    return [...seen.values()];
  }

  // Waits until one particular device advertises. uuid can be a MAC with or
  // without colons; device.js stores the normalized form.
  async find(uuid, timeout = 15000) {
    const client = await this._ensureClient();
    const mac = uuidToMac(uuid);
    let seen;
    try {
      seen = await client.waitForDevice(mac, { timeoutMs: timeout });
    } catch (error) {
      await this._dropDeadClient();
      throw error;
    }
    return new EsphomeAdvertisement(this, {
      address: mac,
      rssi: seen.rssi,
      localName: seen.localName || '',
      serviceUuids: seen.serviceUuids || [],
    });
  }

  // Presses a button entity on the proxy itself, not on the toilet. Used to
  // restart it and to clear the Bluetooth cache when the ESP32 is stuck. The
  // name is matched loosely, since ESPHome may change display names between
  // versions.
  async pressProxyButton(pattern) {
    const client = await this._ensureClient();
    const { buttons } = await client.listEntities();

    const needle = pattern.toLowerCase();
    for (const [name, key] of buttons) {
      if (!name.toLowerCase().includes(needle)) continue;
      this._log(`pressing a button on the proxy: ${name}`);
      client.pressButton(key);
      return name;
    }

    throw new Error(
      `Found no button matching "${pattern}" on the proxy. `
      + `Available: ${[...buttons.keys()].join(', ') || 'none'}.`,
    );
  }

  async destroy() {
    if (!this._client) return;
    await this._client.close();
    this._client = null;
    this._peripherals.clear();
  }
}

module.exports = { EsphomeBle, EsphomeAdvertisement, EsphomePeripheral, normalizeUuid, uuidToMac };
