'use strict';

// The repair views "Status" and "Calibrate lid" of the bridge device type: what the
// device tells them (lib/bridge-service.js through drivers/bridge/device.js), the lid
// routines and their order, an opening angle that is left open, the handlers of the
// driver's repair session, and the two views themselves, whose own scripts run here
// against a recording DOM. Everything runs the real device on sessions built from the
// real SPECS. None of it has met a toilet yet.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  BridgeDriver, DEVICES, INFO, spec, deviceIdOf, session, device, state, seat,
} = require('./bridge-harness');
const {
  SPECS, LID_SERVICE_SPECS, OWN_BUILD_SPECS, isCapability,
} = require('../lib/bridge-entities');
const { TABLE, groupOfSpec, matchEntities } = require('../lib/entity-map');
const { BridgeEntity } = require('../lib/bridge-link');
const { commandGate } = require('../lib/bridge-gates');
const service = require('../lib/bridge-service');
const CARDS = require('../lib/bridge-flow.json');
const app = require('../app.json');

const LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];
const ROOT = path.join(__dirname, '..');
const LOCALE = Object.fromEntries(LANGS.map((l) => [l, JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', `${l}.json`), 'utf8'))]));
const text = (lang, key) => key.split('.').reduce((node, part) => (node ? node[part] : undefined), LOCALE[lang]);
const tick = () => new Promise((resolve) => setImmediate(resolve));
const bridgeDriver = app.drivers.find((d) => d.id === 'bridge');
const groupOf = (s) => TABLE.groups[groupOfSpec(s)];
const MAINTENANCE_DEVICE = DEVICES.find((d) => d.group === 'maintenance').deviceId;
// What the firmware lists only while physical maintenance is switched on: its
// "Physical maintenance" sub-device and the switch that hides it again.
const MAINTENANCE_ONLY = [...SPECS.filter((s) => groupOf(s) === 'maintenance').map((s) => s.cap), 'aqc_maintenance_mode'];
const LID_CAPS = SPECS.filter((s) => /^lid_/.test(s.bridgeKey || '')).map((s) => s.cap);
const HOUR = 60 * 60 * 1000;

// The two buttons barloew's firmware does not have (the owner's own builds do).
const OWN_BUILD_CAPS = OWN_BUILD_SPECS.map((s) => s.cap);

/**
 * A device with an address in a session. maintenance: whether physical maintenance is
 * switched on; toilet / seated: reported right away (null: not reported). ownBuild: the
 * bridge runs one of the owner's own firmware builds, which list two more buttons;
 * without it the session is barloew's firmware.
 */
async function live({
  options = {}, sessionOptions = {}, maintenance = true, toilet = true, seated = false, ownBuild = false,
} = {}) {
  const dev = await device({ settings: { host: '192.168.1.50', port: 6053, encryption_key: '' }, ...options });
  const without = [...(sessionOptions.without || []), ...(maintenance ? [] : MAINTENANCE_ONLY), ...(ownBuild ? [] : OWN_BUILD_CAPS)];
  const s = session({ ...sessionOptions, without });
  dev.links[0].emit('session', s);
  await tick();
  if (maintenance) s.byCap('aqc_maintenance_mode').emit('state', state(true));
  if (toilet !== null) s.byCap('aqc_toilet_connected').emit('state', state(toilet));
  if (seated !== null) seat(s, seated);
  await tick();
  return { dev, s };
}

// The commands a session got: [entity name, sub-device id, state].
const sent = (s) => s.sent.splice(0).map((c) => [c.entity.name, c.entity.deviceId, c.fields.state]);

// --- the specs ------------------------------------------------------------------------------

test('the lid routines are entities without a tile or a Flow card, on the maintenance sub-device', () => {
  assert.deepEqual(LID_SERVICE_SPECS.map((s) => s.bridgeKey), [
    'lid_calibration', 'lid_angle_start', 'lid_angle_up', 'lid_angle_down', 'lid_angle_save', 'lid_offset',
  ]);
  for (const s of LID_SERVICE_SPECS) {
    assert.equal(s.flowOnly && s.noCards, true, s.cap);
    assert.ok(!isCapability(s) && !(s.cap in app.capabilities) && !bridgeDriver.capabilities.includes(s.cap), `${s.cap} must not be a tile`);
    assert.equal(groupOf(s), 'maintenance', s.cap);
    assert.equal(commandGate(s).maintenance, true, s.cap);
    assert.equal(commandGate(s).toilet, true, `${s.cap} is a command to the toilet`);
    assert.equal(commandGate(s).seated, false);
    // A stored lid position is not something a Flow may change.
    const inCard = JSON.stringify(CARDS).includes(`"${s.cap}"`);
    assert.equal(inCard, false, `${s.cap} must have no Flow card`);
  }
  assert.ok(![...app.flow.triggers, ...app.flow.conditions, ...app.flow.actions].some((c) => /lid_(calibration|angle|offset)/.test(c.id)));
  // The steps of the view are these buttons, by the firmware's command for each
  // (components/geberit_aquaclean/__init__.py: 0x0B, 0x21, 0x23, 0x24, 0x22).
  assert.deepEqual(Object.fromEntries(Object.entries(service.LID_STEPS).map(([step, cap]) => [step, spec(cap).bridgeKey])), {
    calibrate: 'lid_calibration', start: 'lid_angle_start', up: 'lid_angle_up', down: 'lid_angle_down', save: 'lid_angle_save',
  });
  for (const cap of Object.values(service.LID_STEPS)) assert.equal(spec(cap).kind, 'button');
  assert.equal(spec('aqc_lid_offset').kind, 'numsensor');
});

test('a session binds the lid entities by the firmware names, in English and in another build language', () => {
  const s = session();
  const report = matchEntities(s.entities, s.devices);
  for (const lid of LID_SERVICE_SPECS) {
    const hit = report.bound.find((b) => b.spec.cap === lid.cap);
    assert.ok(hit, `${lid.cap} is bound`);
    assert.equal(hit.entity, s.byCap(lid.cap));
    assert.equal(hit.entity.deviceId, MAINTENANCE_DEVICE);
  }
  // A Norwegian build: other names, on a sub-device with another name.
  const link = { _command: () => {} };
  const names = {
    aqc_lid_calibration: 'Kalibrer lokket',
    aqc_lid_angle_start: 'Still inn lokkets åpningsvinkel',
    aqc_lid_angle_up: 'Lokkets åpningsvinkel større',
    aqc_lid_angle_down: 'Lokkets åpningsvinkel mindre',
    aqc_lid_angle_save: 'Lagre lokkets åpningsvinkel',
    aqc_lid_offset: 'Lokkforskyvning',
  };
  const entities = Object.entries(names).map(([cap, name], i) => new BridgeEntity(link, cap === 'aqc_lid_offset' ? 'Sensor' : 'Button', { key: i + 1, name, deviceId: 7 }));
  const norwegian = matchEntities(entities, [{ deviceId: 7, name: 'Fysisk vedlikehold' }]);
  assert.deepEqual(norwegian.bound.map((b) => b.spec.cap).sort(), Object.keys(names).sort());
  assert.deepEqual(norwegian.unmatched, []);
});

// --- the status ------------------------------------------------------------------------------

test('the status of a healthy toilet names it, the bridge and the health in the language of Homey', async () => {
  const { dev, s } = await live({ options: { language: 'no' } });
  const say = (cap, value) => s.byCap(cap).emit('state', state(value));
  say('aqc_last_error', 'No error');
  say('alarm_problem', false);
  say('aqc_bridge_health', 'Degraded');
  say('aqc_bridge_problem', true);
  say('aqc_signal', -67);
  say('aqc_model', 'AquaClean Mera Comfort');
  say('aqc_article', '146.21x.xx.1');
  say('aqc_serial', 'HB1234EU567890');
  say('aqc_firmware', 'RS28.0 TS199');
  say('aqc_production_date', '11.03.2019');
  say('aqc_commissioning_date', '02.05.2019');
  const status = dev.serviceStatus();
  assert.deepEqual({
    reachable: status.reachable, cause: status.cause, toiletConnected: status.toiletConnected, stale: status.stale,
    known: status.known, present: status.present, code: status.code, hex: status.hex, description: status.description,
  }, {
    reachable: true, cause: null, toiletConnected: true, stale: false, known: true, present: false, code: null, hex: null, description: null,
  });
  assert.equal(status.errorText, 'No error');
  assert.deepEqual(status.info, {
    model: 'AquaClean Mera Comfort',
    article: '146.21x.xx.1',
    serial: 'HB1234EU567890',
    firmware: 'RS28.0 TS199',
    productionDate: '11.03.2019',
    commissioningDate: '02.05.2019',
  });
  // The firmware's own text, and the same state in Norwegian.
  assert.deepEqual(status.health, { text: 'Degraded', label: 'Redusert', ok: false, problem: true });
  assert.equal(status.signal, -67);
  assert.equal(status.maintenance, true);
  assert.equal(status.lid, true);
  assert.deepEqual(status.bridge, { name: INFO.friendlyName, firmware: `${INFO.projectVersion}, ESPHome ${INFO.esphomeVersion}`, address: '192.168.1.50' });
  assert.match(status.updatedAt, /^\d\d:\d\d:\d\d$/);
  // Plain data, as it has to cross to the view.
  assert.deepEqual(JSON.parse(JSON.stringify(status)), status);
  say('aqc_bridge_health', 'OK');
  assert.deepEqual(dev.serviceStatus().health, { text: 'OK', label: 'OK', ok: true, problem: true });
});

test('a fault is shown with the code of the service manual and its meaning, or with the words of the firmware', async () => {
  const { dev, s } = await live();
  s.byCap('alarm_problem').emit('state', state(true));
  s.byCap('aqc_last_error').emit('state', state('Error code 040B (Shower unit)'));
  let status = dev.serviceStatus();
  assert.deepEqual([status.known, status.present, status.code, status.hex, status.codeKnown], [true, true, 0x040B, '040B', true]);
  assert.ok(status.description && status.description !== status.errorText, 'the meaning from the service manual');
  assert.equal(status.errorText, 'Error code 040B (Shower unit)');

  // A code this app has no words for keeps the firmware's text, which names the module.
  s.byCap('aqc_last_error').emit('state', state('Error code 0FEE (Interface)'));
  status = dev.serviceStatus();
  assert.deepEqual([status.present, status.hex, status.codeKnown, status.description], [true, '0FEE', false, 'Error code 0FEE (Interface)']);

  // The fault sensor alone, with a text that holds no code.
  s.byCap('aqc_last_error').emit('state', state('something new'));
  status = dev.serviceStatus();
  assert.deepEqual([status.known, status.present, status.code, status.hex, status.description], [true, true, null, null, null]);

  // Without the fault sensor the text decides.
  const text_ = await live({ sessionOptions: { without: ['alarm_problem'] } });
  text_.s.byCap('aqc_last_error').emit('state', state('Feilkode 040B (Dusjenhet)'));
  assert.deepEqual([text_.dev.serviceStatus().present, text_.dev.serviceStatus().hex], [true, '040B']);
  text_.s.byCap('aqc_last_error').emit('state', state('Ingen feil'));
  assert.deepEqual([text_.dev.serviceStatus().known, text_.dev.serviceStatus().present], [true, false]);
});

test('"no connection to the bridge", "no connection to the toilet" and "not known yet" are not "no error"', async () => {
  // Nothing reported yet.
  const fresh = await live({ toilet: null });
  let status = fresh.dev.serviceStatus();
  assert.deepEqual([status.reachable, status.toiletConnected, status.known, status.present, status.stale], [true, null, false, null, false]);

  // The bridge has lost the toilet: what it last read is old.
  const { dev, s } = await live();
  s.byCap('alarm_problem').emit('state', state(false));
  s.byCap('aqc_last_error').emit('state', state('No error'));
  s.byCap('aqc_model').emit('state', state('AquaClean Sela'));
  s.byCap('aqc_toilet_connected').emit('state', state(false));
  status = dev.serviceStatus();
  assert.deepEqual([status.reachable, status.toiletConnected, status.stale, status.present], [true, false, true, false]);

  // Homey has lost the bridge: the cause in words, and the values Homey kept.
  dev.links[0].emit('disconnected');
  dev.links[0].emit('error', Object.assign(new Error('connect ECONNREFUSED 192.168.1.50:6053'), { code: 'ECONNREFUSED' }));
  await tick();
  status = dev.serviceStatus();
  assert.deepEqual([status.reachable, status.toiletConnected, status.stale, status.maintenance, status.lid], [false, null, true, null, null]);
  assert.match(status.cause, /error\.bridge\.refused/);
  assert.equal(status.info.model, 'AquaClean Sela', 'the last value Homey kept');
  assert.equal(status.present, false);
  assert.equal(status.bridge.name, null);
  assert.equal(status.bridge.address, '192.168.1.50');
  assert.deepEqual(JSON.parse(JSON.stringify(status)), status);

  // A device without an address has nothing to show and does not throw.
  const bare = await device();
  status = bare.serviceStatus();
  assert.deepEqual([status.reachable, status.known, status.updatedAt, status.bridge.address], [false, false, null, null]);
});

test('the status says whether maintenance is on and whether the toilet has a lid at all', async () => {
  const off = await live({ maintenance: false });
  assert.deepEqual([off.dev.serviceStatus().maintenance, off.dev.serviceStatus().lid], [false, true]);
  // A Sela: no motorised lid, so nothing of it is listed, maintenance on or off.
  const sela = await live({ sessionOptions: { without: ['aqc_lid_toggle', 'aqc_lid_auto_open', 'aqc_lid_auto_close', 'aqc_lid_sensor_range', ...LID_CAPS] } });
  assert.deepEqual([sela.dev.serviceStatus().maintenance, sela.dev.serviceStatus().lid], [true, false]);
  assert.equal(sela.dev.lidOverview().lid, false);
});

test('the port is shown only when it is not the default, and the maintenance page only for a plain address', () => {
  const source = (target) => ({
    reachable: false, value: () => undefined, kept: () => null, listed: () => false, target,
  });
  assert.equal(service.statusOverview(source({ host: 'aquaclean-a1b2c3.local', port: 6053 })).bridge.address, 'aquaclean-a1b2c3.local');
  assert.equal(service.statusOverview(source({ host: '10.0.0.7', port: 6054 })).bridge.address, '10.0.0.7:6054');
  assert.equal(service.statusOverview(source(null)).bridge.address, null);
  assert.equal(service.maintenanceUrl('10.0.0.7'), 'http://10.0.0.7/maintenance');
  assert.equal(service.maintenanceUrl('aquaclean-a1b2c3.local'), 'http://aquaclean-a1b2c3.local/maintenance');
  assert.equal(service.maintenanceUrl('fe80::1'), 'http://[fe80::1]/maintenance');
  for (const bad of ['', null, 'a b', 'host/path', 'javascript:alert(1)', 'x"onclick', '-x']) assert.equal(service.maintenanceUrl(bad), null, String(bad));
  assert.equal(service.timeOfDay(Date.UTC(2026, 11, 22, 13, 4, 5), 'Europe/Oslo'), '14:04:05');
  assert.equal(service.timeOfDay(null, 'Europe/Oslo'), null);
  assert.match(service.timeOfDay(Date.UTC(2026, 11, 22, 13, 4, 5), 'Not/AZone'), /^\d\d:\d\d:\d\d$/);
});

// --- the lid routines -----------------------------------------------------------------------

test('the lid view is told where things stand: bridge, toilet, maintenance and which steps are listed', async () => {
  const off = await live({ maintenance: false });
  let lid = off.dev.lidOverview();
  assert.deepEqual(lid, {
    reachable: true,
    cause: null,
    toiletConnected: true,
    seated: false,
    maintenance: false,
    lid: true,
    steps: {
      calibrate: false, start: false, up: false, down: false, save: false,
    },
    canExitMaintenance: false,
    open: false,
    abandoned: false,
    offset: null,
    maintenanceUrl: 'http://192.168.1.50/maintenance',
  });

  const on = await live();
  lid = on.dev.lidOverview();
  assert.equal(lid.maintenance, true);
  assert.equal(lid.canExitMaintenance, true);
  assert.deepEqual(lid.steps, {
    calibrate: true, start: true, up: true, down: true, save: true,
  });
  assert.equal(lid.offset, null, 'the firmware reads the offset only while its discovery switch is on');
  on.s.byCap('aqc_lid_offset').emit('state', state(-3));
  assert.equal(on.dev.lidOverview().offset, -3);
  assert.deepEqual(JSON.parse(JSON.stringify(lid)), lid);

  // Away: nothing can be sent, and nothing is claimed about maintenance.
  on.dev.links[0].emit('disconnected');
  await tick();
  lid = on.dev.lidOverview();
  assert.deepEqual([lid.reachable, lid.maintenance, lid.lid, lid.toiletConnected, lid.seated], [false, null, null, null, null]);
  assert.deepEqual(Object.values(lid.steps), [false, false, false, false, false]);
});

test('each step presses its own button on the maintenance sub-device, in the order the routine needs', async () => {
  const { dev, s } = await live();
  // "Larger" and "smaller" do nothing before "start": a stray press must not move the lid.
  await assert.rejects(dev.lidCommand('up'), /error\.bridge\.lid_not_started/);
  await assert.rejects(dev.lidCommand('down'), /error\.bridge\.lid_not_started/);
  assert.deepEqual(sent(s), []);

  assert.equal(await dev.lidCommand('start'), true);
  assert.equal(dev.lidOverview().open, true);
  await dev.lidCommand('up');
  await dev.lidCommand('up');
  await dev.lidCommand('down');
  // No calibration while the opening angle is open.
  await assert.rejects(dev.lidCommand('calibrate'), /error\.bridge\.lid_angle_open/);
  await dev.lidCommand('save');
  assert.equal(dev.lidOverview().open, false);
  assert.deepEqual(sent(s), [
    ['Adjust lid opening angle', MAINTENANCE_DEVICE, undefined],
    ['Lid opening angle larger', MAINTENANCE_DEVICE, undefined],
    ['Lid opening angle larger', MAINTENANCE_DEVICE, undefined],
    ['Lid opening angle smaller', MAINTENANCE_DEVICE, undefined],
    ['Save lid opening angle', MAINTENANCE_DEVICE, undefined],
  ]);
  // Saved: the adjust buttons are locked again.
  await assert.rejects(dev.lidCommand('up'), /error\.bridge\.lid_not_started/);

  await dev.lidCommand('calibrate');
  assert.deepEqual(sent(s), [['Calibrate lid', MAINTENANCE_DEVICE, undefined]]);
  assert.equal(dev.lidOverview().open, false, 'the calibration is one command, nothing stays open');
  // "Save" is always let through: it is the way out of a routine this device lost track of.
  await dev.lidCommand('save');
  assert.deepEqual(sent(s), [['Save lid opening angle', MAINTENANCE_DEVICE, undefined]]);

  await assert.rejects(dev.lidCommand('open_wide'), /Unknown lid step open_wide/);
  await assert.rejects(dev.lidCommand(), /Unknown lid step/);
  await assert.rejects(dev.lidCommand('constructor'), /Unknown lid step/);
  assert.deepEqual(sent(s), []);
  assert.ok(dev.logs.some((line) => /lid: sent "start" \(lid_angle_start\)/.test(line)), 'every step is in the log');
  assert.equal(dev.warning, null);
});

test('a step the bridge would drop is refused with its reason, and nothing is sent', async () => {
  // Maintenance off: the buttons are not listed.
  const off = await live({ maintenance: false });
  for (const step of ['calibrate', 'start', 'save']) await assert.rejects(off.dev.lidCommand(step), /error\.bridge\.maintenance_off/, step);
  assert.equal(off.dev.lidOverview().open, false, 'a start that was refused opens nothing');

  // Someone is seated: nothing that moves the lid is started.
  const seated = await live({ seated: true });
  await assert.rejects(seated.dev.lidCommand('start'), /error\.bridge\.lid_seated/);
  await assert.rejects(seated.dev.lidCommand('calibrate'), /error\.bridge\.lid_seated/);
  assert.equal(seated.dev.lidOverview().seated, true);
  // The seat is unknown: that blocks nothing, like every other gate.
  const unknown = await live({ seated: null });
  assert.equal(await unknown.dev.lidCommand('start'), true);

  // The bridge has lost the toilet.
  const away = await live({ toilet: false });
  await assert.rejects(away.dev.lidCommand('start'), /error\.bridge\.toilet_not_connected/);
  await assert.rejects(away.dev.lidCommand('calibrate'), /error\.bridge\.toilet_not_connected/);

  // Homey has lost the bridge.
  const { dev, s } = await live();
  dev.links[0].emit('disconnected');
  await tick();
  await assert.rejects(dev.lidCommand('start'), /error\.bridge\.entity_unavailable/);

  for (const x of [off, seated, away]) assert.deepEqual(x.s.sent, []);
  assert.deepEqual(s.sent, []);
  assert.equal(seated.dev.lidOverview().open, false);
  assert.equal(away.dev.lidOverview().open, false);
});

test('closing the repair view with the opening angle open saves it', async () => {
  const { dev, s } = await live();
  // Nothing open: nothing is sent on the way out.
  assert.equal(await dev.finishLidRoutine(), true);
  assert.deepEqual(sent(s), []);

  await dev.lidCommand('start');
  await dev.lidCommand('up');
  sent(s);
  assert.equal(await dev.finishLidRoutine(), true);
  assert.deepEqual(sent(s), [['Save lid opening angle', MAINTENANCE_DEVICE, undefined]]);
  assert.deepEqual([dev.lidOverview().open, dev.warning], [false, null]);
  assert.ok(dev.logs.some((line) => /repair view was closed with the opening angle open: saved/.test(line)));
  assert.deepEqual(dev.timers.filter((t) => t.live && t.ms === HOUR), [], 'nothing is waited for any more');
});

test('an opening angle that cannot be saved on the way out is shown as a warning and saved when the toilet is back', async () => {
  const { dev, s } = await live();
  await dev.lidCommand('start');
  sent(s);
  s.byCap('aqc_toilet_connected').emit('state', state(false));
  assert.equal(await dev.finishLidRoutine(), false, 'the bridge would drop the save: it is not sent');
  assert.deepEqual(sent(s), []);
  assert.equal(dev.warning, 'warning.bridge.lid_unsaved');
  assert.deepEqual([dev.lidOverview().open, dev.lidOverview().abandoned], [true, true]);
  assert.ok(dev.errors.some((line) => /could not be saved/.test(line)));

  // The toilet warning is due as well, but the lid asks for something to be done.
  await dev.runTimers(20 * 1000);
  assert.equal(dev.warning, 'warning.bridge.lid_unsaved');

  // The toilet is back: saved without anyone asking.
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  await tick();
  assert.deepEqual(sent(s), [['Save lid opening angle', MAINTENANCE_DEVICE, undefined]]);
  assert.deepEqual([dev.lidOverview().open, dev.lidOverview().abandoned, dev.warning], [false, false, null]);
  // And only once.
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  await tick();
  assert.deepEqual(sent(s), []);
});

test('an opening angle left open while maintenance ends is saved in the session that lists the button again', async () => {
  const { dev, s } = await live();
  await dev.lidCommand('start');
  sent(s);
  // The 60 minutes are over: the firmware hides the maintenance device and reconnects.
  dev.links[0].emit('disconnected');
  const hidden = session({ without: MAINTENANCE_ONLY });
  dev.links[0].emit('session', hidden);
  await tick();
  hidden.byCap('aqc_toilet_connected').emit('state', state(true));
  let lid = dev.lidOverview();
  assert.deepEqual([lid.open, lid.maintenance, lid.steps.save], [true, false, false], 'still open, and it cannot be saved now');
  assert.equal(await dev.finishLidRoutine(), false);
  assert.equal(dev.warning, 'warning.bridge.lid_unsaved');
  // The toilet link coming and going changes nothing while the button is not listed.
  hidden.byCap('aqc_toilet_connected').emit('state', state(true));
  await tick();
  assert.deepEqual(hidden.sent, []);
  assert.ok(!dev.errors.some((line) => /could not save the opening angle that was left open/.test(line)), 'and nothing is tried, so nothing fails');

  // Maintenance is switched on again at the toilet.
  dev.links[0].emit('disconnected');
  const shown = session();
  dev.links[0].emit('session', shown);
  await tick();
  assert.deepEqual(shown.sent, [], 'not before the bridge says it reaches the toilet');
  shown.byCap('aqc_toilet_connected').emit('state', state(true));
  await tick();
  assert.deepEqual(sent(shown), [['Save lid opening angle', MAINTENANCE_DEVICE, undefined]]);
  lid = dev.lidOverview();
  assert.deepEqual([lid.open, lid.abandoned, dev.warning], [false, false, null]);
});

test('an adjustment someone comes back to is theirs again, and one never saved is forgotten after the maintenance window', async () => {
  const { dev, s } = await live();
  await dev.lidCommand('start');
  // The link breaks under the save: the library throws.
  const save = s.byCap('aqc_lid_angle_save');
  const { push } = save;
  save.push = () => { throw new Error('Not connected'); };
  assert.equal(await dev.finishLidRoutine(), false);
  assert.ok(dev.errors.some((line) => /error\.bridge\.command_failed/.test(line)));
  assert.equal(dev.warning, 'warning.bridge.lid_unsaved');
  save.push = push;
  sent(s);
  // Back in the view, a step of the user's own: the warning goes, and the device no
  // longer saves behind their back when the toilet link comes up.
  await dev.lidCommand('up');
  assert.deepEqual([dev.lidOverview().open, dev.lidOverview().abandoned, dev.warning], [true, false, null]);
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  await tick();
  assert.deepEqual(sent(s).map((c) => c[0]), ['Lid opening angle larger']);

  // Never saved: after the firmware's maintenance window the device stops waiting.
  s.byCap('aqc_toilet_connected').emit('state', state(false));
  assert.equal(await dev.finishLidRoutine(), false);
  assert.equal(dev.warning, 'warning.bridge.lid_unsaved');
  assert.equal(dev.timers.filter((t) => t.live && t.ms === HOUR).length, 1);
  await dev.runTimers(HOUR);
  assert.deepEqual([dev.lidOverview().open, dev.lidOverview().abandoned, dev.warning], [false, false, null]);
  assert.ok(dev.errors.some((line) => /not saved within the maintenance window/.test(line)));
  // Nothing is saved later on either.
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  await tick();
  assert.deepEqual(sent(s), []);
});

test('the lid warning and the toilet warning each show when due, and removing the device stops the waiting', async () => {
  const { dev, s } = await live();
  await dev.lidCommand('start');
  s.byCap('aqc_toilet_connected').emit('state', state(false));
  await dev.runTimers(20 * 1000);
  assert.equal(dev.warning, 'warning.bridge.toilet_not_connected');
  await dev.finishLidRoutine();
  assert.equal(dev.warning, 'warning.bridge.lid_unsaved');
  assert.deepEqual(dev.warnings, ['warning.bridge.toilet_not_connected', 'warning.bridge.lid_unsaved']);
  // The lid is dealt with (forgotten here): the toilet warning is still true.
  await dev.runTimers(HOUR);
  assert.equal(dev.warning, 'warning.bridge.toilet_not_connected');
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  assert.equal(dev.warning, null);

  await dev.lidCommand('start');
  assert.equal(dev.timers.filter((t) => t.live && t.ms === HOUR).length, 1);
  await dev.onDeleted();
  assert.deepEqual(dev.timers.filter((t) => t.live), [], 'no timer outlives the device');
  // Nor an app that is stopped or updated.
  const other = await live();
  await other.dev.lidCommand('start');
  await other.dev.onUninit();
  assert.deepEqual(other.dev.timers.filter((t) => t.live), []);
});

test('switching maintenance off from the view saves an open adjustment first, and never hides an unsaved one', async () => {
  const { dev, s } = await live();
  await dev.lidCommand('start');
  sent(s);
  assert.equal(await dev.endMaintenance(), true);
  assert.deepEqual(sent(s), [
    ['Save lid opening angle', MAINTENANCE_DEVICE, undefined],
    ['Physical maintenance', deviceIdOf(spec('aqc_maintenance_mode')), false],
  ]);
  assert.equal(dev.lidOverview().open, false);

  // The save cannot be sent: maintenance stays on, so it still can be later.
  await dev.lidCommand('start');
  sent(s);
  s.byCap('aqc_toilet_connected').emit('state', state(false));
  await assert.rejects(dev.endMaintenance(), /error\.bridge\.toilet_not_connected/);
  assert.deepEqual(sent(s), []);
  assert.equal(dev.lidOverview().open, true);

  // Already off: nothing to send, and no error.
  const off = await live({ maintenance: false });
  assert.equal(await off.dev.endMaintenance(), true);
  assert.deepEqual(off.s.sent, []);
});

// --- the driver's repair session ---------------------------------------------------------------

function repairSession(dev) {
  const driver = Object.create(BridgeDriver.prototype);
  driver.logs = [];
  driver.errors = [];
  driver.log = (...args) => driver.logs.push(args.join(' '));
  driver.error = (...args) => driver.errors.push(args.join(' '));
  const handlers = {};
  return driver.onRepair({ setHandler: (name, fn) => { handlers[name] = fn; } }, dev).then(() => ({ driver, handlers }));
}

test('the repair session answers the status and lid views and logs each lid step', async () => {
  const { dev, s } = await live();
  const { driver, handlers } = await repairSession(dev);
  assert.deepEqual(Object.keys(handlers).sort(), ['disconnect', 'getLid', 'getSetup', 'getStatus', 'lid', 'reconnect', 'service', 'setup']);
  assert.deepEqual(await handlers.getStatus(), dev.serviceStatus());
  assert.deepEqual(await handlers.getLid(), dev.lidOverview());

  const started = await handlers.lid({ step: 'start' });
  assert.equal(started.open, true, 'the answer is the state after the step');
  await handlers.lid({ step: 'up' });
  const saved = await handlers.lid({ step: 'save' });
  assert.equal(saved.open, false);
  assert.deepEqual(sent(s).map((c) => c[0]), ['Adjust lid opening angle', 'Lid opening angle larger', 'Save lid opening angle']);
  assert.deepEqual(driver.logs, ['repair: lid start', 'repair: lid up', 'repair: lid save']);

  // An error reaches the view as the device worded it.
  await assert.rejects(handlers.lid({ step: 'down' }), /error\.bridge\.lid_not_started/);
  await assert.rejects(handlers.lid({ step: 'nonsense' }), /Unknown lid step nonsense/);
  await assert.rejects(handlers.lid(null), /Unknown lid step/);

  const off = await handlers.lid({ step: 'maintenance_off' });
  assert.deepEqual(sent(s), [['Physical maintenance', 0, false]]);
  assert.equal(off.reachable, true);
});

test('closing the repair screen finishes an open adjustment, and says so in the log when it cannot', async () => {
  const { dev, s } = await live();
  const { driver, handlers } = await repairSession(dev);
  await handlers.disconnect();
  assert.deepEqual(sent(s), [], 'nothing open, nothing sent');
  await handlers.lid({ step: 'start' });
  sent(s);
  await handlers.disconnect();
  assert.deepEqual(sent(s), [['Save lid opening angle', MAINTENANCE_DEVICE, undefined]]);
  assert.deepEqual(driver.errors, []);

  await handlers.lid({ step: 'start' });
  sent(s);
  dev.links[0].emit('disconnected');
  await tick();
  await assert.doesNotReject(handlers.disconnect());
  assert.equal(driver.errors.length, 1);
  assert.equal(dev.warning, 'warning.bridge.lid_unsaved');
});

test('"Reconnect" opens the link again to the same bridge and keeps what the Flow triggers compare with', async () => {
  const { dev, s } = await live();
  s.byCap('aqc_model').emit('state', state('AquaClean Mera Comfort'));
  const { driver, handlers } = await repairSession(dev);
  const status = await handlers.reconnect();
  assert.equal(status.reachable, false, 'the answer does not wait for the bridge');
  assert.deepEqual(driver.logs, ['repair: reconnect']);
  assert.equal(dev.links.length, 2);
  assert.equal(dev.links[0].closed, true);
  assert.equal(dev.links[1].connects, 1);
  assert.deepEqual(dev.links[1].options, dev.links[0].options);
  assert.equal(dev._lastValue.get('aqc_model'), 'AquaClean Mera Comfort', 'the baseline is kept: the bridge is the same');
  // The old link is not heard any more; the new one brings the session.
  dev.links[0].emit('session', session());
  await tick();
  assert.equal(dev.isBridgeReachable(), false);
  dev.links[1].emit('session', session());
  await tick();
  assert.equal((await handlers.getStatus()).reachable, true);
});

// --- the views ------------------------------------------------------------------------------

/**
 * Runs a repair view's own script against a recording DOM: every element with an id,
 * and every element with a data-i18n key. homey: { lang } to translate from a locale
 * file, { broken: true } for a translation call that throws. answer(name, data) is
 * what the driver's handler returns (or throws).
 */
function view(name, { lang = 'en', broken = false, answer } = {}) {
  const html = fs.readFileSync(path.join(ROOT, 'drivers', 'bridge', 'repair', `${name}.html`), 'utf8');
  const script = /<script type="application\/javascript">([\s\S]*?)<\/script>/.exec(html)[1];
  const elements = new Map();
  const make = (id, attributes, own) => {
    const listeners = {};
    const element = {
      id,
      textContent: own,
      className: (/class="([^"]*)"/.exec(attributes) || [])[1] || '',
      hidden: /\shidden(\s|$)/.test(attributes),
      disabled: /\sdisabled(\s|$)/.test(attributes),
      scrollTop: 0,
      scrollHeight: 0,
      key: (/data-i18n="([^"]+)"/.exec(attributes) || [])[1] || null,
      getAttribute(attribute) { return attribute === 'data-i18n' ? this.key : null; },
      addEventListener(type, fn) { listeners[type] = fn; },
      click() { if (!this.disabled && listeners.click) listeners.click.call(this); },
    };
    return element;
  };
  const translated = [];
  for (const [, attributes, own] of html.matchAll(/<(?:p|div|dl|dd|dt|button)\b([^>]*)>([^<]*)/g)) {
    const id = (/\sid="([^"]+)"/.exec(attributes) || [])[1];
    if (!id && !/data-i18n=/.test(attributes)) continue;
    const element = make(id, attributes, own.replace(/&quot;/g, '"'));
    if (id) elements.set(id, element);
    if (element.key) translated.push(element);
  }
  const calls = [];
  const shown = [];
  const popups = [];
  const confirms = [];
  let title = null;
  const pending = [];
  const Homey = {
    __(key) {
      if (broken) throw new Error('no translations');
      const value = text(lang, key);
      return value === undefined ? key : value;
    },
    setTitle(value) { title = value; },
    emit(event, data, callback) {
      calls.push([event, data]);
      pending.push(Promise.resolve().then(() => answer(event, data)).then((result) => callback(null, result), (error) => callback(error)));
    },
    showView(id) { shown.push(id); },
    popup(url) { popups.push(url); },
    confirm(message, icon, callback) { confirms.push(message); callback(null, true); },
  };
  const intervals = [];
  const body = { contains: () => true };
  vm.runInNewContext(script, {
    Homey,
    document: {
      body,
      getElementById: (id) => { if (!elements.has(id)) throw new Error(`${name}: no element ${id}`); return elements.get(id); },
      querySelectorAll: () => translated,
    },
    window: {},
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {},
    setTimeout: () => 0,
  });
  // Lets every answer that is under way reach the view.
  const settle = async () => {
    do {
      while (pending.length) await pending.shift();
      await tick();
    } while (pending.length);
  };
  return {
    $: (id) => elements.get(id), translated, calls, shown, popups, confirms, intervals, settle, title: () => title, body,
  };
}

const lidState = (changes = {}) => {
  const lid = {
    reachable: true,
    cause: null,
    toiletConnected: true,
    seated: false,
    maintenance: true,
    lid: true,
    steps: {
      calibrate: true, start: true, up: true, down: true, save: true,
    },
    open: false,
    abandoned: false,
    offset: null,
    maintenanceUrl: 'http://192.168.1.50/maintenance',
    ...changes,
  };
  // As barloew's firmware has it: maintenance can be left while it is on.
  if (!('canExitMaintenance' in changes)) lid.canExitMaintenance = lid.maintenance === true;
  return lid;
};
const NO_STEPS = {
  calibrate: false, start: false, up: false, down: false, save: false,
};

test('the lid view leads through maintenance first, then start, adjust and save, and never claims success', async () => {
  let current = lidState({ maintenance: false, steps: NO_STEPS });
  const page = view('calibrate_lid', {
    answer: (event, data) => {
      if (event === 'getLid') return current;
      if (data.step === 'start') current = lidState({ open: true });
      if (data.step === 'save') current = lidState();
      return current;
    },
  });
  await page.settle();
  const disabled = () => ['start', 'up', 'down', 'save', 'calibrate', 'maintenance-off'].filter((id) => page.$(`aql-${id}`).disabled);
  assert.equal(page.title(), 'Calibrate lid');
  // Maintenance is off: how to switch it on, with the bridge's own page, and no step offered.
  assert.equal(page.$('aql-gate').hidden, false);
  assert.equal(page.$('aql-maintenance').textContent, 'No');
  assert.equal(page.$('aql-toilet').textContent, 'Yes');
  assert.equal(page.$('aql-url').textContent, 'http://192.168.1.50/maintenance');
  assert.deepEqual(disabled(), ['start', 'up', 'down', 'save', 'calibrate', 'maintenance-off']);
  assert.equal(page.$('aql-no-lid').hidden, true);
  assert.equal(page.$('aql-offset-row').hidden, true);
  page.$('aql-page').click();
  assert.deepEqual(page.popups, ['http://192.168.1.50/maintenance']);
  page.$('aql-start').click();
  assert.deepEqual(page.calls.filter(([event]) => event === 'lid'), [], 'a disabled button sends nothing');

  // Switched on at the toilet: the view finds out by asking again, and offers the start only.
  current = lidState();
  assert.equal(page.intervals.length, 1);
  page.intervals[0].fn();
  await page.settle();
  assert.equal(page.$('aql-gate').hidden, true);
  assert.equal(page.$('aql-maintenance').textContent, 'Yes');
  assert.deepEqual(disabled(), ['up', 'down', 'save']);

  page.$('aql-start').click();
  assert.deepEqual(disabled(), ['start', 'up', 'down', 'save', 'calibrate', 'maintenance-off'], 'nothing can be pressed while a step is under way');
  await page.settle();
  // Open: adjust and save; no second start, no calibration, and maintenance stays on.
  assert.deepEqual(disabled(), ['start', 'calibrate', 'maintenance-off']);
  assert.equal(page.$('aql-open').hidden, false, 'an open adjustment is said in so many words');
  page.$('aql-up').click();
  await page.settle();
  page.$('aql-save').click();
  await page.settle();
  assert.deepEqual(disabled(), ['up', 'down', 'save']);
  assert.equal(page.$('aql-open').hidden, true);
  assert.deepEqual(page.calls.filter(([event]) => event === 'lid').map(([, data]) => data.step), ['start', 'up', 'save']);
  const log = page.$('aql-log').textContent.split('\n');
  assert.deepEqual(log, [
    'Start the adjustment: Sending…',
    'Start the adjustment: Adjustment started. Use Larger and Smaller, then save.',
    'Larger: Sending…',
    'Larger: Sent to the bridge. The toilet does not confirm it: watch the lid.',
    'Save position: Sending…',
    'Save position: Position saved. The toilet is back to normal operation.',
  ]);

  // The calibration asks first.
  page.$('aql-calibrate').click();
  await page.settle();
  assert.deepEqual(page.confirms, ['Start the lid calibration now? The lid can move by itself.']);
  page.$('aql-maintenance-off').click();
  await page.settle();
  assert.deepEqual(page.calls.filter(([event]) => event === 'lid').map(([, data]) => data.step).slice(-2), ['calibrate', 'maintenance_off']);
  page.$('aql-to-status').click();
  assert.deepEqual(page.shown, ['error_status']);
  // Every step the view can send is one the driver passes to the device.
  const steps = [...fs.readFileSync(path.join(ROOT, 'drivers', 'bridge', 'repair', 'calibrate_lid.html'), 'utf8').matchAll(/send\('([a-z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(steps.sort(), [...Object.keys(service.LID_STEPS), 'maintenance_off'].sort());
});

test('the lid view shows a refusal in the words of the device, an adjustment left open, and a toilet without a lid', async () => {
  let current = lidState({ open: true, abandoned: true, maintenance: false, steps: NO_STEPS });
  let fail = null;
  const page = view('calibrate_lid', {
    lang: 'no',
    answer: (event) => {
      if (event === 'lid' && fail) throw new Error(fail);
      return current;
    },
  });
  await page.settle();
  // Opened again on an adjustment that was never saved, with maintenance off meanwhile.
  assert.equal(page.$('aql-open').hidden, false);
  assert.equal(page.$('aql-open').textContent, text('no', 'repair.lid.still_open'));
  assert.equal(page.$('aql-gate').hidden, false);
  assert.equal(page.$('aql-save').disabled, true);
  assert.equal(page.title(), 'Kalibrer lokket');

  current = lidState({ open: true });
  page.intervals[0].fn();
  await page.settle();
  assert.equal(page.$('aql-save').disabled, false);
  fail = 'Bridgen har ingen forbindelse med toalettet akkurat nå';
  page.$('aql-save').click();
  await page.settle();
  const lines = page.$('aql-log').textContent.split('\n');
  assert.equal(lines.at(-1), `Lagre posisjon: ${text('no', 'repair.setup.failed')}: ${fail}`);
  assert.equal(page.$('aql-log').className, 'bad');
  assert.equal(page.$('aql-open').hidden, false, 'still open after a refused save');
  assert.equal(page.$('aql-save').disabled, false, 'and it can be tried again');

  // Maintenance on, but nothing of a lid is listed.
  current = lidState({ lid: false, steps: NO_STEPS, offset: 4 });
  page.intervals[0].fn();
  await page.settle();
  assert.equal(page.$('aql-no-lid').hidden, false);
  assert.equal(page.$('aql-offset-row').hidden, false);
  assert.equal(page.$('aql-offset').textContent, '4');

  // Away.
  current = lidState({
    reachable: false, maintenance: null, lid: null, toiletConnected: null, steps: NO_STEPS, maintenanceUrl: null,
  });
  page.intervals[0].fn();
  await page.settle();
  assert.equal(page.$('aql-offline').hidden, false);
  assert.equal(page.$('aql-gate').hidden, true);
  assert.equal(page.$('aql-maintenance').textContent, '-');
  assert.equal(page.$('aql-toilet').textContent, '-');
});

const statusState = (changes = {}) => ({
  reachable: true,
  cause: null,
  toiletConnected: true,
  stale: false,
  known: true,
  present: false,
  code: null,
  hex: null,
  description: null,
  codeKnown: false,
  errorText: 'No error',
  health: {
    text: 'OK', label: 'OK', ok: true, problem: false,
  },
  signal: -61,
  maintenance: false,
  canExitMaintenance: false,
  lid: true,
  info: {
    model: 'AquaClean Mera Comfort', article: '146.21x.xx.1', serial: 'HB1234', firmware: 'RS28.0', productionDate: '11.03.2019', commissioningDate: '02.05.2019',
  },
  bridge: { name: 'Geberit AquaClean Bridge', firmware: '1.38.0, ESPHome 2025.11.0', address: '192.168.1.50' },
  match: {
    listed: 290, matched: 287, unmatched: 3, duplicates: 0, table: '1.38.0', newer: false,
  },
  timezone: {
    bridge: 'Europe/Amsterdam', homey: 'Europe/Amsterdam', differs: false, canSet: false,
  },
  actions: { restart: true, refresh: true },
  updatedAt: '14:03:22',
  ...changes,
});

// --- the bridge itself: what it recognized, its time zone, restarting it ---------------------

// The firmware's time zone select (packages/timezone.yaml), as an English or any other
// build lists it: on the ESP itself, named in the firmware's language.
const ZONES = ['UTC', 'Europe/London', 'Europe/Amsterdam', 'Europe/Oslo', 'America/New_York'];
const zoneSelect = (s, name = 'Time zone', options = ZONES) => s.entities.find((e) => e.type === 'Select' && e.name === name && e.deviceId === 0)
  || (() => { throw new Error(`no select ${name} with ${options.length} options`); })();
const withZone = (name = 'Time zone', options = ZONES) => ({
  extra: [['Select', name, 0]],
  // The harness lists an extra entity by name only: its options are set afterwards.
  options,
});
// sync: the device setting "keep the bridge's time zone equal to Homey's". It is on by
// default in the app; here it is off unless asked for, so what the status view shows
// of a differing zone can be looked at.
async function liveWithZone({
  zone = 'Europe/Amsterdam', homeyZone = 'Europe/Oslo', name = 'Time zone', options = ZONES, sync = false,
} = {}) {
  const dev = await device({
    settings: {
      host: '192.168.1.50', port: 6053, encryption_key: '', ...(sync === null ? {} : { sync_timezone: sync }),
    },
    before: (d) => { d.homey.clock = { getTimezone: () => homeyZone }; },
  });
  const s = session({ extra: withZone(name, options).extra });
  const select = zoneSelect(s, name, options);
  select.config.optionsList = options;
  dev.links[0].emit('session', s);
  await tick();
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  if (zone !== null) { select.state = { state: zone }; select.emit('state', { state: zone }); }
  await tick();
  return { dev, s, select };
}

test('versions compare by their numbers, and anything else is no version', () => {
  assert.ok(service.compareVersions('1.39.0', '1.38.0') > 0);
  assert.ok(service.compareVersions('1.38.0', '1.38.1') < 0);
  assert.ok(service.compareVersions('1.100', '1.38.5') > 0, 'by number, not as text');
  assert.equal(service.compareVersions('1.38', '1.38.0'), 0);
  for (const bad of [null, undefined, '', 'dev', '1.38.0-beta', {}]) assert.equal(service.compareVersions(bad, '1.38.0'), null);
  assert.equal(service.compareVersions('1.38.0', null), null);
});

test('the name table records the firmware it was made from, and the status says how much of a session it recognized', async () => {
  assert.match(TABLE.firmware.version, /^\d+\.\d+\.\d+$/);
  assert.match(TABLE.firmware.commit, /^[0-9a-f]{7,40}$/);
  const { dev, s } = await live();
  const status = dev.serviceStatus();
  assert.deepEqual(status.match, {
    listed: s.entities.length, matched: s.entities.length, unmatched: 0, duplicates: 0, table: TABLE.firmware.version, newer: false,
  });
  // What the firmware has that this app has no spec for is counted, not hidden.
  const more = await live({ sessionOptions: { extra: [['Sensor', 'Connected since', DEVICES.find((d) => d.group === 'toilet').deviceId], ['Button', 'Demo mode', 0]] } });
  const counted = more.dev.serviceStatus().match;
  assert.deepEqual([counted.listed - counted.matched, counted.unmatched], [2, 2]);
  // A bridge on a later firmware than the table was made for.
  const [major, minor] = TABLE.firmware.version.split('.').map(Number);
  const later = await live({ sessionOptions: { info: { ...INFO, projectVersion: `${major}.${minor + 1}.0` } } });
  assert.equal(later.dev.serviceStatus().match.newer, true);
  const same = await live({ sessionOptions: { info: { ...INFO, projectVersion: TABLE.firmware.version } } });
  assert.equal(same.dev.serviceStatus().match.newer, false);
  const unknown = await live({ sessionOptions: { info: { ...INFO, projectVersion: '' } } });
  assert.equal(unknown.dev.serviceStatus().match.newer, false, 'no version, no claim');
  // Away: nothing to count.
  assert.equal((await device()).serviceStatus().match, null);
  later.dev.links[0].emit('disconnected');
  assert.equal(later.dev.serviceStatus().match, null);
});

test('the time zone select is found by what it offers, whatever the firmware calls it, and only on the ESP itself', async () => {
  const { dev, s, select } = await liveWithZone({ name: 'Tidssone' });
  assert.equal(service.timezoneEntity(s.entities), select);
  assert.deepEqual(dev.serviceStatus().timezone, {
    bridge: 'Europe/Amsterdam', homey: 'Europe/Oslo', differs: true, canSet: true,
  });
  // It has no spec, yet it is not counted among what the app did not recognize.
  assert.equal(dev.serviceStatus().match.unmatched, 0);
  assert.match(dev.logs.join('\n'), /time zone: the bridge lists a time zone select \("Tidssone"/);

  // The same zone: nothing to say or do. No state yet: nothing known.
  assert.deepEqual((await liveWithZone({ zone: 'Europe/Oslo' })).dev.serviceStatus().timezone, {
    bridge: 'Europe/Oslo', homey: 'Europe/Oslo', differs: false, canSet: false,
  });
  assert.deepEqual((await liveWithZone({ zone: null })).dev.serviceStatus().timezone, {
    bridge: null, homey: 'Europe/Oslo', differs: false, canSet: false,
  });
  // Homey's zone is not among the bridge's: it differs, and cannot be set from here.
  assert.deepEqual((await liveWithZone({ homeyZone: 'Asia/Seoul' })).dev.serviceStatus().timezone, {
    bridge: 'Europe/Amsterdam', homey: 'Asia/Seoul', differs: true, canSet: false,
  });

  // Not a select that merely has options, not one on a sub-device, not another class.
  const link = { _command: () => {} };
  const make = (type, deviceId, optionsList) => new BridgeEntity(link, type, { key: 1, name: 'x', deviceId, optionsList });
  assert.equal(service.timezoneEntity([make('Select', 0, ['Soft', 'Medium', 'Hard'])]), null);
  assert.equal(service.timezoneEntity([make('Select', 0, ['UTC', 'Europe/London'])]), null);
  assert.equal(service.timezoneEntity([make('Select', 7, ZONES)]), null);
  assert.equal(service.timezoneEntity([make('Text', 0, ZONES)]), null);
  for (const nothing of [null, undefined, [], [null, {}]]) assert.equal(service.timezoneEntity(nothing), null);
  // An image built without packages/timezone.yaml lists none, and the log says so.
  const { dev: plain } = await live();
  assert.equal(plain.serviceStatus().timezone, null);
  assert.match(plain.logs.join('\n'), /time zone: the bridge lists no time zone select/);
});

test('with the setting off the time zone is only changed on request, to Homey\'s, and refused when the bridge does not offer it', async () => {
  const { dev, s, select } = await liveWithZone();
  assert.deepEqual(s.sent, [], 'a differing zone is shown, and not corrected with the setting off');
  await dev.serviceCommand('timezone');
  assert.deepEqual(s.sent.map((c) => [c.entity, c.fields]), [[select, { state: 'Europe/Oslo' }]]);
  assert.match(dev.logs.join('\n'), /time zone: the bridge was set from Europe\/Amsterdam to Homey's Europe\/Oslo/);

  const other = await liveWithZone({ homeyZone: 'Asia/Seoul' });
  await assert.rejects(other.dev.serviceCommand('timezone'), /error\.bridge\.timezone_not_offered/);
  assert.deepEqual(other.s.sent, []);
  const none = await live();
  await assert.rejects(none.dev.serviceCommand('timezone'), /error\.bridge\.entity_unavailable/);
  // Away: the cause, as for every other command.
  dev.links[0].emit('disconnected');
  await assert.rejects(dev.serviceCommand('timezone'), /error\.bridge\.entity_unavailable/);
  dev.links[0].emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
  await assert.rejects(dev.serviceCommand('timezone'), /error\.bridge\.refused/);
});

// On the first hardware run the test build was on Europe/London in Norway, and the log
// shows "Setting the toilet clock (local time)" after every session of the Geberit app:
// the toilet's clock an hour off. So the app keeps the two equal, unless told not to.
test('the bridge\'s time zone is set to Homey\'s when a session starts, once, by default', async () => {
  const { dev, s, select } = await liveWithZone({ zone: 'Europe/London', sync: null });
  assert.deepEqual(s.sent.map((c) => [c.entity, c.fields]), [[select, { state: 'Europe/Oslo' }]]);
  const set = dev.logs.filter((line) => /time zone: the bridge was on Europe\/London; set to Homey's Europe\/Oslo/.test(line));
  assert.equal(set.length, 1, 'one line in the log');
  assert.match(dev.logs.join('\n'), /the device setting that keeps the two equal is on/);
  // The select answers with its new state: nothing more to do.
  select.state = { state: 'Europe/Oslo' };
  select.emit('state', { state: 'Europe/Oslo' });
  assert.equal(s.sent.length, 1);
  assert.deepEqual(dev.serviceStatus().timezone, {
    bridge: 'Europe/Oslo', homey: 'Europe/Oslo', differs: false, canSet: false,
  });
  // Changed on the bridge's own web page later in the session: left alone until the next one.
  select.state = { state: 'UTC' };
  select.emit('state', { state: 'UTC' });
  assert.equal(s.sent.length, 1);
  assert.deepEqual(dev.errors, []);

  // Explicitly on is the same; equal already is nothing to do and nothing to log.
  const on = await liveWithZone({ zone: 'Europe/London', sync: true });
  assert.deepEqual(on.s.sent.map((c) => c.fields), [{ state: 'Europe/Oslo' }]);
  const equal = await liveWithZone({ zone: 'Europe/Oslo', sync: true });
  assert.deepEqual(equal.s.sent, []);
  assert.doesNotMatch(equal.dev.logs.join('\n'), /time zone: the bridge was on/);
});

test('a time zone the bridge does not offer is logged once and left; so is one that is not known', async () => {
  const { dev, s } = await liveWithZone({ homeyZone: 'Asia/Seoul', sync: true });
  assert.deepEqual(s.sent, []);
  const line = /time zone: the bridge is on Europe\/Amsterdam and does not offer Homey's Asia\/Seoul; left as it is/;
  assert.equal(dev.logs.filter((l) => line.test(l)).length, 1);
  // The next session says nothing new.
  dev.links[0].emit('disconnected');
  const again = session({ extra: withZone().extra });
  const select = zoneSelect(again);
  select.config.optionsList = ZONES;
  dev.links[0].emit('session', again);
  await tick();
  select.state = { state: 'Europe/Amsterdam' };
  select.emit('state', { state: 'Europe/Amsterdam' });
  assert.deepEqual(again.sent, []);
  assert.equal(dev.logs.filter((l) => line.test(l)).length, 1);

  // Homey's own zone unknown, a select that never says where it is, a bridge without one.
  const unknown = await liveWithZone({ homeyZone: null, sync: true });
  assert.deepEqual(unknown.s.sent, []);
  const silent = await liveWithZone({ zone: null, sync: true });
  assert.deepEqual(silent.s.sent, []);
  const none = await live({ options: { settings: { host: '192.168.1.50', port: 6053, encryption_key: '', sync_timezone: true } } });
  assert.deepEqual(none.s.sent, []);
  for (const each of [unknown, silent, none]) assert.deepEqual(each.dev.errors, []);
});

test('the setting is a checkbox that is on by default, in every language, and switching it on acts at once', async () => {
  const setting = bridgeDriver.settings.flatMap((group) => group.children || []).find((child) => child.id === 'sync_timezone');
  assert.deepEqual([setting.type, setting.value], ['checkbox', true]);
  for (const lang of LANGS) {
    assert.ok(setting.label[lang] && setting.hint[lang], lang);
    if (lang !== 'en') {
      assert.notEqual(setting.label[lang], setting.label.en, lang);
      assert.notEqual(setting.hint[lang], setting.hint.en, lang);
    }
    assert.ok(!/\u2014| \u2013 /.test(setting.label[lang] + setting.hint[lang]), `${lang}: a dash`);
  }
  assert.equal(setting.label.en, 'Keep the bridge\'s time zone equal to Homey\'s');
  assert.equal(setting.label.no, 'Hold bridgens tidssone lik Homeys');
  assert.match(setting.hint.en, /The bridge sets the toilet's clock from its own time zone/);

  // Off: a differing zone is left. Switched on with the session running: set right then.
  const { dev, s, select } = await liveWithZone({ zone: 'Europe/London', sync: false });
  assert.deepEqual(s.sent, []);
  assert.match(dev.logs.join('\n'), /the device setting that keeps the two equal is off/);
  const newSettings = { ...dev.settings, sync_timezone: true };
  await dev.onSettings({ newSettings, changedKeys: ['sync_timezone'] });
  dev.settings = newSettings; // Homey stores them once onSettings has returned
  await dev.runTimers(0);
  assert.deepEqual(s.sent.map((c) => [c.entity, c.fields]), [[select, { state: 'Europe/Oslo' }]]);
  assert.equal(dev.links.length, 1, 'no reconnect for it');
  // Switched off again: nothing is sent, and nothing is undone.
  await dev.onSettings({ newSettings: { ...newSettings, sync_timezone: false }, changedKeys: ['sync_timezone'] });
  await dev.runTimers(0);
  assert.equal(s.sent.length, 1);
});

test('restarting the bridge and re-reading the toilet: a Flow card, the status view, and the same checks', async () => {
  const restart = SPECS.find((x) => x.cap === 'aqc_restart');
  assert.deepEqual([restart.kind, restart.flowOnly, restart.bridgeKey, restart.name, groupOf(restart)], ['button', true, 'restart', 'Restart', '']);
  // ESPHome's own button: one English name in every build language.
  assert.equal(TABLE.keys[TABLE.names.Restart], 'restart');
  assert.deepEqual(commandGate(restart), {
    toilet: false, seated: false, maintenance: false, lightState: false,
  });
  const entry = CARDS.find((c) => c.cap === 'aqc_restart');
  assert.deepEqual([entry.id, entry.kind], ['bridge_restart', 'press']);
  const cardDef = app.flow.actions.find((c) => c.id === 'bridge_restart');
  for (const lang of LANGS) {
    assert.ok(cardDef.title[lang] && cardDef.hint[lang], lang);
    assert.equal(cardDef.title[lang], text(lang, 'repair.bridge_status.restart'), `${lang}: the card and the button say the same`);
  }
  assert.equal(cardDef.title.en, 'Restart the bridge');

  const { dev, s } = await live({ toilet: false });
  assert.deepEqual(dev.serviceStatus().actions, { restart: true, refresh: true });
  // Restarting needs no toilet; reading the toilet again does.
  await dev.serviceCommand('restart');
  assert.deepEqual(sent(s), [['Restart', 0, undefined]]);
  await assert.rejects(dev.serviceCommand('refresh'), /error\.bridge\.toilet_not_connected/);
  s.byCap('aqc_toilet_connected').emit('state', state(true));
  await dev.serviceCommand('refresh');
  assert.deepEqual(sent(s), [['Refresh settings', deviceIdOf(spec('aqc_refresh_settings')), undefined]]);
  await assert.rejects(dev.serviceCommand('format'), /Unknown service action format/);
  await assert.rejects(dev.serviceCommand('constructor'), /Unknown service action/);
  assert.match(dev.logs.join('\n'), /the bridge was told to restart/);

  // The repair session: logged by its action, answered with the status.
  const { driver, handlers } = await repairSession(dev);
  const answer = await handlers.service({ action: 'restart' });
  assert.deepEqual(answer, dev.serviceStatus());
  assert.deepEqual(driver.logs, ['repair: service restart']);
  await assert.rejects(handlers.service(null), /Unknown service action/);

  // A firmware image without the button, and a bridge that is away.
  const without = await live({ sessionOptions: { without: ['aqc_restart', 'aqc_refresh_settings'] } });
  assert.deepEqual(without.dev.serviceStatus().actions, { restart: false, refresh: false });
  await assert.rejects(without.dev.serviceCommand('restart'), /error\.bridge\.not_on_toilet/);
  dev.links[0].emit('disconnected');
  assert.deepEqual(dev.serviceStatus().actions, { restart: false, refresh: false });
});

test('the status view: Pairing first and highlighted only when the toilet is away; what the bridge recognized; its time zone; a restart that asks first', async () => {
  let current = statusState();
  const answers = [];
// The data comes out of the view's own context: copied, so it compares as plain data.
  const page = view('error_status', { answer: (event, data) => { answers.push([event, JSON.parse(JSON.stringify(data))]); return current; } });
  const again = async () => { page.$('aqs-refresh').click(); await page.settle(); };
  await page.settle();
  // The order of the onward buttons in the markup, and none of them highlighted.
  const html = fs.readFileSync(path.join(ROOT, 'drivers', 'bridge', 'repair', 'error_status.html'), 'utf8');
  const order = ['aqs-to-pairing', 'aqs-to-users', 'aqs-to-lid'].map((id) => html.indexOf(`id="${id}"`));
  assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2], 'Pairing, Users and profiles, Calibrate lid');
  for (const id of ['to-pairing', 'to-users', 'to-lid']) assert.ok(!/primary/.test(page.$(`aqs-${id}`).className), id);
  assert.equal(page.$('aqs-match').textContent, '287 / 290');
  assert.equal(page.$('aqs-table').textContent, '1.38.0');
  assert.equal(page.$('aqs-newer').hidden, true);
  assert.equal(page.$('aqs-timezone').textContent, 'Europe/Amsterdam');
  assert.deepEqual(['tz-differs', 'tz-not-offered', 'tz-row'].map((id) => page.$(`aqs-${id}`).hidden), [true, true, true]);

  // The bridge does not reach the toilet: Pairing is the thing to do.
  current = statusState({ toiletConnected: false, stale: true });
  await again();
  assert.equal(page.$('aqs-to-pairing').className, 'primary');
  assert.ok(!/primary/.test(page.$('aqs-to-lid').className));
  assert.equal(page.$('aqs-reread').disabled, true, 'nothing to read from');
  assert.equal(page.$('aqs-restart').disabled, false);
  current = statusState();
  await again();
  assert.equal(page.$('aqs-to-pairing').className, '');

  // A newer firmware than the app knows.
  current = statusState({ match: { ...statusState().match, newer: true } });
  await again();
  assert.equal(page.$('aqs-newer').hidden, false);
  assert.equal(page.$('aqs-newer').textContent, text('en', 'repair.bridge_status.newer'));

  // Another time zone than Homey's: said, and set only by the button.
  current = statusState({
    timezone: {
      bridge: 'Europe/Amsterdam', homey: 'America/New_York', differs: true, canSet: true,
    },
  });
  await again();
  assert.deepEqual(['tz-differs', 'tz-not-offered', 'tz-row'].map((id) => page.$(`aqs-${id}`).hidden), [false, true, false]);
  assert.ok(answers.every(([event]) => event === 'getStatus'), 'nothing was sent by itself');
  page.$('aqs-tz-set').click();
  await page.settle();
  assert.deepEqual(answers.at(-1), ['service', { action: 'timezone' }]);
  assert.equal(page.$('aqs-log').textContent, 'Done.');
  current = statusState({
    timezone: {
      bridge: 'Europe/Amsterdam', homey: 'Asia/Seoul', differs: true, canSet: false,
    },
  });
  await again();
  assert.deepEqual(['tz-differs', 'tz-not-offered', 'tz-row'].map((id) => page.$(`aqs-${id}`).hidden), [false, false, true]);
  // No time zone select on this bridge.
  current = statusState({ timezone: null, match: null });
  await again();
  assert.deepEqual(['timezone', 'match', 'table'].map((id) => page.$(`aqs-${id}`).textContent), ['-', '-', '-']);
  assert.deepEqual(['tz-differs', 'tz-not-offered', 'tz-row', 'newer'].map((id) => page.$(`aqs-${id}`).hidden), [true, true, true, true]);

  // Reading the toilet again, and a restart, which asks first and then says what happens.
  current = statusState();
  await again();
  page.$('aqs-reread').click();
  await page.settle();
  assert.deepEqual(answers.at(-1), ['service', { action: 'refresh' }]);
  page.$('aqs-restart').click();
  await page.settle();
  assert.deepEqual(page.confirms, [text('en', 'repair.bridge_status.restart_confirm')]);
  assert.deepEqual(answers.at(-1), ['service', { action: 'restart' }]);
  assert.equal(page.$('aqs-log').textContent, text('en', 'repair.bridge_status.restarting'));
  // The bridge goes away as asked: that reads as reconnecting, not as a lost bridge.
  current = statusState({ reachable: false, toiletConnected: null, stale: true });
  await again();
  assert.equal(page.$('aqs-what').textContent, text('en', 'repair.status.resetting'));

  // An image without the two buttons, and a command the device refuses.
  current = statusState({ actions: { restart: false, refresh: false } });
  await again();
  assert.deepEqual([page.$('aqs-reread').disabled, page.$('aqs-restart').disabled], [true, true]);
  const failing = view('error_status', { answer: (event) => { if (event === 'service') throw new Error('The bridge is not ready yet.'); return statusState(); } });
  await failing.settle();
  failing.$('aqs-reread').click();
  await failing.settle();
  assert.deepEqual([failing.$('aqs-log').textContent, failing.$('aqs-log').className], ['Failed: The bridge is not ready yet.', 'bad']);
  assert.equal(failing.$('aqs-reread').disabled, false, 'it can be tried again');
});

test('the pairing view offers "another toilet": a search that asks first, and rediscovering with a toilet to ask', async () => {
  const setup = (changes = {}, pairing = {}) => ({
    reachable: true,
    toiletConnected: true,
    pairing: {
      canPairToilet: true, canPairRemote: true, remotePairing: false, canUnpairRemote: true, remoteConnected: true, canSearchToilet: true, canRediscover: true, ...pairing,
    },
    ...changes,
  });
  let current = setup();
  const sentByView = [];
  const page = view('pairing', { answer: (event, data) => { if (event === 'setup') sentByView.push(JSON.parse(JSON.stringify(data))); return current; } });
  await page.settle();
  assert.deepEqual([page.$('aqp-search').disabled, page.$('aqp-rediscover').disabled], [false, false]);
  assert.match(page.$('aqp-search').className, /danger/);
  assert.equal(page.$('aqp-remote').textContent, 'Yes');
  page.$('aqp-search').click();
  await page.settle();
  assert.deepEqual(page.confirms, [text('en', 'repair.pairing.search_confirm')]);
  assert.deepEqual(sentByView, [{ action: 'search_toilet' }]);
  // The bridge has let go of the toilet: say what to do, and nothing to rediscover on.
  current = setup({ toiletConnected: false });
  page.intervals[0].fn();
  await page.settle();
  assert.equal(page.$('aqp-log').textContent, text('en', 'repair.pairing.search_started'));
  assert.equal(page.$('aqp-rediscover').disabled, true);
  current = setup();
  page.intervals[0].fn();
  await page.settle();
  page.$('aqp-rediscover').click();
  await page.settle();
  assert.deepEqual(sentByView.at(-1), { action: 'rediscover' });
  // A firmware that lists neither button.
  current = setup({}, { canSearchToilet: false, canRediscover: false });
  page.intervals[0].fn();
  await page.settle();
  assert.deepEqual([page.$('aqp-search').disabled, page.$('aqp-rediscover').disabled], [true, true]);
});

test('the status view tells a fault, no fault, a lost toilet, a lost bridge and "not known yet" apart', async () => {
  let current = statusState();
  const page = view('error_status', { answer: () => current });
  const box = () => [page.$('aqs-status').className, page.$('aqs-code').textContent, page.$('aqs-what').textContent];
  const again = async () => { page.$('aqs-refresh').click(); await page.settle(); };
  await page.settle();
  assert.equal(page.title(), 'Status');
  assert.deepEqual(box(), ['status ok', 'No error', 'The toilet reports no fault.']);
  assert.equal(page.$('aqs-when').textContent, 'Updated 14:03:22');
  assert.deepEqual(['error-text', 'toilet', 'signal', 'model', 'article', 'serial', 'firmware', 'production', 'commissioning', 'health', 'problem', 'maintenance', 'bridge-firmware', 'address']
    .map((id) => page.$(`aqs-${id}`).textContent), [
    'No error', 'Yes', '-61 dBm', 'AquaClean Mera Comfort', '146.21x.xx.1', 'HB1234', 'RS28.0', '11.03.2019', '02.05.2019',
    'OK', 'No', 'No', '1.38.0, ESPHome 2025.11.0', '192.168.1.50',
  ]);
  assert.equal(page.$('aqs-to-lid').hidden, false);

  current = statusState({
    present: true, code: 0x040B, hex: '040B', description: 'Spray arm drive: position lost', codeKnown: true, errorText: 'Error code 040B (Shower unit)',
  });
  await again();
  assert.deepEqual(box(), ['status fault', '040B', 'Spray arm drive: position lost']);
  assert.equal(page.$('aqs-error-text').textContent, 'Error code 040B (Shower unit)');

  // A code this app does not know: the firmware's words, and whom to quote it to.
  current = statusState({
    present: true, code: 0x0FEE, hex: '0FEE', description: 'Error code 0FEE (Interface)', codeKnown: false, errorText: 'Error code 0FEE (Interface)',
  });
  await again();
  assert.deepEqual(box(), ['status fault', '0FEE', 'Error code 0FEE (Interface) Unknown code. Quote it to Geberit service.']);
  current = statusState({ present: true, errorText: null });
  await again();
  assert.deepEqual(box(), ['status fault', 'Fault reported', 'Unknown code. Quote it to Geberit service.']);

  current = statusState({ toiletConnected: false, stale: true });
  await again();
  assert.deepEqual(box().slice(0, 2), ['status unknown', 'No connection to the toilet']);
  assert.equal(page.$('aqs-toilet').textContent, 'No');

  current = statusState({ known: false, present: null, toiletConnected: null });
  await again();
  assert.deepEqual(box(), ['status unknown', '-', 'The bridge has not reported the status of the toilet yet.']);
  assert.equal(page.$('aqs-toilet').textContent, 'Unknown');

  current = statusState({
    reachable: false, cause: 'Nothing answers at 192.168.1.50.', toiletConnected: null, stale: true, maintenance: null, lid: null, updatedAt: null,
  });
  await again();
  assert.deepEqual(box(), ['status unknown', 'No connection to the bridge',
    'Nothing answers at 192.168.1.50. This is not the same as "no error". The status below may be out of date.']);
  assert.equal(page.$('aqs-when').textContent, '');
  assert.equal(page.$('aqs-toilet').textContent, '-');
  assert.equal(page.$('aqs-maintenance').textContent, '-');
  assert.equal(page.$('aqs-model').textContent, 'AquaClean Mera Comfort', 'the last known identity stays readable');
  assert.equal(page.$('aqs-to-lid').hidden, false, 'not known: the lid view is still offered');

  // A toilet without a motorised lid has nothing to calibrate.
  current = statusState({ lid: false });
  await again();
  assert.equal(page.$('aqs-to-lid').hidden, true);

  // The other views are reached from here.
  for (const id of ['to-users', 'to-pairing']) page.$(`aqs-${id}`).click();
  current = statusState();
  await again();
  page.$('aqs-to-lid').click();
  assert.deepEqual(page.shown, ['users', 'pairing', 'calibrate_lid']);
  assert.ok(page.calls.every(([event]) => event === 'getStatus'));
});

test('the status view says "reconnecting" while the bridge is away after Reconnect, and survives a failing handler', async () => {
  let current = statusState();
  let fail = false;
  const page = view('error_status', {
    lang: 'de',
    answer: () => { if (fail) throw new Error('boom'); return current; },
  });
  await page.settle();
  current = statusState({ reachable: false, toiletConnected: null, stale: true });
  page.$('aqs-reset').click();
  assert.equal(page.$('aqs-reset').disabled, true);
  await page.settle();
  assert.equal(page.calls.at(-1)[0], 'reconnect');
  assert.equal(page.$('aqs-what').textContent, text('de', 'repair.status.resetting'), 'not "no connection" while the reconnect is under way');
  // The regular asking brings the status when the bridge is back.
  current = statusState();
  assert.equal(page.intervals.length, 1);
  page.intervals[0].fn();
  await page.settle();
  assert.equal(page.$('aqs-code').textContent, text('de', 'repair.status.ok'));

  fail = true;
  page.$('aqs-refresh').click();
  await page.settle();
  assert.equal(page.$('aqs-status').className, 'status unknown');
  assert.equal(page.$('aqs-what').textContent, text('de', 'repair.setup.failed'));
  assert.equal(page.$('aqs-refresh').disabled, false);
});

test('both views read in all 13 languages and fall back to English when the translation fails', async () => {
  for (const name of ['error_status', 'calibrate_lid']) {
    for (const lang of LANGS) {
      const page = view(name, { lang, answer: () => (name === 'error_status' ? statusState() : lidState()) });
      // Translated as the view opens, before the first answer fills anything in.
      assert.ok(page.translated.length > 12, name);
      for (const element of page.translated) {
        assert.equal(element.textContent, text(lang, element.key), `${name} ${lang}: ${element.key}`);
      }
      await page.settle();
      assert.equal(page.title(), text(lang, name === 'error_status' ? 'repair.status.title' : 'repair.lid.title'));
    }
    const broken = view(name, { broken: true, answer: () => (name === 'error_status' ? statusState() : lidState()) });
    for (const element of broken.translated) assert.equal(element.textContent, text('en', element.key), `${name}: markup of ${element.key}`);
    await broken.settle();
    assert.equal(broken.title(), text('en', name === 'error_status' ? 'repair.status.title' : 'repair.lid.title'));
  }
  const broken = view('error_status', { broken: true, answer: () => statusState() });
  await broken.settle();
  assert.equal(broken.$('aqs-code').textContent, 'No error');
});

// --- locales and documentation ------------------------------------------------------------------

test('the new texts exist in all 13 languages, translated, with the names of the buttons they point at', () => {
  const flat = (object, prefix = '') => Object.entries(object).flatMap(([key, value]) => (value && typeof value === 'object' ? flat(value, `${prefix}${key}.`) : [`${prefix}${key}`]));
  const keys = [
    'error.bridge.lid_not_started', 'error.bridge.lid_angle_open', 'error.bridge.lid_seated', 'warning.bridge.lid_unsaved',
    ...flat(LOCALE.en.repair.bridge_status, 'repair.bridge_status.'), ...flat(LOCALE.en.repair.lid, 'repair.lid.'),
  ];
  // 44 of the status view and its messages, 11 of the lid view, and since 1.16.2 the
  // two texts that say how physical maintenance is switched on at the toilet.
  assert.equal(keys.length, 44 + 11 + 2);
  // Short labels that are the same word in several languages ("Bridge", "Toilet", "WC").
  const mayEqualEnglish = (value) => value.length < 30;
  for (const key of keys) {
    for (const lang of LANGS) {
      const value = text(lang, key);
      assert.equal(typeof value, 'string', `${lang}: ${key}`);
      assert.ok(value.trim(), `${lang}: ${key} is empty`);
      assert.ok(!/\u2014| \u2013 /.test(value), `${lang}: ${key} has a dash`);
      assert.ok(!/[{}%]/.test(value), `${lang}: ${key} has a placeholder left`);
      if (lang !== 'en' && !mayEqualEnglish(text('en', key))) assert.notEqual(value, text('en', key), `${lang}: ${key} is still English`);
    }
  }
  for (const lang of LANGS) {
    for (const block of ['bridge_status', 'lid']) {
      assert.deepEqual(Object.keys(LOCALE[lang].repair[block]).sort(), Object.keys(LOCALE.en.repair[block]).sort(), `${lang}: repair.${block}`);
    }
    // The texts name the button to press and the view to open as the views label them.
    assert.ok(text(lang, 'repair.lid.still_open').includes(text(lang, 'repair.calibrate.save')), `${lang}: the save button`);
    assert.ok(text(lang, 'warning.bridge.lid_unsaved').includes(text(lang, 'repair.lid.title')), `${lang}: the view`);
    for (const word of [text(lang, 'repair.lid.angle_up'), text(lang, 'repair.lid.angle_down')]) {
      assert.ok(text(lang, 'repair.lid.angle_started').includes(word), `${lang}: ${word}`);
    }
    assert.ok(text(lang, 'repair.lid.gate_how').includes('/maintenance') && text(lang, 'repair.lid.gate_how').includes('maintenance_disclaimer_accepted'), lang);
    // The same words as the capability titles for the same things.
    assert.equal(text(lang, 'repair.bridge_status.health'), app.capabilities.aqc_bridge_health.title[lang]);
    assert.equal(text(lang, 'repair.bridge_status.article'), app.capabilities.aqc_article.title[lang]);
    assert.equal(text(lang, 'repair.bridge_status.problem'), app.capabilities.aqc_bridge_problem.title[lang]);
    assert.equal(text(lang, 'repair.bridge_status.production'), app.capabilities.aqc_production_date.title[lang]);
    assert.equal(text(lang, 'repair.bridge_status.commissioning'), app.capabilities.aqc_commissioning_date.title[lang]);
    // The two connections the Status, Pairing and lid views show, as their tiles name them.
    assert.equal(text(lang, 'repair.pairing.toilet_connected'), app.capabilities.aqc_toilet_connected.title[lang]);
    assert.equal(text(lang, 'repair.pairing.remote_connected'), app.capabilities.aqc_remote_connected.title[lang]);
    // And the hint of "The bridge is reachable" quotes the first by that same title.
    assert.ok(app.flow.conditions.find((c) => c.id === 'bridge_reachable').hint[lang].includes(app.capabilities.aqc_toilet_connected.title[lang]), `${lang}: the hint names the tile`);
  }
});

test('the documentation describes the status and the lid routines, and no longer says the lid is not offered', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const firmware = fs.readFileSync(path.join(ROOT, 'firmware', 'README.md'), 'utf8');
  for (const doc of [readme, firmware]) {
    assert.match(doc, /Status and lid calibration/);
    assert.match(doc, /Calibrate lid/);
    assert.ok(!/Not (offered|mapped)[^.]*lid/i.test(doc.replace(/\s+/g, ' ')), 'the lid routines are offered now');
  }
  assert.match(readme, /Homey refuses to start a lid routine while the seat is\s+occupied/);
  assert.match(readme, /have not been\s+run against a real toilet/);
  assert.match(firmware, /Adjust lid opening angle/);
});

// --- 1.16.2: leaving maintenance, and how it is switched on at the toilet -----------------------

test('"Exit maintenance" presses the button of a firmware that has one, and switches the maintenance switch off on any other', async () => {
  // barloew's firmware: the maintenance switch, which can only be switched off.
  const plain = await live();
  assert.equal(plain.dev.serviceStatus().canExitMaintenance, true);
  assert.equal(plain.dev.lidOverview().canExitMaintenance, true);
  assert.equal(await plain.dev.endMaintenance(), true);
  assert.deepEqual(sent(plain.s), [['Physical maintenance', deviceIdOf(spec('aqc_maintenance_mode')), false]]);
  assert.match(plain.dev.logs.join('\n'), /maintenance: switched the bridge's maintenance switch off/);
  const off = await live({ maintenance: false });
  assert.equal(off.dev.serviceStatus().canExitMaintenance, false);
  assert.equal(off.dev.lidOverview().canExitMaintenance, false);

  // One of the owner's own builds: the button, and not the switch. An opening angle
  // that is open is saved first, as before.
  const own = await live({ ownBuild: true });
  const exit = spec('aqc_maintenance_exit');
  assert.deepEqual([exit.kind, exit.flowOnly, exit.noCards, exit.name], ['button', true, true, 'Exit maintenance']);
  assert.ok(own.s.byCap('aqc_maintenance_exit'), 'the session lists the button');
  await own.dev.lidCommand('start');
  sent(own.s);
  assert.equal(await own.dev.endMaintenance(), true);
  assert.deepEqual(sent(own.s), [
    ['Save lid opening angle', MAINTENANCE_DEVICE, undefined],
    ['Exit maintenance', deviceIdOf(exit), undefined],
  ]);
  assert.match(own.dev.logs.join('\n'), /maintenance: pressed the bridge's "Exit maintenance" button/);
  // Such a firmware may list the button while its switch is not listed: it can be pressed.
  const bare = await live({ ownBuild: true, maintenance: false });
  assert.equal(bare.dev.serviceStatus().maintenance, false);
  assert.equal(bare.dev.serviceStatus().canExitMaintenance, true);
  await bare.dev.endMaintenance();
  assert.deepEqual(sent(bare.s), [['Exit maintenance', deviceIdOf(exit), undefined]]);
  // Away: nothing to leave, and nothing claimed.
  own.dev.links[0].emit('disconnected');
  await tick();
  assert.equal(own.dev.serviceStatus().canExitMaintenance, false);
  assert.equal(own.dev.lidOverview().canExitMaintenance, false);
  await assert.rejects(own.dev.endMaintenance(), /error\.bridge\./);
  for (const each of [plain, off, own, bare]) assert.deepEqual(each.dev.errors, []);
});

test('the status view can leave maintenance too: the same command, through the repair session', async () => {
  const { dev, s } = await live();
  const { driver, handlers } = await repairSession(dev);
  const answer = await handlers.service({ action: 'exit_maintenance' });
  assert.deepEqual(sent(s), [['Physical maintenance', 0, false]]);
  assert.deepEqual(answer, dev.serviceStatus());
  assert.deepEqual(driver.logs, ['repair: service exit_maintenance']);
  assert.equal(await dev.serviceCommand('exit_maintenance'), true);

  // The view: the button is there, greyed out until maintenance is on, and says what happened.
  let current = statusState();
  const calls = [];
  const page = view('error_status', { answer: (event, data) => { calls.push([event, JSON.parse(JSON.stringify(data))]); return current; } });
  await page.settle();
  const button = page.$('aqs-exit-maintenance');
  assert.equal(button.textContent, 'Exit maintenance');
  assert.equal(button.disabled, true);
  button.click();
  assert.deepEqual(calls.filter(([event]) => event === 'service'), [], 'a disabled button sends nothing');
  current = statusState({ maintenance: true, canExitMaintenance: true });
  page.$('aqs-refresh').click();
  await page.settle();
  assert.equal(button.disabled, false);
  current = statusState();
  button.click();
  await page.settle();
  assert.deepEqual(calls.filter(([event]) => event === 'service'), [['service', { action: 'exit_maintenance' }]]);
  assert.equal(page.$('aqs-log').textContent, 'Physical maintenance is switched off.');
  assert.equal(button.disabled, true);

  // The lid view's button is the same one, by the same name.
  const lidPage = view('calibrate_lid', { lang: 'no', answer: () => lidState() });
  await lidPage.settle();
  assert.equal(lidPage.$('aql-maintenance-off').textContent, 'Avslutt vedlikehold');
  assert.equal(lidPage.$('aql-maintenance-off').disabled, false);
  // A firmware whose button is listed while maintenance reads "off": it can still be pressed.
  const bare = view('calibrate_lid', { answer: () => lidState({ maintenance: false, steps: NO_STEPS, canExitMaintenance: true }) });
  await bare.settle();
  assert.equal(bare.$('aql-maintenance-off').disabled, false);
});

test('both maintenance views say how maintenance is switched on at the toilet, per firmware, in 13 languages', () => {
  const lidView = fs.readFileSync(path.join(ROOT, 'drivers', 'bridge', 'repair', 'calibrate_lid.html'), 'utf8');
  const statusView = fs.readFileSync(path.join(ROOT, 'drivers', 'bridge', 'repair', 'error_status.html'), 'utf8');
  for (const html of [lidView, statusView]) {
    for (const key of ['repair.lid.unlock_key', 'repair.lid.unlock_arrow', 'repair.lid.maintenance_off']) {
      assert.ok(html.includes(`data-i18n="${key}"`), key);
    }
  }
  // In the lid view it is part of "first: switch maintenance on", after the consent.
  const gate = lidView.slice(lidView.indexOf('id="aql-gate"'), lidView.indexOf('id="aql-no-lid"'));
  assert.ok(gate.indexOf('repair.lid.gate_how') < gate.indexOf('repair.lid.unlock_key') && gate.indexOf('repair.lid.unlock_key') < gate.indexOf('repair.lid.unlock_arrow'));
  assert.equal(text('en', 'repair.lid.maintenance_off'), 'Exit maintenance');
  assert.equal(text('no', 'repair.lid.maintenance_off'), 'Avslutt vedlikehold');
  assert.match(text('en', 'repair.lid.unlock_key'), /^With the firmware of the project barloew\/geberit-aquaclean-bridge-for-esp, .*long press of the maintenance key.*Sela has that key.*Mera Comfort does not/);
  assert.match(text('en', 'repair.lid.unlock_arrow'), /1\.38\.0-mera3 and later.*down arrow on the back of the remote control for three seconds/);
  assert.match(text('no', 'repair.lid.unlock_arrow'), /pil ned på baksiden av fjernkontrollen i tre sekunder/);
  for (const lang of LANGS) {
    // The firmware's project, the two models and the build are named as they are in every language.
    const key = text(lang, 'repair.lid.unlock_key');
    for (const word of ['barloew/geberit-aquaclean-bridge-for-esp', 'Sela', 'Mera Comfort']) assert.ok(key.includes(word), `${lang}: ${word}`);
    const arrow = text(lang, 'repair.lid.unlock_arrow');
    for (const word of ['Mera Comfort', '1.38.0-mera3']) assert.ok(arrow.includes(word), `${lang}: ${word}`);
    assert.match(arrow, lang === 'ko' ? /3초/ : /\S/, lang);
    if (lang !== 'en') assert.notEqual(text(lang, 'repair.lid.maintenance_off'), 'Exit maintenance', lang);
  }
});
