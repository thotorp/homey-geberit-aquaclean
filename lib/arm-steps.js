'use strict';

// Where the arm cleaning is that was started from the "Maintenance" repair view, so that
// its second button can say what the next press does.
//
// "Start" moves the shower arm out, "next" swaps it for the dryer arm, and "next" once
// more moves that in. The toilet does not say where the arms are, but its arm cleaning
// status goes along: 3 (both not cleaned) after the start, 2 (dryer arm not cleaned)
// after the swap, 0 at the end. It can be 3 without a routine as well, when a cleaning is
// due, so it only counts after a press from the view.

// The status follows a press within some seconds. Until then the old one says nothing,
// and another press would skip a step.
const SETTLE_MS = 8 * 1000;
// Left alone for this long, nobody knows any more: the button has its general name again.
const OPEN_MS = 60 * 60 * 1000;
const FINISHED_MS = 10 * 60 * 1000;

const NOTHING = Object.freeze({ step: null, moving: false, finished: false });

class ArmSteps {
  constructor() {
    this._reset();
  }

  _reset() {
    this._at = null;       // when the last press was accepted
    this._before = null;   // the status at that moment
    this._settled = false; // the status has gone along with the press, or had its time
    this._begun = false;   // the status has shown a routine since the start
    this._finished = null; // when it went back to 0
  }

  /** The toilet has taken a press, or may have: the answer was lost. code: the arm cleaning status before it. */
  pressed(step, code, now = Date.now()) {
    const begun = step === 'arm_next' && (this._begun || code > 0);
    this._reset();
    this._at = now;
    this._before = code;
    this._begun = begun;
  }

  /**
   * code: the status now, 0 to 3, or null when it is not known or older than the press. dryer: whether the toilet
   * has a dryer arm. Gives
   *   step      what the next press does: 'swap', 'dryer_in', 'shower_in' or null
   *   moving    a press is still being carried out
   *   finished  the last press has ended the routine
   */
  look(code, { dryer = true, now = Date.now() } = {}) {
    if (this._finished !== null) {
      if (code === 0 && now - this._finished < FINISHED_MS) return { ...NOTHING, finished: true };
      if (code !== null) this._reset();
      return NOTHING;
    }
    if (this._at === null) return NOTHING;
    if (now - this._at >= OPEN_MS) {
      this._reset();
      return NOTHING;
    }
    const early = !this._settled && now - this._at < SETTLE_MS;
    if (early && (code === null || code === this._before)) return { ...NOTHING, moving: true };
    if (code === null) return NOTHING;
    this._settled = true;
    if (code === 0) {
      if (!this._begun) return NOTHING;
      this._finished = now;
      return { ...NOTHING, finished: true };
    }
    this._begun = true;
    if (!dryer || code === 1) return { ...NOTHING, step: 'shower_in' };
    return { ...NOTHING, step: code === 3 ? 'swap' : 'dryer_in' };
  }
}

module.exports = { ArmSteps, SETTLE_MS, OPEN_MS, FINISHED_MS };
