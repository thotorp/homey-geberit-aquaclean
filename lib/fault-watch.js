'use strict';

// Tells about faults that are new in the list the toilet keeps itself (lib/toilet-log.js):
// the tile "Last fault in the log", a line in Homey's timeline and the Flow card "New fault
// in the log". The device reads the list after every visit and once an
// hour; opening "Fault codes and log" counts as a reading too.
//
// What was in the list at the last reading is kept in the device's store. The first reading
// only fills it: faults from before this app looked are not news.

const { formatErrorCode, toHex } = require('./aquaclean-error-codes');
const { faultMoment } = require('./toilet-log');
const { translate } = require('./i18n');

const TILE = 'aqc_last_log_fault';
const STORE_KEY = 'toiletFaults'; // { serial, keys }
const MOST = 10; // told of after one reading; the page has the rest

const keyOf = ({ seconds, code }) => `${seconds}:${code}`;

/** The tile: the code and the part of the toilet, "040D Shower unit". */
function tileText(code, language) {
  const { description } = formatErrorCode(code || 0, language);
  return code ? `${toHex(code)} ${description.split(/\s*:\s/)[0]}` : description;
}

const newestOf = (faults) => faults.reduce((newest, fault) => (!newest || fault.seconds > newest.seconds ? fault : newest), null);

/**
 * raw: a reading of the list. serial: the toilet's serial number, null when not known; with
 * another one the list is another toilet's. fire(tokens): runs the Flow card. clock: works
 * out how wrong the toilet's clock is (lib/toilet-clock.js) when the toilet does not say.
 */
async function watchFaults(device, raw, { language, timeZone = null, serial = null, clock = null, fire }) {
  const newest = newestOf(raw.faults);
  const text = tileText(newest && newest.code, language);
  if (device.hasCapability(TILE) && device.getCapabilityValue(TILE) !== text) {
    await device.setCapabilityValue(TILE, text);
  }

  const kept = device.getStoreValue(STORE_KEY);
  const first = !kept || !Array.isArray(kept.keys) || Boolean(serial && kept.serial && serial !== kept.serial);
  const known = new Set(first ? [] : kept.keys);
  const fresh = first ? [] : raw.faults.filter((fault) => !known.has(keyOf(fault)));
  if (first || fresh.length || (serial && !kept.serial)) {
    // Kept before anything is told, so that nothing is told twice.
    await device.setStoreValue(STORE_KEY, { serial: serial || (first ? null : kept.serial), keys: raw.faults.map(keyOf) });
  }

  if (clock && raw.ahead === null) await clock.learn(fresh, { serial, at: raw.askedAt });
  const corrected = clock ? clock.correct(raw) : raw;

  const told = fresh.sort((a, b) => a.seconds - b.seconds).slice(-MOST);
  for (const { seconds, code } of told) {
    const { hex, description } = formatErrorCode(code, language);
    const time = faultMoment(corrected, seconds, { language, timeZone }) || '';
    const excerpt = translate(device.homey, 'timeline.new_fault', { device: device.getName(), fault: `${hex} ${description}` });
    const results = await Promise.allSettled([
      device.homey.notifications.createNotification({ excerpt: time ? `${excerpt} (${time})` : excerpt }),
      fire({ code, hex, description, time }),
    ]);
    for (const { reason } of results.filter((result) => result.status === 'rejected')) {
      device.error('could not tell of a new fault in the log:', (reason && reason.message) || reason);
    }
  }
  return told;
}

module.exports = { TILE, STORE_KEY, MOST, tileText, watchFaults };
