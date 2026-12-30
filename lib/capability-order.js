'use strict';

// Homey shows the buttons, and the switches in their list, in the order the device got them,
// and has no way to move one. Those from the first one that is out of place on are taken off
// and added again at once, which keeps their Insights (tried on
// a Mera Comfort).

/**
 * order: the capability ids of one kind, as they should stand; those the device lacks are
 * skipped. keep: the store key their values are kept under while they move, for switches:
 * some of them are this app's own, and their value is nowhere else.
 */
async function putInOrder(device, order, { keep = null } = {}) {
  if (typeof device.removeCapability !== 'function') return [];
  const wanted = order.filter((cap) => device.hasCapability(cap));
  const current = device.getCapabilities().filter((cap) => wanted.includes(cap));
  const wrong = wanted.findIndex((cap, i) => cap !== current[i]);
  if (wrong < 0) return [];
  const moving = wanted.slice(wrong);
  device.log('putting in order:', moving.join(', '));
  // What still waits from an earlier start stays with it.
  const values = { ...(keep && device.getStoreValue(keep)) };
  if (keep) {
    for (const cap of moving) {
      const value = device.getCapabilityValue(cap);
      if (value !== null && value !== undefined) values[cap] = value;
    }
    await device.setStoreValue(keep, values);
  }
  for (const cap of moving) {
    try {
      await device.removeCapability(cap);
      await device.addCapability(cap);
      if (cap in values) await device.setCapabilityValue(cap, values[cap]);
    } catch (err) { // the next start adds it and tries again
      device.error('could not move', cap, err.message);
    }
  }
  if (keep) await device.setStoreValue(keep, stillWaiting(device, values));
  return moving;
}

/** Of the values kept: those whose switch is missing, or has no value yet. null: none. */
function stillWaiting(device, values) {
  const left = Object.entries(values)
    .filter(([cap]) => !device.hasCapability(cap) || typeof device.getCapabilityValue(cap) !== 'boolean');
  return left.length ? Object.fromEntries(left) : null;
}

/** After a start: the values of switches that were being moved when the app stopped. */
async function finishMove(device, keep) {
  const values = device.getStoreValue(keep);
  if (!values) return;
  for (const [cap, value] of Object.entries(values)) {
    if (!device.hasCapability(cap) || typeof device.getCapabilityValue(cap) === 'boolean') continue;
    await device.setCapabilityValue(cap, value).catch((err) => device.error('could not put back the value of', cap, err.message));
  }
  await device.setStoreValue(keep, stillWaiting(device, values));
}

module.exports = { putInOrder, finishMove };
