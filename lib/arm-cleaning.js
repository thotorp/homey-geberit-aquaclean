'use strict';

// When the spray arm and the dryer arm were last cleaned. The toilet does not say: its
// firmware has a counter of the cleanings and nothing else. So the app notes the date
// itself, on the day the counter goes up.
//
// state, kept in the device's store:
//   count    the counter as last read
//   date     YYYY-MM-DD of the last cleaning; absent while none is known
//   since    YYYY-MM-DD of the first reading, while no cleaning has been seen: a reminder
//            counts from there
//   checked  YYYY-MM-DD up to which the Flow trigger "time since the last arm cleaning"
//            has been checked: a flow whose day comes after it still has to run
//   drop     the counter before it went down: back at that number it was a bad reading
//   unsure   the device may have been given another toilet: the next reading tells

const UNITS = ['days', 'weeks', 'months'];

// The hour of the day from which the reminder may run: nobody wants to be told at midnight.
const REMIND_HOUR = 9;

/** The day this many days, weeks or calendar months later; the last of a shorter month. */
function later(date, value, unit) {
  const day = new Date(`${date}T00:00:00Z`);
  if (unit === 'months') {
    const wanted = day.getUTCDate();
    day.setUTCDate(1);
    day.setUTCMonth(day.getUTCMonth() + value);
    const last = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).getUTCDate();
    day.setUTCDate(Math.min(wanted, last));
  } else {
    day.setUTCDate(day.getUTCDate() + value * (unit === 'weeks' ? 7 : 1));
  }
  return day.toISOString().slice(0, 10);
}

/**
 * Whether a flow's time since `last` was up after `from`, up to and including `to`. It is
 * up again each time it has passed once more: every 4 weeks, until the next cleaning.
 */
function isDue({ last, from, to }, value, unit) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || !UNITS.includes(unit)) return false;
  for (let k = 1; ; k++) {
    const due = later(last, k * n, unit);
    if (due > to) return false;
    if (due > from) return true;
  }
}

/** The state after a reading of the counter; the same object when nothing changed. */
function counted(state, count, today) {
  if (!Number.isInteger(count) || count < 0) return state;
  const { unsure, ...known } = state;
  const first = { count, since: today, checked: today };
  if (unsure) return count === state.count ? known : first;
  if (!Number.isInteger(state.count) || !(state.date || state.since)) return first;
  if (count === state.count) return state;
  if (count < state.count) return { ...state, count, drop: Math.max(state.drop || 0, state.count) };
  const { drop, since, ...rest } = state;
  if (drop !== undefined && count === drop) return since ? { ...rest, since, count } : { ...rest, count };
  return { ...rest, count, date: today, checked: today };
}

/** Whole days from one YYYY-MM-DD stamp to another; null if either is missing. */
function daysBetween(from, to) {
  if (!from || !to) return null;
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.round(ms / 86400000) : null;
}

/**
 * Whether it is time to run the Flows with "time since the last arm cleaning": once a day,
 * from REMIND_HOUR. Null when not; else { days, flow, state }: the days since the cleaning,
 * what isDue() needs to know, and the state to keep.
 */
function reminder(state, today, hour) {
  const last = state && !state.unsure && (state.date || state.since);
  if (!last || !(state.checked < today) || hour < REMIND_HOUR) return null;
  return { days: daysBetween(last, today), flow: { last, from: state.checked, to: today }, state: { ...state, checked: today } };
}

module.exports = { UNITS, REMIND_HOUR, later, isDue, counted, daysBetween, reminder };
