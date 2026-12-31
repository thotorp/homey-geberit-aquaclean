'use strict';

// How far the toilet's own clock is wrong, worked out from what this app has seen. A Mera
// Comfort does not say what its clock is (lib/toilet-log.js asks), but it writes the time on
// every fault it stores. A fault of the shower comes when a shower ends, one of the dryer
// when the dryer stops, and this app knows when that was. So the first new fault after a
// shower tells the difference, and from then on every stored time can be corrected.
//
// Nothing is guessed: when the runs and the new faults can be paired in more than one way,
// what was known before stays, and so do the toilet's own times if nothing was known. Until
// the difference is worked out the owner can set it on the page "Fault codes and log".

const STORE_KEY = 'toiletClock'; // { serial, ahead (ms), by, failed, sure, other }
const HOMEY = 'homey';
const OWNER = 'owner';
const SHOWER = 'shower';
const DRYER = 'dryer';
// The part of the toilet is the first byte of a code: 04 shower unit, 07 hot water,
// 0F flow heater; 06 dryer module, 0E dryer unit.
const KIND_OF_PART = { 0x04: SHOWER, 0x07: SHOWER, 0x0f: SHOWER, 0x06: DRYER, 0x0e: DRYER };
const SLACK_MS = 60 * 1000; // a fault this long before or after a run belongs to it
const LATE_MS = 20 * 1000; // a fault is written up to this long after its run
const LARGEST_ERROR_MS = 30 * 24 * 60 * 60 * 1000;
const FIRST_DATE = Date.UTC(2015, 0, 1); // a toilet that counts seconds in use keeps no time
const MOST_RUNS = 20;
const MOST_MINUTES = 12 * 60; // the owner can set

class ToiletClock {
  constructor(device, now = Date.now) {
    this._device = device;
    this._now = now;
    this._runs = []; // { kind, start, end }, end null while it runs
    this._readAt = null; // the last reading since the app started
  }

  /** A shower or the dryer starts or stops. */
  onRun(kind, on) {
    const open = this._runs.find((run) => run.kind === kind && run.end === null);
    if (on && !open) this._runs = [...this._runs, { kind, start: this._now(), end: null }].slice(-MOST_RUNS);
    if (!on && open) open.end = this._now();
  }

  /** The toilet could not be followed for a while: a run, or when it ended, may be missed. */
  lost() {
    this._runs = [];
    this._readAt = null;
  }

  _kept() {
    const kept = this._device.getStoreValue(STORE_KEY);
    return kept && typeof kept === 'object' ? kept : {};
  }

  async _keep(values) {
    await this._device.setStoreValue(STORE_KEY, values);
  }

  /** The owner sets how many minutes the clock is ahead. */
  async set(minutes) {
    const wanted = Math.round(Number(minutes));
    if (!Number.isFinite(wanted)) throw new TypeError('The minutes are not a number.');
    const { ahead: found, by, serial } = this._kept();
    if (by === HOMEY && Number.isFinite(found)) return; // worked out while the page was open
    const ahead = Math.max(-MOST_MINUTES, Math.min(MOST_MINUTES, wanted)) * 60 * 1000;
    await this._keep({ serial: serial || null, ahead, by: OWNER, failed: false });
  }

  /** A reading with the difference in it, when the toilet did not say it itself. */
  correct(raw) {
    const { ahead } = this._kept();
    return raw.ahead === null && Number.isFinite(ahead) ? { ...raw, ahead } : raw;
  }

  /**
   * For the page. "toilet": the toilet said what its clock is; "found": worked out here;
   * "owner": set by hand; "failed": the last new fault could not be compared; "waiting":
   * for a new fault; null: no stored fault has a time.
   */
  state(raw) {
    if (raw.ahead !== null) return 'toilet';
    if (!raw.faults.some(({ seconds }) => seconds * 1000 >= FIRST_DATE)) return null;
    const { ahead, by, failed } = this._kept();
    if (Number.isFinite(ahead)) return by === OWNER ? 'owner' : 'found';
    return failed ? 'failed' : 'waiting';
  }

  /** After a reading asked for at "at": fresh are the faults that were not in the one before. */
  async learn(fresh, { serial = null, at = this._now() } = {}) {
    const from = this._readAt;
    this._readAt = at - LATE_MS; // the fault of a run that ended just before may still come
    let kept = this._kept();
    if (serial && kept.serial && serial !== kept.serial) { // another toilet
      kept = {};
      await this._keep(kept);
    }
    const known = Number.isFinite(kept.ahead) ? kept.ahead : null;
    // Without a reading since the app started, a shower may have been missed.
    const learned = from === null ? null : this._compare(fresh, kept.by === HOMEY ? known : null, from);
    this._runs = this._runs.filter((run) => run.end === null || run.end > this._readAt);
    if (learned !== null) {
      const fits = kept.by === HOMEY && learned === known;
      const again = Number.isFinite(kept.other) && Math.abs(learned - kept.other) <= SLACK_MS;
      if (kept.sure && !fits && !again) {
        // What two faults agreed on is not given up for one, which may come from outside a run.
        await this._keep({ ...kept, other: learned });
      } else if (!fits || !kept.sure || Number.isFinite(kept.other)) {
        await this._keep({ serial: serial || kept.serial || null, ahead: learned, by: HOMEY, failed: false, sure: fits });
      }
    } else if (known === null && !kept.failed && fresh.some(({ seconds }) => seconds * 1000 >= FIRST_DATE)) {
      await this._keep({ serial: serial || kept.serial || null, ahead: null, by: null, failed: true });
    }
  }

  _compare(fresh, known, from) {
    const faults = fresh.map(({ seconds, code }) => ({ at: seconds * 1000, kind: KIND_OF_PART[code >> 8] }))
      .filter(({ at, kind }) => kind && at >= FIRST_DATE);
    const runs = this._runs.filter((run) => run.end !== null && run.end >= from);
    const fits = (ahead) => faults.filter(({ at, kind }) => runs.some((run) => run.kind === kind
      && at - ahead >= run.start - SLACK_MS && at - ahead <= run.end + SLACK_MS)).length;
    // Still right: no reason to move the times about by some seconds.
    if (known !== null && faults.some(({ at, kind }) => runs.some((run) => run.kind === kind
      && Math.abs(at - known - run.end) <= SLACK_MS))) return known;

    const ways = [];
    for (const { at, kind } of faults) {
      for (const run of runs) {
        const ahead = at - run.end;
        if (run.kind === kind && Math.abs(ahead) < LARGEST_ERROR_MS) ways.push({ ahead, fits: fits(ahead) });
      }
    }
    const most = Math.max(0, ...ways.map((way) => way.fits));
    const best = ways.filter((way) => way.fits === most).map((way) => way.ahead);
    if (!best.length || Math.max(...best) - Math.min(...best) > SLACK_MS) return null;
    return Math.max(...best); // the last fault is the one at the end of the run
  }
}

module.exports = { ToiletClock, STORE_KEY, MOST_MINUTES, SHOWER, DRYER };
