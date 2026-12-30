'use strict';

// The temperature of the ESP32 itself: when it counts as having
// risen above a flow's limit.

// A flow's limit is passed once: again only after the reading has been this much below it,
// so one that hovers around the limit is one event.
const RISE_MARGIN = 2;

/**
 * The high that a reading is compared by: up with the reading at once, down only
 * RISE_MARGIN behind it. A limit is passed when it lies between the high before and after.
 */
function climb(before, value) {
  return Number.isFinite(before) ? Math.max(value, Math.min(before, value + RISE_MARGIN)) : value;
}

/** Whether a flow's limit was passed. state: { previous, current }, two highs. */
const isRise = ({ previous, current }, limit) => current > limit && previous <= limit;

module.exports = { RISE_MARGIN, climb, isRise };
