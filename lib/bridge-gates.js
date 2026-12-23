'use strict';

// What the bridge firmware (by barloew) needs before it carries out a command. The
// firmware drops a command it cannot carry out with nothing but a line in its own log,
// so Homey would report success while nothing happens. A bridge device checks these
// rules first and fails the command with a message instead (drivers/bridge/device.js).
//
// From the firmware source (components/geberit_aquaclean, commit e7167b1):
//   - hub.cpp send_command(), write_setting() and activate_profile() return early
//     unless is_ready(), the Bluetooth link between bridge and toilet. That is every
//     command and every setting kept on the toilet.
//   - What the bridge keeps itself works without the toilet: the hub switches on the
//     ESP (Apple Home), the user of a profile (users.cpp set_user_name) and the
//     settings of the Home Assistant profiles 4 to 6 (KIND_LOCAL in write_setting).
//     So does everything about recognizing a user, for all six profiles: the welcome
//     light, the device key (capture, enter), clearing a profile (users.cpp,
//     irk_capture.cpp). The default settings and the settings of profiles 1 to 3 are
//     kept in the toilet (KIND_DEFAULT), so writing those needs the link.
//   - send_command() drops the toggles 0x00 to 0x02 (shower, Lady shower, dryer) while
//     nobody is seated: the toilet blocks the arms then. The "dryer" switch is not one
//     of them, it is a session setting and may be written before sitting down.
//   - The maintenance procedures (maintenance.cpp is_maintenance_command) only run
//     while physical maintenance is switched on with the remote control. Their
//     entities are on the "Physical maintenance" sub-device, which the firmware lists
//     only during that time, so a missing entity is the sign that it is off.
//   - entities.cpp OrientationLight::write_state() sends the light's toggle (command
//     0x14) only when the wanted state differs from the lit state the toilet reports
//     (status 9), and returns early while that state is unknown: "if (lit < 0) return;".
//     A Mera Comfort never reports it (status 9 stays -1), so there the light entity
//     takes a command, shows the new state and falls back four seconds later, as seen on
//     the first hardware run (2026-12-22, firmware 1.38.0-test3). The device knows the
//     status from the "Raw status" text (lib/bridge-status.js).

const { TABLE, groupOfSpec } = require('./entity-map');

// Firmware keys of the buttons that send command 0x00, 0x01 or 0x02.
const SEATED_KEYS = new Set(['shower_toggle', 'lady_shower_toggle', 'dryer_toggle']);
// The light entity, which is switched by a toggle the firmware only sends when it knows
// whether the light is lit.
const LIGHT_KEY = 'orientation_light';
// Kept on the bridge: the user of a profile and how he is recognized, and what
// profiles 4 to 6 store.
const BRIDGE_KEPT = [
  /^profile_\d+_user_/,
  /^profile_\d+_(welcome_light|irk_capture|irk_show|delete)$/,
  /^profile_[4-6]_(?!activate$|store$)/,
];

const groupName = (spec) => {
  const index = groupOfSpec(spec);
  return index === null || index === undefined ? null : TABLE.groups[index];
};

/**
 * What a command to this spec's entity needs:
 *   toilet       the Bluetooth link between bridge and toilet
 *   seated       someone on the seat
 *   maintenance  physical maintenance switched on (its entity is listed only then)
 *   lightState   a toilet that reports whether its orientation light is lit
 */
function commandGate(spec) {
  const key = String((spec && spec.bridgeKey) || '');
  const group = spec ? groupName(spec) : null;
  const onBridge = group === '' || BRIDGE_KEPT.some((pattern) => pattern.test(key));
  return {
    toilet: !onBridge,
    seated: SEATED_KEYS.has(key),
    maintenance: group === 'maintenance',
    lightState: key === LIGHT_KEY,
  };
}

/**
 * Whether this bridge firmware sends the orientation light toggle even when the toilet
 * does not report whether the light is lit. Upstream up to and including 1.38.0 and its
 * test builds drop the command silently in that case; the owner's own builds
 * (project version "...-mera1" and later) send the toggle. Confirmed on a Mera Comfort
 * on 2026-12-23 with 1.38.0-mera2: the light reacted, and the firmware logged
 * "toggle sent ... without knowing the result".
 */
function sendsLightToggleBlind(deviceInfo) {
  const version = String((deviceInfo && deviceInfo.projectVersion) || '');
  return /-mera\d+/i.test(version);
}

module.exports = { commandGate, sendsLightToggleBlind, SEATED_KEYS };
