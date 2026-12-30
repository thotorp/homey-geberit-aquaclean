'use strict';

const BLE_FRAME_LENGTH = 20;
const LEGACY_PAYLOAD_LENGTH = 19;
const RESPONSE_TIMEOUT_MS = 8000;
const ACK_TIMEOUT_MS = 3000;
const WRITE_TIMEOUT_MS = 5000;
const MAX_CAPTURED_FRAMES = 500;
const MAX_CAPTURED_MESSAGES = 100;

const FRAME_TYPE_SINGLE = 0;
const FRAME_TYPE_FIRST = 1;
const FRAME_TYPE_CONS = 2;
const FRAME_TYPE_CONTROL = 3;
const FRAME_TYPE_INFO = 4;

const MESSAGE_ID_REQUEST = 4;
const MESSAGE_ID_RESPONSE = 5;
const MESSAGE_ID_NOTIFICATION = 6;

const PRE_SUBSCRIPTION_PAYLOADS = [
  Buffer.from([0x04, 0x01, 0x03, 0x04, 0x05]),
  Buffer.from([0x04, 0x06, 0x07, 0x08, 0x09]),
  Buffer.from([0x04, 0x0a, 0x0b, 0x0c, 0x0e]),
  Buffer.from([0x01, 0x0f, 0x00, 0x00, 0x00])
];

const SUBSCRIPTION_PAYLOADS = [
  Buffer.from([0x04, 0x01, 0x03, 0x04, 0x05]),
  Buffer.from([0x04, 0x06, 0x07, 0x08, 0x09]),
  Buffer.from([0x04, 0x0a, 0x0b, 0x0c, 0x0e]),
  Buffer.from([0x02, 0x0f, 0x0d, 0x00, 0x00])
];

const SYSTEM_PARAMETER_IDS = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7]);
// The modules connected to the toilet, one bit each. By the bridge firmware's source bit 0
// is the interface module of an external flush, without which nothing can be flushed.
const CONNECTED_MODULES_PARAMETER_ID = 0x64;
const FLUSH_MODULE_BIT = 0x01;
// The connected modules again, and the stored positions of the lid, the shower arm and the
// dryer arm. Asked for together: that is the request known to work on a Mera Comfort, where
// 12 went from 10 to 11 when the maximum position of the lid was saved one step higher.
const STORED_POSITION_PARAMETER_IDS = Object.freeze([11, 12, 13, 14]);
const STORED_LID_PARAMETER_ID = 12;
const MAX_LID_POSITION = 19;

const AQUACLEAN_COMMANDS = Object.freeze({
  TOGGLE_ANAL_SHOWER: 0,
  TOGGLE_LADY_SHOWER: 1,
  TOGGLE_DRYER: 2,
  STOP: 3,
  // The maintenance procedures. Codes and names are those of the bridge firmware of the
  // project barloew/geberit-aquaclean-bridge-for-esp. Offered on the repair screen only:
  // they need someone at the toilet.
  ARM_CLEANING_START: 4,
  ARM_CLEANING_NEXT: 5,
  DESCALING_START: 6,
  DESCALING_CONTINUE: 7,
  DESCALING_CANCEL: 8,
  UNLOCK_SHOWER: 9,
  TOGGLE_LID: 10,
  // The toilet calibrates the lid by itself. Not the maximum position, which is 33 to 36.
  CALIBRATE_LID: 11,
  TOGGLE_ODOUR_EXTRACTION: 12,
  ODOUR_EXTRACTION_RUN_ON: 13,
  // The maximum position of the lid, which also sits behind the service menu on
  // the toilet itself: START opens the routine, INCREMENT/DECREMENT nudge the
  // position while you watch the lid, SAVE commits the offset. Names come from
  // the reference implementation's Commands enum; the app exposes them only
  // through the repair flow, never as Flow cards, because a saved offset is
  // not trivially undone.
  START_LID_CALIBRATION: 33,
  LID_OFFSET_SAVE: 34,
  LID_OFFSET_INCREMENT: 35,
  LID_OFFSET_DECREMENT: 36,
  // Sent twice to a Mera Comfort (empty seat and occupied seat) and
  // acknowledged with status 0 both times, with no audible or visible effect
  // and no change in any of the eight system parameters. That is consistent
  // with the name rather than against it: the Mera has no bowl flush of its
  // own to trigger, since that is the wall plate and the wall plate is not on
  // this BLE service.
  TRIGGER_FLUSH: 37,
  // Sets the ceramic filter counter back to 365 days, stamps the reset date
  // and increments the reset count: all in one atomic device-side step.
  RESET_FILTER_COUNTER: 47
});

// `phase` says what was being waited for: 'response' means every frame was
// written and acknowledged and the toilet then stayed silent, which is the one
// timeout that can mean "this toilet does not know the request" rather than
// "the radio link is in trouble".
const makeTimeoutError = (kind, timeoutMs, phase = 'write') => {
  const error = new Error(`AquaClean ${kind} timed out after ${timeoutMs} ms.`);
  error.code = 'AQUACLEAN_TIMEOUT';
  error.phase = phase;
  return error;
};

// The toilet answered, but not with what the request is known to return.
const makeUnexpectedAnswerError = message => {
  const error = new Error(message);
  error.code = 'AQUACLEAN_UNEXPECTED_ANSWER';
  return error;
};

const crc16 = data => {
  let crc = 0x1234;

  for (const byte of data) {
    crc = (((crc << 8) & 0xff00) | ((crc >> 8) & 0x00ff)) ^ byte;
    crc = (crc ^ ((crc & 0xff) >> 4)) & 0xffff;
    crc = (crc ^ ((crc << 8) << 4)) & 0xffff;
    crc = (crc ^ (((crc & 0xff) << 4) << 1)) & 0xffff;
  }

  return crc;
};

const buildCrcMessage = (messageId, segments, body) => {
  const message = Buffer.alloc(6 + body.length);
  const checksum = crc16(body);

  message[0] = messageId;
  message[1] = segments;
  message.writeUInt16BE(body.length, 2);
  message.writeUInt16BE(checksum, 4);
  body.copy(message, 6);
  return message;
};

const buildRequestMessage = ({ node = 0x01, context, procedure, args = Buffer.alloc(0) }) => {
  const payload = Buffer.from(args);
  if (payload.length > 255) {
    throw new RangeError('AquaClean request arguments cannot exceed 255 bytes.');
  }

  const body = Buffer.alloc(4 + payload.length);
  body[0] = node;
  body[1] = context;
  body[2] = procedure;
  body[3] = payload.length;
  payload.copy(body, 4);
  return buildCrcMessage(MESSAGE_ID_REQUEST, 0xff, body);
};

const buildLegacyFrames = message => {
  const frameCount = Math.ceil(message.length / LEGACY_PAYLOAD_LENGTH);
  if (frameCount < 1 || frameCount > 4) {
    throw new RangeError('Legacy AquaClean requests must fit in one to four BLE frames.');
  }

  const frames = [];
  for (let index = 0; index < frameCount; index += 1) {
    const frame = Buffer.alloc(BLE_FRAME_LENGTH);
    frame[0] = index === 0
      ? 0x11 | ((frameCount - 1) << 1)
      : 0x10 | (index << 1);
    message.copy(
      frame,
      1,
      index * LEGACY_PAYLOAD_LENGTH,
      (index + 1) * LEGACY_PAYLOAD_LENGTH,
    );
    frames.push(frame);
  }

  return frames;
};

const buildControlFrame = bitmap => {
  const frame = Buffer.alloc(BLE_FRAME_LENGTH);
  frame[0] = 0x70;
  frame[2] = 8;
  Buffer.from(bitmap).copy(frame, 4, 0, 8);
  return frame;
};

const parseCrcMessage = data => {
  const message = Buffer.from(data);
  if (message.length < 6) {
    throw new Error('AquaClean message is shorter than its six-byte CRC header.');
  }

  const bodyLength = message.readUInt16BE(2);
  if (message.length < 6 + bodyLength) {
    throw new Error(
      `AquaClean message declares ${bodyLength} body bytes, `
      + `but only ${message.length - 6} were received.`,
    );
  }

  const body = message.subarray(6, 6 + bodyLength);
  const expectedCrc = message.readUInt16BE(4);
  const actualCrc = crc16(body);
  if (actualCrc !== expectedCrc) {
    throw new Error(
      `AquaClean CRC mismatch: expected 0x${expectedCrc.toString(16).padStart(4, '0')}, `
      + `calculated 0x${actualCrc.toString(16).padStart(4, '0')}.`,
    );
  }

  const parsed = {
    messageId: message[0],
    segments: message[1],
    body
  };

  if ([MESSAGE_ID_RESPONSE, MESSAGE_ID_NOTIFICATION].includes(parsed.messageId)) {
    if (body.length < 5) {
      throw new Error('AquaClean response is shorter than its five-byte body header.');
    }

    const resultLength = body[4];
    if (body.length < 5 + resultLength) {
      throw new Error(
        `AquaClean response declares ${resultLength} result bytes, `
        + `but only ${body.length - 5} were received.`,
      );
    }

    Object.assign(parsed, {
      status: body[0],
      node: body[1],
      context: body[2],
      procedure: body[3],
      result: Buffer.from(body.subarray(5, 5 + resultLength))
    });
  }

  return parsed;
};

// Asking for more than this in one request answers normally and then leaves the
// toilet unable to answer GetFilterStatus (0x59) at all. The state survives
// reconnecting, a different client and restarting the proxy; only cycling mains
// power on the WC clears it. Reported against this same firmware in
// jens62/geberit-aquaclean#44, where [0,1,2,3,4,5,6,7,12,13] triggers it: the
// meaningful ids run past the end of the first BLE frame into a continuation
// frame. Read anything above index 7 in a separate request.
const MAX_SYSTEM_PARAMETERS_PER_REQUEST = 8;

const buildSystemParameterPayload = parameterIds => {
  const ids = Array.from(parameterIds);
  // A RangeError here is the cheap failure. The expensive one is a toilet that
  // needs its mains switched off before it will report its filter again.
  if (ids.length > MAX_SYSTEM_PARAMETERS_PER_REQUEST) {
    throw new RangeError(
      `AquaClean requests are limited to ${MAX_SYSTEM_PARAMETERS_PER_REQUEST} system parameters. `
      + `Asking for ${ids.length} crosses the BLE frame boundary and stops GetFilterStatus `
      + 'responding until the toilet is power-cycled. Split the read into several requests.',
    );
  }

  const payload = Buffer.alloc(13);
  payload[0] = ids.length;
  ids.forEach((id, index) => {
    payload[index + 1] = id;
  });
  return payload;
};

const decodeSystemParameters = (result, parameterIds) => {
  const data = Buffer.from(result);
  const ids = Array.from(parameterIds);
  const requiredLength = 1 + (ids.length * 5);
  if (data.length < requiredLength) {
    throw new Error(
      `AquaClean returned ${data.length} system-state bytes; `
      + `${requiredLength} are required for ${ids.length} parameters.`,
    );
  }

  const parameters = {};
  ids.forEach((id, index) => {
    const offset = 1 + (index * 5);
    parameters[id] = data.readUInt32LE(offset + 1);
  });

  return {
    parameters,
    userIsSitting: parameters[0] === undefined ? null : parameters[0] !== 0,
    analShowerIsRunning: parameters[1] === undefined ? null : parameters[1] !== 0,
    ladyShowerIsRunning: parameters[2] === undefined ? null : parameters[2] !== 0,
    // Parameter 3 is the dryer, confirmed live on a Mera Comfort (RS30):
    // it flipped 0 -> 1 when the dryer was started via command 2
    // and back to 0 on Stop. This contradicts the "label corrections" note in
    // the jens62 reference, which claims index 3 tracks the anal shower.
    dryerIsRunning: parameters[3] === undefined ? null : parameters[3] !== 0,
    descalingState: parameters[4],
    descalingDurationMinutes: parameters[5],
    lastErrorCode: parameters[6],
    // Parameter 7, kept under the name "service state", sat at 0 throughout the
    // lid routine: it was never seen to say anything about it. By the bridge
    // firmware's reading it is the arm cleaning status (1 shower arm, 2 dryer
    // arm, 3 both not cleaned), which fits the 3 seen on a Mera Comfort; the
    // device shows it that way (docs/PROTOCOL.md, SERVICE_STATES in the device).
    // No parameter is known to tell whether the toilet is in the lid routine.
    serviceState: parameters[7],
    odourExtractionIsRunning: null
  };
};

// Stored profile settings, procedures 0x53 (read) and 0x54 (write).
//
// The payload starts with the PROFILE id, not an argument count: the device
// keeps several user profiles and reads and writes are per profile. Ranges were
// probed against a real Mera Comfort: 0x54 answers status 0x80 for a value
// outside the allowed range, so writing upwards until it refuses gives the max.
const PROFILE_SETTINGS = Object.freeze({
  ODOUR_EXTRACTION: { id: 0, min: 0, max: 1 },
  OSCILLATOR_STATE: { id: 1, min: 0, max: 1 },
  ANAL_SHOWER_PRESSURE: { id: 2, min: 0, max: 4 },
  LADY_SHOWER_PRESSURE: { id: 3, min: 0, max: 4 },
  ANAL_SHOWER_POSITION: { id: 4, min: 0, max: 4 },
  LADY_SHOWER_POSITION: { id: 5, min: 0, max: 4 },
  WATER_TEMPERATURE: { id: 6, min: 0, max: 5 },
  WC_SEAT_HEAT: { id: 7, min: 0, max: 5 },
  DRYER_TEMPERATURE: { id: 8, min: 0, max: 5 },
  DRYER_STATE: { id: 9, min: 0, max: 1 },
  SYSTEM_FLUSH: { id: 10, min: 0, max: 1 },
  // The Tuma models only, by the bridge firmware's table of models.
  SEAT_HEATING: { id: 11, min: 0, max: 1 },
  WC_WATER_HEATING: { id: 12, min: 0, max: 1 },
  DRYER_FAN_POWER: { id: 13, min: 0, max: 4 }
});

const DEFAULT_PROFILE_ID = 1;
// The device holds five user profiles. Ids 5 and up answer with status 0x80.
const PROFILE_IDS = Object.freeze([0, 1, 2, 3, 4]);

// Device-wide settings, procedures 0x51/0x0A to read and 0x52/0x0B to write.
// Ranges probed against a real Mera Comfort: writing past the maximum comes
// back as status 0x80.
//
// The entries marked `unprobed` are the exception. Their ids and ranges
// come from the source of the bridge firmware by barloew (water hardness:
// common setting 0x00, 0 soft / 1 medium / 2 hard; odour extraction run-on:
// common setting 0x05, a switch), which lists both for the Mera Comfort but
// notes the run-on as not tested on a toilet. Nothing in this app has written
// them to a real toilet yet, so the device reads them defensively (a refusal
// must not cost the settings that are known to work) and a write is still
// read back before it is reported as saved. Demo mode (common setting 0x09, a switch) has
// answered 0 through the bridge firmware on a Mera Comfort; nobody has switched it on yet.
const COMMON_SETTINGS = Object.freeze({
  WATER_HARDNESS: { id: 0, min: 0, max: 2, unprobed: true },
  ORIENTATION_LIGHT_BRIGHTNESS: { id: 1, min: 0, max: 4 },
  ORIENTATION_LIGHT_COLOUR: { id: 2, min: 0, max: 6 },
  ORIENTATION_LIGHT_MODE: { id: 3, min: 0, max: 2 },
  LID_SENSOR_RANGE: { id: 4, min: 0, max: 4 },
  ODOUR_EXTRACTION_RUN_ON: { id: 5, min: 0, max: 1, unprobed: true },
  LID_AUTO_OPEN: { id: 6, min: 0, max: 1 },
  LID_AUTO_CLOSE: { id: 7, min: 0, max: 1 },
  DEMO_MODE: { id: 9, min: 0, max: 1, unprobed: true },
  // The floor-standing Mera Classic only, by the bridge firmware's table of models.
  ACCESSIBILITY_MODE: { id: 12, min: 0, max: 1, unprobed: true }
});

// Settings of the visit in progress, procedures 0x07 (read) and 0x08 (write).
//
// Same ids and ranges as the stored profile settings above, without a profile
// id: the payload is [setting] to read and [setting, value lo, value hi] to
// write, and the answer to a read is the value as a little-endian 16-bit
// number. That is how the bridge firmware by barloew reads and writes its
// "session" settings (READ_PROC / WRITE_PROC in its hub.cpp), and it matches
// what was measured here: 0x08 was accepted with status 0 for the seat heat,
// and 0x07 with argument 0x0a answered `01 00`.
//
// A session value only lasts for the visit: the toilet goes back to the
// profile's stored values for the next one.
const SESSION_SETTINGS = PROFILE_SETTINGS;

// Lifetime usage counters, procedure 0x49: the payload is the counter index,
// the answer its value as a little-endian 32-bit number (the index is not
// echoed). Indices and names are those of the bridge firmware by barloew,
// which reads them "as the Geberit Home app reads them" (STAT_COUNTERS in its
// hub.cpp). Not yet probed against a toilet from this app: the device treats a
// refusal, a time-out or a short answer as "this toilet has no such counter"
// and keeps counting by itself.
const STATISTIC_COUNTERS = Object.freeze({
  SHOWER: 3,
  LADY_SHOWER: 6,
  DRYER: 12,
  ODOUR_EXTRACTION: 13,
  ARM_CLEANINGS: 17,
  USERS: 18
});
const STATISTIC_COUNTER_COUNT = 26;
const STATISTIC_PAGE_BYTES = 50;

const decodeStatisticCounter = result => {
  const data = Buffer.from(result);
  if (data.length < 4) {
    throw makeUnexpectedAnswerError(
      `AquaClean statistics counters are 4 bytes; received ${data.length}.`,
    );
  }
  return data.readUInt32LE(0);
};

// One byte is accepted as well as two: the firmware this is taken from reads
// the low byte and only adds the high one when it is there.
const decodeSettingValue = (result, label) => {
  const data = Buffer.from(result);
  if (data.length < 1) {
    throw makeUnexpectedAnswerError(`AquaClean ${label} returned no value.`);
  }
  return data.length >= 2 ? data.readUInt16LE(0) : data[0];
};

const buildCommonSettingWritePayload = (settingId, value) => {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new RangeError('AquaClean common setting values are 16-bit unsigned integers.');
  }
  return Buffer.from([settingId, value & 0xff, (value >> 8) & 0xff]);
};

const buildProfileSettingPayload = (profileId, settingId) =>
  Buffer.from([profileId, settingId]);

const buildProfileSettingWritePayload = (profileId, settingId, value) => {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new RangeError('AquaClean profile setting values are 16-bit unsigned integers.');
  }
  return Buffer.from([profileId, settingId, value & 0xff, (value >> 8) & 0xff]);
};

// GetFilterStatus takes a fixed 13-byte list: a count followed by record ids,
// zero-padded. Eight ids is the set the device answers reliably; the twelve the
// iOS app sends make it time out.
const FILTER_STATUS_PAYLOAD = Buffer.from([
  0x08,
  0x00, 0x01, 0x02, 0x03, 0x07, 0x08, 0x09, 0x0a,
  0x00, 0x00, 0x00, 0x00
]);

const decodeStatisticsDescale = result => {
  const data = Buffer.from(result);
  if (data.length < 16) {
    throw new Error(
      `AquaClean descale statistics need 16 bytes; received ${data.length}.`,
    );
  }

  return {
    unpostedShowerCycles: data.readUInt8(0),
    daysUntilNextDescale: data.readUInt16LE(1),
    daysUntilShowerRestricted: data.readUInt16LE(3),
    showerCyclesUntilConfirmation: data.readUInt8(5),
    lastDescaleAt: data.readUInt32LE(6) || null,
    lastDescalePromptAt: data.readUInt32LE(10) || null,
    numberOfDescaleCycles: data.readUInt16LE(14)
  };
};

// Response is a count byte followed by five-byte records: id, then a
// little-endian uint32.
const decodeFilterStatus = result => {
  const data = Buffer.from(result);
  const records = {};
  if (data.length >= 1) {
    const count = data[0];
    let offset = 1;
    while (offset + 4 < data.length && Object.keys(records).length < count) {
      records[data[offset]] = data.readUInt32LE(offset + 1);
      offset += 5;
    }
  }

  return {
    daysUntilFilterChange: records[7] === undefined ? null : records[7],
    lastFilterChangeAt: records[8] || null,
    nextFilterChangeAt: records[9] || null,
    filterChangeCount: records[10] === undefined ? null : records[10],
    records
  };
};

// Device identification, procedure 0x82. Note that it runs in context 0x00, not
// the 0x01 the settings and state procedures use. Four fixed-width UTF-8
// fields, null padded.
const DEVICE_IDENTIFICATION_FIELDS = Object.freeze([
  ['sapNumber', 12],
  ['serialNumber', 20],
  ['productionDate', 10],
  ['description', 40]
]);

const readFixedString = (data, offset, length) =>
  data.subarray(offset, offset + length)
    .toString('utf8')
    .replace(/\0/g, '')
    .trim();

const decodeDeviceIdentification = result => {
  const data = Buffer.from(result);
  const identification = {};
  let offset = 0;

  for (const [field, length] of DEVICE_IDENTIFICATION_FIELDS) {
    identification[field] = offset < data.length
      ? readFixedString(data, offset, length)
      : '';
    offset += length;
  }
  return identification;
};

// Four bytes: two ASCII characters for the RS version, then the TS build as a
// 16-bit little-endian number. 31 30 12 00 reads as "RS10.0 TS18".
const decodeSocVersions = result => {
  const data = Buffer.from(result);
  if (data.length < 3) return '';

  const rs = readFixedString(data, 0, 2);
  const ts = data.length >= 4 ? data.readUInt16LE(2) : data[2];
  return `RS${rs}.0 TS${ts}`;
};

// Component ids the iOS app asks for. Component 1 is the main firmware; the
// rest are the individual nodes.
const FIRMWARE_COMPONENT_IDS = Object.freeze([1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14]);
const MAIN_FIRMWARE_COMPONENT_ID = 1;

const buildFirmwareVersionPayload = (componentIds = FIRMWARE_COMPONENT_IDS) =>
  Buffer.from([componentIds.length, ...componentIds]);

// Count byte, then five-byte records: component id, two ASCII characters for
// the RS version, and the TS build as a 16-bit little-endian number.
// 01 33 30 ce 00 reads as component 1, "RS30.0 TS206".
const decodeFirmwareVersions = result => {
  const data = Buffer.from(result);
  const components = {};
  if (data.length >= 1) {
    const count = data[0];
    let offset = 1;
    while (offset + 4 < data.length && Object.keys(components).length < count) {
      const rs = readFixedString(data, offset + 1, 2);
      const ts = data.readUInt16LE(offset + 3);
      components[data[offset]] = `RS${rs}.0 TS${ts}`;
      offset += 5;
    }
  }

  return {
    main: components[MAIN_FIRMWARE_COMPONENT_ID] || '',
    components
  };
};

class AquaCleanProtocol {
  constructor({
    writePrimary,
    writeContinuation,
    log = () => {},
    responseTimeoutMs = RESPONSE_TIMEOUT_MS,
    ackTimeoutMs = ACK_TIMEOUT_MS,
    writeTimeoutMs = WRITE_TIMEOUT_MS
  }) {
    if (typeof writePrimary !== 'function' || typeof writeContinuation !== 'function') {
      throw new TypeError('AquaCleanProtocol requires primary and continuation writers.');
    }

    this._writePrimary = writePrimary;
    this._writeContinuation = writeContinuation;
    this._log = log;
    this._responseTimeoutMs = responseTimeoutMs;
    this._ackTimeoutMs = ackTimeoutMs;
    this._writeTimeoutMs = writeTimeoutMs;

    this._pendingResponse = null;
    this._incoming = null;
    this._outgoingAckMask = 0;
    this._ackWaiters = [];
    this._notificationQueue = Promise.resolve();
    this.frames = [];
    this.messages = [];
  }

  queueNotification(characteristicUuid, data) {
    const frame = Buffer.from(data);
    const processing = this._notificationQueue
      .then(() => this.handleNotification(characteristicUuid, frame));
    this._notificationQueue = processing.catch(error => {
        this._rejectPendingResponse(error);
      });
    return processing;
  }

  async handleNotification(characteristicUuid, data) {
    const frame = Buffer.from(data);
    if (frame.length !== BLE_FRAME_LENGTH) {
      throw new Error(
        `AquaClean notification must contain ${BLE_FRAME_LENGTH} bytes; `
        + `received ${frame.length}.`,
      );
    }

    const record = {
      timestamp: new Date().toISOString(),
      characteristicUuid,
      hex: frame.toString('hex')
    };
    this.frames.push(record);
    if (this.frames.length > MAX_CAPTURED_FRAMES) {
      this.frames.splice(0, this.frames.length - MAX_CAPTURED_FRAMES);
    }
    this._log('RX', record);

    const frameType = (frame[0] >> 5) & 0x07;
    if (frameType === FRAME_TYPE_INFO) return;

    if (frameType === FRAME_TYPE_CONTROL) {
      this._handleControlFrame(frame);
      return;
    }

    if (frameType === FRAME_TYPE_SINGLE) {
      await this._handleLegacyDataFrame(frame);
      return;
    }

    if ([FRAME_TYPE_FIRST, FRAME_TYPE_CONS].includes(frameType)) {
      await this._handleExtendedDataFrame(frameType, frame);
    }
  }

  async initializeSession() {
    const responses = [];

    for (const args of PRE_SUBSCRIPTION_PAYLOADS) {
      responses.push(await this.request({
        context: 0x01,
        procedure: 0x11,
        args
      }));
    }

    for (const args of SUBSCRIPTION_PAYLOADS) {
      responses.push(await this.request({
        context: 0x01,
        procedure: 0x13,
        args
      }));
    }

    return responses;
  }

  async getSystemState(parameterIds = SYSTEM_PARAMETER_IDS, { timeoutMs } = {}) {
    const ids = Array.from(parameterIds);
    const response = await this.request({
      context: 0x01,
      procedure: 0x0d,
      args: buildSystemParameterPayload(ids),
      timeoutMs
    });

    return {
      response,
      state: decodeSystemParameters(response.result, ids)
    };
  }

  /** The stored maximum position of the lid, 0 to 19; null when the answer holds none. */
  async getStoredLidPosition({ timeoutMs } = {}) {
    const { state } = await this.getSystemState(STORED_POSITION_PARAMETER_IDS, { timeoutMs });
    const position = state.parameters[STORED_LID_PARAMETER_ID];
    return position <= MAX_LID_POSITION ? position : null;
  }

  /** Whether the interface module of an external flush is connected. */
  async hasFlushModule({ timeoutMs } = {}) {
    const { response, state } = await this.getSystemState([CONNECTED_MODULES_PARAMETER_ID], { timeoutMs });
    if (response.result[1] !== CONNECTED_MODULES_PARAMETER_ID) {
      throw makeUnexpectedAnswerError('AquaClean answered for another parameter than the connected modules.');
    }
    const modules = state.parameters[CONNECTED_MODULES_PARAMETER_ID];
    // All bits set is -1, which the toilet gives for a parameter it does not have.
    return modules !== 0xffffffff && (modules & FLUSH_MODULE_BIT) !== 0;
  }

  async getProfileSetting(settingId, profileId = DEFAULT_PROFILE_ID) {
    const response = await this.request({
      context: 0x01,
      procedure: 0x53,
      args: buildProfileSettingPayload(profileId, settingId)
    });

    if (response.result.length < 2) {
      throw new Error(
        `AquaClean profile setting ${settingId} returned ${response.result.length} bytes.`,
      );
    }
    return response.result.readUInt16LE(0);
  }

  // Writing outside the allowed range comes back as procedure status 0x80,
  // which request() already surfaces as an AQUACLEAN_PROCEDURE error.
  async setProfileSetting(settingId, value, profileId = DEFAULT_PROFILE_ID) {
    return this.request({
      context: 0x01,
      procedure: 0x54,
      args: buildProfileSettingWritePayload(profileId, settingId, value)
    });
  }

  // timeoutMs shortens the wait for a setting this toilet may not have, so an
  // unanswered question does not hold the connection for the full eight seconds.
  async getCommonSetting(settingId, { timeoutMs } = {}) {
    const response = await this.request({
      context: 0x01,
      procedure: 0x51,
      args: Buffer.from([settingId]),
      timeoutMs
    });

    if (response.result.length < 2) {
      throw makeUnexpectedAnswerError(
        `AquaClean common setting ${settingId} returned ${response.result.length} bytes.`,
      );
    }
    return response.result.readUInt16LE(0);
  }

  // The value in use for the visit in progress, not the one stored in a profile.
  async getSessionSetting(settingId, { timeoutMs } = {}) {
    const response = await this.request({
      context: 0x01,
      procedure: 0x07,
      args: Buffer.from([settingId]),
      timeoutMs
    });
    return decodeSettingValue(response.result, `session setting ${settingId}`);
  }

  // Takes effect at once and lasts for the visit. Same three bytes as a common
  // setting write: the id, then the value as a little-endian 16-bit number.
  async setSessionSetting(settingId, value) {
    return this.request({
      context: 0x01,
      procedure: 0x08,
      args: buildCommonSettingWritePayload(settingId, value)
    });
  }

  async getStatisticCounter(index, { timeoutMs } = {}) {
    if (!Number.isInteger(index) || index < 0 || index >= STATISTIC_COUNTER_COUNT) {
      throw new RangeError(
        `AquaClean statistics counters are numbered 0 to ${STATISTIC_COUNTER_COUNT - 1}.`,
      );
    }
    const response = await this.request({
      context: 0x01,
      procedure: 0x49,
      args: Buffer.from([index]),
      timeoutMs
    });
    return {
      value: decodeStatisticCounter(response.result),
      hex: response.result.toString('hex')
    };
  }

  // How long the uses of one function lasted: page `page` of list `timer` (0 anal
  // shower, 1 lady shower, 4 seat), 25 little-endian 16-bit numbers of seconds, the
  // newest use first (seen on a Mera Comfort: a new visit is put in front). A shorter
  // answer is a page the toilet does not have: null.
  async getStatisticDurations(timer, page, { timeoutMs } = {}) {
    if (![timer, page].every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
      throw new RangeError('AquaClean statistics lists and pages are numbered 0 to 255.');
    }
    const response = await this.request({
      context: 0x01,
      procedure: 0x4b,
      args: Buffer.from([timer, page]),
      timeoutMs
    });
    const data = Buffer.from(response.result);
    if (data.length < STATISTIC_PAGE_BYTES) return null;
    return Array.from({ length: STATISTIC_PAGE_BYTES / 2 }, (_, index) => data.readUInt16LE(index * 2));
  }

  async getDeviceIdentification() {
    const response = await this.request({
      context: 0x00,
      procedure: 0x82,
      args: Buffer.alloc(0)
    });
    return decodeDeviceIdentification(response.result);
  }

  async getInitialOperationDate() {
    const response = await this.request({
      context: 0x00,
      procedure: 0x86,
      args: Buffer.alloc(0)
    });
    return response.result.toString('utf8').replace(/\0/g, '').trim();
  }

  async getSocVersions() {
    const response = await this.request({
      context: 0x01,
      procedure: 0x81,
      args: Buffer.alloc(0)
    });
    return decodeSocVersions(response.result);
  }

  // The argument list needs 13 bytes, which does not fit in one 20-byte frame,
  // so this request goes out as FIRST + CONS frames.
  async getFirmwareVersions(componentIds = FIRMWARE_COMPONENT_IDS) {
    const response = await this.request({
      context: 0x01,
      procedure: 0x0e,
      args: buildFirmwareVersionPayload(componentIds)
    });
    return decodeFirmwareVersions(response.result);
  }

  async getActiveCommonSetting(settingId) {
    const response = await this.request({
      context: 0x01,
      procedure: 0x0a,
      args: Buffer.from([settingId])
    });

    if (response.result.length < 2) {
      throw new Error(
        `AquaClean active common setting ${settingId} returned ${response.result.length} bytes.`,
      );
    }
    return response.result.readUInt16LE(0);
  }

  // 0x0B applies at once but is forgotten on power loss; 0x52 writes the
  // stored value. Writing both leaves the setting correct either way.
  async setCommonSetting(settingId, value) {
    await this.request({
      context: 0x01,
      procedure: 0x0b,
      args: buildCommonSettingWritePayload(settingId, value)
    });
    await this.request({
      context: 0x01,
      procedure: 0x52,
      args: buildCommonSettingWritePayload(settingId, value)
    });
    return this.getCommonSetting(settingId);
  }

  async getStatisticsDescale() {
    const response = await this.request({
      context: 0x01,
      procedure: 0x45,
      args: Buffer.alloc(0)
    });
    return decodeStatisticsDescale(response.result);
  }

  async getFilterStatus() {
    const response = await this.request({
      context: 0x01,
      procedure: 0x59,
      args: FILTER_STATUS_PAYLOAD
    });
    return decodeFilterStatus(response.result);
  }

  async executeCommand(command) {
    if (!Number.isInteger(command) || command < 0 || command > 255) {
      throw new RangeError('AquaClean command must be an integer from 0 to 255.');
    }

    return this.request({
      context: 0x01,
      procedure: 0x09,
      args: Buffer.from([command])
    });
  }

  async request({ node = 0x01, context, procedure, args = Buffer.alloc(0), timeoutMs }) {
    if (this._pendingResponse) {
      throw new Error('AquaClean protocol only supports one request at a time.');
    }

    const message = buildRequestMessage({ node, context, procedure, args });
    const frames = buildLegacyFrames(message);
    const responsePromise = this._waitForResponse(
      context,
      procedure,
      Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : this._responseTimeoutMs,
    );
    // Notification callbacks can reject this promise while a slow BLE write is
    // still being awaited below. Attach a handler immediately so Node does not
    // report a transient unhandled rejection before request() returns it.
    responsePromise.catch(() => {});
    this._outgoingAckMask = 0;

    try {
      await this._writeFrame(this._writePrimary, frames[0], 'TX primary');

      for (let index = 1; index < frames.length; index += 1) {
        await this._waitForOutgoingAck((1 << index) - 1);
        await this._writeFrame(
          frame => this._writeContinuation(frame, index),
          frames[index],
          `TX continuation ${index}`,
        );
      }
    } catch (error) {
      this._rejectPendingResponse(error);
    }

    return responsePromise;
  }

  close(error = new Error('AquaClean protocol transport closed.')) {
    this._rejectPendingResponse(error);
    for (const waiter of this._ackWaiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  async _writeFrame(writer, frame, label) {
    this._log(label, frame.toString('hex'));
    let timer;
    const writePromise = Promise.resolve().then(() => writer(Buffer.from(frame)));
    const timeoutPromise = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        reject(makeTimeoutError(`${label} write`, this._writeTimeoutMs));
      }, this._writeTimeoutMs);
    });

    try {
      await Promise.race([writePromise, timeoutPromise]);
    } finally {
      clearTimeout(timer);
    }
  }

  _handleControlFrame(frame) {
    const errorCode = frame[1];
    if (errorCode !== 0) {
      const error = new Error(
        `AquaClean rejected the request with flow-control error `
        + `0x${errorCode.toString(16).padStart(2, '0')}.`,
      );
      error.code = 'AQUACLEAN_FLOW_CONTROL';
      this._rejectPendingResponse(error);
      return;
    }

    let mask = 0;
    for (let index = 0; index < 4; index += 1) {
      mask |= frame[4 + index] << (index * 8);
    }
    this._outgoingAckMask |= mask;

    const pending = this._ackWaiters.splice(0);
    for (const waiter of pending) {
      if ((this._outgoingAckMask & waiter.mask) === waiter.mask) {
        clearTimeout(waiter.timer);
        waiter.resolve();
      } else {
        this._ackWaiters.push(waiter);
      }
    }
  }

  async _handleLegacyDataFrame(frame) {
    const isFirst = (frame[0] & 0x01) !== 0;
    const countOrIndex = (frame[0] >> 1) & 0x03;
    const payload = Buffer.from(frame.subarray(1));

    if (isFirst) {
      const duplicateFirst = this._incoming
        && this._incoming.expectedFrames === countOrIndex + 1
        && this._incoming.chunks.get(0)
        && this._incoming.chunks.get(0).equals(payload);
      if (duplicateFirst) return;

      this._incoming = {
        expectedFrames: countOrIndex + 1,
        chunks: new Map(),
        bitmap: Buffer.alloc(8)
      };
      this._incoming.chunks.set(0, payload);
      this._incoming.bitmap[0] |= 0x01;
    } else {
      if (!this._incoming) {
        // Weak links can deliver a retransmitted final frame after the complete
        // response has already been acknowledged. It carries no new data.
        this._log('RX late continuation ignored', frame.toString('hex'));
        return;
      }
      const existing = this._incoming.chunks.get(countOrIndex);
      if (existing && existing.equals(payload)) return;

      this._incoming.chunks.set(countOrIndex, payload);
      this._incoming.bitmap[0] |= 1 << countOrIndex;
    }

    if (this._incoming.chunks.size === this._incoming.expectedFrames) {
      await this._completeIncomingMessage();
    }
  }

  async _handleExtendedDataFrame(frameType, frame) {
    if (frameType === FRAME_TYPE_FIRST) {
      const payload = Buffer.from(frame.subarray(2));
      const duplicateFirst = this._incoming
        && this._incoming.expectedFrames === frame[1]
        && this._incoming.chunks.get(0)
        && this._incoming.chunks.get(0).equals(payload);
      if (duplicateFirst) return;

      this._incoming = {
        expectedFrames: frame[1],
        chunks: new Map([[0, payload]]),
        bitmap: Buffer.alloc(8)
      };
      this._incoming.bitmap[0] |= 0x01;
    } else {
      if (!this._incoming) {
        this._log('RX late extended continuation ignored', frame.toString('hex'));
        return;
      }
      const index = frame[1];
      const payload = Buffer.from(frame.subarray(2));
      const existing = this._incoming.chunks.get(index);
      if (existing && existing.equals(payload)) return;

      this._incoming.chunks.set(index, payload);
      this._incoming.bitmap[Math.floor(index / 8)] |= 1 << (index % 8);
    }

    const complete = this._incoming.chunks.size === this._incoming.expectedFrames;
    if (complete || this._incoming.chunks.size % 4 === 0) {
      await this._writeFrame(
        this._writePrimary,
        buildControlFrame(this._incoming.bitmap),
        'TX response acknowledgement',
      );
    }
    if (complete) await this._completeIncomingMessage({ alreadyAcknowledged: true });
  }

  async _completeIncomingMessage({ alreadyAcknowledged = false } = {}) {
    const transaction = this._incoming;
    this._incoming = null;

    if (!alreadyAcknowledged) {
      await this._writeFrame(
        this._writePrimary,
        buildControlFrame(transaction.bitmap),
        'TX response acknowledgement',
      );
    }

    const chunks = [];
    for (let index = 0; index < transaction.expectedFrames; index += 1) {
      const chunk = transaction.chunks.get(index);
      if (!chunk) {
        throw new Error(`AquaClean response frame ${index} is missing.`);
      }
      chunks.push(chunk);
    }

    const message = parseCrcMessage(Buffer.concat(chunks));
    this.messages.push({
      messageId: message.messageId,
      status: message.status,
      node: message.node,
      context: message.context,
      procedure: message.procedure,
      resultHex: message.result ? message.result.toString('hex') : ''
    });
    if (this.messages.length > MAX_CAPTURED_MESSAGES) {
      this.messages.splice(0, this.messages.length - MAX_CAPTURED_MESSAGES);
    }

    if (message.messageId === MESSAGE_ID_RESPONSE) {
      if (message.status !== 0) {
        // A refusal belongs to the request it answers. One that arrives after
        // its own request has already timed out must not fail whichever
        // request happens to be waiting by then.
        const pending = this._pendingResponse;
        if (
          pending
          && (pending.context !== message.context || pending.procedure !== message.procedure)
        ) {
          this._log('RX late refusal ignored', {
            procedure: message.procedure,
            status: message.status
          });
          return;
        }
        const error = new Error(
          `AquaClean procedure 0x${message.procedure.toString(16).padStart(2, '0')} `
          + `failed with status 0x${message.status.toString(16).padStart(2, '0')}.`,
        );
        error.code = 'AQUACLEAN_PROCEDURE';
        // For whoever words the refusal for a user (the lid calibration view).
        error.procedure = message.procedure;
        error.status = message.status;
        this._rejectPendingResponse(error);
        return;
      }
      this._resolvePendingResponse(message);
    }
  }

  _waitForResponse(context, procedure, timeoutMs = this._responseTimeoutMs) {
    return new Promise((resolve, reject) => {
      const pending = {
        context,
        procedure,
        resolve,
        reject,
        timer: null
      };
      pending.timer = setTimeout(() => {
        // Compared by identity: a later request for the same procedure must
        // not be failed by the timer of an earlier one.
        if (this._pendingResponse !== pending) return;
        this._pendingResponse = null;
        reject(makeTimeoutError(
          `response for procedure 0x${procedure.toString(16).padStart(2, '0')}`,
          timeoutMs,
          'response',
        ));
      }, timeoutMs);
      this._pendingResponse = pending;
    });
  }

  _resolvePendingResponse(message) {
    const pending = this._pendingResponse;
    if (!pending) return;
    if (pending.context !== message.context || pending.procedure !== message.procedure) return;

    this._pendingResponse = null;
    clearTimeout(pending.timer);
    pending.resolve(message);
  }

  _rejectPendingResponse(error) {
    const pending = this._pendingResponse;
    if (!pending) return;

    this._pendingResponse = null;
    clearTimeout(pending.timer);
    pending.reject(error);
  }

  _waitForOutgoingAck(mask) {
    if ((this._outgoingAckMask & mask) === mask) return Promise.resolve();

    return new Promise((resolve, reject) => {
      const waiter = {
        mask,
        resolve,
        reject,
        timer: null
      };
      waiter.timer = setTimeout(() => {
        const index = this._ackWaiters.indexOf(waiter);
        if (index >= 0) this._ackWaiters.splice(index, 1);
        reject(makeTimeoutError(`request acknowledgement 0x${mask.toString(16)}`, this._ackTimeoutMs));
      }, this._ackTimeoutMs);
      this._ackWaiters.push(waiter);
    });
  }
}

module.exports = {
  ACK_TIMEOUT_MS,
  AQUACLEAN_COMMANDS,
  AquaCleanProtocol,
  DEFAULT_PROFILE_ID,
  FILTER_STATUS_PAYLOAD,
  MAX_SYSTEM_PARAMETERS_PER_REQUEST,
  PROFILE_SETTINGS,
  COMMON_SETTINGS,
  SESSION_SETTINGS,
  STATISTIC_COUNTERS,
  STATISTIC_COUNTER_COUNT,
  decodeSettingValue,
  decodeStatisticCounter,
  DEVICE_IDENTIFICATION_FIELDS,
  PROFILE_IDS,
  FIRMWARE_COMPONENT_IDS,
  buildCommonSettingWritePayload,
  MAIN_FIRMWARE_COMPONENT_ID,
  buildFirmwareVersionPayload,
  buildProfileSettingPayload,
  buildProfileSettingWritePayload,
  decodeDeviceIdentification,
  decodeFilterStatus,
  decodeFirmwareVersions,
  decodeSocVersions,
  decodeStatisticsDescale,
  BLE_FRAME_LENGTH,
  MESSAGE_ID_RESPONSE,
  PRE_SUBSCRIPTION_PAYLOADS,
  RESPONSE_TIMEOUT_MS,
  WRITE_TIMEOUT_MS,
  SUBSCRIPTION_PAYLOADS,
  SYSTEM_PARAMETER_IDS,
  buildControlFrame,
  buildCrcMessage,
  buildLegacyFrames,
  buildRequestMessage,
  buildSystemParameterPayload,
  crc16,
  decodeSystemParameters,
  parseCrcMessage
};
