'use strict';

// Overriding onPair takes the list_devices template off its default wiring:
// it no longer finds onPairListDevices by itself. Getting that wrong makes
// pairing impossible for everyone, and nothing else in the suite would notice.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const originalLoad = Module._load;
Module._load = function loadWithHomeyMock(request, parent, isMain) {
  if (request === 'homey') return { App: class App {}, Driver: class Driver {}, Device: class Device {} };
  return originalLoad.call(this, request, parent, isMain);
};
const MeraComfortDriver = require('../drivers/mera_comfort/driver');
Module._load = originalLoad;

const appJson = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'app.json'), 'utf8'),
);
const driverManifest = appJson.drivers.find(driver => driver.id === 'mera_comfort');

const fakeSession = () => {
  const handlers = {};
  return { handlers, setHandler: (name, fn) => { handlers[name] = fn; } };
};

const fakeDriver = (overrides = {}) => {
  const stored = {};
  const driver = Object.create(MeraComfortDriver.prototype);
  driver.log = () => {};
  driver.error = () => {};
  driver.homey = {
    settings: {
      get: key => stored[key],
      set: async (key, value) => { stored[key] = value; }
    }
  };
  driver.stored = stored;
  return Object.assign(driver, overrides);
};

test('every pair view in app.json exists on disk', () => {
  for (const view of driverManifest.pair) {
    if (view.template) continue; // templates ship with Homey
    const file = path.join(__dirname, '..', 'drivers', 'mera_comfort', 'pair', `${view.id}.html`);
    assert.ok(fs.existsSync(file), `pair view "${view.id}" has no ${view.id}.html`);
  }
});

// Repair views live in their OWN repair/ folder, not alongside the pairing
// views: HomeyCompose resolves drivers/<id>/<pairType>/ for pairType in
// ['pair', 'repair']. Putting the file in pair/ makes Homey answer
// "unknown_error_getting_file" on the phone, and `homey app validate` says
// nothing: it never looks at the repair array at all.
test('every repair view in app.json exists on disk', () => {
  for (const view of driverManifest.repair || []) {
    if (view.template) continue;
    const file = path.join(__dirname, '..', 'drivers', 'mera_comfort', 'repair', `${view.id}.html`);
    assert.ok(fs.existsSync(file), `repair view "${view.id}" has no repair/${view.id}.html`);
  }
});

// As the device keeps it: open from the start until it is saved.
function lidDevice(sent, code = 0) {
  let open = false;
  return {
    lidRoutineOpen: () => open,
    lidPosition: () => ({ stored: 10, now: open ? 10 : null }),
    runLidCalibrationStep: async step => {
      sent.push(step);
      if (step === 'start') open = true;
      if (step === 'save') open = false;
      return { step, code, response: 'ok', serviceState: 0 };
    }
  };
}

test('the repair view sends each calibration step to the device', async () => {
  const session = fakeSession();
  const sent = [];
  const device = lidDevice(sent, 33);

  await MeraComfortDriver.prototype.onRepair.call(fakeDriver(), session, device);

  assert.ok(session.handlers.calibrationStep, 'the buttons have nothing to call');
  const result = await session.handlers.calibrationStep({ step: 'start' });
  assert.deepEqual(sent, ['start']);
  // Code and response are the only evidence the toilet answered.
  assert.equal(result.code, 33);
  assert.equal(result.response, 'ok');
});

// Leaving the routine open can cost the toilet its remote control for several
// minutes. These three pin the way out.
test('closing the view mid-calibration finishes the routine on the toilet', async () => {
  const session = fakeSession();
  const sent = [];
  const device = lidDevice(sent, 0);

  await MeraComfortDriver.prototype.onRepair.call(fakeDriver(), session, device);
  await session.handlers.calibrationStep({ step: 'start' });
  await session.handlers.calibrationStep({ step: 'up' });
  await session.handlers.disconnect();

  assert.deepEqual(sent, ['start', 'up', 'save'],
    'the service mode must not outlive the view');
});

test('closing after saving does not save twice', async () => {
  const session = fakeSession();
  const sent = [];
  const device = lidDevice(sent, 0);

  await MeraComfortDriver.prototype.onRepair.call(fakeDriver(), session, device);
  await session.handlers.calibrationStep({ step: 'start' });
  await session.handlers.calibrationStep({ step: 'save' });
  await session.handlers.disconnect();

  assert.deepEqual(sent, ['start', 'save']);
});

test('closing also finishes a routine whose start was not answered, or is still on its way', async () => {
  for (const lost of [true, false]) {
    const session = fakeSession();
    const sent = [];
    const device = lidDevice(sent);
    const run = device.runLidCalibrationStep;
    let release;
    device.runLidCalibrationStep = async step => {
      if (step !== 'start') return run(step);
      if (!lost) await new Promise(resolve => { release = resolve; });
      const result = await run(step);
      if (lost) throw new Error('no answer');
      return result;
    };
    device.userFacingError = error => error;
    await MeraComfortDriver.prototype.onRepair.call(fakeDriver(), session, device);
    const start = session.handlers.calibrationStep({ step: 'start' }).catch(() => {});
    if (lost) await start;
    const closed = session.handlers.disconnect();
    if (!lost) release();
    await Promise.all([start, closed]);
    assert.deepEqual(sent, ['start', 'save'], `lost: ${lost}`);
  }
});

test('a routine that could not be closed is closed by the next repair session', async () => {
  for (const press of [false, true]) {
    const sent = [];
    const device = lidDevice(sent);
    device.getMaintenance = async () => ({});
    device.userFacingError = error => error;
    const run = device.runLidCalibrationStep;
    let away = false;
    device.runLidCalibrationStep = async step => {
      if (away) throw new Error('out of reach');
      return run(step);
    };
    const open = async () => {
      const session = fakeSession();
      await MeraComfortDriver.prototype.onRepair.call(fakeDriver(), session, device);
      return session.handlers;
    };
    const first = await open();
    await first.calibrationStep({ step: 'start' });
    away = true;
    await first.disconnect();
    away = false;
    const second = await open();
    if (press) await second.calibrationStep({ step: 'up' });
    else assert.equal((await second.getMaintenance()).open, true);
    await second.disconnect();
    assert.deepEqual(sent, press ? ['start', 'up', 'save'] : ['start', 'save']);
  }

  // Demo mode is not touched while the maximum position is open.
  const demo = [];
  const other = lidDevice([]);
  other.getMaintenance = async () => ({});
  other.userFacingError = error => error;
  other.getDemoMode = async () => false;
  other.setDemoMode = async (on) => { demo.push(on); return on; };
  const view = fakeSession();
  await MeraComfortDriver.prototype.onRepair.call(fakeDriver(), view, other);
  assert.equal(await view.handlers.getDemoMode(), false);
  assert.equal(await view.handlers.setDemoMode({ on: true }), true);
  assert.equal(await view.handlers.setDemoMode({ on: 'false' }), false, 'only a real yes switches it on');
  await view.handlers.calibrationStep({ step: 'start' });
  await assert.rejects(() => view.handlers.setDemoMode({ on: true }));
  assert.deepEqual(demo, [true, false]);

  // One that only looks does not close what another session has open.
  const sent = [];
  const device = lidDevice(sent);
  device.getMaintenance = async () => ({});
  const [busy, looking] = [fakeSession(), fakeSession()];
  await MeraComfortDriver.prototype.onRepair.call(fakeDriver(), busy, device);
  await MeraComfortDriver.prototype.onRepair.call(fakeDriver(), looking, device);
  await busy.handlers.calibrationStep({ step: 'start' });
  await looking.handlers.getMaintenance();
  await looking.handlers.disconnect();
  assert.deepEqual(sent, ['start']);
});

test('closing without ever starting touches nothing', async () => {
  const session = fakeSession();
  const sent = [];
  const device = lidDevice(sent, 0);

  await MeraComfortDriver.prototype.onRepair.call(fakeDriver(), session, device);
  await session.handlers.disconnect();

  assert.deepEqual(sent, [], 'opening and closing the screen must be a no-op');
});

test('the four calibration steps map to the documented command codes', async () => {
  const { AQUACLEAN_COMMANDS } = require('../lib/aquaclean-protocol');
  assert.equal(AQUACLEAN_COMMANDS.START_LID_CALIBRATION, 33);
  assert.equal(AQUACLEAN_COMMANDS.LID_OFFSET_SAVE, 34);
  assert.equal(AQUACLEAN_COMMANDS.LID_OFFSET_INCREMENT, 35);
  assert.equal(AQUACLEAN_COMMANDS.LID_OFFSET_DECREMENT, 36);

  // Every button in the view must name a step the device recognises.
  const html = fs.readFileSync(
    path.join(__dirname, '..', 'drivers', 'mera_comfort', 'repair', 'calibrate_lid.html'), 'utf8',
  );
  for (const step of ['start', 'up', 'down', 'save']) {
    assert.match(html, new RegExp(`id="aqm-${step}"`), `the view has no ${step} button`);
  }
});

test('the pair flow reaches the device list', () => {
  const ids = driverManifest.pair.map(view => view.id);
  assert.ok(ids.includes('list_devices'), 'no device list in the pair flow');

  // Either Homey's own Next button or a showView() call has to lead onward
  // from each custom view, or the flow dead-ends.
  for (const view of driverManifest.pair) {
    if (view.template || view.navigation) continue;
    const html = fs.readFileSync(
      path.join(__dirname, '..', 'drivers', 'mera_comfort', 'pair', `${view.id}.html`), 'utf8',
    );
    assert.match(html, /Homey\.showView\(/,
      `"${view.id}" has neither navigation.next nor a showView() call: the flow stops there`);
  }
});

test('onPair wires list_devices back to onPairListDevices', async () => {
  const session = fakeSession();
  let listed = 0;
  const driver = fakeDriver({ onPairListDevices: async () => { listed += 1; return ['a device']; } });

  await MeraComfortDriver.prototype.onPair.call(driver, session);

  assert.ok(session.handlers.list_devices,
    'overriding onPair without this handler makes the device list permanently empty');
  assert.deepEqual(await session.handlers.list_devices(), ['a device']);
  assert.equal(listed, 1);
});

test('the proxy view can read and write the address', async () => {
  const session = fakeSession();
  const driver = fakeDriver();
  await MeraComfortDriver.prototype.onPair.call(driver, session);

  const empty = await session.handlers.getProxy();
  assert.equal(empty.host, '', 'a fresh install has no address to prefill');
  assert.equal(empty.port, 6053, 'the default port is offered');

  await session.handlers.saveProxy({ host: '192.168.1.50', port: 6053 });
  assert.equal(driver.stored.proxyHost, '192.168.1.50');
  assert.equal(driver.stored.proxyPort, 6053);

  const filled = await session.handlers.getProxy();
  assert.equal(filled.host, '192.168.1.50', 'a second pairing prefills what was saved');
});

test('a bad address is refused rather than stored', async () => {
  const session = fakeSession();
  const driver = fakeDriver();
  await MeraComfortDriver.prototype.onPair.call(driver, session);

  await assert.rejects(() => session.handlers.saveProxy({ host: 'http://1.2.3.4', port: 6053 }));
  await assert.rejects(() => session.handlers.saveProxy({ host: '1.2.3.4', port: 0 }));
  assert.equal(driver.stored.proxyHost, undefined, 'nothing was written');
});

// ---------------------------------------------------------------------------
// Homey drops already-paired devices from the list without saying so, so the
// user is told "no devices found" while the driver is looking straight at
// their toilet. These tests pin the three outcomes apart.

// Resolve against the real locale file, the way Homey does: the key in, the
// raw string out: placeholders left untouched. A stub that interpolated for
// free would have hidden the very bug these tests exist for.
const locale = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'locales', 'en.json'), 'utf8'),
);
const lookup = key => key.split('.').reduce(
  (node, part) => (node && node[part] !== undefined ? node[part] : undefined), locale,
) ?? key;

const scanningDriver = (advertisements, pairedIds = []) => {
  const driver = Object.create(MeraComfortDriver.prototype);
  driver.log = () => {};
  driver.homey = {
    __: lookup,
    app: { getBle: () => ({ discover: async () => advertisements }) }
  };
  driver.getDevices = () => pairedIds.map(id => ({ getData: () => ({ id }) }));
  return driver;
};

const toilet = (uuid = 'aabbccddeeff') => ({
  localName: 'Geberit AC PRO',
  uuid,
  rssi: -84,
  serviceUuids: ['00003ea000001000800000805f9b34fb']
});

test('an unpaired toilet is offered', async () => {
  const driver = scanningDriver([toilet(), { localName: 'Some lamp', uuid: 'aabb' }]);
  const found = await driver.onPairListDevices();
  assert.equal(found.length, 1);
  assert.equal(found[0].data.id, 'aabbccddeeff');
});

test('a toilet that is already added says so, by name', async () => {
  const driver = scanningDriver([toilet()], ['aabbccddeeff']);
  await assert.rejects(
    () => driver.onPairListDevices(),
    error => {
      assert.match(error.message, /already added/i,
        'the user must not be told "no devices found" when it was found');
      assert.match(error.message, /Geberit AC PRO/, 'name the device that was found');
      assert.doesNotMatch(error.message, /{{/, 'no placeholder may survive');
      return true;
    },
  );
});

test('other Bluetooth traffic but no toilet blames the toilet, not the proxy', async () => {
  const driver = scanningDriver([{ localName: 'Some lamp', uuid: 'aabb' }]);
  await assert.rejects(() => driver.onPairListDevices(), /none of them is an AquaClean/);
});

test('a completely silent scan blames the proxy', async () => {
  const driver = scanningDriver([]);
  await assert.rejects(() => driver.onPairListDevices(), /proxy reported no devices at all/);
});

test('a second toilet can still be added alongside the first', async () => {
  const driver = scanningDriver([toilet('aaaa1111'), toilet('bbbb2222')], ['aaaa1111']);
  const found = await driver.onPairListDevices();
  assert.deepEqual(found.map(device => device.data.id), ['bbbb2222'],
    'only the one that is not already paired');
});

test('probe reports the outcome instead of throwing, so the step can retry', async () => {
  const session = fakeSession();
  const driver = scanningDriver([toilet()], ['aabbccddeeff']);
  await MeraComfortDriver.prototype.onPair.call(driver, session);

  const result = await session.handlers.probe();
  assert.equal(result.outcome, 'already_added');
  assert.match(result.message, /Geberit AC PRO/,
    'the token must be filled in: this is what reached the phone as {{name}}');
  assert.doesNotMatch(result.message, /\{\{/, 'no placeholder may survive');
});

test('probe says ok when there is something to add', async () => {
  const session = fakeSession();
  const driver = scanningDriver([toilet()]);
  await MeraComfortDriver.prototype.onPair.call(driver, session);

  const result = await session.handlers.probe();
  assert.equal(result.outcome, 'ok');
  assert.equal(result.message, null);
});

test('probe separates a sleeping toilet from a silent proxy', async () => {
  const withTraffic = scanningDriver([{ localName: 'Some lamp', uuid: 'aabb' }]);
  assert.equal((await withTraffic.scanForAquaCleans()).outcome, 'none_advertising');

  const silent = scanningDriver([]);
  assert.equal((await silent.scanForAquaCleans()).outcome, 'proxy_silent');
});

// The repair screen opens on the fault status, because that is why someone
// opens repair. Two rules matter more than the layout: a failed read must not
// read as "no error", and an unknown code must keep its number.
test('the repair status reports a fault, health and a failed read apart', async () => {
  const { formatErrorCode } = require('../lib/aquaclean-error-codes');
  const MeraComfortDevice = (() => {
    const load = Module._load;
    Module._load = (request, parent, isMain) =>
      (request === 'homey' ? { Device: class Device {} } : load.call(Module, request, parent, isMain));
    const mod = require('../drivers/mera_comfort/device');
    Module._load = load;
    return mod;
  })();

  const make = (code, refreshFails) => {
    const caps = { aquaclean_error_code: code, aquaclean_last_status_update: '1. jan, 12:00' };
    const device = Object.create(MeraComfortDevice.prototype);
    Object.assign(device, {
      _busy: false,
      _language: 'en',
      hasCapability: id => id in caps,
      getCapabilityValue: id => caps[id],
      getSetting: () => null,
      getStoreValue: () => null,
      refreshStatus: async () => { if (refreshFails) throw new Error('unreachable'); },
      waitForIdle: async () => {},
      log: () => {},
      error: () => {}
    });
    return device;
  };

  const healthy = await MeraComfortDevice.prototype.getErrorStatus.call(make(0, false));
  assert.equal(healthy.stale, false);
  assert.equal(healthy.code, 0, 'zero is a real answer: no fault');

  const faulty = await MeraComfortDevice.prototype.getErrorStatus.call(make(1035, false));
  assert.equal(faulty.hex, '040B', 'the manual notation, quotable to Geberit as-is');
  assert.match(faulty.description, /spray arm drive/);

  // A read that failed must say so. Reporting the cached zero as fresh would
  // tell the user the toilet is fine when nobody asked it.
  const unreachable = await MeraComfortDevice.prototype.getErrorStatus.call(make(0, true));
  assert.equal(unreachable.stale, true);

  // An unknown code keeps its number rather than being dropped.
  const unknown = await MeraComfortDevice.prototype.getErrorStatus.call(make(9999, false));
  assert.equal(unknown.hex, '270F');
  assert.match(unknown.description, /Unknown error/);
  assert.equal(formatErrorCode(9999, 'en').hex, '270F');
});

test('the repair views exist and the status view comes first', () => {
  const views = driverManifest.repair.map(view => view.id);
  assert.deepEqual(views, ['error_status', 'users', 'calibrate_lid', 'firmware', 'fault_log', 'guides'],
    'the fault status is the reason repair gets opened, so it opens on it');
  for (const id of views) {
    assert.ok(
      fs.existsSync(path.join(__dirname, '..', 'drivers', 'mera_comfort', 'repair', `${id}.html`)),
      `repair view "${id}" has no repair/${id}.html`,
    );
  }
});

// ---------------------------------------------------------------------------
// The address of the proxy board is filled in from Homey's mDNS discovery.

const { PROXY_PROJECT } = require('../lib/firmware-update');
const PROXY_TXT = { project_name: PROXY_PROJECT, friendly_name: 'Geberit AquaClean Proxy' };
const board = (address, txt = PROXY_TXT, host = 'geberit-aquaclean-proxy') => ({ address, port: 6053, host, name: host, txt });

const discoveringDriver = (results, { devices = [], saved } = {}) => {
  const driver = fakeDriver();
  if (saved) Object.assign(driver.stored, { proxyHost: saved, proxyPort: 6053 });
  driver.homey.discovery = { getStrategy: (id) => { assert.equal(id, 'esphome'); return { getDiscoveryResults: () => Object.fromEntries(results.map((r, i) => [i, r])) }; } };
  driver.getDevices = () => devices.map(host => ({ getSetting: key => (key === 'proxy_host' ? host : undefined) }));
  return driver;
};
const offered = async (driver) => {
  const session = fakeSession();
  await MeraComfortDriver.prototype.onPair.call(driver, session);
  return session.handlers.getProxy();
};

test('the pairing offers the proxy board Homey has found, and nothing that is not one', async () => {
  const others = [
    board('10.0.0.14', { project_name: PROXY_PROJECT.replace('geberit_aquaclean', 'linak_bed'), friendly_name: 'LINAK Bed Proxy' }, 'linak-bed-proxy'),
    board('10.0.0.30', { project_name: 'geberit.aquaclean', friendly_name: 'Geberit AquaClean Bridge' }, 'aquaclean-ddeeff'),
    board('10.0.0.31', {}, 'geberit-aquaclean'),
    board('', PROXY_TXT),
    board('fe80::1', PROXY_TXT),
    {}, null,
  ];
  const one = await offered(discoveringDriver([...others, board('10.0.0.13')]));
  assert.deepEqual([one.host, one.port], ['10.0.0.13', 6053]);
  assert.deepEqual(one.found, [{ name: 'Geberit AquaClean Proxy', host: '10.0.0.13', port: 6053 }]);
  // Built from the ESPHome configuration on GitHub: no project name, but that name.
  assert.equal((await offered(discoveringDriver([board('10.0.0.15', {})]))).host, '10.0.0.15');
  // None: the saved address, or an empty field, as before.
  assert.deepEqual(await offered(discoveringDriver(others, { saved: '10.0.0.9' })), { host: '10.0.0.9', port: 6053, found: [] });
  assert.deepEqual(await offered(discoveringDriver(others)), { host: '', port: 6053, found: [] });
});

test('a board that serves another toilet is not offered, and the saved address keeps its spelling', async () => {
  const two = [board('10.0.0.13', PROXY_TXT, 'proxy-one'), board('10.0.0.20', PROXY_TXT, 'proxy-two')];
  const hosts = async (...args) => { const r = await offered(discoveringDriver(...args)); return [r.host, r.found.map(b => b.host)]; };
  assert.deepEqual(await hosts(two, { saved: '10.0.0.20' }), ['10.0.0.20', ['10.0.0.13', '10.0.0.20']], 'the saved one while it is free');
  assert.deepEqual(await hosts(two, { saved: '10.0.0.13', devices: [undefined] }), ['10.0.0.20', ['10.0.0.20']], 'a second toilet');
  assert.deepEqual(await hosts([two[0]], { saved: '10.0.0.21' }), ['10.0.0.13', ['10.0.0.13']], 'the board got a new address');
  // Only the board of another toilet is there: nothing found, the saved address as before.
  assert.deepEqual(await hosts([two[0]], { saved: '10.0.0.9', devices: ['10.0.0.13'] }), ['10.0.0.9', []]);
  // Typed as a name: the same board, and still not pinned to its IP address.
  assert.deepEqual(await hosts(two, { saved: 'Proxy-One.local', devices: [undefined] }), ['10.0.0.20', ['10.0.0.20']]);
  assert.deepEqual(await hosts([two[0]], { saved: 'proxy-one.local' }), ['proxy-one.local', ['proxy-one.local']]);
  // Two boards with the same name, as the installer makes them: the name tells nothing.
  const same = [board('10.0.0.13'), board('10.0.0.20')];
  assert.deepEqual((await hosts(same, { saved: 'geberit-aquaclean-proxy.local', devices: [undefined] }))[1], ['10.0.0.13', '10.0.0.20']);
});

// Runs a view's own script against a small recording DOM.
const runView = (file, answers) => {
  const vm = require('node:vm');
  const html = fs.readFileSync(path.join(__dirname, '..', 'drivers', 'mera_comfort', file), 'utf8');
  const elements = new Map();
  const make = (id) => ({
    id, value: '', textContent: '', className: '', hidden: new RegExp(`id="${id}"[^>]* hidden`).test(html), disabled: false, children: [], on: {},
    addEventListener(type, fn) { this.on[type] = fn; },
    appendChild(child) { this.children.push(child); if (child.selected) this.value = child.value; },
  });
  const $ = (id) => { if (!elements.has(id)) elements.set(id, make(id)); return elements.get(id); };
  const timers = [];
  const shown = [];
  vm.runInNewContext(/<script type="application\/javascript">([\s\S]*?)<\/script>/.exec(html)[1], {
    document: { getElementById: $, querySelectorAll: () => [], createElement: () => make('option') },
    setTimeout: (fn) => timers.push(fn),
    Homey: { __: lookup, setTitle() {}, showView: (id) => shown.push(id), emit: (name, data, done) => done(null, answers[name]()) },
  });
  return { $, timers };
};

test('the address page fills in the board that was found, and leaves what the user types alone', () => {
  const boards = [{ name: 'A', host: '10.0.0.13', port: 6053 }, { name: 'B', host: '10.0.0.20', port: 6054 }];
  const states = ({ $ }) => ['found-one', 'found-many', 'found-none', 'intro'].filter((id) => !$(id).hidden);

  const one = runView('pair/proxy.html', { getProxy: () => ({ ...boards[0], found: [boards[0]] }) });
  assert.equal(one.$('host').value, '10.0.0.13');
  assert.deepEqual(states(one), ['found-one']);

  const many = runView('pair/proxy.html', { getProxy: () => ({ ...boards[1], found: boards }) });
  assert.deepEqual(states(many), ['found-many']);
  assert.deepEqual([many.$('host').value, many.$('port').value, many.$('found').value], ['10.0.0.20', 6054, '1']);
  many.$('found').value = '0';
  many.$('found').onchange();
  assert.deepEqual([many.$('host').value, many.$('port').value], ['10.0.0.13', 6053]);

  // A board that was plugged in a moment ago turns up after a while.
  let found = [];
  const late = runView('pair/proxy.html', { getProxy: () => ({ host: found.length ? found[0].host : '', port: 6053, found }) });
  assert.deepEqual(states(late), ['intro']);
  found = [boards[0]];
  late.timers.shift()();
  assert.deepEqual([late.$('host').value, states(late)], ['10.0.0.13', ['found-one']]);

  // None at all: it says so, and stops asking.
  const none = runView('pair/proxy.html', { getProxy: () => ({ host: '', port: 6053, found: [] }) });
  let asked = 1;
  while (none.timers.length) { none.timers.shift()(); asked += 1; }
  assert.equal(asked, 5);
  assert.deepEqual(states(none), ['found-none', 'intro']);

  // Typed meanwhile: not overwritten.
  found = [];
  const typed = runView('pair/proxy.html', { getProxy: () => ({ host: found.length ? found[0].host : '', port: 6053, found }) });
  typed.$('host').value = 'my-board.local';
  typed.$('host').on.input();
  found = [boards[0]];
  typed.timers.shift()();
  assert.equal(typed.$('host').value, 'my-board.local');
});

test('the proxy status says that the toilet is connected only when it was just read', () => {
  const box = (result) => {
    const { $ } = runView('repair/error_status.html', { getErrorStatus: () => result, getToiletLog: () => null });
    return [$('status').className, $('code').textContent, $('what').textContent];
  };
  const status = locale.repair.status;
  assert.deepEqual(box({ known: true, stale: false, code: 0 }), ['status ok', status.connected_ok, status.connected_ok_what]);
  assert.deepEqual(box({ known: true, stale: true, code: 0 }), ['status unknown', status.unreachable, status.unreachableWhat]);
  assert.deepEqual(box({ known: true, stale: false, code: 1035, hex: '040B', description: 'x' }), ['status fault', '040B', 'x']);
});

test('the address page does not change an address the user has tested', () => {
  let found = [];
  const page = runView('pair/proxy.html', {
    getProxy: () => ({ host: found.length ? found[0].host : '10.0.0.9', port: 6053, found }),
    testProxy: () => ({ name: 'x', esphomeVersion: '1', model: 'y', macAddress: 'z', bluetoothProxy: true }),
  });
  page.$('test').on.click();
  assert.equal(page.$('result').className, 'ok');
  found = [{ name: 'A', host: '10.0.0.13', port: 6053 }];
  page.timers.shift()();
  assert.equal(page.$('host').value, '10.0.0.9');
  assert.equal(page.timers.length, 0, 'and stops asking');
});

test('every repair page has a way back to the status, and says so', () => {
  const root = path.join(__dirname, '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  for (const driver of ['mera_comfort']) {
    for (const { id } of manifest.drivers.find((d) => d.id === driver).repair) {
      const html = fs.readFileSync(path.join(root, 'drivers', driver, 'repair', `${id}.html`), 'utf8');
      const buttons = [...html.matchAll(/<button id="([^"]+)"[^>]*data-i18n="repair\.nav\.status"/g)].map((m) => m[1]);
      if (id === 'error_status') { assert.deepEqual(buttons, []); continue; }
      assert.equal(buttons.length, 1, `${driver}/${id}`);
      // The views look their elements up by the full id or without its "aqx-".
      const name = buttons[0].replace(/^aq[a-z]-/, '(?:aq[a-z]-)?');
      assert.match(html, new RegExp(`\\('${name}'\\)\\.addEventListener\\('click', \\(\\) => Homey\\.showView\\('error_status'\\)\\)`), `${driver}/${id}`);
      assert.ok(!/<button[^>]*data-i18n="repair\.status\.title"/.test(html), `${driver}/${id}: a button that only says "Status"`);
    }
  }
});
