'use strict';

// The faults and descalings the toilet has stored itself, for the repair view
// "Fault codes and log" (repair/fault_log.html).
//
// System parameter 6 is only the fault the toilet reports right now: a fault that comes
// and goes between two readings is never seen there. The toilet also keeps a list, which
// Geberit's own service app shows. Its requests, in context 1:
//   4D <page>          faults: six bytes each (time LE32, code LE16), then one byte that
//                      is not 0 on the last page
//   4C <kind> <page>   descalings (kind 0): four bytes each (time LE32), then two bytes,
//                      the first of which is not 0 on the last page
//   57 13              the toilet's clock: the number 13 again, then the time LE32
//   59 01 13           the same clock asked for as a list of one, when 57 gives nothing:
//                      the number of entries, then as above
// All of them only read. The device sends them: here it is
// ask(procedure, bytes), which gives a Buffer.
//
// The times are the toilet's own clock, which can be far off. When the toilet tells what
// its clock says, the times are corrected by the difference; else the view says so. Not
// every model answers the clock, and a Tuma Classic counts seconds in use instead of
// keeping the time: such times are left out.

const { formatErrorCode, toHex } = require('./aquaclean-error-codes');
const { localeOf } = require('./languages');
const { helpFor } = require('./fault-help');

const FAULTS = 0x4d;
const DESCALINGS = 0x4c;
const PARAMETER = 0x57;
const PARAMETER_LIST = 0x59;
const CLOCK = 0x13;
const MAX_PAGES = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const FIRST_DATE = Date.UTC(2015, 0, 1); // before the first AquaClean with Bluetooth
const LARGEST_ERROR_MS = 30 * DAY_MS;
const KEEP_MS = 10 * 60 * 1000;
const SMALLEST_ERROR_MS = 60 * 1000;

const unexpected = (what, data) => {
  const error = new Error(`AquaClean ${what}: unexpected answer of ${data.length} bytes.`);
  error.code = 'AQUACLEAN_UNEXPECTED_ANSWER';
  return error;
};

/** { events: [{ seconds, code }], last } of one page of faults. */
function decodeFaults(result) {
  const data = Buffer.from(result);
  if (!data.length || (data.length - 1) % 6 !== 0) throw unexpected('fault list', data);
  const events = [];
  for (let at = 0; at + 6 < data.length; at += 6) {
    const seconds = data.readUInt32LE(at);
    const code = data.readUInt16LE(at + 4);
    if (code) events.push({ seconds, code });
  }
  return { events, last: data[data.length - 1] !== 0 };
}

/** { events: [{ seconds }], last } of one page of descalings. */
function decodeDescalings(result) {
  const data = Buffer.from(result);
  if (data.length < 2 || (data.length - 2) % 4 !== 0) throw unexpected('descaling list', data);
  const events = [];
  for (let at = 0; at + 4 <= data.length - 2; at += 4) {
    const seconds = data.readUInt32LE(at);
    if (seconds) events.push({ seconds });
  }
  return { events, last: data[data.length - 2] !== 0 };
}

/** How far the toilet's clock is ahead, in ms; null when the answer is no time of today. */
function decodeClock(result, now) {
  const data = Buffer.from(result);
  if (data.length < 5 || data[0] !== CLOCK) throw unexpected('clock', data);
  const ahead = data.readUInt32LE(1) * 1000 - now;
  return Math.abs(ahead) < LARGEST_ERROR_MS ? ahead : null;
}

/** The same from a list of one: the number of entries comes first. */
function decodeListedClock(result, now) {
  const data = Buffer.from(result);
  if (data[0] !== 1) throw unexpected('clock', data);
  return decodeClock(data.subarray(1), now);
}

async function pages(ask, procedure, args, decode) {
  const all = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { events, last } = decode(await ask(procedure, [...args, page]));
    all.push(...events);
    if (last || !events.length) break;
  }
  return all;
}

/**
 * Reads the lists. The faults have to be there; descalings and clock are extras a toilet
 * may refuse. optional(read) runs such a read and gives null when the toilet has no answer.
 */
async function readToiletLog(ask, { optional, now = Date.now }) {
  const askedAt = now();
  const faults = await pages(ask, FAULTS, [], decodeFaults);
  const descalings = await optional(() => pages(ask, DESCALINGS, [0], decodeDescalings));
  let ahead = await optional(async () => decodeClock(await ask(PARAMETER, [CLOCK]), now()));
  if (ahead === null) {
    ahead = await optional(async () => decodeListedClock(await ask(PARAMETER_LIST, [1, CLOCK]), now()));
  }
  return { faults, descalings: descalings || [], ahead, askedAt, readAt: now() };
}

/** Moments as the user's language and time zone write them. */
function writer({ language, timeZone, now }) {
  const locale = localeOf(language);
  const format = (at, options) => {
    try {
      return new Date(at).toLocaleString(locale, timeZone ? { ...options, timeZone } : options);
    } catch (error) {
      return new Date(at).toLocaleString(locale, options); // an unknown time zone name
    }
  };
  const dayKey = (at) => format(at, { year: 'numeric', month: '2-digit', day: '2-digit' });
  const relative = (days) => {
    const text = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-days, 'day');
    return text;
  };
  const heading = (text) => text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
  const writes = {
    heading: (at) => heading(writes.day(at)),
    time: (at) => format(at, { hour: '2-digit', minute: '2-digit' }),
    full: (at) => `${format(at, { day: 'numeric', month: 'long' })} ${writes.time(at)}`,
    day(at) {
      const key = dayKey(at);
      if (key === dayKey(now)) return relative(0);
      if (key === dayKey(now - DAY_MS)) return relative(1);
      const sameYear = format(at, { year: 'numeric' }) === format(now, { year: 'numeric' });
      return format(at, { day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) });
    },
  };
  return writes;
}

/** How far the times of a reading are to be moved, in ms. */
const correctionOf = (raw) => (raw.ahead === null || Math.abs(raw.ahead) < SMALLEST_ERROR_MS ? 0 : raw.ahead);

/** When a stored moment was; null for one that is no time. */
function momentOf(raw, seconds, now) {
  const at = seconds * 1000;
  return at < FIRST_DATE || at > now + LARGEST_ERROR_MS ? null : at - correctionOf(raw);
}

/** The date and time of a fault, for a text that is read later: never "today". */
function faultMoment(raw, seconds, { language, timeZone = null, now = Date.now() }) {
  const at = momentOf(raw, seconds, now);
  return at === null ? null : writer({ language, timeZone, now }).full(at);
}

/**
 * What the view shows, in the user's language. raw: what readToiletLog gave. clock: how
 * wrong the toilet's clock is when it does not say so itself (lib/toilet-clock.js).
 */
function presentToiletLog(reading, { language, timeZone = null, model = null, firmware = null, clock = null, now = Date.now() }) {
  const raw = clock ? clock.correct(reading) : reading;
  const write = writer({ language, timeZone, now });
  const moment = (seconds) => momentOf(raw, seconds, now);
  const when = (at) => (at === null ? null : `${write.day(at)} ${write.time(at)}`);
  const events = [
    ...raw.faults.map(({ seconds, code }) => ({ at: moment(seconds), code })),
    ...raw.descalings.map(({ seconds }) => ({ at: moment(seconds), code: null })),
  ].map((event, order) => ({ ...event, order }))
    .sort((a, b) => (b.at === null ? 0 : b.at) - (a.at === null ? 0 : a.at) || a.order - b.order);

  const text = (code) => formatErrorCode(code, language).description;
  const byCode = new Map();
  for (const { at, code } of events) {
    if (code === null) continue;
    const entry = byCode.get(code) || { code, count: 0, at };
    entry.count += 1;
    byCode.set(code, entry);
  }
  const days = [];
  for (const { at, code } of events) {
    const day = at === null ? null : write.heading(at);
    const time = at === null ? null : write.time(at);
    if (!days.length || days[days.length - 1].day !== day) days.push({ day, entries: [] });
    days[days.length - 1].entries.push({
      time, hex: code === null ? null : toHex(code), text: code === null ? null : text(code),
    });
  }
  const newest = events.find(({ code }) => code !== null);
  return {
    // Most frequent first; among equals the newest.
    faults: [...byCode.values()].sort((a, b) => b.count - a.count).map(({ code, count, at }) => ({
      hex: toHex(code), text: text(code), count, last: when(at), help: helpFor(toHex(code), language),
    })),
    days,
    total: raw.faults.length,
    newest: newest ? { hex: toHex(newest.code), last: when(newest.at) } : null,
    // null: the toilet does not say what its clock is.
    clockMinutes: raw.ahead === null ? null : Math.round(correctionOf(raw) / 60000),
    clockState: clock ? clock.state(reading) : null,
    readAt: when(raw.readAt),
    model,
    firmware,
  };
}

/** Keeps the last reading for a while, and lets two who ask at once share one. */
class ToiletLogKeeper {
  constructor(read) {
    this._read = read;
    this._kept = null;
    this._reading = null;
  }

  async get({ refresh = true, keepMs = KEEP_MS } = {}) {
    if (!refresh && this._kept && Date.now() - this._kept.readAt < keepMs) return this._kept;
    if (!this._reading) {
      this._reading = this._read()
        .then((log) => { this._kept = log; return log; })
        .finally(() => { this._reading = null; });
    }
    return this._reading;
  }
}

module.exports = {
  ToiletLogKeeper,
  FAULTS, DESCALINGS, PARAMETER, CLOCK, MAX_PAGES,
  decodeFaults, decodeDescalings, decodeClock, readToiletLog, presentToiletLog, faultMoment,
};
