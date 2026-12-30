'use strict';

// What the ESPHome proxy device type gained from the toilet's own data: the
// problem alarm, the descaling countdown and arm cleaning status, the lifetime
// usage counters, the settings of the visit in progress, and the two newer
// device settings.
//
// Three of those lean on requests this app has not yet seen a real toilet
// answer (0x49, 0x07 and the common settings 0x00 and 0x05). The tests below
// pin the two promises that make it safe to ship them anyway: a toilet that
// refuses, stays silent or answers something else costs nothing that worked
// before, and a device that is already paired keeps its capability order, and
// with it its Insights history.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const originalLoad = Module._load;
Module._load = function loadWithHomeyMock(request, parent, isMain) {
  if (request === 'homey') return { App: class App {}, Device: class Device {} };
  return originalLoad.call(this, request, parent, isMain);
};
const MeraComfortDevice = require('../drivers/mera_comfort/device');
const { SHARED_CAPABILITIES, MODEL_TILES, SWITCH_ORDER } = require('../drivers/mera_comfort/tiles');
const GeberitAquaCleanApp = require('../app');
Module._load = originalLoad;

const {
  AquaCleanProtocol,
  COMMON_SETTINGS,
  MESSAGE_ID_RESPONSE,
  PROFILE_SETTINGS,
  SESSION_SETTINGS,
  STATISTIC_COUNTERS,
  buildControlFrame,
  buildCrcMessage,
  buildLegacyFrames,
  decodeSettingValue,
  decodeStatisticCounter,
  parseCrcMessage
} = require('../lib/aquaclean-protocol');

const ROOT = path.join(__dirname, '..');
const LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];
const P = MeraComfortDevice.prototype;
const appJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
const driver = appJson.drivers.find(item => item.id === 'mera_comfort');
const locale = lang => JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', `${lang}.json`), 'utf8'));

// The driver's capability list as it was before this batch. Homey rebuilds a
// device whose order differs from the manifest and deletes its Insights
// history while doing so, so this list may only ever grow at the end.
const CAPABILITIES_BEFORE = [
  'aquaclean_button_anal_shower', 'aquaclean_button_lady_shower', 'aquaclean_button_dryer',
  'aquaclean_button_stop', 'aquaclean_button_lid', 'aquaclean_button_refresh_status', 'aquaclean_user_sitting',
  'aquaclean_anal_shower_running', 'aquaclean_lady_shower_running',
  'aquaclean_odour_extraction_running', 'aquaclean_descaling_state', 'aquaclean_dryer_running',
  'aquaclean_days_until_descaling', 'aquaclean_days_until_filter', 'aquaclean_signal_strength',
  'aquaclean_connection_state', 'aquaclean_last_status_update', 'aquaclean_connection_error',
  'aquaclean_last_setting_write', 'aquaclean_error_code',
  'aquaclean_error_text', 'measure_aquaclean_sitting_duration', 'aquaclean_visits_today',
  'aquaclean_anal_today', 'aquaclean_lady_today', 'aquaclean_dryer_today', 'aquaclean_odour_today',
  'aquaclean_visits_total', 'aquaclean_anal_total', 'aquaclean_lady_total',
  'aquaclean_dryer_total', 'aquaclean_odour_total'
];
const CAPABILITIES_APPENDED = [
  'alarm_problem', 'aquaclean_descaling_time_left', 'aquaclean_service_state',
  // Fix round 2, after the three above: appended once more, at the very end.
  'aquaclean_days_until_shower_lock',
  // The date of the last arm cleaning.
  'aquaclean_last_arm_cleaning',
  // The temperature of the proxy's ESP32.
  'aquaclean_chip_temperature',
  // The tiles of tiles.js (test/proxy-tiles.test.js).
  ...SHARED_CAPABILITIES
];

// ---------------------------------------------------------------------------
// A toilet on the other end of the protocol. `answer` decides per request:
// { result }, { status }, { silent: true } or { result, afterMs }.

const NOTIFY_UUIDS = ['a5', 'a6', 'a7', 'a8'];

const responseFrames = ({ context, procedure, result = Buffer.alloc(0), status = 0 }) => {
  const body = Buffer.concat([
    Buffer.from([status, 0x01, context, procedure, result.length]),
    result
  ]);
  return buildLegacyFrames(buildCrcMessage(MESSAGE_ID_RESPONSE, 0x00, body));
};

const makeToilet = (answer, options = {}) => {
  const requests = [];
  let pending = null;
  const toilet = { requests, protocol: null };

  const deliver = async frames => {
    for (let index = 0; index < frames.length; index += 1) {
      await toilet.protocol.queueNotification(NOTIFY_UUIDS[index % 4], frames[index]);
    }
  };

  const receive = async frame => {
    const isFirst = (frame[0] & 0x01) !== 0;
    const index = (frame[0] >> 1) & 0x03;
    if (isFirst) {
      pending = { expected: index + 1, chunks: new Map([[0, Buffer.from(frame.subarray(1))]]), bitmap: Buffer.alloc(8) };
      pending.bitmap[0] = 0x01;
    } else {
      pending.chunks.set(index, Buffer.from(frame.subarray(1)));
      pending.bitmap[0] |= 1 << index;
    }
    await toilet.protocol.queueNotification('a5', buildControlFrame(pending.bitmap));
    if (pending.chunks.size !== pending.expected) return;

    const chunks = [];
    for (let i = 0; i < pending.expected; i += 1) chunks.push(pending.chunks.get(i));
    pending = null;
    const message = parseCrcMessage(Buffer.concat(chunks));
    const [, context, procedure, length] = message.body;
    const request = { context, procedure, args: [...message.body.subarray(4, 4 + length)] };
    requests.push(request);

    const reply = answer(request) || {};
    if (reply.silent) return;
    const frames = responseFrames({ context, procedure, result: reply.result, status: reply.status });
    if (reply.afterMs) {
      setTimeout(() => { deliver(frames).catch(() => {}); }, reply.afterMs);
      return;
    }
    await deliver(frames);
  };

  toilet.protocol = new AquaCleanProtocol({
    writePrimary: async frame => {
      // Acknowledgements of the toilet's own answers are not requests.
      if (((frame[0] >> 5) & 0x07) === 3) return;
      await receive(frame);
    },
    writeContinuation: frame => receive(frame),
    responseTimeoutMs: options.responseTimeoutMs || 1000,
    ackTimeoutMs: 1000
  });
  return toilet;
};

const le32 = value => { const b = Buffer.alloc(4); b.writeUInt32LE(value); return b; };
const le16 = value => { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b; };
const systemState = values => {
  const result = Buffer.alloc(1 + (values.length * 5));
  result[0] = values.length;
  values.forEach((value, index) => { result.writeUInt32LE(value, 2 + (index * 5)); });
  return result;
};

// ---------------------------------------------------------------------------
// Protocol: the three requests taken from the bridge firmware's source.

test('a statistics counter is asked for by index and read as a 32-bit number', async () => {
  const toilet = makeToilet(({ procedure, args }) => (
    procedure === 0x49 ? { result: le32(70000 + args[0]) } : {}
  ));

  const answer = await toilet.protocol.getStatisticCounter(STATISTIC_COUNTERS.USERS);
  assert.deepEqual(toilet.requests, [{ context: 0x01, procedure: 0x49, args: [18] }]);
  assert.equal(answer.value, 70018);
  assert.equal(answer.hex, le32(70018).toString('hex'), 'the raw answer travels along for the log');

  // The indices the bridge firmware names, restated: a renumbering here would
  // silently count showers as visits.
  assert.deepEqual(STATISTIC_COUNTERS, {
    SHOWER: 3, LADY_SHOWER: 6, DRYER: 12, ODOUR_EXTRACTION: 13, ARM_CLEANINGS: 17, USERS: 18
  });
});

test('a statistics answer of the wrong length is refused, not read as zero', async () => {
  assert.equal(decodeStatisticCounter(Buffer.from([0x39, 0x05, 0x00, 0x00])), 1337);
  assert.equal(decodeStatisticCounter(Buffer.from([1, 0, 0, 0, 9, 9])), 1,
    'extra bytes after the counter are tolerated, as the firmware tolerates them');
  for (const short of [Buffer.alloc(0), Buffer.from([1]), Buffer.from([1, 2, 3])]) {
    assert.throws(() => decodeStatisticCounter(short),
      error => error.code === 'AQUACLEAN_UNEXPECTED_ANSWER');
  }

  const toilet = makeToilet(() => ({ result: Buffer.from([7, 0]) }));
  await assert.rejects(
    () => toilet.protocol.getStatisticCounter(3),
    error => error.code === 'AQUACLEAN_UNEXPECTED_ANSWER',
  );
  await assert.rejects(() => toilet.protocol.getStatisticCounter(26), RangeError);
  await assert.rejects(() => toilet.protocol.getStatisticCounter(-1), RangeError);
});

test('a session setting is read with 0x07 and written with 0x08, without a profile id', async () => {
  const toilet = makeToilet(({ procedure }) => (procedure === 0x07 ? { result: le16(3) } : {}));

  assert.equal(await toilet.protocol.getSessionSetting(SESSION_SETTINGS.ANAL_SHOWER_PRESSURE.id), 3);
  await toilet.protocol.setSessionSetting(SESSION_SETTINGS.WC_SEAT_HEAT.id, 5);

  assert.deepEqual(toilet.requests, [
    { context: 0x01, procedure: 0x07, args: [2] },
    // id, then the value little-endian: the layout confirmed on a Mera Comfort.
    { context: 0x01, procedure: 0x08, args: [7, 5, 0] }
  ]);
  // Same ids and ranges as the stored profile settings.
  assert.equal(SESSION_SETTINGS, PROFILE_SETTINGS);
});

test('a session value may come as one byte or two, never as none', () => {
  assert.equal(decodeSettingValue(Buffer.from([1, 0]), 'x'), 1, 'the answer seen on the toilet');
  assert.equal(decodeSettingValue(Buffer.from([4]), 'x'), 4);
  assert.equal(decodeSettingValue(Buffer.from([0x2c, 0x01]), 'x'), 300);
  assert.throws(() => decodeSettingValue(Buffer.alloc(0), 'x'),
    error => error.code === 'AQUACLEAN_UNEXPECTED_ANSWER');
});

test('a request can wait less than the default, and says what it waited for', async () => {
  const toilet = makeToilet(() => ({ silent: true }), { responseTimeoutMs: 5000 });
  const startedAt = Date.now();
  await assert.rejects(
    () => toilet.protocol.getStatisticCounter(3, { timeoutMs: 40 }),
    error => error.code === 'AQUACLEAN_TIMEOUT' && error.phase === 'response'
      && /40 ms/.test(error.message),
  );
  assert.ok(Date.now() - startedAt < 1000, 'the short time-out applies, not the five seconds');

  // A write that never completes is a link problem, and must not be mistaken
  // for a toilet that does not know the request.
  const stalled = new AquaCleanProtocol({
    writePrimary: () => new Promise(() => {}),
    writeContinuation: async () => {},
    writeTimeoutMs: 20
  });
  await assert.rejects(
    () => stalled.getStatisticCounter(3, { timeoutMs: 40 }),
    error => error.code === 'AQUACLEAN_TIMEOUT' && error.phase === 'write',
  );
});

test('a late refusal of a timed-out request does not fail the next request', async () => {
  const toilet = makeToilet(({ procedure }) => {
    if (procedure === 0x49) return { status: 0x80, afterMs: 60 };
    if (procedure === 0x0d) return { result: systemState([1]), afterMs: 120 };
    return {};
  });

  await assert.rejects(
    () => toilet.protocol.getStatisticCounter(3, { timeoutMs: 20 }),
    error => error.code === 'AQUACLEAN_TIMEOUT',
  );
  // The refusal of 0x49 lands while this status read is waiting.
  const { state } = await toilet.protocol.getSystemState([0]);
  assert.equal(state.userIsSitting, true);
});

test('a refusal of the request that is waiting still fails it', async () => {
  const toilet = makeToilet(() => ({ status: 0x80 }));
  await assert.rejects(
    () => toilet.protocol.getCommonSetting(0),
    error => error.code === 'AQUACLEAN_PROCEDURE' && /0x80/.test(error.message),
  );
});

test('the newer device settings carry the firmware ids and are marked unprobed', () => {
  assert.deepEqual(COMMON_SETTINGS.DEMO_MODE, { id: 9, min: 0, max: 1, unprobed: true });
  assert.deepEqual(COMMON_SETTINGS.WATER_HARDNESS, { id: 0, min: 0, max: 2, unprobed: true });
  assert.deepEqual(COMMON_SETTINGS.ODOUR_EXTRACTION_RUN_ON, { id: 5, min: 0, max: 1, unprobed: true });
  // Everything measured on the toilet stays as it was.
  for (const name of ['ORIENTATION_LIGHT_BRIGHTNESS', 'ORIENTATION_LIGHT_COLOUR',
    'ORIENTATION_LIGHT_MODE', 'LID_SENSOR_RANGE', 'LID_AUTO_OPEN', 'LID_AUTO_CLOSE']) {
    assert.equal(COMMON_SETTINGS[name].unprobed, undefined, name);
  }
});

// ---------------------------------------------------------------------------
// A device with real methods and recorded side effects.

const makeDevice = ({ capabilities = [], values = {}, settings = {}, store = {} } = {}) => {
  const caps = new Map(capabilities.map(id => [id, values[id] === undefined ? null : values[id]]));
  const device = Object.create(P);
  Object.assign(device, {
    caps,
    store: { ...store },
    settings: { ...settings },
    writes: [],
    triggers: [],
    logs: [],
    errors: [],
    _language: 'en',
    _timeZone: 'Europe/Oslo',
    _optionalReads: null,
    _lastFullStatusAt: 0,
    _lastStatisticsReadAt: 0,
    _lastStatisticsAttemptAt: 0,
    _statisticsDue: true,
    _statisticsLogged: false,
    _optimisticStateUntil: new Map(),
    homey: {
      __: key => key,
      flow: {
        getDeviceTriggerCard: id => ({
          trigger: async (target, tokens, state) => { device.triggers.push({ id, tokens, state }); }
        })
      },
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: timer => clearTimeout(timer)
    },
    hasCapability: id => caps.has(id),
    getCapabilityValue: id => caps.get(id),
    setCapabilityValue: async (id, value) => { device.writes.push({ id, value }); caps.set(id, value); },
    getStoreValue: key => device.store[key],
    setStoreValue: async (key, value) => { device.store[key] = JSON.parse(JSON.stringify(value)); },
    getSetting: id => device.settings[id],
    setSettings: async update => { Object.assign(device.settings, update); },
    log: (...args) => { device.logs.push(args); },
    error: (...args) => { device.errors.push(args); }
  });
  return device;
};

const fullState = overrides => ({
  parameters: {},
  userIsSitting: false,
  analShowerIsRunning: false,
  ladyShowerIsRunning: false,
  dryerIsRunning: false,
  descalingState: 0,
  descalingDurationMinutes: 0,
  lastErrorCode: 0,
  serviceState: 0,
  ...overrides
});

// ---------------------------------------------------------------------------
// Rank 32: the problem alarm.

test('the problem alarm follows the fault code, and only a read that carried it', async () => {
  const device = makeDevice({
    capabilities: ['aquaclean_error_code', 'aquaclean_error_text', 'alarm_problem'],
    values: { aquaclean_error_code: 0, aquaclean_error_text: 'No error' }
  });
  device.applyAutomaticOdourState = async () => {};

  await P.applySystemState.call(device, fullState({ lastErrorCode: 0 }));
  assert.equal(device.caps.get('alarm_problem'), false, 'no fault is a reading too');

  await P.applySystemState.call(device, fullState({ lastErrorCode: 1035 }));
  assert.equal(device.caps.get('alarm_problem'), true);

  // The live poll carries parameters 0-3 only: neither raised nor cleared.
  await P.applySystemState.call(device, fullState({ lastErrorCode: undefined }));
  assert.equal(device.caps.get('alarm_problem'), true);

  await P.applySystemState.call(device, fullState({ lastErrorCode: 0 }));
  assert.equal(device.caps.get('alarm_problem'), false);
  assert.deepEqual(
    device.writes.filter(write => write.id === 'alarm_problem').map(write => write.value),
    [false, true, false],
    'one write per real change, so the alarm cards fire once each',
  );
});

test('a device that just gained the alarm gets it from the code it already knows', async () => {
  const faulty = makeDevice({
    capabilities: ['aquaclean_error_code', 'alarm_problem'],
    values: { aquaclean_error_code: 1035 }
  });
  await P.syncProblemAlarm.call(faulty);
  assert.equal(faulty.caps.get('alarm_problem'), true);

  const healthy = makeDevice({
    capabilities: ['aquaclean_error_code', 'alarm_problem'],
    values: { aquaclean_error_code: 0 }
  });
  await P.syncProblemAlarm.call(healthy);
  assert.equal(healthy.caps.get('alarm_problem'), false);

  // No code yet: "unknown" must not be shown as "no problem".
  const unknown = makeDevice({ capabilities: ['aquaclean_error_code', 'alarm_problem'] });
  await P.syncProblemAlarm.call(unknown);
  assert.equal(unknown.caps.get('alarm_problem'), null);

  // A value already there belongs to the status reads, not to the start-up fill.
  const set = makeDevice({
    capabilities: ['aquaclean_error_code', 'alarm_problem'],
    values: { aquaclean_error_code: 1035, alarm_problem: false }
  });
  await P.syncProblemAlarm.call(set);
  assert.deepEqual(set.writes, []);
});

// ---------------------------------------------------------------------------
// Rank 33: descaling time left and arm cleaning status.

test('descaling minutes and arm cleaning status reach the device page and the Flows', async () => {
  const device = makeDevice({
    capabilities: ['aquaclean_descaling_time_left', 'aquaclean_service_state'],
    values: { aquaclean_descaling_time_left: 0, aquaclean_service_state: 'ok' }
  });
  device.applyAutomaticOdourState = async () => {};

  await P.applySystemState.call(device, fullState({ descalingDurationMinutes: 25, serviceState: 1 }));
  assert.equal(device.caps.get('aquaclean_descaling_time_left'), 25);
  assert.equal(device.caps.get('aquaclean_service_state'), 'shower_arm');
  assert.deepEqual(device.triggers, [
    { id: 'aquaclean_descaling_time_left_changed', tokens: { minutes: 25 }, state: {} },
    { id: 'aquaclean_service_state_changed', tokens: { state: 'service_state.shower_arm' }, state: {} }
  ]);

  // Unchanged values write nothing and fire nothing.
  await P.applySystemState.call(device, fullState({ descalingDurationMinutes: 25, serviceState: 1 }));
  assert.equal(device.triggers.length, 2);

  for (const [raw, id] of [[0, 'ok'], [2, 'dryer_arm'], [3, 'both'], [9, 'unknown']]) {
    await P.applySystemState.call(device, fullState({ descalingDurationMinutes: 25, serviceState: raw }));
    assert.equal(device.caps.get('aquaclean_service_state'), id, `parameter 7 = ${raw}`);
  }
});

test('a read without parameters 5 and 7, or with nonsense in them, changes nothing', async () => {
  const device = makeDevice({
    capabilities: ['aquaclean_descaling_time_left', 'aquaclean_service_state'],
    values: { aquaclean_descaling_time_left: 12, aquaclean_service_state: 'both' }
  });
  device.applyAutomaticOdourState = async () => {};

  for (const minutes of [undefined, -1, 1441, 4294967295, 2.5]) {
    await P.applySystemState.call(device, fullState({
      descalingDurationMinutes: minutes, serviceState: undefined
    }));
  }
  assert.equal(device.caps.get('aquaclean_descaling_time_left'), 12);
  assert.equal(device.caps.get('aquaclean_service_state'), 'both');
  assert.deepEqual(device.writes, []);
});

test('the first reading after the capability appears fires no trigger', async () => {
  const device = makeDevice({
    capabilities: ['aquaclean_descaling_time_left', 'aquaclean_service_state']
  });
  device.applyAutomaticOdourState = async () => {};
  await P.applySystemState.call(device, fullState({ descalingDurationMinutes: 0, serviceState: 0 }));
  assert.equal(device.caps.get('aquaclean_service_state'), 'ok');
  assert.deepEqual(device.triggers, [], 'unknown to known is not a change worth a Flow');
});

// ---------------------------------------------------------------------------
// Rule 5: the capability order, and with it the Insights history.

test('the new capabilities are appended to the manifest, nothing before them moved', () => {
  assert.deepEqual(driver.capabilities.slice(0, CAPABILITIES_BEFORE.length), CAPABILITIES_BEFORE,
    'an existing capability moved or was renamed: Homey would rebuild every paired device');
  assert.deepEqual(driver.capabilities.slice(CAPABILITIES_BEFORE.length), CAPABILITIES_APPENDED);
});

// Two to a row on the device page; the manifest keeps its own order (see above).
const BUTTONS = [
  'aquaclean_button_anal_shower', 'aquaclean_button_lady_shower', 'aqc_shower_oscillating', 'aqc_lady_shower_oscillating',
  'aquaclean_button_dryer', 'aquaclean_button_stop', 'aquaclean_button_lid', 'aquaclean_button_refresh_status'
];

test('a paired device gains the new capabilities, and nothing but its buttons and switches is moved', async () => {
  const order = [...CAPABILITIES_BEFORE];
  // Were on every device until the version that brought the shared tiles and switches.
  const RETIRED = ['aquaclean_button_odour_extraction', 'aquaclean_button_odour_run_on', 'aquaclean_raw_status'];
  order.splice(order.indexOf('aquaclean_button_refresh_status'), 0, ...RETIRED.slice(0, 2));
  order.splice(order.indexOf('aquaclean_last_setting_write'), 0, 'aquaclean_raw_status');
  const removed = [];
  const stored = {};
  const device = makeDevice();
  device._tiles = P.createTiles.call(device);
  Object.assign(device, {
    driver: { manifest: { capabilities: driver.capabilities } },
    hasCapability: id => order.includes(id),
    getCapabilities: () => [...order],
    addCapability: async id => { order.push(id); },
    removeCapability: async id => { removed.push(id); order.splice(order.indexOf(id), 1); },
    getStoreValue: key => stored[key],
    setStoreValue: async (key, value) => { stored[key] = value; }
  });

  await P.ensureCapabilities.call(device);

  // Those in the order they should have already are left alone.
  const switches = SWITCH_ORDER.filter(id => !MODEL_TILES[id]);
  assert.deepEqual(removed, [...RETIRED, ...BUTTONS.slice(2), ...switches.slice(1)], 'more removals are the start of a rebuild, and a rebuild deletes Insights');
  for (const id of BUTTONS) assert.equal(appJson.capabilities[id].getable, false, `${id} has a value, so it can have Insights`);
  // The chip temperature comes when the proxy reports one.
  assert.deepEqual(order, [
    ...BUTTONS.slice(0, 2),
    ...driver.capabilities.filter(id => id !== 'aquaclean_chip_temperature' && !MODEL_TILES[id] && !BUTTONS.includes(id)
      && !switches.slice(1).includes(id)),
    ...BUTTONS.slice(2),
    ...switches.slice(1)
  ], 'the tiles end up in manifest order by themselves, the buttons and the switches in their own');
  assert.equal(stored.capabilityOrderAttempt, undefined, 'no rebuild was needed, so none was recorded');

  // Nor does the next start put the two buttons back only to take them off again, or move any.
  removed.length = 0;
  const added = [];
  device.addCapability = async id => { added.push(id); };
  await P.ensureCapabilities.call(device);
  assert.deepEqual([added, removed], [[], []]);
});

test('the flush button of other models stands last, and a button that fails to come back is no crash', async () => {
  const order = ['aqc_flush', ...BUTTONS, 'alarm_problem'];
  const device = makeDevice();
  const errors = [];
  Object.assign(device, {
    hasCapability: id => order.includes(id),
    getCapabilities: () => [...order],
    addCapability: async id => { order.push(id); },
    removeCapability: async id => { order.splice(order.indexOf(id), 1); },
    error: (...args) => errors.push(args)
  });
  await P.orderButtons.call(device);
  assert.deepEqual(order, ['alarm_problem', ...BUTTONS, 'aqc_flush']);
  assert.deepEqual(errors, []);

  order.reverse();
  device.addCapability = async id => {
    if (id === 'aquaclean_button_stop') throw new Error('busy');
    order.push(id);
  };
  await P.orderButtons.call(device);
  assert.deepEqual(order.filter(id => id !== 'alarm_problem'), [...BUTTONS.filter(id => id !== 'aquaclean_button_stop'), 'aqc_flush']);
  assert.equal(errors.length, 1);
});

test('where the chip temperature stands is no reason to rebuild the tiles', async () => {
  const CHIP = 'aquaclean_chip_temperature';
  const run = async (manifest, current, attempt) => {
    const removed = [];
    const device = makeDevice({ store: attempt ? { capabilityOrderAttempt: attempt.join(',') } : {} });
    Object.assign(device, {
      driver: { manifest: { capabilities: manifest } },
      getCapabilities: () => [...current],
      addCapability: async () => {},
      removeCapability: async id => { removed.push(id); }
    });
    await P.alignCapabilityOrderToManifest.call(device);
    return removed.length;
  };
  assert.equal(await run(['a', 'b', CHIP, 'x'], ['a', 'b', 'x', CHIP]), 0);
  assert.equal(await run(['a', 'b', 'x', CHIP], ['a', 'b', CHIP, 'x']), 0);
  assert.equal(await run(['a', 'b', CHIP], ['b', 'a'], ['a', 'b', CHIP]), 0, 'tried before, with the tile');
  assert.equal(await run(['a', 'b', CHIP], ['b', 'a', CHIP], ['a', 'b']), 0, 'tried before, without it');
  assert.ok(await run(['a', 'b', CHIP], ['b', 'a', CHIP]) > 0, 'a real difference still is');
});

test('a device whose order rebuild did not take is not rebuilt again for appended capabilities', async () => {
  // This device was rebuilt once, Homey kept its own order, and the marker
  // says so. Appending capabilities changes the target order's signature;
  // that alone must not trigger a second rebuild of the whole list.
  const manifestBefore = ['a', 'b', 'c'];
  const manifestNow = ['a', 'b', 'c', 'x', 'y'];
  let order = ['a', 'c', 'b', 'x', 'y'];
  const removed = [];
  const stored = { capabilityOrderAttempt: manifestBefore.join(',') };
  const device = makeDevice();
  Object.assign(device, {
    driver: { manifest: { capabilities: manifestNow } },
    getCapabilities: () => [...order],
    addCapability: async id => { order.push(id); },
    removeCapability: async id => { removed.push(id); order = order.filter(item => item !== id); },
    getStoreValue: key => stored[key],
    setStoreValue: async (key, value) => { stored[key] = value; }
  });

  await P.alignCapabilityOrderToManifest.call(device);
  assert.deepEqual(removed, []);
  assert.equal(stored.capabilityOrderAttempt, manifestNow.join(','), 'the marker moves on');

  await P.alignCapabilityOrderToManifest.call(device);
  assert.deepEqual(removed, []);

  // The appended capabilities NOT at the end is a different problem, and that
  // one is still worth the one attempt it always got.
  order = ['a', 'x', 'c', 'b', 'y'];
  stored.capabilityOrderAttempt = manifestBefore.join(',');
  await P.alignCapabilityOrderToManifest.call(device);
  assert.equal(removed.length, manifestNow.length);
});

// ---------------------------------------------------------------------------
// Requests the toilet may not know.

const refusal = () => Object.assign(new Error('AquaClean procedure 0x51 failed with status 0x80.'),
  { code: 'AQUACLEAN_PROCEDURE' });
const silence = () => Object.assign(new Error('AquaClean response timed out.'),
  { code: 'AQUACLEAN_TIMEOUT', phase: 'response' });
const linkLost = () => new Error('The AquaClean BLE connection was lost.');

test('three unanswered attempts pause a request for a week, one answer clears it', async () => {
  const device = makeDevice();
  assert.equal(P.isOptionalReadEnabled.call(device, 'statistics'), true);

  await P.noteOptionalRead.call(device, 'statistics', false, refusal());
  await P.noteOptionalRead.call(device, 'statistics', false, refusal());
  assert.equal(P.isOptionalReadEnabled.call(device, 'statistics'), true, 'two are not yet a pattern');
  await P.noteOptionalRead.call(device, 'statistics', false, refusal());
  assert.equal(P.isOptionalReadEnabled.call(device, 'statistics'), false);

  const until = device.store.optionalReads.statistics.disabledUntil;
  const days = (until - Date.now()) / (24 * 60 * 60 * 1000);
  assert.ok(days > 6.9 && days <= 7, `paused for ${days} days`);
  assert.equal(P.isOptionalReadEnabled.call(device, 'session_odour'), true, 'each request is judged alone');

  // The pause is in the store, so it survives an app restart.
  const restarted = makeDevice({ store: device.store });
  assert.equal(P.isOptionalReadEnabled.call(restarted, 'statistics'), false);

  // After the week: one more silence pauses it again, without three stalls.
  restarted.store.optionalReads.statistics.disabledUntil = Date.now() - 1;
  restarted._optionalReads = null;
  assert.equal(P.isOptionalReadEnabled.call(restarted, 'statistics'), true);
  await P.noteOptionalRead.call(restarted, 'statistics', false, silence());
  assert.equal(P.isOptionalReadEnabled.call(restarted, 'statistics'), false);

  // An answer wipes the slate, and so does "Read device information now".
  await P.noteOptionalRead.call(restarted, 'statistics', true);
  assert.deepEqual(restarted.store.optionalReads.statistics, { failures: 0, disabledUntil: 0 });
  await P.noteOptionalRead.call(restarted, 'statistics', false, refusal());
  await P.resetOptionalReads.call(restarted);
  assert.deepEqual(restarted.store.optionalReads, {});
});

// The tiles know which settings a model has: accessibility mode is not asked of this one.
const withTiles = device => Object.assign(device, { _tiles: P.createTiles.call(device) });

test('an optional setting the toilet refuses is left out, the others are still read', async () => {
  const asked = [];
  const protocol = {
    getCommonSetting: async (id, options) => {
      asked.push({ id, options });
      if (id === COMMON_SETTINGS.WATER_HARDNESS.id) throw refusal();
      return 1;
    },
    getSystemState: async () => { throw new Error('not needed: the toilet answered'); }
  };
  const device = withTiles(makeDevice());

  const { values, outcomes } = await P.readConfigSettings.call(device, protocol, true);
  assert.deepEqual(values, { odour_run_on: 1 });
  assert.deepEqual(outcomes.map(o => [o.name, o.ok]),
    [['config_water_hardness', false], ['config_odour_run_on', true]]);
  assert.deepEqual(asked.map(a => a.id), [0, 5]);
  assert.ok(asked.every(a => a.options.timeoutMs === 2500), 'the short time-out, not eight seconds');
});

test('silence counts as a refusal only when the link is proven alive', async () => {
  const device = withTiles(makeDevice());
  const calls = [];
  const alive = {
    getCommonSetting: async id => { calls.push(`read ${id}`); throw silence(); },
    getSystemState: async ids => { calls.push(`status ${ids}`); return { state: {} }; }
  };
  const first = await P.readConfigSettings.call(device, alive, true);
  assert.deepEqual(first.values, {});
  assert.deepEqual(first.outcomes.map(o => o.ok), [false, false]);
  assert.deepEqual(calls, ['read 0', 'status 0', 'read 5', 'status 0']);

  // The link is gone: nothing is recorded against the toilet, nothing throws,
  // and the second setting is not asked into a dead connection.
  calls.length = 0;
  const dead = {
    getCommonSetting: async id => { calls.push(`read ${id}`); throw silence(); },
    getSystemState: async () => { calls.push('status'); throw linkLost(); }
  };
  const second = await P.readConfigSettings.call(device, dead, true);
  assert.deepEqual(second, { values: {}, outcomes: [] });
  assert.deepEqual(calls, ['read 0', 'status']);
  assert.equal(device.errors.length, 1, 'said once in the log');
});

test('a value outside the known range is not shown', async () => {
  const device = withTiles(makeDevice());
  const protocol = {
    getCommonSetting: async id => (id === 0 ? 7 : 1),
    getSystemState: async () => ({ state: {} })
  };
  const { values, outcomes } = await P.readConfigSettings.call(device, protocol, true);
  assert.deepEqual(values, { odour_run_on: 1 });
  assert.equal(outcomes[0].ok, false);
  assert.equal(outcomes[0].error.code, 'AQUACLEAN_UNEXPECTED_ANSWER');
});

test('a paused optional setting is not asked at all', async () => {
  const device = withTiles(makeDevice({
    store: { optionalReads: { config_water_hardness: { failures: 2, disabledUntil: Date.now() + 60000 } } }
  }));
  const asked = [];
  const protocol = { getCommonSetting: async id => { asked.push(id); return 1; } };
  await P.readConfigSettings.call(device, protocol, true);
  assert.deepEqual(asked, [5]);
});

// ---------------------------------------------------------------------------
// Rank 36: the settings read and the writes.

const settingsSession = overrides => {
  const order = [];
  const protocol = {
    getCommonSetting: async id => { order.push(`common ${id}`); return 1; },
    getProfileSetting: async id => { order.push(`profile ${id}`); return 1; },
    getStatisticsDescale: async () => { order.push('descale'); return { daysUntilNextDescale: 62 }; },
    getFilterStatus: async () => { order.push('filter'); return { daysUntilFilterChange: 239 }; },
    getDeviceIdentification: async () => { order.push('identification'); return { serialNumber: 'X' }; },
    getInitialOperationDate: async () => '01.03.2021',
    getSocVersions: async () => 'v',
    getFirmwareVersions: async () => ({ main: 'RS30.0' }),
    getSystemState: async () => ({ state: { parameters: { 0: 0 } } }),
    ...overrides
  };
  return { order, session: { ready: true, protocol } };
};

const settingsDevice = session => {
  const device = makeDevice();
  Object.assign(device, {
    _deleted: false,
    _busy: false,
    _activeOperation: null,
    _idleWaiters: [],
    _controlRequestsWaiting: 0,
    _refreshPreemptRequested: false,
    _session: session,
    ensureProtocolSession: async () => session,
    getKeepWarmMilliseconds: () => 0,
    getEditProfileId: () => 0,
    mapConfiguredShowerState: state => state,
    storeOperationResult: async () => {},
    setConnectionState: async () => {},
    setConnectionError: async () => {},
    setAvailable: async () => {},
    closeProtocolSession: async () => {},
    applyMaintenance: async () => {}
  });
  for (const id of SHARED_CAPABILITIES) device.caps.set(id, null);
  device._tiles = P.createTiles.call(device);
  return device;
};

test('the two newer settings are read last, and all of them land on their tiles', async () => {
  const { order, session } = settingsSession({
    getCommonSetting: async id => {
      order.push(`common ${id}`);
      return ({ 0: 2, 5: 0 })[id] === undefined ? 1 : ({ 0: 2, 5: 0 })[id];
    }
  });
  const device = settingsDevice(session);

  await P.refreshSettingsAndMaintenance.call(device, { keepWarm: false });

  assert.deepEqual(order.slice(-2), ['common 0', 'common 5'],
    'after everything that is known to work, device information included');
  assert.ok(order.indexOf('common 0') > order.indexOf('identification'));
  assert.equal(order.filter(item => item === 'common 0').length, 1);
  assert.equal(device.caps.get('aqc_water_hardness'), 'Hard');
  assert.equal(device.caps.get('aqc_odor_run_on'), false);
  assert.equal(device.caps.get('aqc_light_brightness'), 2, 'counted from 1');
  assert.equal(device.caps.get('aqc_light_activation'), 'mode_2');
  assert.equal(device.caps.get('aqc_orientation_light'), true, 'on while the mode is On');
  assert.equal(device.caps.get('aqc_preflush_always'), true, 'the base settings');
  assert.deepEqual(order.filter(item => item.startsWith('profile')), ['profile 0', 'profile 10', 'profile 9', 'profile 1'], 'nothing else of a profile');
  assert.equal(device.settings.water_hardness, undefined, 'the settings page has them no more');
});

test('a toilet that refuses some settings loses none of the others', async () => {
  const { session } = settingsSession({
    getCommonSetting: async id => { if (id === 0 || id === 5 || id === 6) throw refusal(); return 3; }
  });
  const device = settingsDevice(session);
  const result = await P.refreshSettingsAndMaintenance.call(device, { keepWarm: false });

  assert.ok(result, 'the settings read as a whole succeeded');
  assert.equal(device.caps.get('aqc_light_brightness'), 4);
  assert.equal(device.caps.get('aqc_lid_sensor_range'), 4);
  for (const name of ['config_water_hardness', 'config_odour_run_on', 'config_lid_auto_open']) {
    assert.equal(device.store.optionalReads[name].failures, 1, name);
  }
  assert.equal(device.caps.get('aqc_water_hardness'), null, 'nothing was read, and nothing is claimed');
  assert.equal(device.caps.get('aqc_lid_auto_open'), null);
});

test('a link that drops in the measured settings fails the read, so that it is tried again', async () => {
  const device = makeDevice();
  await assert.rejects(() => P.readConfigSettings.call(device, {
    getCommonSetting: async () => { throw linkLost(); }, getSystemState: async () => ({ state: {} })
  }, false), error => error.message === linkLost().message);
});

const writeDevice = protocol => {
  const device = makeDevice();
  device.noted = [];
  device.runProtocolOperation = async ({ task }) => task(protocol);
  device.noteSettingSaved = async (...args) => { device.noted.push(args); };
  return device;
};

test('water hardness and odour run-on are written through the read-back path', async () => {
  const written = [];
  const device = writeDevice({
    setCommonSetting: async (id, value) => { written.push([id, value]); return value; }
  });

  await P.writeConfigSetting.call(device, 'water_hardness', '2');
  await P.writeConfigSetting.call(device, 'odour_run_on', false);
  await P.writeConfigSetting.call(device, 'odour_run_on', true);

  assert.deepEqual(written, [[0, 2], [5, 0], [5, 1]]);
  assert.deepEqual(device.noted, [
    ['water_hardness', 2, null], ['odour_run_on', false, null], ['odour_run_on', true, null]
  ]);
});

test('a hardness outside soft, medium and hard never reaches the toilet', async () => {
  const device = writeDevice({
    setCommonSetting: async () => { throw new Error('must not be called'); }
  });
  await assert.rejects(() => P.writeConfigSetting.call(device, 'water_hardness', '3'), /error\.out_of_range/);
  await assert.rejects(() => P.writeConfigSetting.call(device, 'water_hardness', '-1'), /error\.out_of_range/);
});

test('a value the toilet did not keep is reported, not shown as saved', async () => {
  const device = writeDevice({ setCommonSetting: async () => 0 });
  await assert.rejects(() => P.writeConfigSetting.call(device, 'water_hardness', '2'), /error\.not_kept/);
  assert.deepEqual(device.noted, []);
});

test('a refused write of a newer setting says the model may not have it', async () => {
  const device = writeDevice({ setCommonSetting: async () => { throw refusal(); } });
  await assert.rejects(
    () => P.writeConfigSetting.call(device, 'odour_run_on', true),
    error => error.message === 'error.setting_refused',
  );
  assert.deepEqual(device.noted, []);

  // A setting measured on the toilet is told the same way: the toilet answered
  // and said no, which is neither the bare procedure status nor "could not reach".
  await assert.rejects(
    () => P.writeConfigSetting.call(device, 'lid_sensor_range', 2),
    error => error.message === 'error.setting_refused',
  );
  assert.deepEqual(device.noted, []);
});

// The save on the settings page and every "Set ..." card end in
// writeConfigSetting. What the transport calls a failure is English and for the
// log; the user gets the app's own words.
test('a setting that cannot be written because the toilet is out of reach says so in the user\'s language', async () => {
  const failing = raw => {
    const device = makeDevice();
    device.runProtocolOperation = async () => { throw raw; };
    device.noteSettingSaved = async () => { throw new Error('nothing was saved'); };
    device.getEditProfileId = () => 0;
    return device;
  };
  const connectTimeout = () => Object.assign(
    new Error('AquaClean BLE connect timed out after 12000 ms.'), { code: 'AQUACLEAN_TIMEOUT' });
  const cases = [
    // The most common failure there is: the remote or the phone app holds the toilet.
    [connectTimeout, 'error.timeout'],
    [() => new Error('The connection to the Bluetooth proxy dropped.'), 'error.unreachable'],
    [() => new Error('The Bluetooth connection dropped (error=8).'), 'error.unreachable'],
    [linkLost, 'error.unreachable'],
    [() => Object.assign(new Error('x'), { code: 'AQUACLEAN_BUSY' }), 'error.busy_device'],
    [() => 'not even an error', 'error.unreachable']
  ];
  const writes = [
    ['water_hardness', '2'], ['odour_run_on', true], ['light_brightness', 3], ['profile_seat_heat', 2]
  ];
  for (const [make, key] of cases) {
    for (const [settingId, value] of writes) {
      const raw = make();
      const device = failing(raw);
      const shown = await P.writeConfigSetting.call(device, settingId, value).then(() => null, error => error);
      assert.equal(shown.message, key, `${settingId}: ${raw.message || raw}`);
      assert.equal(shown.cause, raw, 'the raw error stays reachable');
      assert.ok(device.errors.some(entry => entry.includes(raw)), 'and is in the log');
    }
  }

  // What the app worded itself goes through as it is, once.
  const kept = failing(null);
  kept.runProtocolOperation = async ({ task }) => task({ setCommonSetting: async () => 0 });
  const notKept = await P.writeConfigSetting.call(kept, 'water_hardness', '2').then(() => null, error => error);
  assert.equal(notKept.message, 'error.not_kept');
  assert.equal(notKept.cause, undefined);
  assert.equal(P.userFacingError.call(kept, notKept), notKept);

  // The filter counter reset is a command with the same ending.
  for (const [make, key] of cases) {
    const raw = make();
    const device = failing(raw);
    device.refreshSettingsAndMaintenance = async () => { throw new Error('not after a failed reset'); };
    const shown = await P.executeFilterReset.call(device).then(() => null, error => error);
    assert.equal(shown.message, key);
    assert.equal(shown.cause, raw);
  }
  const refusing = failing(refusal());
  const refused = await P.executeFilterReset.call(refusing).then(() => null, error => error);
  assert.equal(refused.message, 'error.command_refused', 'answered and refused is not "could not reach"');

  // A button on the device page and a manual refresh end the same way, and a
  // message the app worded itself ("was not found", with what to do about it)
  // is not flattened into "could not reach".
  const notFound = Object.assign(new Error('error.not_found'), { aquacleanLocalized: true });
  for (const [raw, key] of [[linkLost(), 'error.unreachable'], [refusal(), 'error.command_refused'], [notFound, 'error.not_found']]) {
    const device = failing(raw);
    Object.assign(device, { _busy: false, _controlRequestsWaiting: 0, _refreshPreemptRequested: false });
    const pressed = await P.executeControlCapability.call(device, 'aquaclean_button_dryer').then(() => null, error => error);
    assert.equal(pressed.message, key);
    assert.equal(device._controlRequestsWaiting, 0);
    device.refreshStatus = async () => { throw raw; };
    const refreshed = await P.executeStatusRefresh.call(device).then(() => null, error => error);
    assert.equal(refreshed.message, key);
  }
  // "Refresh status" has the next poll read the counters as well.
  const well = { log() {}, error() {}, _busy: false, refreshStatus: async () => {}, _statisticsDue: false, _lastStatisticsAttemptAt: Date.now() };
  await P.executeStatusRefresh.call(well);
  assert.deepEqual([well._statisticsDue, well._lastStatisticsAttemptAt], [true, 0]);
  // Where "was not found" comes from: the scan for the toilet marks its own words.
  const source = fs.readFileSync(path.join(ROOT, 'drivers', 'mera_comfort', 'device.js'), 'utf8');
  for (const key of ['error.not_found', 'error.multiple_found', 'error.deleted', 'error.unknown_setting']) {
    assert.match(source, new RegExp(`throw localized\\(new Error\\(this\\.homey\\.__\\('${key.replace('.', '\\.')}'\\)\\)\\)`), key);
  }
});

test('every message a failed write can end in exists in all 13 languages', () => {
  for (const key of ['unreachable', 'timeout', 'busy_device', 'busy_homey', 'setting_refused',
    'command_refused', 'command_uncertain', 'not_kept', 'not_kept_profile', 'out_of_range', 'unknown_setting']) {
    const texts = LANGS.map(lang => locale(lang).error[key]);
    for (const [index, text] of texts.entries()) assert.ok(typeof text === 'string' && text, `${key} ${LANGS[index]}`);
    // Norwegian and Danish spell some of the short ones alike; nothing is left in English.
    assert.ok(new Set(texts).size >= LANGS.length - 1, `${key} in each language`);
    assert.equal(texts.filter(text => text === texts[0]).length, 1, `${key}: English only in English`);
  }
});

test('a kept write puts a paused setting back on the list of things to read', async () => {
  const device = writeDevice({ setCommonSetting: async (id, value) => value });
  device.store.optionalReads = {
    config_water_hardness: { failures: 2, disabledUntil: Date.now() + 60000 }
  };
  await P.writeConfigSetting.call(device, 'water_hardness', '0');
  assert.equal(P.isOptionalReadEnabled.call(device, 'config_water_hardness'), true);
});

// ---------------------------------------------------------------------------
// Rank 35: the visit in progress.

test('a level for the current visit is written to the session and read back', async () => {
  const calls = [];
  const device = writeDevice({
    setSessionSetting: async (id, value) => { calls.push(['set', id, value]); },
    getSessionSetting: async (id, options) => { calls.push(['get', id, options.timeoutMs]); return 3; },
    setProfileSetting: async () => { throw new Error('a stored profile must not be touched'); }
  });

  await P.writeSessionSetting.call(device, 'profile_anal_pressure', 3);
  assert.deepEqual(calls, [['set', 2, 3], ['get', 2, 2500]]);

  // Every level the card offers maps to the session id the firmware uses.
  const expected = {
    profile_seat_heat: 7, profile_water_temperature: 6, profile_anal_pressure: 2,
    profile_anal_position: 4, profile_lady_pressure: 3, profile_lady_position: 5,
    profile_dryer_temperature: 8, profile_dryer_fan_power: 13
  };
  const card = appJson.flow.actions.find(item => item.id === 'aquaclean_action_set_session_level');
  const offered = card.args.find(arg => arg.name === 'setting').values.map(value => value.id);
  assert.deepEqual(offered.sort(), Object.keys(expected).sort());
  for (const [settingId, id] of Object.entries(expected)) {
    calls.length = 0;
    const one = writeDevice({
      setSessionSetting: async (sessionId, value) => { calls.push([sessionId, value]); },
      getSessionSetting: async () => 0
    });
    await P.writeSessionSetting.call(one, settingId, 0);
    assert.deepEqual(calls, [[id, 0]], settingId);
  }
});

test('the range is checked before anything is sent', async () => {
  const device = writeDevice({
    setSessionSetting: async () => { throw new Error('must not be called'); }
  });
  await assert.rejects(() => P.writeSessionSetting.call(device, 'profile_anal_pressure', 5), /error\.out_of_range/);
  await assert.rejects(() => P.writeSessionSetting.call(device, 'profile_seat_heat', 6), /error\.out_of_range/);
  await assert.rejects(() => P.writeSessionSetting.call(device, 'profile_seat_heat', -1), /error\.out_of_range/);
  await assert.rejects(() => P.writeSessionSetting.call(device, 'profile_oscillation', 2), /error\.out_of_range/);
  await assert.rejects(() => P.writeSessionSetting.call(device, 'nonsense', 1), /error\.unknown_setting/);
});

test('a read-back that disagrees fails the action, one that stays silent does not', async () => {
  const disagrees = writeDevice({
    setSessionSetting: async () => {},
    getSessionSetting: async () => 1
  });
  await assert.rejects(() => P.writeSessionSetting.call(disagrees, 'profile_seat_heat', 4), /error\.not_kept/);

  // The write was acknowledged. An unreadable session value is not evidence
  // that it failed, on a toilet where only the write has been confirmed.
  const silent = writeDevice({
    setSessionSetting: async () => {},
    getSessionSetting: async () => { throw silence(); },
    getSystemState: async () => ({ state: {} })
  });
  await P.writeSessionSetting.call(silent, 'profile_seat_heat', 4);

  const refused = writeDevice({
    setSessionSetting: async () => {},
    getSessionSetting: async () => { throw refusal(); }
  });
  await P.writeSessionSetting.call(refused, 'profile_seat_heat', 4);
});

test('a refused or lost session write reaches the user in their own language', async () => {
  // The toilet answered no: that is not a connection problem.
  const refused = writeDevice({ setSessionSetting: async () => { throw refusal(); } });
  await assert.rejects(
    () => P.writeSessionSetting.call(refused, 'profile_seat_heat', 4),
    error => error.message === 'error.setting_refused',
  );
  // A lost link carries no code at all: it is still not shown as the
  // transport's English, and the raw error is in the log.
  const unreachable = writeDevice({ setSessionSetting: async () => { throw linkLost(); } });
  await assert.rejects(
    () => P.writeSessionSetting.call(unreachable, 'profile_seat_heat', 4),
    error => error.message === 'error.unreachable' && /connection was lost/.test(error.cause.message),
  );
  assert.ok(unreachable.errors.some(entry => entry.some(item => item && /connection was lost/.test(item.message))));
  const dropped = writeDevice({
    setSessionSetting: async () => { throw new Error('The connection to the Bluetooth proxy dropped.'); }
  });
  await assert.rejects(
    () => P.writeSessionSetting.call(dropped, 'profile_seat_heat', 4),
    error => error.message === 'error.unreachable',
  );
  const timedOut = writeDevice({
    setSessionSetting: async () => { throw Object.assign(new Error('x'), { code: 'AQUACLEAN_TIMEOUT' }); }
  });
  await assert.rejects(
    () => P.writeSessionSetting.call(timedOut, 'profile_seat_heat', 4),
    error => error.message === 'error.timeout',
  );
});

const odourDevice = (values = {}) => makeDevice({
  capabilities: ['aquaclean_user_sitting', 'aquaclean_odour_extraction_running'],
  values: { aquaclean_user_sitting: false, aquaclean_odour_extraction_running: false, ...values }
});
const sessionWith = getSessionSetting => ({
  protocol: { getSessionSetting, getSystemState: async () => ({ state: {} }) }
});

// A status read as runProtocolOperation hands it to storeOperationResult, with
// the real applyLiveState behind it.
const visitDevice = (values = {}, { acts = false } = {}) => {
  const device = makeDevice({
    capabilities: ['aquaclean_user_sitting', 'aquaclean_odour_extraction_running',
      'aquaclean_anal_shower_running', 'aquaclean_lady_shower_running', 'aquaclean_dryer_running'],
    values: {
      aquaclean_user_sitting: false,
      aquaclean_odour_extraction_running: false,
      aquaclean_anal_shower_running: false,
      aquaclean_lady_shower_running: false,
      aquaclean_dryer_running: false,
      ...values
    }
  });
  device.order = [];
  const setCapabilityValue = device.setCapabilityValue;
  Object.assign(device, {
    isSessionOdourActedOn: () => acts,
    updateLastStatusHeartbeat: async () => {},
    applyRawLiveStatus: async () => {},
    clearOdourRunOnTimer: () => { device.order.push('run-on timer cleared'); },
    scheduleOdourExtractionOff: async () => { device.order.push('run-on scheduled'); },
    recordUsage: async () => {},
    setCapabilityValue: async (id, value) => { device.order.push(`${id}=${value}`); return setCapabilityValue(id, value); }
  });
  return device;
};
const askedSession = (answers, device) => {
  const asked = [];
  const session = sessionWith(async (id, options) => {
    asked.push([id, options.timeoutMs]);
    if (device) device.order.push('asked');
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    if (typeof answer === 'function') throw answer();
    return answer;
  });
  return { asked, session };
};
const liveRead = (device, session, userIsSitting) => P.storeOperationResult.call(device, {
  session,
  command: null,
  commandResponse: null,
  state: {
    parameters: { 0: userIsSitting ? 1 : 0 },
    userIsSitting,
    analShowerIsRunning: false,
    ladyShowerIsRunning: false,
    dryerIsRunning: false
  },
  stateScope: 'live',
  startedAt: Date.now()
});

test('not acted on: sitting down starts the odour status whatever the toilet answers, and the answer is only logged', async () => {
  for (const answer of [0, 1, refusal, silence, linkLost]) {
    const device = visitDevice();
    const { asked, session } = askedSession([answer], device);
    await liveRead(device, session, true);
    assert.equal(device.caps.get('aquaclean_odour_extraction_running'), true, `answer ${answer}`);
    assert.deepEqual(asked, [[0, 2500]], 'asked once, with the short time-out');
    // The sit-down and the odour status are on the device before the optional
    // request goes out: "User sat down" never waits for it.
    assert.deepEqual(device.order.slice(0, 4), [
      'aquaclean_user_sitting=true', 'run-on timer cleared', 'aquaclean_odour_extraction_running=true', 'asked'
    ]);
    const logged = device.logs.filter(entry => entry[0] === 'AquaClean odour extraction for this visit');
    if (answer === 0 || answer === 1) {
      assert.deepEqual(logged.map(entry => entry[1]), [{ enabled: answer === 1, reading: 'at sit-down', actedOn: false }]);
    } else {
      assert.deepEqual(logged, []);
    }
  }
});

test('the question is asked at sit-down and once more ten seconds into the visit, never otherwise', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  const device = visitDevice();
  const { asked, session } = askedSession([0, 1], device);

  await liveRead(device, session, false);
  assert.equal(asked.length, 0, 'nobody seated');
  await liveRead(device, session, true);
  assert.equal(asked.length, 1, 'at sit-down');
  t.mock.timers.tick(2500);
  await liveRead(device, session, true);
  t.mock.timers.tick(5000);
  await liveRead(device, session, true);
  assert.equal(asked.length, 1, 'still seated, less than ten seconds in');
  t.mock.timers.tick(2500);
  await liveRead(device, session, true);
  assert.equal(asked.length, 2, 'the second reading');
  t.mock.timers.tick(60000);
  await liveRead(device, session, true);
  assert.equal(asked.length, 2, 'and no third');
  assert.deepEqual(
    device.logs.filter(entry => entry[0] === 'AquaClean odour extraction for this visit').map(entry => entry[1]),
    [
      { enabled: false, reading: 'at sit-down', actedOn: false },
      { enabled: true, reading: 'later in the visit', actedOn: false }
    ],
  );

  // The next visit starts over.
  await liveRead(device, session, false);
  await liveRead(device, session, true);
  assert.equal(asked.length, 3);

  // A read that did not carry parameter 0 is no visit and ends none.
  await P.storeOperationResult.call(device, {
    session, command: null, commandResponse: null,
    state: { parameters: {}, userIsSitting: null }, stateScope: 'live', startedAt: Date.now()
  });
  assert.equal(asked.length, 3);
});

test('with odour tracking off, a paused request or no odour status, nothing is asked', async () => {
  const untracked = visitDevice();
  untracked.settings.odour_auto_tracking = false;
  const paused = visitDevice();
  paused.store.optionalReads = { session_odour: { failures: 2, disabledUntil: Date.now() + 60000 } };
  for (const device of [untracked, paused]) {
    const { asked, session } = askedSession([0], device);
    await liveRead(device, session, true);
    assert.deepEqual(asked, []);
  }
  assert.equal(paused.caps.get('aquaclean_odour_extraction_running'), true, 'the assumption stands');
  assert.equal(untracked.caps.get('aquaclean_odour_extraction_running'), false, 'tracking off: left alone');

  // A value that is neither on nor off is not an answer, and counts against the request.
  const odd = visitDevice();
  await liveRead(odd, askedSession([2], odd).session, true);
  assert.equal(odd.store.optionalReads.session_odour.failures, 1);
  assert.equal(odd.caps.get('aquaclean_odour_extraction_running'), true);
});

test('acted on: the sit-down is applied first, a 1 or no answer starts the odour status, a 0 leaves it off', async () => {
  const run = async answer => {
    const device = visitDevice({}, { acts: true });
    const { session } = askedSession([answer], device);
    await liveRead(device, session, true);
    return device;
  };
  const off = await run(0);
  assert.equal(off.caps.get('aquaclean_odour_extraction_running'), false, 'switched off for this visit');
  assert.deepEqual(off.order, ['aquaclean_user_sitting=true', 'asked'],
    'the seat state does not wait for the question, and a run-on is left to run out');
  const on = await run(1);
  assert.deepEqual(on.order,
    ['aquaclean_user_sitting=true', 'asked', 'run-on timer cleared', 'aquaclean_odour_extraction_running=true']);
  for (const failure of [refusal, silence, linkLost]) {
    const device = await run(failure);
    assert.equal(device.caps.get('aquaclean_odour_extraction_running'), true,
      'no answer keeps the assumption the app always made');
  }

  // A status without a value yet (a device that was just added) gets its "off".
  const fresh = visitDevice({ aquaclean_odour_extraction_running: null }, { acts: true });
  await liveRead(fresh, askedSession([0], fresh).session, true);
  assert.equal(fresh.caps.get('aquaclean_odour_extraction_running'), false);

  // Nothing to ask (the request is paused): the status is not held back at all.
  const paused = visitDevice({}, { acts: true });
  paused.store.optionalReads = { session_odour: { failures: 2, disabledUntil: Date.now() + 60000 } };
  await liveRead(paused, askedSession([0], paused).session, true);
  assert.deepEqual(paused.order, ['aquaclean_user_sitting=true', 'run-on timer cleared', 'aquaclean_odour_extraction_running=true']);
});

test('acted on: an odour status that is on already is never switched off by the answer', async () => {
  // Left on by a manual toggle, or by the run-on of the visit before.
  const device = visitDevice({ aquaclean_odour_extraction_running: true }, { acts: true });
  const { asked, session } = askedSession([0], device);
  await liveRead(device, session, true);
  assert.equal(asked.length, 1);
  assert.equal(device.caps.get('aquaclean_odour_extraction_running'), true);
  assert.ok(!device.order.includes('aquaclean_odour_extraction_running=false'), 'no "odour extraction stopped" at sit-down');
});

test('acted on: the first answer is provisional, the one later in the visit is followed', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  // The base profile has it off; the user picks their own profile on the remote.
  const device = visitDevice({}, { acts: true });
  const { session } = askedSession([0, 1], device);
  await liveRead(device, session, true);
  assert.equal(device.caps.get('aquaclean_odour_extraction_running'), false);
  t.mock.timers.tick(12000);
  await liveRead(device, session, true);
  assert.equal(device.caps.get('aquaclean_odour_extraction_running'), true);

  // The other way round it goes off: the first answer was the visit before's, or the
  // profile was chosen after sitting down. One the user switched off by hand is not
  // switched back on by a later 1, which is no news.
  const stays = visitDevice({}, { acts: true });
  const second = askedSession([1, 0], stays);
  await liveRead(stays, second.session, true);
  t.mock.timers.tick(12000);
  await liveRead(stays, second.session, true);
  assert.equal(stays.caps.get('aquaclean_odour_extraction_running'), false);

  const manual = visitDevice({}, { acts: true });
  const third = askedSession([1, 1], manual);
  await liveRead(manual, third.session, true);
  manual.caps.set('aquaclean_odour_extraction_running', false); // toggled off on the device page
  t.mock.timers.tick(12000);
  await liveRead(manual, third.session, true);
  assert.equal(manual.caps.get('aquaclean_odour_extraction_running'), false);
});

test('the mark that holds the odour status back never reaches the stored snapshot', async () => {
  const device = visitDevice({}, { acts: true });
  const seen = [];
  Object.assign(device, {
    applyLiveState: async state => { seen.push(state.sessionOdourDeferred); },
    applySystemState: async state => { seen.push(state.sessionOdourDeferred); }
  });
  const { session } = askedSession([0], device);
  const state = { parameters: { 0: 1 }, userIsSitting: true };

  await P.storeOperationResult.call(device, {
    session, command: null, commandResponse: null, state, stateScope: 'live', startedAt: Date.now()
  });
  await P.storeOperationResult.call(device, {
    session, command: null, commandResponse: null, state, stateScope: 'full', startedAt: Date.now()
  });
  assert.deepEqual(seen, [true, true]);
  assert.equal(state.sessionOdourDeferred, undefined, 'the caller\'s state object is not modified');
  // The stored snapshot is re-applied later (e.g. when a setting changes); a
  // mark about one particular sit-down has no business in it.
  assert.equal(device.store.lastLiveState.sessionOdourDeferred, undefined);
  assert.equal(device.store.lastSystemState.sessionOdourDeferred, undefined);
  assert.ok(device._lastFullStatusAt > 0, 'a full read is remembered for the five-minute cadence');

  // Not acted on: no mark at all.
  const plain = visitDevice();
  const plainSeen = [];
  plain.applyLiveState = async applied => { plainSeen.push(applied.sessionOdourDeferred); };
  await P.storeOperationResult.call(plain, {
    session, command: null, commandResponse: null, state, stateScope: 'live', startedAt: Date.now()
  });
  assert.deepEqual(plainSeen, [undefined]);
});

test('the odour switch of the visit is acted on, the top-up from the counters is not yet', () => {
  const device = makeDevice();
  assert.equal(P.isSessionOdourActedOn.call(device), true);
  assert.equal(P.isStatisticsTopUpEnabled.call(device), false);
});

// ---------------------------------------------------------------------------
// Rank 34: the toilet's own usage counters.

const COUNTERS = (visits, anal, lady, dryer, odour) => ({
  aquaclean_user_sitting: visits,
  aquaclean_anal_shower_running: anal,
  aquaclean_lady_shower_running: lady,
  aquaclean_dryer_running: dryer,
  aquaclean_odour_extraction_running: odour
});
// The top-up from the toilet's counters is switched off in the app until the
// counters have been checked on a toilet. Its tests run with it switched on.
const toppingUp = device => Object.assign(device, { isStatisticsTopUpEnabled: () => true });
const USAGE_CAPS = [
  'aquaclean_visits_today', 'aquaclean_anal_today', 'aquaclean_lady_today', 'aquaclean_dryer_today',
  'aquaclean_odour_today', 'aquaclean_visits_total', 'aquaclean_anal_total', 'aquaclean_lady_total',
  'aquaclean_dryer_total', 'aquaclean_odour_total'
];

test('the counters are read in one go, each with the short time-out', async () => {
  const asked = [];
  const protocol = {
    getStatisticCounter: async (index, options) => {
      asked.push([index, options.timeoutMs]);
      return { value: 1000 + index, hex: le32(1000 + index).toString('hex') };
    }
  };
  const result = await P.readUsageStatistics.call(makeDevice(), protocol);
  assert.deepEqual(asked, [[18, 2500], [3, 2500], [6, 2500], [12, 2500], [13, 2500], [17, 2500]]);
  assert.deepEqual(result.cleanings, { ok: true, value: 1017 });
  assert.deepEqual(result.counters, COUNTERS(1018, 1003, 1006, 1012, 1013));
  assert.equal(result.raw[18], 'fa030000', 'the raw bytes are kept for the log');
});

test('the first counter the toilet refuses ends the read with nothing counted', async () => {
  const asked = [];
  const protocol = {
    getStatisticCounter: async index => {
      asked.push(index);
      if (index === 3) throw refusal();
      return { value: 5, hex: '05000000' };
    }
  };
  const result = await P.readUsageStatistics.call(makeDevice(), protocol);
  assert.equal(result.ok, false);
  assert.equal(result.counters, undefined);
  assert.deepEqual(asked, [18, 3], 'a late answer must not be taken for the next counter');

  // A number no household toilet reaches is not a counter.
  const absurd = await P.readUsageStatistics.call(makeDevice(), {
    getStatisticCounter: async () => ({ value: 4000000000, hex: '00286bee' })
  });
  assert.equal(absurd.ok, false);
  assert.equal(absurd.error.code, 'AQUACLEAN_UNEXPECTED_ANSWER');

  // A dead link is not the toilet's answer: it is thrown, for the usual retry.
  await assert.rejects(() => P.readUsageStatistics.call(makeDevice(), {
    getStatisticCounter: async () => { throw linkLost(); }
  }), /connection was lost/);
});

test('a toilet without the counter of arm cleanings keeps the other five', async () => {
  const device = makeDevice({ capabilities: ['aquaclean_last_arm_cleaning'] });
  const asked = [];
  const protocol = {
    getStatisticCounter: async index => {
      asked.push(index);
      if (index === 17) throw refusal();
      return { value: 5, hex: '05000000' };
    }
  };
  device.runProtocolOperation = async ({ task }) => task(protocol);
  for (let i = 0; i < 4; i += 1) assert.ok((await P.refreshUsageStatistics.call(device)).counters);
  assert.equal(asked.filter(index => index === 17).length, 3, 'left alone after three refusals');
  assert.equal(device.store.optionalReads.statistics, undefined);
  assert.equal(device.store.armCleaning, undefined);

  // The link lost on it counts against it, not against the five.
  const lost = makeDevice();
  lost.runProtocolOperation = async ({ task }) => task({
    getStatisticCounter: async index => { if (index === 17) throw linkLost(); return { value: 5, hex: '05000000' }; }
  });
  await assert.rejects(() => P.refreshUsageStatistics.call(lost), /connection was lost/);
  assert.deepEqual([...lost._optionalReadsThrew.keys()], ['arm_cleanings']);
});

test('the day the counter goes up is the date of the last arm cleaning, on the tile and in the view', async () => {
  const device = makeDevice({ capabilities: ['aquaclean_last_arm_cleaning'] });
  device._language = 'no';
  let today = '2026-12-27';
  device.getLocalDateStamp = () => today;
  await P.showLastArmCleaning.call(device);
  assert.equal(device.caps.get('aquaclean_last_arm_cleaning'), 'repair.setup.unknown');
  await P.applyArmCleanings.call(device, 41);
  assert.equal(device.caps.get('aquaclean_last_arm_cleaning'), 'repair.setup.unknown', 'the first reading says nothing of when');
  assert.equal(P.lastArmCleaning.call(device), null);
  today = '2027-01-03';
  await P.applyArmCleanings.call(device, 42);
  assert.equal(device.caps.get('aquaclean_last_arm_cleaning'), '03.01.2027');
  for (const zone of ['Pacific/Kiritimati', 'Pacific/Honolulu']) {
    device._timeZone = zone;
    assert.equal(P.lastArmCleaning.call(device), '03.01.2027', zone);
  }
  today = '2027-01-04';
  await P.applyArmCleanings.call(device, 42);
  assert.equal(device.store.armCleaning.date, '2027-01-03');

  // Once a day from nine, for each flow to judge by its own time.
  let hour = 8;
  device.localHour = () => hour;
  await P.checkArmReminder.call(device);
  assert.deepEqual(device.triggers, []);
  hour = 9;
  device._statisticsDue = false;
  await P.checkArmReminder.call(device);
  assert.deepEqual(device.triggers, [], 'the counter is read first: the arms may just have been cleaned');
  assert.equal(device._statisticsDue, true);
  device._lastStatisticsReadAt = Date.now();
  await P.checkArmReminder.call(device);
  await P.checkArmReminder.call(device);
  assert.deepEqual(device.triggers, [
    { id: 'aquaclean_since_arm_cleaning', tokens: { days: 1 }, state: { last: '2027-01-03', from: '2027-01-03', to: '2027-01-04' } }
  ]);
  assert.equal(device.store.armCleaning.checked, '2027-01-04');

  // A toilet that does not answer is not waited for past that hour.
  device._lastStatisticsReadAt = 0;
  today = '2027-01-05';
  hour = 10;
  await P.checkArmReminder.call(device);
  assert.equal(device.triggers.length, 2);

  // After a step in the maintenance view: every few minutes until the counter has gone up.
  device._armWatchUntil = Date.now() + 60000;
  device._statisticsDue = false;
  device._lastStatisticsReadAt = device._lastStatisticsAttemptAt = Date.now() - 6 * 60 * 1000;
  assert.equal(P.isUsageStatisticsDue.call(device), true);
  await P.applyArmCleanings.call(device, 43);
  assert.equal(P.isUsageStatisticsDue.call(device), false);
});

test('the chip temperature of the proxy: whole degrees, Flows on a limit, empty when it is gone', async () => {
  const CAP = 'aquaclean_chip_temperature';
  const device = makeDevice({ capabilities: [CAP] });
  let reading = null;
  device.settings.proxy_host = '10.0.0.1';
  device.bleManager = () => ({ chipTemperature: reading, chipSensor: true });
  const show = async value => { reading = value; device.triggers.length = 0; await P.showChipTemperature.call(device); return device.triggers; };

  assert.deepEqual(await show(62.8), [], 'the first reading is no rise');
  assert.equal(device.caps.get(CAP), 63);
  assert.deepEqual(await show(62.6), []);
  assert.equal(device.writes.length, 1, 'the same whole degree is not written again');
  assert.deepEqual(await show(71.2), [
    { id: 'aquaclean_chip_temperature_rise', tokens: { value: 71 }, state: { previous: 63, current: 71 } }
  ]);
  assert.deepEqual(await show(70), []);
  assert.deepEqual(await show(71), [], 'hovering is one event');

  await show(null);
  assert.equal(device.caps.get(CAP), 71, 'kept over a short break');
  device._chipMissingSince -= 5 * 60 * 1000;
  await show(null);
  assert.equal(device.caps.get(CAP), null);

  // Firmware without the sensor: no tile. It goes only when the proxy has said so, comes
  // with the first reading after an update, and a tile that cannot be made is tried once.
  const old = makeDevice({ capabilities: [CAP], settings: { proxy_host: '10.0.0.1' } });
  let ble = { chipTemperature: null, chipSensor: null };
  const calls = [];
  old.bleManager = () => ble;
  old.removeCapability = async id => { calls.push(['remove', id]); old.caps.delete(id); };
  old.addCapability = async id => { calls.push(['add', id]); old.caps.set(id, null); };
  const look = async next => { ble = next; await P.showChipTemperature.call(old); await P.showChipTemperature.call(old); };
  await look(ble);
  assert.deepEqual(calls, []);
  await look({ chipTemperature: 60, chipSensor: false });
  assert.deepEqual(calls, [['remove', CAP]], 'an old reading does not bring it back');
  assert.deepEqual(old.writes, []);
  await look({ chipTemperature: null, chipSensor: true });
  assert.equal(calls.length, 1);
  await look({ chipTemperature: 80, chipSensor: true });
  assert.deepEqual(calls, [['remove', CAP], ['add', CAP]]);
  assert.equal(old.caps.get(CAP), 80);
  assert.deepEqual(old.triggers, []);
  let tries = 0;
  old.removeCapability = async () => { tries += 1; throw new Error('no'); };
  ble = { chipTemperature: null, chipSensor: false };
  await assert.rejects(() => P.showChipTemperature.call(old), /no/);
  await P.showChipTemperature.call(old);
  assert.equal(tries, 1);
});

test('new proxy firmware: one notification, a Flow per toilet, and a failure of one stops nothing', async () => {
  const settings = new Map();
  const notes = [];
  const device = makeDevice();
  const other = makeDevice();
  const elsewhere = makeDevice({ settings: { proxy_host: '10.0.0.9' } });
  for (const d of [device, other]) d.settings.proxy_host = '10.0.0.1';
  device.homey.settings = { get: key => settings.get(key), set: (key, value) => settings.set(key, value) };
  device.homey.notifications = { createNotification: async note => { notes.push(note); throw new Error('no'); } };
  const ran = [];
  device.homey.flow.getDeviceTriggerCard = id => ({ trigger: async (target, tokens) => { ran.push([id, target, tokens]); } });
  device.driver = { getDevices: () => [device, other, elsewhere] };
  const { news, auto } = P.firmwareBoard.call(device);

  assert.equal(news.read(), null);
  news.write({ at: 1, version: '1.2' });
  auto.write({ on: true });
  assert.deepEqual(news.read(), { at: 1, version: '1.2' });
  assert.deepEqual(auto.read(), { on: true });
  assert.deepEqual([...settings.keys()].sort(), ['firmware_auto', 'firmware_news']);

  await news.tell('1.2');
  assert.equal(notes.length, 1);
  assert.equal(device.errors.length, 1);
  assert.deepEqual(ran.map(([id, , tokens]) => [id, tokens]), Array(2).fill(['aquaclean_firmware_available', { version: '1.2' }]));
  assert.ok(ran[0][1] === device && ran[1][1] === other);
});

test('the first reading is a baseline: the lifetime figure never lands on the tiles', async () => {
  const device = makeDevice({
    capabilities: USAGE_CAPS,
    store: { usageCounts: { total: { aquaclean_user_sitting: 37 }, today: { aquaclean_user_sitting: 2 } } }
  });
  device.store.usageCounts.todayDate = P.getLocalDateStamp.call(device);

  const added = await P.applyUsageStatistics.call(device, COUNTERS(4812, 3100, 20, 900, 4700));
  assert.deepEqual(added, {});
  assert.deepEqual(device.writes, [], 'no tile changes: their Insights history starts at pairing');
  assert.equal(device.store.usageCounts.total.aquaclean_user_sitting, 37);
  assert.equal(device.store.usageCounts.toilet.counters.aquaclean_user_sitting, 4812);
});

test('switched off: a reading beyond what the polling counted adds nothing, is logged, and still moves the baseline', async () => {
  const device = makeDevice({ capabilities: USAGE_CAPS });
  await P.applyUsageStatistics.call(device, COUNTERS(100, 50, 5, 40, 90));
  await P.recordUsage.call(device, 'aquaclean_user_sitting', false, true);
  assert.equal(device.caps.get('aquaclean_visits_total'), 1, 'what the polling saw is counted as always');
  device.writes.length = 0;

  // The toilet counted three "users" where the polling saw one visit.
  const added = await P.applyUsageStatistics.call(device, COUNTERS(103, 52, 5, 41, 90));
  assert.deepEqual(added, {});
  assert.deepEqual(device.writes, [], 'no tile is touched');
  assert.equal(device.store.usageCounts.total.aquaclean_user_sitting, 1);
  assert.equal(device.store.usageCounts.today.aquaclean_user_sitting, 1);
  assert.equal(device.store.usageCounts.total.aquaclean_anal_shower_running, undefined);
  const would = device.logs.filter(entry => /would add/.test(entry[0]));
  assert.deepEqual(would.map(entry => entry[1]), [{
    aquaclean_user_sitting: 2, aquaclean_anal_shower_running: 2, aquaclean_dryer_running: 1
  }]);
  // The bookkeeping goes on, so switching the top-up on later adds nothing old.
  assert.deepEqual(device.store.usageCounts.toilet.counters, COUNTERS(103, 52, 5, 41, 90));
  assert.deepEqual(device.store.usageCounts.toilet.seen, {});
  toppingUp(device);
  assert.deepEqual(await P.applyUsageStatistics.call(device, COUNTERS(103, 52, 5, 41, 90)), {});
  assert.deepEqual(await P.applyUsageStatistics.call(device, COUNTERS(104, 52, 5, 41, 90)), { aquaclean_user_sitting: 1 });
});

test('uses the polling missed are added, uses it saw are not added twice', async () => {
  const device = toppingUp(makeDevice({ capabilities: USAGE_CAPS }));
  await P.applyUsageStatistics.call(device, COUNTERS(100, 50, 5, 40, 90));

  // One visit with an anal shower, both seen by the polling.
  await P.recordUsage.call(device, 'aquaclean_user_sitting', false, true);
  await P.recordUsage.call(device, 'aquaclean_anal_shower_running', false, true);
  assert.equal(device.caps.get('aquaclean_visits_total'), 1, 'counted at once, as before');

  // The toilet counted three visits and two showers in the same period.
  const added = await P.applyUsageStatistics.call(device, COUNTERS(103, 52, 5, 41, 90));
  assert.deepEqual(added, {
    aquaclean_user_sitting: 2, aquaclean_anal_shower_running: 1, aquaclean_dryer_running: 1
  });
  assert.equal(device.caps.get('aquaclean_visits_total'), 3);
  assert.equal(device.caps.get('aquaclean_visits_today'), 3);
  assert.equal(device.caps.get('aquaclean_anal_total'), 2);
  assert.equal(device.caps.get('aquaclean_dryer_total'), 1);
  assert.equal(device.caps.get('aquaclean_lady_total'), 0, 'untouched');

  // Nothing new at the toilet: nothing added.
  assert.deepEqual(await P.applyUsageStatistics.call(device, COUNTERS(103, 52, 5, 41, 90)), {});
  assert.equal(device.caps.get('aquaclean_visits_total'), 3);
});

test('a visit still under way at the reading is not counted a second time later', async () => {
  const device = makeDevice({ capabilities: USAGE_CAPS });
  await P.applyUsageStatistics.call(device, COUNTERS(100, 0, 0, 0, 0));

  // Seated now; the toilet only counts the visit when it ends.
  await P.recordUsage.call(device, 'aquaclean_user_sitting', false, true);
  assert.deepEqual(await P.applyUsageStatistics.call(device, COUNTERS(100, 0, 0, 0, 0)), {});
  assert.equal(device.store.usageCounts.toilet.carry.aquaclean_user_sitting, 1);

  // The visit ended and the toilet counted it. It is the one already counted.
  assert.deepEqual(await P.applyUsageStatistics.call(device, COUNTERS(101, 0, 0, 0, 0)), {});
  assert.equal(device.caps.get('aquaclean_visits_total'), 1);

  // A seat sensor that flaps cannot bank an unlimited credit against real misses.
  for (let edge = 0; edge < 9; edge += 1) {
    await P.recordUsage.call(device, 'aquaclean_user_sitting', false, true);
  }
  await P.applyUsageStatistics.call(device, COUNTERS(101, 0, 0, 0, 0));
  assert.equal(device.store.usageCounts.toilet.carry.aquaclean_user_sitting, 2);
});

test('a counter that goes backwards or jumps absurdly is a new baseline, not a count', async () => {
  const device = toppingUp(makeDevice({ capabilities: USAGE_CAPS }));
  await P.applyUsageStatistics.call(device, COUNTERS(5000, 10, 10, 10, 10));

  assert.deepEqual(await P.applyUsageStatistics.call(device, COUNTERS(11, 10, 10, 10, 10)), {});
  assert.equal(device.store.usageCounts.toilet.counters.aquaclean_user_sitting, 11);
  assert.deepEqual(device.store.usageCounts.toilet.carry, {},
    'a fresh baseline owes nothing: the next missed use must count in full');
  assert.deepEqual(await P.applyUsageStatistics.call(device, COUNTERS(12, 10, 10, 10, 10)),
    { aquaclean_user_sitting: 1 });

  // 3000 visits since the reading a moment ago is not a gap in the polling.
  assert.deepEqual(await P.applyUsageStatistics.call(device, COUNTERS(3012, 10, 10, 10, 10)), {});
  assert.equal(device.caps.get('aquaclean_visits_total'), 1);

  // The same jump after a month without contact is still too much; a hundred
  // a day is the ceiling.
  const later = Date.now() + (30 * 24 * 60 * 60 * 1000);
  assert.deepEqual(await P.applyUsageStatistics.call(device, COUNTERS(9000, 10, 10, 10, 10), later), {});
  const added = await P.applyUsageStatistics.call(
    device, COUNTERS(9300, 10, 10, 10, 10), later + (30 * 24 * 60 * 60 * 1000),
  );
  assert.deepEqual(added, { aquaclean_user_sitting: 300 }, 'a month of real use is believed');
});

test('a counter reading that is first past midnight still zeroes the today tiles', async () => {
  const device = toppingUp(makeDevice({
    capabilities: USAGE_CAPS,
    values: { aquaclean_visits_today: 4, aquaclean_anal_today: 3, aquaclean_visits_total: 40 },
    store: {
      usageCounts: {
        total: { aquaclean_user_sitting: 40 },
        today: { aquaclean_user_sitting: 4, aquaclean_anal_shower_running: 3 },
        todayDate: '2000-01-01',
        toilet: { counters: COUNTERS(100, 50, 5, 40, 90), seen: {}, carry: {}, readAt: Date.now() - 60000 }
      }
    }
  }));

  const added = await P.applyUsageStatistics.call(device, COUNTERS(101, 50, 5, 40, 90));
  assert.deepEqual(added, { aquaclean_user_sitting: 1 });
  assert.equal(device.caps.get('aquaclean_visits_today'), 1, 'yesterday is gone, the missed visit counts');
  assert.equal(device.caps.get('aquaclean_anal_today'), 0, 'a tile nothing was added to is zeroed too');
  assert.equal(device.caps.get('aquaclean_visits_total'), 41);
});

test('edge counting is exactly what it was while the toilet has not answered', async () => {
  const device = makeDevice({ capabilities: USAGE_CAPS });
  await P.recordUsage.call(device, 'aquaclean_anal_shower_running', false, true);
  await P.recordUsage.call(device, 'aquaclean_anal_shower_running', true, false);
  await P.recordUsage.call(device, 'aquaclean_anal_shower_running', false, true);
  assert.equal(device.caps.get('aquaclean_anal_total'), 2);
  assert.equal(device.store.usageCounts.toilet, null);
});

test('the lifetime figures are shown under device information, written only on change', async () => {
  const device = makeDevice();
  let writes = 0;
  const setSettings = device.setSettings;
  device.setSettings = async update => { writes += 1; return setSettings(update); };
  device.homey.__ = key => (key === 'state.lifetime_usage'
    ? '{{visits}} visits, anal shower {{anal}}, lady shower {{lady}}, dryer {{dryer}}, odour extraction {{odour}}'
    : key);

  await P.applyLifetimeUsage.call(device, COUNTERS(4812, 3100, 20, 900, 4700));
  assert.equal(device.settings.info_usage_counters,
    '4812 visits, anal shower 3100, lady shower 20, dryer 900, odour extraction 4700');
  await P.applyLifetimeUsage.call(device, COUNTERS(4812, 3100, 20, 900, 4700));
  assert.equal(writes, 1);
});

const pollDevice = values => {
  const device = makeDevice({
    capabilities: ['aquaclean_user_sitting', 'aquaclean_anal_shower_running',
      'aquaclean_lady_shower_running', 'aquaclean_descaling_state'],
    values: {
      aquaclean_user_sitting: false,
      aquaclean_anal_shower_running: false,
      aquaclean_lady_shower_running: false,
      aquaclean_descaling_state: 'idle',
      ...values
    }
  });
  device.polls = [];
  Object.assign(device, {
    _busy: false,
    _deleted: false,
    _controlRequestsWaiting: 0,
    _lastBackgroundPollFinishedAt: 0,
    _nextReconnectAt: 0,
    isSessionReady: () => false,
    refreshUsageStatistics: async () => { device.polls.push('statistics'); },
    refreshStatus: async options => { device.polls.push(`full ${JSON.stringify(options)}`); },
    refreshLiveStatus: async () => { device.polls.push('live'); }
  });
  return device;
};
const pollOnce = async device => {
  device._lastBackgroundPollFinishedAt = 0;
  await P.pollStatus.call(device);
  return device.polls.at(-1);
};

test('the slower reads replace a live poll while idle, and never run during a visit', async () => {
  const device = pollDevice();
  const now = Date.now();
  device._lastFullStatusAt = now;
  device._lastStatisticsReadAt = now;
  device._statisticsDue = false;
  assert.equal(await pollOnce(device), 'live');

  // Five minutes since the last full read: all eight parameters, once.
  device._lastFullStatusAt = now - (5 * 60 * 1000);
  assert.equal(await pollOnce(device), 'full {"skipIfBusy":true}');

  // An hour since the counters were read: they go first.
  device._lastStatisticsReadAt = now - (60 * 60 * 1000);
  assert.equal(await pollOnce(device), 'statistics');

  // The toilet's own list of faults: when it is time, unless the toilet has none.
  device._statisticsDue = false;
  device._lastStatisticsReadAt = now;
  device._lastFullStatusAt = now;
  device._faultLogDueAt = now + 1000;
  assert.equal(await pollOnce(device), 'live');
  device.refreshFaultLog = async () => { device.polls.push('faults'); };
  device._faultLogDueAt = now;
  assert.equal(await pollOnce(device), 'faults');

  // Someone sits down. Whatever is due waits: the live poll is all that runs.
  device.caps.set('aquaclean_user_sitting', true);
  device._statisticsDue = true;
  assert.equal(await pollOnce(device), 'live');
  device.caps.set('aquaclean_user_sitting', false);
  device.caps.set('aquaclean_lady_shower_running', true);
  assert.equal(await pollOnce(device), 'live');
});

test('a failed counter read is not retried on every poll, a paused one not at all', async () => {
  const device = pollDevice();
  device._lastFullStatusAt = Date.now();
  device._statisticsDue = true;
  device._lastStatisticsAttemptAt = Date.now() - 1000;
  assert.equal(await pollOnce(device), 'live', 'the last attempt was a second ago');

  device._lastStatisticsAttemptAt = Date.now() - (5 * 60 * 1000);
  assert.equal(await pollOnce(device), 'statistics');

  device.store.optionalReads = { statistics: { failures: 2, disabledUntil: Date.now() + 60000 } };
  device._optionalReads = null;
  assert.equal(await pollOnce(device), 'live');
});

test('during a descaling run every idle poll is a full one, so the minutes count down', async () => {
  const device = pollDevice({ aquaclean_descaling_state: 'running' });
  device._lastFullStatusAt = Date.now();
  device._lastStatisticsReadAt = Date.now();
  device._statisticsDue = false;
  for (const state of ['preparing', 'waiting', 'running']) {
    device.caps.set('aquaclean_descaling_state', state);
    assert.equal(await pollOnce(device), 'full {"skipIfBusy":true}', state);
  }
  // A value of parameter 4 this app has no name for shows as "unknown". The
  // firmware of the bridge reads a fifth step for the Mera family, so that is
  // most likely the middle of a run: the countdown keeps its pace.
  device.caps.set('aquaclean_descaling_state', 'unknown');
  assert.equal(await pollOnce(device), 'full {"skipIfBusy":true}', 'unknown is not idle');
  // Idle, and a device that has not read the state yet, keep the slow cadence.
  device.caps.set('aquaclean_descaling_state', 'idle');
  assert.equal(await pollOnce(device), 'live');
  device.caps.set('aquaclean_descaling_state', null);
  assert.equal(await pollOnce(device), 'live');
  // Someone seated always wins: nothing slow is asked during a visit.
  device.caps.set('aquaclean_descaling_state', 'running');
  device.caps.set('aquaclean_user_sitting', true);
  assert.equal(await pollOnce(device), 'live');
});

test('a value of parameter 4 outside the four named states shows as unknown, which is where the fast cadence comes from', () => {
  const source = fs.readFileSync(path.join(ROOT, 'drivers', 'mera_comfort', 'device.js'), 'utf8');
  assert.match(source, /aquaclean_descaling_state: DESCALING_STATES\[state\.descalingState\] \|\| 'unknown'/);
  const notes = fs.readFileSync(path.join(ROOT, 'docs', 'PROTOCOL.md'), 'utf8');
  assert.match(notes, /five steps/, 'the firmware\'s reading is noted beside the table');
  assert.match(notes, /Which numbers does parameter 4 go through/i, 'and what to watch for on a real run');
});

test('a counter read tops up the tiles, shows the lifetime figures and keeps score', async () => {
  const device = toppingUp(makeDevice({ capabilities: USAGE_CAPS }));
  const operations = [];
  let answer = { ok: true, counters: COUNTERS(100, 50, 5, 40, 90), raw: { 18: '64000000' } };
  device.runProtocolOperation = async operation => { operations.push(operation); return answer; };

  await P.refreshUsageStatistics.call(device);
  assert.equal(operations[0].keepWarm, false, 'the toilet is released again straight away');
  assert.equal(device._statisticsDue, false);
  assert.ok(device.settings.info_usage_counters, 'the lifetime figures reach the settings');
  assert.equal(device.logs.filter(entry => /usage counters read/.test(entry[0])).length, 1);

  answer = { ok: true, counters: COUNTERS(102, 50, 5, 40, 90), raw: {} };
  const second = await P.refreshUsageStatistics.call(device);
  assert.deepEqual(second.added, { aquaclean_user_sitting: 2 });
  assert.equal(device.logs.filter(entry => /usage counters read/.test(entry[0])).length, 1,
    'the raw answers are logged once per app start, not hourly');

  // A refusal is recorded against the request and changes no tile.
  answer = { ok: false, error: refusal() };
  assert.equal(await P.refreshUsageStatistics.call(device), null);
  assert.equal(device.store.optionalReads.statistics.failures, 1);
  assert.equal(device.caps.get('aquaclean_visits_total'), 2);
});

// The same paths once more, this time through the real protocol code and a
// toilet that answers in frames, so the pieces are proven to fit together.

test('end to end: the counters are read over the wire in one session, then the live status', async () => {
  const toilet = makeToilet(({ procedure, args }) => {
    if (procedure === 0x49) return { result: le32(1000 + args[0]) };
    if (procedure === 0x4b) return { result: Buffer.alloc(50, 1) };
    if (procedure === 0x0d) return { result: systemState([0, 0, 0, 0]) };
    return {};
  });
  const device = settingsDevice({ ready: true, protocol: toilet.protocol });
  for (const id of USAGE_CAPS) device.caps.set(id, null);
  const states = [];
  device.storeOperationResult = async ({ state, stateScope }) => { states.push([stateScope, state.userIsSitting]); };

  const result = await P.refreshUsageStatistics.call(device);

  const asked = toilet.requests.map(request => [request.procedure, request.args[0]]);
  assert.deepEqual(asked.slice(0, 6), [[0x49, 18], [0x49, 3], [0x49, 6], [0x49, 12], [0x49, 13], [0x49, 17]]);
  // Then the ones of the shared tiles, none twice, and the lists of durations.
  assert.deepEqual(asked.filter(([procedure]) => procedure === 0x49).slice(6).map(([, index]) => index).sort((a, b) => a - b),
    [0, 1, 10, 11, 14, 15, 20, 21, 22, 23]);
  assert.deepEqual([...new Set(asked.filter(([procedure]) => procedure === 0x4b).map(([, timer]) => timer))], [0, 1, 4]);
  assert.deepEqual(asked.at(-1), [0x0d, 4]);
  assert.equal(device.caps.get('aqc_stat_profile_1'), 1020);
  assert.equal(device.store.armCleaning.count, 1017);
  assert.deepEqual(result.counters, COUNTERS(1018, 1003, 1006, 1012, 1013));
  assert.deepEqual(states, [['live', false]], 'the poll it replaced still happened');
  assert.equal(device.store.usageCounts.toilet.counters.aquaclean_dryer_running, 1012);
});

test('end to end: a toilet that refuses the counters costs one request and nothing else', async () => {
  const toilet = makeToilet(({ procedure }) => {
    if (procedure === 0x49) return { status: 0x80 };
    if (procedure === 0x0d) return { result: systemState([1, 0, 0, 0]) };
    return {};
  });
  const device = settingsDevice({ ready: true, protocol: toilet.protocol });
  const states = [];
  device.storeOperationResult = async ({ state }) => { states.push(state.userIsSitting); };

  assert.equal(await P.refreshUsageStatistics.call(device), null);
  assert.deepEqual(toilet.requests.map(request => request.procedure), [0x49, 0x0d]);
  assert.deepEqual(states, [true], 'the status read that follows is unaffected');
  assert.equal(device.store.optionalReads.statistics.failures, 1);
  assert.equal(device.store.usageCounts, undefined, 'the counting is untouched');
});

test('end to end: silence on the odour switch is checked against the link, then let go', async () => {
  const toilet = makeToilet(({ procedure }) => {
    if (procedure === 0x07) return { silent: true };
    if (procedure === 0x0d) return { result: systemState([1]) };
    return {};
  });
  const device = odourDevice();
  const startedAt = Date.now();
  const answer = await P.readSessionOdourExtraction.call(device, { protocol: toilet.protocol });

  assert.equal(answer, undefined);
  assert.deepEqual(toilet.requests.map(request => [request.procedure, request.args[0]]),
    [[0x07, 0], [0x0d, 1]], 'one question, one check that the toilet is still there');
  const waited = Date.now() - startedAt;
  assert.ok(waited >= 2400 && waited < 4000, `waited ${waited} ms, not the usual eight seconds`);
  assert.equal(device.store.optionalReads.session_odour.failures, 1);
});

test('end to end: the session odour switch read over the wire', async () => {
  const toilet = makeToilet(({ procedure }) => (procedure === 0x07 ? { result: Buffer.from([0, 0]) } : {}));
  const answer = await P.readSessionOdourExtraction.call(odourDevice(), { protocol: toilet.protocol });
  assert.equal(answer, false);
  assert.deepEqual(toilet.requests, [{ context: 0x01, procedure: 0x07, args: [0] }]);
});

test('counters are read again after an outage and on "read device information now"', async () => {
  const device = makeDevice({ capabilities: ['aquaclean_connection_state'] });
  device._statisticsDue = false;
  device._connectionLossNotified = true;
  device.caps.set('aquaclean_connection_state', 'disconnected');
  await P.setConnectionState.call(device, 'connected');
  assert.equal(device._statisticsDue, true, 'what happened during the outage is in the counters');

  const { session } = settingsSession();
  const forced = settingsDevice(session);
  forced._statisticsDue = false;
  forced.store.optionalReads = { statistics: { failures: 2, disabledUntil: Date.now() + 60000 } };
  await P.refreshSettingsAndMaintenance.call(forced, { forceInformation: true });
  assert.equal(forced._statisticsDue, true);
  assert.equal(P.isOptionalReadEnabled.call(forced, 'statistics'), true,
    'the user asked for everything to be read again');
});

// ---------------------------------------------------------------------------
// The manifest and the texts.

const allCards = [...appJson.flow.triggers, ...appJson.flow.conditions, ...appJson.flow.actions];
const findCard = id => allCards.find(item => item.id === id);
const NEW_CARDS = [
  'aquaclean_descaling_time_left_changed', 'aquaclean_service_state_changed',
  'aquaclean_action_set_session_level', 'aquaclean_action_set_water_hardness',
  'aquaclean_action_set_odour_run_on',
  // Fix round 2.
  'aquaclean_days_until_shower_lock_below', 'aquaclean_condition_days_until_shower_lock',
  'aquaclean_condition_descaling_time_left', 'aquaclean_condition_service_state',
  'aquaclean_since_arm_cleaning', 'aquaclean_chip_temperature_rise',
  'aquaclean_firmware_available'
];
const translated = (object, what) => {
  assert.deepEqual(Object.keys(object).sort(), [...LANGS].sort(), what);
  for (const lang of LANGS) {
    assert.ok(typeof object[lang] === 'string' && object[lang].trim(), `${what} ${lang}`);
    assert.ok(!/\u2014| \u2013 /.test(object[lang]), `${what} ${lang}: dash`);
  }
};

test('the new capabilities are defined in 13 languages, the alarm stays Homey\'s own', () => {
  assert.equal(appJson.capabilities.alarm_problem, undefined);

  const timeLeft = appJson.capabilities.aquaclean_descaling_time_left;
  assert.equal(timeLeft.type, 'number');
  assert.equal(timeLeft.setable, false);
  translated(timeLeft.title, 'time left title');
  translated(timeLeft.units, 'time left units');

  const service = appJson.capabilities.aquaclean_service_state;
  assert.equal(service.type, 'enum');
  assert.deepEqual(service.values.map(value => value.id), ['ok', 'shower_arm', 'dryer_arm', 'both', 'unknown']);
  translated(service.title, 'service title');
  for (const value of service.values) translated(value.title, `service value ${value.id}`);
  for (const definition of [timeLeft, service]) {
    assert.ok(fs.existsSync(path.join(ROOT, definition.icon)), definition.icon);
  }
});

test('the new cards are for the proxy device, in 13 languages, with every argument named', () => {
  for (const id of NEW_CARDS) {
    const card = findCard(id);
    assert.ok(card, id);
    assert.deepEqual(card.args[0], { name: 'device', type: 'device', filter: `driver_id=mera_comfort${id === 'aquaclean_chip_temperature_rise' ? '&capabilities=aquaclean_chip_temperature' : ''}` }, id);
    translated(card.title, `${id} title`);
    if (card.hint) translated(card.hint, `${id} hint`);
    const named = card.args.filter(arg => arg.type !== 'device');
    if (named.length) translated(card.titleFormatted, `${id} titleFormatted`);
    for (const arg of named) {
      for (const lang of LANGS) {
        assert.ok(card.titleFormatted[lang].includes(`[[${arg.name}]]`), `${id} ${lang} [[${arg.name}]]`);
      }
      for (const value of arg.values || []) translated(value.label, `${id} ${arg.name} ${value.id}`);
    }
    for (const token of card.tokens || []) translated(token.title, `${id} token ${token.name}`);
  }
  // Translated, not copied: the long texts differ in every language.
  for (const [id, field] of [['aquaclean_action_set_session_level', 'hint'],
    ['aquaclean_action_set_water_hardness', 'hint'], ['aquaclean_action_set_odour_run_on', 'hint'],
    ['aquaclean_service_state_changed', 'hint'], ['aquaclean_descaling_time_left_changed', 'title']]) {
    assert.equal(new Set(LANGS.map(lang => findCard(id)[field][lang])).size, LANGS.length, `${id} ${field}`);
  }
});

test('the card arguments are the values the device expects', () => {
  const hardness = findCard('aquaclean_action_set_water_hardness').args.find(arg => arg.name === 'hardness');
  assert.deepEqual(hardness.values.map(value => value.id), ['0', '1', '2']);
  const state = findCard('aquaclean_action_set_odour_run_on').args.find(arg => arg.name === 'state');
  assert.deepEqual(state.values.map(value => value.id), ['on', 'off']);
  const level = findCard('aquaclean_action_set_session_level').args.find(arg => arg.name === 'value');
  assert.deepEqual([level.min, level.max, level.step], [0, 5, 1]);

  assert.deepEqual(findCard('aquaclean_descaling_time_left_changed').tokens.map(token => [token.name, token.type]),
    [['minutes', 'number']]);
  assert.deepEqual(findCard('aquaclean_service_state_changed').tokens.map(token => [token.name, token.type]),
    [['state', 'string']]);
});

test('the settings page keeps what the app itself uses; what the toilet stores has tiles and pages', () => {
  const ids = driver.settings.map(item => (item.type === 'group' ? item.children.map(child => child.id) : item.id));
  assert.deepEqual(ids.slice(0, 3), ['anal_status_parameter', 'odour_auto_tracking', 'odour_run_on_seconds']);
  assert.deepEqual(driver.settings.slice(3).map(group => group.label.en), ['Bluetooth and polling', 'Device information', 'Bluetooth proxy']);
  assert.deepEqual(ids.at(-1), ['proxy_host', 'proxy_port']);

  const information = driver.settings.find(item => (item.children || []).some(child => child.id === 'info_read_at'));
  const label = information.children.find(child => child.id === 'info_usage_counters');
  assert.equal(label.type, 'label');
  translated(label.label, 'usage label');

  // The hint names the switch on the device page by the title it has there.
  const seconds = driver.settings.find(item => item.id === 'odour_run_on_seconds');
  translated(seconds.hint, 'run-on seconds hint');
  // The default is the one the code falls back to.
  assert.equal(seconds.value, 140);
  // It says that the toilet can run longer than the time counted here.
  for (const item of [seconds]) {
    assert.match(item.hint.en, /about 2 minutes, but can last longer while someone is near the toilet/);
    assert.match(item.hint.no, /omtrent 2 minutter, men (det )?kan vare lenger når noen er nær toalettet/);
  }
  assert.ok(!/\bonly\b/.test(seconds.hint.en));
  assert.ok(!/\bkun\b/.test(seconds.hint.no));
  for (const lang of LANGS) {
    assert.ok(seconds.hint[lang].includes(appJson.capabilities.aqc_odor_run_on.title[lang]), `${lang}: the hint names the switch`);
  }
});

test('the new locale keys exist in all 13 languages with the same placeholders', () => {
  const keys = ['error.setting_refused', 'state.lifetime_usage', 'setting.water_hardness',
    'warning.lady_oscillation', 'repair.users.stored_intro_remote', 'repair.users.reading', 'repair.users.not_there',
    'repair.status.read_info', 'repair.status.restart_proxy_how', 'repair.status.clear_cache_how', 'repair.facts.last_saved',
    'setting.odour_run_on', 'service_state.ok', 'service_state.shower_arm',
    'service_state.dryer_arm', 'service_state.both', 'service_state.unknown'];
  const get = (object, key) => key.split('.').reduce((node, part) => (node ? node[part] : undefined), object);
  const holders = text => (text.match(/\{\{\w+\}\}/g) || []).sort();
  const english = locale('en');

  for (const key of keys) {
    const texts = LANGS.map(lang => get(locale(lang), key));
    texts.forEach((text, index) => {
      assert.ok(typeof text === 'string' && text.trim(), `${key} ${LANGS[index]}`);
      assert.ok(!/\u2014| \u2013 /.test(text), `${key} ${LANGS[index]}: dash`);
      assert.deepEqual(holders(text), holders(get(english, key)), `${key} ${LANGS[index]} placeholders`);
    });
  }
  for (const key of ['error.setting_refused', 'state.lifetime_usage', 'service_state.both',
    'warning.lady_oscillation', 'repair.users.stored_intro_remote', 'repair.users.not_there', 'repair.status.clear_cache_how']) {
    assert.equal(new Set(LANGS.map(lang => get(locale(lang), key))).size, LANGS.length, `${key} translated`);
  }
  assert.deepEqual(holders(english.state.lifetime_usage),
    ['{{anal}}', '{{dryer}}', '{{lady}}', '{{odour}}', '{{visits}}']);

  // The enum titles on the device page and the trigger token say the same.
  const service = appJson.capabilities.aquaclean_service_state;
  for (const value of service.values) {
    for (const lang of LANGS) {
      assert.equal(locale(lang).service_state[value.id], value.title[lang], `${value.id} ${lang}`);
    }
  }
});

// ---------------------------------------------------------------------------
// app.js: the cards do what they say.

test('the new action cards call the device with the values of the card', async () => {
  const listeners = {};
  const cardStub = id => ({ registerRunListener: listener => { listeners[id] = listener; } });
  const app = Object.create(GeberitAquaCleanApp.prototype);
  app.homey = {
    flow: {
      getActionCard: cardStub,
      getConditionCard: cardStub,
      getDeviceTriggerCard: cardStub
    }
  };
  app.registerFlowCards();

  const calls = [];
  const device = {
    writeSessionSetting: async (...args) => { calls.push(['session', ...args]); },
    writeConfigSetting: async (...args) => { calls.push(['config', ...args]); }
  };

  await listeners.aquaclean_action_set_session_step({ device, setting: 'profile_anal_pressure', value: 4 });
  await listeners.aquaclean_action_set_water_hardness({ device, hardness: '2' });
  await listeners.aquaclean_action_set_odour_run_on({ device, state: 'on' });
  await listeners.aquaclean_action_set_odour_run_on({ device, state: 'off' });

  assert.deepEqual(calls, [
    ['session', 'profile_anal_pressure', 3],
    ['config', 'water_hardness', '2'],
    ['config', 'odour_run_on', true],
    ['config', 'odour_run_on', false]
  ]);
  for (const id of NEW_CARDS.filter(item => item.includes('_action_'))) {
    assert.equal(typeof listeners[id], 'function', `${id} is registered`);
  }
});

// ---------------------------------------------------------------------------
// Fix round 2: the conditions of the two newer readings, and the days until
// the shower is locked.

const registeredListeners = () => {
  const listeners = {};
  const cardStub = id => ({ registerRunListener: listener => { listeners[id] = listener; } });
  const app = Object.create(GeberitAquaCleanApp.prototype);
  app.homey = { flow: { getActionCard: cardStub, getConditionCard: cardStub, getDeviceTriggerCard: cardStub } };
  app.registerFlowCards();
  return listeners;
};
const cardDevice = values => ({
  hasCapability: id => id in values,
  getCapabilityValue: id => values[id]
});

test('"is more than N minutes of descaling left" and "the arm cleaning status is" answer from the tile, and false without one', async () => {
  const listeners = registeredListeners();
  const left = listeners.aquaclean_condition_descaling_time_left;
  const status = listeners.aquaclean_condition_service_state;

  assert.equal(await left({ device: cardDevice({ aquaclean_descaling_time_left: 25 }), minutes: 20 }), true);
  assert.equal(await left({ device: cardDevice({ aquaclean_descaling_time_left: 20 }), minutes: 20 }), false, 'more than, not at least');
  assert.equal(await left({ device: cardDevice({ aquaclean_descaling_time_left: 0 }), minutes: 0 }), false);
  // No capability, or no value yet: "unknown" is not "a lot left".
  assert.equal(await left({ device: cardDevice({}), minutes: 0 }), false);
  assert.equal(await left({ device: cardDevice({ aquaclean_descaling_time_left: null }), minutes: 0 }), false);

  for (const state of ['ok', 'shower_arm', 'dryer_arm', 'both']) {
    assert.equal(await status({ device: cardDevice({ aquaclean_service_state: state }), state }), true, state);
  }
  assert.equal(await status({ device: cardDevice({ aquaclean_service_state: 'both' }), state: 'shower_arm' }), false,
    'the status is one of four, not a set');
  assert.equal(await status({ device: cardDevice({ aquaclean_service_state: 'unknown' }), state: 'ok' }), false);
  assert.equal(await status({ device: cardDevice({}), state: 'ok' }), false);
  assert.equal(await status({ device: cardDevice({ aquaclean_service_state: null }), state: 'ok' }), false);
  assert.equal(await status({ device: cardDevice({ aquaclean_service_state: null }), state: undefined }), false);

  // The dropdown offers the four states the toilet reports, with the titles of
  // the tile, and not the app's own "unknown".
  const card = findCard('aquaclean_condition_service_state');
  const arg = card.args.find(item => item.name === 'state');
  assert.equal(arg.type, 'dropdown');
  assert.deepEqual(arg.values.map(value => value.id), ['ok', 'shower_arm', 'dryer_arm', 'both']);
  const tile = appJson.capabilities.aquaclean_service_state;
  for (const value of arg.values) {
    assert.deepEqual(value.label, tile.values.find(item => item.id === value.id).title, value.id);
    for (const lang of LANGS) assert.equal(value.label[lang], locale(lang).service_state[value.id], `${value.id} ${lang}`);
  }
  const minutes = findCard('aquaclean_condition_descaling_time_left').args.find(item => item.name === 'minutes');
  assert.deepEqual([minutes.type, minutes.min, minutes.max], ['number', 0, 1440]);
  for (const id of ['aquaclean_condition_descaling_time_left', 'aquaclean_condition_service_state',
    'aquaclean_condition_days_until_shower_lock']) {
    const found = appJson.flow.conditions.find(item => item.id === id);
    for (const lang of LANGS) {
      for (const field of ['title', 'titleFormatted']) {
        assert.match(found[field][lang], /!\{\{[^|{}]+\|[^|{}]+\}\}/, `${id} ${field} ${lang}: can be inverted`);
        assert.ok(!/[()\u2014]| \u2013 /.test(found[field][lang]), `${id} ${field} ${lang}: no parentheses, no dashes`);
      }
    }
    assert.equal(new Set(LANGS.map(lang => found.title[lang])).size, LANGS.length, `${id} translated`);
  }
});

const descale = overrides => ({
  unpostedShowerCycles: 0,
  daysUntilNextDescale: 58,
  daysUntilShowerRestricted: 14,
  showerCyclesUntilConfirmation: 0,
  lastDescaleAt: 1_760_000_000,
  lastDescalePromptAt: 1_765_000_000,
  numberOfDescaleCycles: 3,
  ...overrides
});
const maintenanceDevice = values => makeDevice({
  capabilities: ['aquaclean_days_until_descaling', 'aquaclean_days_until_filter', 'aquaclean_days_until_shower_lock'],
  values
});

test('days until the shower is locked: the days until descaling plus the days of grace, as the firmware reads them', async () => {
  const device = maintenanceDevice();
  await P.applyMaintenance.call(device, descale(), { daysUntilFilterChange: 200 });
  assert.equal(device.caps.get('aquaclean_days_until_shower_lock'), 72);
  assert.equal(device.caps.get('aquaclean_days_until_descaling'), 58, 'the older tile is what it was');
  assert.deepEqual(device.triggers, [], 'a first value is no drop');

  // A day later both tiles drop, and each fires its own card with the state the
  // run listener compares.
  await P.applyMaintenance.call(device, descale({ daysUntilNextDescale: 57 }), { daysUntilFilterChange: 200 });
  assert.deepEqual(device.triggers.map(item => [item.id, item.tokens, item.state]), [
    ['aquaclean_days_until_descaling_below', { days: 57 }, { previous: 58, current: 57 }],
    ['aquaclean_days_until_shower_lock_below', { days: 71 }, { previous: 72, current: 71 }]
  ]);

  // Past due: the grace runs down while "days until descaling" stays at 0.
  device.triggers.length = 0;
  await P.applyMaintenance.call(device, descale({ daysUntilNextDescale: 0, daysUntilShowerRestricted: 9 }), null);
  assert.equal(device.caps.get('aquaclean_days_until_shower_lock'), 9);
  assert.deepEqual(device.triggers.at(-1).state, { previous: 71, current: 9 });

  // After a descaling it jumps up again: a rise fires nothing.
  device.triggers.length = 0;
  await P.applyMaintenance.call(device, descale({ daysUntilNextDescale: 180, daysUntilShowerRestricted: 14 }), null);
  assert.equal(device.caps.get('aquaclean_days_until_shower_lock'), 194);
  assert.deepEqual(device.triggers, []);

  // The card's own threshold decides per Flow, exactly as for the other two.
  const listeners = registeredListeners();
  const crossed = listeners.aquaclean_days_until_shower_lock_below;
  assert.equal(crossed({ days: 10 }, { previous: 12, current: 9 }), true);
  assert.equal(crossed({ days: 10 }, { previous: 9, current: 8 }), false, 'not again on every later drop');
  const below = listeners.aquaclean_condition_days_until_shower_lock;
  assert.equal(await below({ device: cardDevice({ aquaclean_days_until_shower_lock: 9 }), days: 10 }), true);
  assert.equal(await below({ device: cardDevice({ aquaclean_days_until_shower_lock: 10 }), days: 10 }), false);
  assert.equal(await below({ device: cardDevice({ aquaclean_days_until_shower_lock: null }), days: 10 }), false,
    'unknown must not read as urgent');
  assert.equal(await below({ device: cardDevice({}), days: 10 }), false);
});

test('numbers that are no plausible count of days are not shown, and what was read is logged once per start', async () => {
  for (const odd of [
    descale({ daysUntilShowerRestricted: 65535 }),
    descale({ daysUntilNextDescale: 65535, daysUntilShowerRestricted: 65535 }),
    descale({ daysUntilShowerRestricted: undefined }),
    descale({ daysUntilShowerRestricted: -1 }),
    descale({ daysUntilNextDescale: 1.5 }),
    null
  ]) {
    const device = maintenanceDevice({ aquaclean_days_until_shower_lock: 40 });
    await P.applyMaintenance.call(device, odd, null);
    assert.equal(device.caps.get('aquaclean_days_until_shower_lock'), 40, JSON.stringify(odd));
    assert.ok(!device.triggers.some(item => item.id === 'aquaclean_days_until_shower_lock_below'));
  }

  // A device paired before the capability existed, in the moment before it is added.
  const older = makeDevice({ capabilities: ['aquaclean_days_until_descaling'] });
  await P.applyMaintenance.call(older, descale(), null);
  assert.equal(older.caps.has('aquaclean_days_until_shower_lock'), false);

  const device = maintenanceDevice();
  await P.applyMaintenance.call(device, descale(), null);
  await P.applyMaintenance.call(device, descale({ daysUntilNextDescale: 57 }), null);
  const logged = device.logs.filter(entry => /descaling figures as read/.test(entry[0]));
  assert.equal(logged.length, 1);
  assert.deepEqual(logged[0][1], {
    daysUntilNextDescale: 58,
    daysUntilShowerRestricted: 14,
    daysUntilShowerLock: 72,
    lastDescaleAt: 1_760_000_000,
    lastDescalePromptAt: 1_765_000_000,
    numberOfDescaleCycles: 3
  });
});

test('the date descaling was requested is shown under Device information, and "-" when it never was', async () => {
  const device = makeDevice();
  await P.applyDeviceInformation.call(device, {
    descale: descale(), filter: null, information: {}
  });
  assert.equal(device.settings.info_descale_requested,
    P.formatLocalTime.call(device, new Date(1_765_000_000 * 1000), { day: '2-digit', month: '2-digit', year: 'numeric' }));
  assert.match(device.settings.info_descale_requested, /2025/);
  assert.notEqual(device.settings.info_descale_requested, device.settings.info_last_descale);

  const never = makeDevice();
  await P.applyDeviceInformation.call(never, {
    descale: descale({ lastDescalePromptAt: null }), filter: null, information: {}
  });
  assert.equal(never.settings.info_descale_requested, '-');
});

test('the shower lock tile, its cards and the label are in the manifest in 13 languages, in the app\'s own words', () => {
  const tile = appJson.capabilities.aquaclean_days_until_shower_lock;
  assert.equal(tile.type, 'number');
  assert.equal(tile.setable, false);
  assert.deepEqual([tile.min, tile.max, tile.decimals], [0, 3650, 0]);
  translated(tile.title, 'shower lock title');
  translated(tile.units, 'shower lock units');
  assert.deepEqual(tile.units, appJson.capabilities.aquaclean_days_until_descaling.units);
  assert.ok(fs.existsSync(path.join(ROOT, tile.icon)), tile.icon);

  const trigger = findCard('aquaclean_days_until_shower_lock_below');
  const twin = findCard('aquaclean_days_until_descaling_below');
  assert.deepEqual(trigger.args.map(arg => [arg.name, arg.type, arg.min, arg.max]),
    twin.args.map(arg => [arg.name, arg.type, arg.min, arg.max]));
  assert.deepEqual(trigger.tokens.map(token => [token.name, token.type]), [['days', 'number']]);
  const condition = findCard('aquaclean_condition_days_until_shower_lock');
  assert.deepEqual(condition.args.map(arg => [arg.name, arg.type]), [['device', 'device'], ['days', 'number']]);

  const information = driver.settings.find(item => item.type === 'group'
    && item.children.some(child => child.id === 'info_last_descale'));
  const ids = information.children.map(child => child.id);
  assert.equal(ids[ids.indexOf('info_descale_cycles') + 1], 'info_descale_requested');
  const label = information.children.find(child => child.id === 'info_descale_requested');
  assert.equal(label.type, 'label');
  translated(label.label, 'descale requested label');
  assert.equal(new Set(LANGS.map(lang => label.label[lang])).size, LANGS.length);
});

// ---------------------------------------------------------------------------
// Fix round 1: a request the toilet turns down in a way that is not a refusal
// status, and answers that are final.

// A device that polls through the real pollStatus and runProtocolOperation
// against a toilet that answers in frames. The pause between two connection
// attempts is not waited out.
const pollingDevice = toilet => {
  const session = { ready: true, protocol: toilet.protocol };
  const device = settingsDevice(session);
  device.failures = [];
  device.connections = 0;
  device.closed = 0;
  Object.assign(device, {
    _lastBackgroundPollFinishedAt: 0,
    _nextReconnectAt: 0,
    isSessionReady: () => true,
    ensureProtocolSession: async () => { device.connections += 1; return session; },
    closeProtocolSession: async () => { device.closed += 1; },
    handleRefreshFailure: async (label, error) => { device.failures.push(error.message); }
  });
  device.homey.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms, 2));
  return device;
};
const poll = async (device, { minutesLater = 0 } = {}) => {
  device._lastBackgroundPollFinishedAt = 0;
  if (minutesLater >= 5) device._lastStatisticsAttemptAt = 0;
  if (minutesLater >= 60) device._lastStatisticsReadAt = 0;
  await P.pollStatus.call(device);
};
const flowControlError = code => {
  const frame = buildControlFrame(Buffer.alloc(8));
  frame[1] = code;
  return frame;
};

test('a toilet that drops the link on the counter request is left alone after three attempts', async () => {
  let toilet = null;
  toilet = makeToilet(({ procedure, args }) => {
    if (procedure === 0x49) {
      setImmediate(() => toilet.protocol.close(linkLost()));
      return { silent: true };
    }
    if (procedure === 0x0d) return { result: systemState(new Array(args[0]).fill(0)) };
    return {};
  });
  const device = pollingDevice(toilet);
  const asked = () => toilet.requests.filter(request => request.procedure === 0x49).length;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await poll(device, { minutesLater: 5 });
    assert.equal(device.failures.length, attempt, 'the poll fails as a connection failure, as before');
    assert.equal(asked(), attempt * 2, 'two connection attempts per poll');
    assert.equal((device.store.optionalReads || {}).statistics === undefined
      ? 0 : device.store.optionalReads.statistics.failures, attempt === 1 ? 0 : Math.min(attempt - 1, 2));
    // The next ordinary poll works: the link is fine, so the request was the problem.
    await poll(device);
    assert.equal(device.failures.length, attempt, 'the status read after it is answered');
  }
  assert.equal(P.isOptionalReadEnabled.call(device, 'statistics'), false, 'paused for a week');
  assert.ok(device.store.optionalReads.statistics.disabledUntil > Date.now() + (6 * DAY));

  // Five minutes later, and an hour later: not asked again.
  await poll(device, { minutesLater: 5 });
  await poll(device, { minutesLater: 60 });
  assert.equal(asked(), 6);
  assert.equal(device.failures.length, 3);
});

test('a counter read that failed because the link really was down counts nothing against the request', async () => {
  let toilet = null;
  let linkDown = true;
  toilet = makeToilet(({ procedure, args }) => {
    if (linkDown) {
      setImmediate(() => toilet.protocol.close(linkLost()));
      return { silent: true };
    }
    if (procedure === 0x49) return { result: le32(1000 + args[0]) };
    if (procedure === 0x0d) return { result: systemState(new Array(args[0]).fill(0)) };
    return {};
  });
  const device = pollingDevice(toilet);
  for (const id of USAGE_CAPS) device.caps.set(id, null);

  await poll(device, { minutesLater: 5 }); // the counters: the link drops
  await poll(device);                      // the ordinary poll: it drops again
  assert.equal(device.failures.length, 2);
  linkDown = false;
  await poll(device);                      // back
  assert.equal(device.store.optionalReads, undefined, 'the link was the problem, not the request');
  assert.equal(P.isOptionalReadEnabled.call(device, 'statistics'), true);

  // And a counter read that is answered forgets one that threw before it.
  P.markOptionalReadThrew.call(device, 'statistics', linkLost());
  await poll(device, { minutesLater: 5 });
  assert.equal(device.store.usageCounts.toilet.counters.aquaclean_user_sitting, 1018);
  await poll(device);
  assert.equal(device.store.optionalReads, undefined);
});

test('a flow-control error on the counter request is the toilet saying no: three of them pause it', async () => {
  let toilet = null;
  toilet = makeToilet(({ procedure, args }) => {
    if (procedure === 0x49) {
      setImmediate(() => { toilet.protocol.queueNotification('a5', flowControlError(0x05)).catch(() => {}); });
      return { silent: true };
    }
    if (procedure === 0x0d) return { result: systemState(new Array(args[0]).fill(0)) };
    return {};
  });
  const device = pollingDevice(toilet);

  // An answered read, even a refused one, is next due in an hour.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await poll(device, { minutesLater: 60 });
    await poll(device, { minutesLater: 5 });
  }
  assert.deepEqual(device.failures, [], 'never a connection failure on the device page');
  assert.equal(toilet.requests.filter(request => request.procedure === 0x49).length, 3, 'one request per attempt');
  assert.equal(P.isOptionalReadEnabled.call(device, 'statistics'), false);
  assert.match(device.logs.filter(entry => /did not answer an optional request/.test(entry[0])).at(-1)[1].message,
    /flow-control error 0x05/);
});

test('an optional setting or the odour question that throws is judged by the next poll too', async () => {
  // The link drops on common setting 0, inside the settings read.
  const device = makeDevice();
  const dropped = {
    getCommonSetting: async () => { throw linkLost(); },
    getSystemState: async () => ({ state: {} })
  };
  await P.readConfigSettings.call(device, dropped, true);
  await P.readSessionOdourExtraction.call(device, sessionWith(async () => { throw linkLost(); }));
  assert.equal(device.store.optionalReads, undefined, 'nothing is counted yet');
  await P.settleOptionalReadsThatThrew.call(device, true);
  assert.equal(device.store.optionalReads.config_water_hardness.failures, 1);
  assert.equal(device.store.optionalReads.session_odour.failures, 1);
  assert.equal(device.store.optionalReads.config_odour_run_on, undefined, 'the one that was never asked');

  // Settled once: the same failure is not counted again by the poll after it.
  await P.settleOptionalReadsThatThrew.call(device, true);
  assert.equal(device.store.optionalReads.session_odour.failures, 1);

  // A poll that fails as well drops the note, and "read device information now" does too.
  await P.readSessionOdourExtraction.call(device, sessionWith(async () => { throw linkLost(); }));
  await P.settleOptionalReadsThatThrew.call(device, false);
  await P.settleOptionalReadsThatThrew.call(device, true);
  assert.equal(device.store.optionalReads.session_odour.failures, 1);
  await P.readSessionOdourExtraction.call(device, sessionWith(async () => { throw linkLost(); }));
  await P.resetOptionalReads.call(device);
  await P.settleOptionalReadsThatThrew.call(device, true);
  assert.deepEqual(device.store.optionalReads, {});
});

// A visit as the real pollStatus, runProtocolOperation and storeOperationResult
// see it, against toilets that answer in frames: every connection is a new
// toilet, because a pre-empted refresh closes the one it had.
const visitingDevice = makeNextToilet => {
  const device = visitDevice();
  device.failures = [];
  device.toilets = [];
  Object.assign(device, {
    _deleted: false,
    _busy: false,
    _activeOperation: null,
    _idleWaiters: [],
    _controlRequestsWaiting: 0,
    _refreshPreemptRequested: false,
    _session: null,
    _lastBackgroundPollFinishedAt: 0,
    _nextReconnectAt: 0,
    _statisticsDue: false,
    _lastStatisticsReadAt: Date.now(),
    _lastFullStatusAt: Date.now(),
    isSessionReady: () => Boolean(device._session && device._session.ready),
    ensureProtocolSession: async () => {
      const toilet = makeNextToilet(device);
      device.toilets.push(toilet);
      device._session = { ready: true, protocol: toilet.protocol, peripheral: { disconnect: async () => {} } };
      return device._session;
    },
    closeProtocolSession: async () => { device._session = null; },
    getKeepWarmMilliseconds: () => 0,
    mapConfiguredShowerState: state => state,
    setConnectionState: async () => {},
    setConnectionError: async () => {},
    setAvailable: async () => {},
    handleRefreshFailure: async (label, error) => { device.failures.push(error.message); }
  });
  device.homey.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms, 2));
  return device;
};

test('a command that takes the connection during the sit-down read does not count against the request', async () => {
  // "When a user is detected, then start the dryer": the Flow fires while the
  // odour question of the visit is on the air, at every visit.
  let pressed = null;
  const device = visitingDevice(owner => {
    const seated = ({ procedure, args }) => {
      if (procedure === 0x0d) {
        const values = new Array(args[0]).fill(0);
        values[0] = 1;
        return { result: systemState(values) };
      }
      if (procedure === 0x07) {
        // The toilet never gets to answer: the command arrives first.
        if (!pressed) {
          pressed = new Promise(resolve => setImmediate(resolve))
            .then(() => P.executeControlCapability.call(owner, 'aquaclean_button_dryer'));
        }
        return { silent: true };
      }
      return {};
    };
    return makeToilet(seated);
  });

  for (let visit = 1; visit <= 3; visit += 1) {
    pressed = null;
    device.caps.set('aquaclean_user_sitting', false);
    device._sessionOdourVisit = null;
    device._lastBackgroundPollFinishedAt = 0;
    await P.pollStatus.call(device);
    assert.ok(pressed, `visit ${visit}: the question was on the air`);
    await pressed;
    assert.equal(device.caps.get('aquaclean_user_sitting'), true);
  }

  assert.deepEqual(device.failures, [], 'no connection failure on the device page');
  assert.equal(device.store.optionalReads, undefined, 'nothing was counted against the request');
  assert.equal(P.isOptionalReadEnabled.call(device, 'session_odour'), true);
  assert.ok(!device.logs.some(entry => /did not answer an optional request/.test(entry[0])));
  assert.equal(device.logs.filter(entry => /gave way to a waiting control/.test(entry[0])).length, 3);
  assert.ok(!device.errors.some(entry => /Could not read the AquaClean odour extraction switch/.test(entry[0])));
  // Each visit: the poll's connection, then the command's own.
  assert.equal(device.toilets.length, 6);
  assert.equal(device.toilets.filter(toilet => toilet.requests.some(request => request.procedure === 0x09)).length, 3,
    'the dryer command went out each time');
});

test('a command that arrives before the odour question is written does not count against the request either', async () => {
  // The same Flow, quicker: its command arrives while the sit-down is still
  // being applied, before the question of the visit goes out. Nothing is
  // waiting for an answer then, so the pre-emption rejects nothing: it closes
  // the session and disconnects, and a write on the disconnected peripheral
  // throws "not connected" (lib/esphome-ble.js), which is no refusal.
  const notConnected = () => Object.assign(new Error('The Bluetooth device is not connected.'), { code: 'BLE_NOT_CONNECTED' });
  let pressed = null;
  const device = visitingDevice(() => {
    const toilet = makeToilet(({ procedure, args }) => {
      if (procedure === 0x0d) {
        const values = new Array(args[0]).fill(0);
        values[0] = 1;
        return { result: systemState(values) };
      }
      if (procedure === 0x07) return { result: le16(1) };
      return {};
    });
    toilet.connected = true;
    toilet.refusedWrites = 0;
    const write = toilet.protocol._writePrimary;
    toilet.protocol._writePrimary = async frame => {
      if (!toilet.connected) {
        toilet.refusedWrites += 1;
        throw notConnected();
      }
      return write(frame);
    };
    return toilet;
  });
  const connect = device.ensureProtocolSession;
  device.ensureProtocolSession = async () => {
    const session = await connect();
    const toilet = device.toilets.at(-1);
    session.peripheral = { disconnect: async () => { toilet.connected = false; } };
    return session;
  };
  const setCapabilityValue = device.setCapabilityValue;
  device.setCapabilityValue = async (id, value) => {
    await setCapabilityValue(id, value);
    if (id === 'aquaclean_user_sitting' && value === true && !pressed) {
      pressed = P.executeControlCapability.call(device, 'aquaclean_button_dryer');
    }
  };

  for (let visit = 1; visit <= 3; visit += 1) {
    pressed = null;
    device.caps.set('aquaclean_user_sitting', false);
    device._sessionOdourVisit = null;
    device._lastBackgroundPollFinishedAt = 0;
    await P.pollStatus.call(device);
    assert.ok(pressed, `visit ${visit}: the command came with the sit-down`);
    await pressed;
    assert.equal(device._sessionOdourVisit.enabled, undefined, 'no word from the toilet about this visit');
    // The next ordinary poll works: that is what turns a read that threw into
    // a count against the request.
    device._lastBackgroundPollFinishedAt = 0;
    await P.pollStatus.call(device);
  }

  assert.deepEqual(device.failures, [], 'no connection failure on the device page');
  assert.equal(device.store.optionalReads, undefined, 'nothing was counted against the request');
  assert.equal(P.isOptionalReadEnabled.call(device, 'session_odour'), true);
  assert.deepEqual(device.errors.filter(entry => /odour extraction/.test(entry[0])), []);
  assert.ok(!device.logs.some(entry => /did not answer an optional request/.test(entry[0])));
  assert.equal(device.logs.filter(entry => /gave way to a waiting control/.test(entry[0])).length, 3);
  // Each visit: the poll's connection, the command's own, and the next poll's.
  assert.equal(device.toilets.length, 9);
  assert.equal(device.toilets.reduce((sum, toilet) => sum + toilet.refusedWrites, 0), 0,
    'nothing was written to a connection that had been given away');
  assert.ok(!device.toilets.some(toilet => toilet.requests.some(request => request.procedure === 0x07)));
  assert.equal(device.toilets.filter(toilet => toilet.requests.some(request => request.procedure === 0x09)).length, 3,
    'the dryer command went out each time');
});

test('the odour question is not put to a session that is gone, and only a pre-emption excuses a read that failed', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  // The later reading of a visit finds its session taken by a command: it is
  // not asked there, and is taken at the next status read instead.
  const device = visitDevice();
  const { asked, session } = askedSession([0, 1], device);
  await liveRead(device, session, true);
  assert.equal(asked.length, 1);
  t.mock.timers.tick(10000);
  await liveRead(device, { ...session, ready: false, preempted: true }, true);
  assert.equal(asked.length, 1, 'not asked on the session the command took');
  assert.equal(device._sessionOdourVisit.rechecked, false, 'so it is still to be taken');
  t.mock.timers.tick(2500);
  await liveRead(device, session, true);
  assert.equal(asked.length, 2, 'and is, on the next connection');
  await P.settleOptionalReadsThatThrew.call(device, true);
  assert.equal(device.store.optionalReads, undefined);
  assert.deepEqual(device.errors, []);

  // A connection that dropped before the question could go out: not asked,
  // and nothing to hold against the request.
  const dropped = visitDevice();
  const gone = askedSession([1], dropped);
  assert.equal(await P.readSessionOdourExtraction.call(dropped, { ...gone.session, ready: false }), null);
  assert.deepEqual(gone.asked, []);
  assert.ok(dropped.logs.some(entry => /was not asked for: the connection was gone/.test(entry[0])));
  await P.settleOptionalReadsThatThrew.call(dropped, true);
  assert.equal(dropped.store.optionalReads, undefined);
  assert.deepEqual(dropped.errors, []);

  // A link that is lost while the question is on the air is another matter:
  // a toilet that drops the connection on this request is what the count is
  // for, so that still waits for the next poll's verdict.
  const lost = visitDevice();
  const live = { ready: true };
  Object.assign(live, sessionWith(async () => { live.ready = false; throw linkLost(); }));
  assert.equal(await P.readSessionOdourExtraction.call(lost, live), undefined);
  assert.equal(lost.errors.length, 1);
  await P.settleOptionalReadsThatThrew.call(lost, true);
  assert.equal(lost.store.optionalReads.session_odour.failures, 1);

  // Whatever the read fails with on a session a command has taken meanwhile
  // is the command's doing.
  const taken = visitDevice();
  const mine = { ready: true };
  Object.assign(mine, sessionWith(async () => {
    mine.ready = false;
    mine.preempted = true;
    throw Object.assign(new Error('The Bluetooth device is not connected.'), { code: 'BLE_NOT_CONNECTED' });
  }));
  assert.equal(await P.readSessionOdourExtraction.call(taken, mine), null);
  await P.settleOptionalReadsThatThrew.call(taken, true);
  assert.equal(taken.store.optionalReads, undefined);
  assert.deepEqual(taken.errors, []);
});

test('a pre-empted reading of the visit is taken again, and a pre-empted settings read says nothing about the setting', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  const preempted = () => Object.assign(new Error('Background status refresh yielded to a control command.'),
    { code: 'AQUACLEAN_REFRESH_PREEMPTED' });
  const device = visitDevice();
  const { asked, session } = askedSession([1, preempted, 0], device);

  await liveRead(device, session, true);
  t.mock.timers.tick(10000);
  await liveRead(device, session, true);
  assert.equal(asked.length, 2, 'the later reading was asked and gave way');
  assert.equal(device._sessionOdourVisit.rechecked, false, 'so it is still to be taken');
  t.mock.timers.tick(2500);
  await liveRead(device, session, true);
  assert.equal(asked.length, 3, 'and is, at the next status read');
  t.mock.timers.tick(2500);
  await liveRead(device, session, true);
  assert.equal(asked.length, 3, 'once');
  await P.settleOptionalReadsThatThrew.call(device, true);
  assert.equal(device.store.optionalReads, undefined);

  // The optional settings at the end of the settings read give way the same.
  const settings = makeDevice();
  const read = await P.readConfigSettings.call(settings, {
    getCommonSetting: async () => { throw preempted(); },
    getSystemState: async () => ({ state: {} })
  }, true);
  assert.deepEqual(read, { values: {}, outcomes: [] });
  await P.settleOptionalReadsThatThrew.call(settings, true);
  assert.equal(settings.store.optionalReads, undefined);
  assert.ok(settings.logs.some(entry => /gave way to a waiting control/.test(entry[0])));
  assert.deepEqual(settings.errors, []);
});

const DAY = 24 * 60 * 60 * 1000;

test('a level the toilet refuses is written once, not again over a new connection', async () => {
  const toilet = makeToilet(({ procedure, args }) => {
    if (procedure === 0x08) return { status: 0x80 };
    if (procedure === 0x0d) return { result: systemState(new Array(args[0]).fill(0)) };
    return {};
  });
  const device = pollingDevice(toilet);
  const states = [];
  device.setConnectionState = async state => { states.push(state); };

  await assert.rejects(
    () => P.writeSessionSetting.call(device, 'profile_seat_heat', 4),
    error => error.message === 'error.setting_refused',
  );
  assert.equal(toilet.requests.filter(request => request.procedure === 0x08).length, 1, 'exactly one write');
  assert.equal(device.connections, 1, 'no second connection');
  assert.ok(device.logs.some(entry => /answered and did not accept the request/.test(entry[0])));
  // The link did its work: it is marked as after a success, and with no
  // keep-warm time the session is released the way it is after a success.
  assert.deepEqual(states, ['connected', 'ready']);
  assert.equal(device._busy, false);
});

test('after a refusal the device is "connected" and its error cleared, with the session kept warm as it is by default', async () => {
  const toilet = makeToilet(({ procedure, args }) => {
    if (procedure === 0x08) return { status: 0x80 };
    if (procedure === 0x0d) return { result: systemState(new Array(args[0]).fill(0)) };
    return {};
  });
  const device = pollingDevice(toilet);
  // What ensureProtocolSession leaves behind when it had to open the session,
  // and what an earlier failure left on the device page.
  const page = { state: 'reconnecting', error: 'an old text', available: false };
  device._reconnectFailures = 2;
  device._nextReconnectAt = Date.now() + 60000;
  device._breakerStage = 1;
  Object.assign(device, {
    getKeepWarmMilliseconds: () => 60000,
    setConnectionState: async state => { page.state = state; },
    setConnectionError: async error => { page.error = error; },
    setAvailable: async () => { page.available = true; }
  });

  await assert.rejects(
    () => P.writeSessionSetting.call(device, 'profile_seat_heat', 4),
    error => error.message === 'error.setting_refused',
  );
  assert.deepEqual(page, { state: 'connected', error: null, available: true });
  assert.equal(device._reconnectFailures, 0);
  assert.equal(device._nextReconnectAt, 0);
  assert.equal(device._breakerStage, 0);
  assert.equal(device.closed, 0, 'the session is kept warm, as after a success');
  assert.ok(device._session.keepWarmUntil > Date.now());

  // A page that cannot be updated does not turn the refusal into something else.
  const stuck = pollingDevice(makeToilet(({ procedure }) => (procedure === 0x08 ? { status: 0x80 } : {})));
  stuck.setConnectionState = async () => { throw new Error('no such capability'); };
  await assert.rejects(
    () => P.writeSessionSetting.call(stuck, 'profile_seat_heat', 4),
    error => error.message === 'error.setting_refused',
  );
  assert.ok(stuck.errors.some(entry => /after a refused request/.test(entry[0])));
});

test('a read-back that disagrees is final as well; a link that drops is still tried twice', async () => {
  const kept = makeToilet(({ procedure, args }) => {
    if (procedure === 0x08) return { result: Buffer.alloc(0) };
    if (procedure === 0x07) return { result: le16(2) };
    if (procedure === 0x0d) return { result: systemState(new Array(args[0]).fill(0)) };
    return {};
  });
  const device = pollingDevice(kept);
  await assert.rejects(
    () => P.writeSessionSetting.call(device, 'profile_seat_heat', 4),
    error => error.message === 'error.not_kept',
  );
  assert.equal(kept.requests.filter(request => request.procedure === 0x08).length, 1);
  assert.equal(device.connections, 1);

  let toilet = null;
  toilet = makeToilet(({ procedure }) => {
    if (procedure === 0x08) {
      setImmediate(() => toilet.protocol.close(linkLost()));
      return { silent: true };
    }
    return {};
  });
  const dropping = pollingDevice(toilet);
  await assert.rejects(
    () => P.writeSessionSetting.call(dropping, 'profile_seat_heat', 4),
    error => error.message === 'error.unreachable',
  );
  assert.equal(dropping.connections, 2, 'a failed link gets its second attempt, as before');
});

test('a lid step the toilet refuses is sent once and reaches the view as a refusal, not as "could not reach"', async () => {
  const MeraComfortDriver = (() => {
    Module._load = function loadWithHomeyMock(request, parent, isMain) {
      if (request === 'homey') return { App: class App {}, Device: class Device {}, Driver: class Driver {} };
      return originalLoad.call(this, request, parent, isMain);
    };
    try {
      return require('../drivers/mera_comfort/driver');
    } finally {
      Module._load = originalLoad;
    }
  })();
  const toilet = makeToilet(({ procedure, args }) => {
    if (procedure === 0x09) return { status: 0x80 };
    if (procedure === 0x0d) return { result: systemState(new Array(args[0]).fill(0)) };
    return {};
  });
  const device = pollingDevice(toilet);
  const en = locale('en');
  const homey = { __: key => key.split('.').reduce((node, part) => (node ? node[part] : undefined), en) || key };
  device.homey.__ = homey.__;
  const driver = Object.create(MeraComfortDriver.prototype);
  Object.assign(driver, { homey, log: () => {}, error: () => {} });
  const handlers = {};
  await driver.onRepair({ setHandler: (name, fn) => { handlers[name] = fn; } }, device);

  const error = await handlers.calibrationStep({ step: 'start' }).then(() => null, err => err);
  assert.equal(error.message, 'The AquaClean answered but did not accept this step (status 0x80).');
  assert.notEqual(error.message, en.error.unreachable);
  assert.equal(toilet.requests.filter(request => request.procedure === 0x09).length, 1,
    'a step that moves the lid is not sent a second time');

  // Every other failure keeps the words it had.
  let dropping = null;
  dropping = makeToilet(({ procedure, args }) => {
    if (procedure === 0x09) {
      setImmediate(() => dropping.protocol.close(linkLost()));
      return { silent: true };
    }
    if (procedure === 0x0d) return { result: systemState(new Array(args[0]).fill(0)) };
    return {};
  });
  const away = pollingDevice(dropping);
  away.homey.__ = homey.__;
  const awayHandlers = {};
  await driver.onRepair({ setHandler: (name, fn) => { awayHandlers[name] = fn; } }, away);
  const lost = await awayHandlers.calibrationStep({ step: 'start' }).then(() => null, err => err);
  assert.equal(lost.message, en.error.unreachable);
  assert.equal(dropping.requests.filter(request => request.procedure === 0x09).length, 2);
});

test('the refused-step message exists in all 13 languages with its status', () => {
  const texts = LANGS.map(lang => locale(lang).error.command_refused);
  for (const [index, text] of texts.entries()) {
    assert.ok(typeof text === 'string' && text.includes('{{status}}'), LANGS[index]);
    assert.ok(!/\u2014| \u2013 /.test(text), LANGS[index]);
  }
  assert.equal(new Set(texts).size, LANGS.length, 'each in its own language');
});

test('the maintenance view shows no raw answer of the toilet', () => {
  const view = fs.readFileSync(path.join(ROOT, 'drivers', 'mera_comfort', 'repair', 'calibrate_lid.html'), 'utf8');
  assert.ok(!/P7|serviceState|JSON\.stringify|\.code\b/.test(view));
  const notes = fs.readFileSync(path.join(ROOT, 'docs', 'REMOTE_MENU.md'), 'utf8');
  assert.match(notes, /No indicator of the routine itself is known/);
});

// The "Maintenance" repair view: one command per procedure, codes from the bridge firmware.
const procedureDevice = ({ seated = false, drop = false } = {}) => {
  let toilet = null;
  toilet = makeToilet(({ procedure, args }) => {
    if (procedure === 0x09 && drop) {
      setImmediate(() => toilet.protocol.close(linkLost()));
      return { silent: true };
    }
    if (procedure === 0x0d) return { result: systemState(new Array(args[0]).fill(0).map((zero, index) => (index === 0 && seated ? 1 : zero))) };
    return {};
  });
  const device = pollingDevice(toilet);
  const en = locale('en');
  device.homey.__ = key => key.split('.').reduce((node, part) => (node ? node[part] : undefined), en) || key;
  device.settingsReads = 0;
  device.refreshSettingsAndMaintenance = async () => { device.settingsReads += 1; };
  const sent = () => toilet.requests.filter(request => request.procedure === 0x09).map(request => request.args[0]);
  return { device, sent, en };
};

test('each maintenance step is one command with the code of the bridge firmware', async () => {
  const codes = {
    descaling_start: 6, descaling_continue: 7, descaling_cancel: 8, shower_unlock: 9, arm_start: 4, arm_next: 5, filter_reset: 47, calibrate: 11
  };
  for (const [step, code] of Object.entries(codes)) {
    const { device, sent } = procedureDevice();
    assert.equal(await P.runMaintenanceStep.call(device, step), true, step);
    assert.deepEqual(sent(), [code], step);
    assert.equal(device.settingsReads, step === 'filter_reset' || step.startsWith('descaling_') ? 1 : 0, step);
  }
  const { device, sent } = procedureDevice();
  for (const step of ['drain', 'constructor', undefined]) {
    await assert.rejects(() => P.runMaintenanceStep.call(device, step), /Unknown maintenance step/);
  }
  assert.deepEqual(sent(), []);
});

test('nothing that moves or runs water is sent while the toilet says someone is seated', async () => {
  for (const step of ['descaling_start', 'descaling_continue', 'arm_start', 'arm_next', 'calibrate']) {
    const { device, sent, en } = procedureDevice({ seated: true });
    await assert.rejects(() => P.runMaintenanceStep.call(device, step), { message: en.error.maintenance.seated });
    assert.deepEqual(sent(), [], step);
  }
  const lid = procedureDevice({ seated: true });
  await assert.rejects(() => P.runLidCalibrationStep.call(lid.device, 'start'), { message: lid.en.error.maintenance.lid_seated });
  assert.deepEqual(lid.sent(), []);
  // The ways out are always open.
  for (const step of ['descaling_cancel', 'shower_unlock', 'filter_reset']) {
    const { device, sent } = procedureDevice({ seated: true });
    await P.runMaintenanceStep.call(device, step);
    assert.equal(sent().length, 1, step);
  }
  const save = procedureDevice({ seated: true });
  await P.runLidCalibrationStep.call(save.device, 'save');
  assert.deepEqual(save.sent(), [34]);
});

// Demo mode: common setting 9, read with 0x51, written with 0x0B and 0x52.
const demoDevice = ({ value = 0, seated = false, refuse = false, keeps = true } = {}) => {
  const box = { value };
  const toilet = makeToilet(({ procedure, args }) => {
    if (procedure === 0x0d) return { result: systemState(new Array(args[0]).fill(0).map((zero, index) => (index === 0 && seated ? 1 : zero))) };
    if (procedure === 0x51 || procedure === 0x0a) {
      assert.equal(args[0], 9);
      return refuse ? { status: 0x80 } : { result: Buffer.from([box.value, 0]) };
    }
    if (procedure === 0x52 || procedure === 0x0b) {
      assert.equal(args[0], 9);
      if (keeps) box.value = args[1];
    }
    return {};
  });
  const device = pollingDevice(toilet);
  const en = locale('en');
  device.homey.__ = key => key.split('.').reduce((node, part) => (node ? node[part] : undefined), en) || key;
  const receipts = [];
  device.noteSettingSaved = async (...args) => { receipts.push(args); };
  const writes = () => toilet.requests.filter(({ procedure }) => procedure === 0x52 || procedure === 0x0b).length;
  return { device, box, en, writes, receipts };
};

test('demo mode is read from the toilet, and a toilet without it says nothing', async () => {
  assert.equal(await demoDevice().device.getDemoMode(), false);
  assert.equal(await demoDevice({ value: 1 }).device.getDemoMode(), true);
  assert.equal(await demoDevice({ refuse: true }).device.getDemoMode(), null);
  assert.equal(await demoDevice({ value: 7 }).device.getDemoMode(), null);
});

test('demo mode goes on only with nobody seated, off always, and only what the toilet keeps is reported', async () => {
  const on = demoDevice();
  assert.equal(await on.device.setDemoMode(true), true);
  assert.equal(on.box.value, 1);
  assert.deepEqual(on.receipts, [['demo_mode', true]]);
  const seated = demoDevice({ value: 1, seated: true });
  await assert.rejects(() => seated.device.setDemoMode(true), { message: seated.en.error.maintenance.seated });
  assert.equal(seated.writes(), 0);
  assert.equal(await seated.device.setDemoMode(false), false);
  assert.equal(seated.box.value, 0);
  const stubborn = demoDevice({ keeps: false });
  await assert.rejects(() => stubborn.device.setDemoMode(true), /kept 0 instead of 1/);
  assert.deepEqual(stubborn.receipts, []);
});

test('a step that counts is not sent again when the link drops after it', async () => {
  for (const [run, step] of [['runMaintenanceStep', 'arm_next'], ['runMaintenanceStep', 'descaling_continue'], ['runLidCalibrationStep', 'up'], ['runLidCalibrationStep', 'down']]) {
    const { device, sent, en } = procedureDevice({ drop: true });
    await assert.rejects(() => P[run].call(device, step), { message: en.repair.maintenance.unsure });
    assert.equal(sent().length, 1, step);
  }
});

test('the device knows whether the adjustment of the lid is open, also when no answer came', async () => {
  const ok = procedureDevice();
  assert.equal(ok.device.lidRoutineOpen(), false);
  await P.runLidCalibrationStep.call(ok.device, 'start');
  assert.equal(ok.device.lidRoutineOpen(), true);
  await P.runLidCalibrationStep.call(ok.device, 'save');
  assert.equal(ok.device.lidRoutineOpen(), false);

  const lost = procedureDevice({ drop: true });
  await assert.rejects(() => P.runLidCalibrationStep.call(lost.device, 'start'));
  assert.equal(lost.device.lidRoutineOpen(), true);
  lost.device._lidRoutine.at -= 61 * 60000;
  assert.equal(lost.device.lidRoutineOpen(), false);

  const seated = procedureDevice({ seated: true });
  await assert.rejects(() => P.runLidCalibrationStep.call(seated.device, 'start'));
  assert.equal(seated.device.lidRoutineOpen(), false);
});

test('a save the toilet keeps refusing does not lock the maintenance', async () => {
  const toilet = makeToilet(({ procedure, args }) => {
    if (procedure === 0x09 && args[0] === 34) return { status: 0x80 };
    if (procedure === 0x0d) return { result: systemState(new Array(args[0]).fill(0)) };
    return {};
  });
  const device = pollingDevice(toilet);
  await device.runLidCalibrationStep('start');
  await assert.rejects(() => device.runLidCalibrationStep('save'));
  assert.equal(device.lidRoutineOpen(), true, 'once can be a toilet that was busy');
  await assert.rejects(() => device.runLidCalibrationStep('save'));
  assert.equal(device.lidRoutineOpen(), false);
});

test('the maintenance overview reads the tiles, in words', async () => {
  const values = {
    aquaclean_descaling_state: 'running',
    aquaclean_descaling_time_left: 12,
    aquaclean_days_until_descaling: 90,
    aquaclean_days_until_filter: 200,
    aquaclean_service_state: 'both'
  };
  const device = Object.create(P);
  let refreshed = 0;
  Object.assign(device, {
    _language: 'no',
    hasCapability: id => id in values,
    getCapabilityValue: id => values[id],
    refreshStatus: async () => { refreshed += 1; throw new Error('away'); },
    error: () => {}
  });
  assert.deepEqual(await device.getMaintenance(), {
    reached: true, seated: false,
    descaling: { status: 'Pågår', days: 90, minutesLeft: 12 }, armCleaning: 'Dusj- og tørkerarm ikke rengjort', armCleaned: null, arm: { step: null, moving: false, finished: false }, filterDays: 200,
    lid: { stored: null, now: null }
  });
  assert.equal(refreshed, 0);
  values.aquaclean_descaling_time_left = 0;
  delete values.aquaclean_service_state;
  const second = await device.getMaintenance({ refresh: true });
  assert.equal(refreshed, 1, 'a toilet that is away leaves what was known');
  assert.equal(second.descaling.minutesLeft, null);
  assert.equal(second.armCleaning, null);
  assert.equal(second.reached, false);
  values.aquaclean_user_sitting = true;
  assert.equal((await device.getMaintenance()).seated, true);
});

// ---- the position of the lid ---------------------------------------------------------------

/** A device on a toilet whose stored position `toilet.lid` has; `asked` counts the questions. */
function lidDevice({ lid = 10, refuse = null } = {}) {
  const toilet = { lid, position: lid, asked: 0, refuse };
  const protocol = {
    getSystemState: async ids => ({ state: ids.length === 1 ? { serviceState: 0 } : { userIsSitting: false } }),
    executeCommand: async code => {
      if (toilet.drop) { toilet.drop = false; throw Object.assign(new Error('lost'), { code: 'BLE' }); }
      if (code === 35) toilet.position += 1;
      if (code === 36) toilet.position -= 1;
      if (code === 34) toilet.lid = toilet.position;
      return {};
    },
    getStoredLidPosition: async () => {
      toilet.asked += 1;
      if (toilet.refuse) throw Object.assign(new Error('no'), { code: toilet.refuse });
      return toilet.lid;
    }
  };
  const device = Object.assign(Object.create(P), {
    _language: 'no', log: () => {}, error: () => {},
    hasCapability: () => false, getCapabilityValue: () => null,
    refreshStatus: async () => {}, assertNoProxyUpdate: () => {},
    runProtocolOperation: async ({ task }) => task(protocol, () => {})
  });
  return { device, toilet, lid: async refresh => (await device.getMaintenance({ refresh })).lid };
}

test('the lid: the stored position, and what it is now by the steps, read again when saved', async () => {
  const { device, toilet, lid } = lidDevice();
  await lid(false);
  assert.deepEqual(await lid(true), { stored: 10, now: null });
  await lid(true);
  assert.equal(toilet.asked, 1, 'once each time the view is opened');
  await device.runLidCalibrationStep('start');
  assert.deepEqual(device.lidPosition(), { stored: 10, now: 10 });
  await device.runLidCalibrationStep('up');
  await device.runLidCalibrationStep('up');
  await device.runLidCalibrationStep('down');
  assert.deepEqual(await lid(true), { stored: 10, now: 11 });
  await device.runLidCalibrationStep('save');
  assert.deepEqual(device.lidPosition(), { stored: 11, now: null });
  // Changed from another app: the next opening shows it.
  toilet.lid = 14;
  await lid(false);
  assert.deepEqual(await lid(true), { stored: 14, now: null });
});

test('the lid: a press at the end of the range is not counted', async () => {
  const { device, toilet } = lidDevice();
  toilet.lid = 18;
  await device.runLidCalibrationStep('start');
  for (const step of ['up', 'up', 'up']) await device.runLidCalibrationStep(step);
  assert.deepEqual(device.lidPosition(), { stored: 18, now: 19 });
  await device.runLidCalibrationStep('down');
  assert.deepEqual(device.lidPosition(), { stored: 18, now: 18 });
});

test('the lid: nothing is made up when a step got lost, or when the toilet does not tell', async () => {
  const { device, toilet } = lidDevice();
  await device.runLidCalibrationStep('start');
  toilet.drop = true;
  await assert.rejects(device.runLidCalibrationStep('up'));
  assert.deepEqual(device.lidPosition(), { stored: 10, now: null });
  await device.runLidCalibrationStep('up');
  assert.equal(device.lidPosition().now, null, 'until the next start');
  for (const [refuse, times] of [['AQUACLEAN_PROCEDURE', 1], ['TIMEOUT', 3]]) {
    const silent = lidDevice({ refuse });
    await silent.lid(false);
    for (let i = 0; i < 6; i += 1) assert.deepEqual(await silent.lid(true), { stored: null, now: null });
    assert.equal(silent.toilet.asked, times, refuse);
  }
});

test('the lid: the question of the stored position, and what counts as an answer', async () => {
  const ask = async position => {
    const toilet = makeToilet(() => {
      const result = Buffer.alloc(21);
      result[0] = 4;
      [0, position, 13, 10].forEach((value, i) => result.writeUInt32LE(value, 2 + i * 5));
      return { result };
    });
    return [await toilet.protocol.getStoredLidPosition(), toilet.requests];
  };
  const [position, requests] = await ask(11);
  assert.equal(position, 11);
  assert.equal(requests.length, 1);
  assert.equal((await ask(0))[0], 0);
  assert.equal((await ask(0xffffffff))[0], null, 'a toilet that does not have one');
});

test('the proxy follows the arm cleaning by the status of the toilet', async () => {
  const { device } = procedureDevice();
  device.serviceState = 'ok';
  device.hasCapability = () => true;
  const value = device.getCapabilityValue;
  device.getCapabilityValue = capabilityId => (capabilityId === 'aquaclean_service_state' ? device.serviceState : value.call(device, capabilityId));
  for (const name of ['armSteps', 'armCode']) device[name] = P[name];
  const look = () => device.armSteps().look(device.armCode());
  await P.runMaintenanceStep.call(device, 'arm_start');
  assert.equal(look().moving, true);
  device.serviceState = 'both';
  assert.equal(look().step, 'swap');
  await P.runMaintenanceStep.call(device, 'arm_next');
  device.serviceState = 'dryer_arm';
  assert.equal(look().step, 'dryer_in');
  device.serviceState = 'unknown';
  assert.equal(device.armCode(), null);
  await P.runMaintenanceStep.call(device, 'arm_next');
  device.serviceState = 'ok';
  assert.equal(look().finished, true, 'one status that could not be read does not lose the place');
});

test('the name of the next arm step never comes from a status older than the press', async () => {
  for (const drop of [false, true]) {
    const { device, en } = procedureDevice({ drop });
    const values = { aquaclean_service_state: 'both' };
    device.hasCapability = id => id in values;
    device.getCapabilityValue = id => values[id];
    device.refreshStatus = async () => { throw new Error('away'); };
    for (const name of ['armSteps', 'armCode', 'enumTitle', 'lidPosition', 'lastArmCleaning', 'getMaintenance']) device[name] = P[name];
    const press = P.runMaintenanceStep.call(device, 'arm_next');
    if (drop) await assert.rejects(press, { message: en.repair.maintenance.unsure });
    else await press;
    assert.equal((await device.getMaintenance()).arm.moving, true, 'locked at first, also when the answer was lost');
    device.armSteps()._at -= 9000;
    assert.deepEqual((await device.getMaintenance()).arm, { step: null, moving: false, finished: false }, 'then the general name');
    device._armReadAt = Date.now() + 1;
    values.aquaclean_service_state = 'dryer_arm';
    assert.equal((await device.getMaintenance()).arm.step, 'shower_in', 'this device has no dryer tile');
    values.aqc_dryer = true;
    assert.equal((await device.getMaintenance()).arm.step, 'dryer_in');
  }
});
