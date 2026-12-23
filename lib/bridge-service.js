'use strict';

// The status and the lid routines of a bridge device (firmware by barloew), for the
// device's repair views "Status" and "Calibrate lid". Pure functions over what a bridge
// device knows, so they can be tested without a bridge (drivers/bridge/device.js calls
// them, drivers/bridge/repair shows the result).
//
// The status view answers what the proxy device type's does: is there a fault, which
// one, and what is the toilet's identity to quote to Geberit. The bridge adds a
// second question the proxy cannot have: Homey may reach the bridge while the bridge
// does not reach the toilet. So "no connection to the bridge", "no connection to the
// toilet", "no fault" and "not known yet" are four different answers here, and only
// one of them means the toilet is fine.
//
// The lid routines (components/geberit_aquaclean/__init__.py and maintenance.cpp):
//   lid_calibration  command 0x0B, one press: the toilet calibrates the lid by itself.
//   lid_angle_start  command 0x21: opens the adjustment of the opening angle;
//   lid_angle_up     0x23 and
//   lid_angle_down   0x24 change it a step at a time;
//   lid_angle_save   0x22 stores it and closes the adjustment.
// The firmware does not sequence them: each is a button that sends one command, and
// the toilet answers nothing a controller could read. 0x21 to 0x24 are the commands
// the proxy device type sends from its own repair view, and what was seen there on a
// Mera Comfort holds here too: after 0x21 the toilet is in a service state in which
// normal operation stops and its remote control is locked, until 0x22. So an
// adjustment that was started is remembered by the device and saved when the view is
// closed (drivers/bridge/device.js "the lid routines").
//
// All five are maintenance commands. The firmware refuses them (hub.cpp send_command)
// unless physical maintenance is switched on, which takes a consent given once on the
// bridge and a long press of the maintenance key on the remote control, lasts 60
// minutes, and makes the firmware list the "Physical maintenance" sub-device, where
// these buttons are. From the API maintenance can only be switched off: with the
// firmware's maintenance switch, or with the "Exit maintenance" button of a build that
// has one (lib/bridge-entities.js OWN_BUILD_SPECS).

const optionTable = require('./bridge-options');
const { faultOf, describeFault } = require('./bridge-faults');
const bridgeTexts = require('./bridge-texts');
const { CODES } = require('./aquaclean-error-codes');

// The step names of the repair view, and the capability id of the button each presses.
const LID_STEPS = Object.freeze({
  calibrate: 'aqc_lid_calibration',
  start: 'aqc_lid_angle_start',
  up: 'aqc_lid_angle_up',
  down: 'aqc_lid_angle_down',
  save: 'aqc_lid_angle_save',
});
// What tells that a toilet has a motorised lid, maintenance on or off.
const LID_SIGNS = ['aqc_lid_toggle', 'aqc_lid_auto_open', 'aqc_lid_auto_close', 'aqc_lid_sensor_range'];
const MAINTENANCE_CAP = 'aqc_maintenance_mode';
const MAINTENANCE_EXIT_CAP = 'aqc_maintenance_exit';
const DEFAULT_API_PORT = 6053;
// What the status view can do besides showing: its action names, and the capability
// id of the button each one presses. 'timezone' is no button (see timezoneEntity).
const SERVICE_ACTIONS = Object.freeze({
  restart: 'aqc_restart',
  refresh: 'aqc_refresh_settings',
});
// Two names every option list of the firmware's time zone select has (its default is
// Europe/Amsterdam). The select is found by them, because its name is translated.
const TIME_ZONE_SIGNS = ['UTC', 'Europe/Amsterdam'];

const text = (v) => {
  const s = String(v === null || v === undefined ? '' : v).trim();
  return s === '' ? null : s;
};
const flag = (v) => (v === true || v === false ? v : null);

/**
 * Whether physical maintenance is on: the firmware lists its switch only while it is,
 * so a session without the switch says "off". null when there is no session to tell.
 */
function maintenanceOf({ reachable, listed, value }) {
  if (!reachable) return null;
  if (!listed(MAINTENANCE_CAP)) return false;
  return value(MAINTENANCE_CAP) !== false;
}

/**
 * Whether "Exit maintenance" can be sent: maintenance is on, or the bridge lists a
 * button for leaving it (such a firmware may list the button without the switch).
 */
function canExitMaintenance({ reachable, listed, value }) {
  if (!reachable) return false;
  return maintenanceOf({ reachable, listed, value }) === true || listed(MAINTENANCE_EXIT_CAP);
}

/** A time of day in Homey's timezone, "14:03:22"; null without a moment. */
function timeOfDay(ms, timeZone) {
  if (!Number.isFinite(ms)) return null;
  const options = { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false };
  try {
    return new Date(ms).toLocaleTimeString('en-GB', timeZone ? { ...options, timeZone } : options);
  } catch (err) {
    return new Date(ms).toLocaleTimeString('en-GB', options);
  }
}

/** The address of the bridge as a person would type it: without the default port. */
function addressOf(target) {
  const host = text(target && target.host);
  if (!host) return null;
  const port = Number(target.port);
  return port && port !== DEFAULT_API_PORT ? `${host}:${port}` : host;
}

/**
 * A page of the bridge's own web server, http://<bridge>/<page>; null for an address
 * that is not plainly a host name or an IP address.
 */
function pageUrl(host, page) {
  const h = text(host);
  if (!h) return null;
  if (/^[0-9a-f:]+$/i.test(h) && h.includes(':')) return `http://[${h}]/${page}`;
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(h) ? `http://${h}/${page}` : null;
}

/**
 * The bridge's own maintenance page, where the consent is given once
 * (http://<bridge>/maintenance, maint_setup.h of the firmware).
 */
const maintenanceUrl = (host) => pageUrl(host, 'maintenance');

/**
 * The bridge's own page with the setup QR code for Apple Home (http://<bridge>/homekit,
 * homekit.cpp of the firmware; it is there while Apple Home is switched on).
 */
const homekitUrl = (host) => pageUrl(host, 'homekit');

/**
 * The "Bridge health" text in a Homey language. The firmware sends it in the language
 * it was built in; the position in its list says which state it is (first = OK).
 * Returns { text, label, ok }: its own text, the same in `language`, and whether it is
 * the healthy state (null when the text is in no list this app knows).
 */
function healthOf(value, language) {
  const own = text(value);
  if (!own) return { text: null, label: null, ok: null };
  const positions = [...optionTable.positionsOf(['bridge_health'], own)];
  if (positions.length !== 1) return { text: own, label: own, ok: null };
  const list = optionTable.listIn('bridge_health', language) || [];
  return { text: own, label: list[positions[0]] || own, ok: positions[0] === 0 };
}

/**
 * Compares two dotted versions ("1.38.0"). More than 0 when a is newer than b, less when
 * older, 0 when equal; null when either is not a version.
 */
function compareVersions(a, b) {
  const parts = (v) => {
    const s = text(v);
    return s && /^\d+(\.\d+)*$/.test(s) ? s.split('.').map(Number) : null;
  };
  const x = parts(a);
  const y = parts(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * The bridge's time zone select among the entities of a session, or null. The web
 * installer image of the firmware has one (packages/timezone.yaml: a template select
 * on the ESP itself, with IANA names as options, starting at Europe/Amsterdam); the
 * bridge sets the toilet's clock from it. Its name is translated and it is no entity
 * of the component, so it is recognized by where it is and what it offers: a Select
 * on the ESP itself whose options include both UTC and Europe/Amsterdam. An image
 * built from someone's own YAML without that package lists none.
 */
function timezoneEntity(entities) {
  for (const entity of Array.isArray(entities) ? entities : []) {
    if (!entity || entity.type !== 'Select' || (Number(entity.deviceId) || 0) !== 0) continue;
    const options = entity.config && entity.config.optionsList;
    if (Array.isArray(options) && TIME_ZONE_SIGNS.every((zone) => options.includes(zone))) return entity;
  }
  return null;
}

/**
 * The time zone row of the status view: { bridge, homey, differs, canSet }, or null
 * when the bridge lists no time zone select (or is away). canSet: the two differ and
 * the bridge offers Homey's zone, so "Use Homey's time zone" can be sent.
 */
function timezoneOf(reachable, timezone, homeyZone) {
  if (!reachable || !timezone) return null;
  const bridge = text(timezone.value);
  const homey = text(homeyZone);
  const options = Array.isArray(timezone.options) ? timezone.options : [];
  const differs = Boolean(bridge && homey && bridge !== homey);
  return {
    bridge, homey, differs, canSet: differs && options.includes(homey),
  };
}

/**
 * What the "Status" repair view shows. source: what the device knows right now,
 *   reachable     whether Homey has a session with the bridge
 *   cause         why not, in the user's language, or null
 *   value(cap)    the value reported in this session, or undefined
 *   kept(cap)     the value the capability holds (possibly from before), or null
 *   listed(cap)   whether the bridge lists an entity for it in this session
 *   language      Homey's language
 *   info          the bridge's ESPHome device info, or null
 *   target        { host, port } the link connects to
 *   updatedAt     when the last state arrived (ms), timeZone: Homey's
 *   match         how the entities of this session matched, or null: { listed, matched,
 *                 unmatched, duplicates } (counts) and table, the firmware version the
 *                 name table was generated from (lib/bridge-match.json)
 *   timezone      the bridge's time zone select, or null: { value, options }
 * A value of this session wins; without one the last value Homey kept is shown, and
 * `stale` says that what is shown may be out of date.
 */
function statusOverview(source) {
  const {
    reachable, cause = null, value, kept, listed, language = 'en', info = null, target = null,
    updatedAt = null, timeZone = null, match = null, timezone = null,
  } = source;
  const count = (n) => (Number.isFinite(n) && n >= 0 ? n : null);
  const read = (cap) => {
    const live = value(cap);
    if (live !== undefined && live !== null) return live;
    const stored = kept(cap);
    return stored === undefined ? null : stored;
  };
  const live = (cap) => {
    const v = value(cap);
    return v === undefined ? null : v;
  };

  const toiletConnected = reachable ? flag(live('aqc_toilet_connected')) : null;
  const errorText = text(bridgeTexts.show('aqc_last_error', read('aqc_last_error'), language));
  const parsed = faultOf(errorText);
  const problem = flag(read('alarm_problem'));
  // The bridge's on/off fault sensor first, like the "an error is present" Flow card.
  let present = problem;
  if (present === null && parsed) present = parsed.present;
  const code = parsed && parsed.present ? parsed.code : null;
  const described = present && code ? describeFault(code, errorText, language) : null;

  const signal = read('aqc_signal');
  const bridgeInfo = info || {};
  return {
    reachable: Boolean(reachable),
    cause: reachable ? null : text(cause),
    toiletConnected,
    // "No fault" from a bridge that is away, or that has lost the toilet, is old news.
    stale: !reachable || toiletConnected === false,
    known: present !== null,
    present,
    code: present ? code : null,
    hex: described ? described.hex : null,
    description: described ? text(described.description) : null,
    // A code this app has no words for: the firmware's text names at least the module.
    codeKnown: Boolean(code && CODES[code]),
    errorText,
    health: { ...healthOf(read('aqc_bridge_health'), language), problem: flag(read('aqc_bridge_problem')) },
    signal: Number.isFinite(signal) ? signal : null,
    maintenance: maintenanceOf({ reachable, listed, value }),
    canExitMaintenance: canExitMaintenance({ reachable, listed, value }),
    // Whether "Calibrate lid" applies: null while there is no session to tell.
    lid: reachable ? [...LID_SIGNS, ...Object.values(LID_STEPS)].some((cap) => listed(cap)) : null,
    info: {
      model: text(bridgeTexts.show('aqc_model', read('aqc_model'), language)),
      article: text(read('aqc_article')),
      serial: text(read('aqc_serial')),
      firmware: text(read('aqc_firmware')),
      productionDate: text(read('aqc_production_date')),
      commissioningDate: text(read('aqc_commissioning_date')),
    },
    bridge: {
      name: text(bridgeInfo.friendlyName) || text(bridgeInfo.name),
      firmware: [text(bridgeInfo.projectVersion), text(bridgeInfo.esphomeVersion) && `ESPHome ${text(bridgeInfo.esphomeVersion)}`]
        .filter(Boolean).join(', ') || null,
      address: addressOf(target),
    },
    // How much of what the bridge lists this app recognized. The first thing to look
    // at when tiles stay empty, and the only place it shows without the app's log.
    // newer: the bridge runs a later firmware than the name table was made for, so
    // entities it has added or renamed since are not known here.
    match: reachable && match ? {
      listed: count(match.listed),
      matched: count(match.matched),
      unmatched: count(match.unmatched),
      duplicates: count(match.duplicates),
      table: text(match.table),
      newer: (compareVersions(bridgeInfo.projectVersion, match.table) || 0) > 0,
    } : null,
    timezone: timezoneOf(reachable, timezone, timeZone),
    // The buttons of the view the bridge has an entity for right now.
    actions: Object.fromEntries(Object.entries(SERVICE_ACTIONS).map(([action, cap]) => [action, Boolean(reachable) && listed(cap)])),
    updatedAt: timeOfDay(updatedAt, timeZone),
  };
}

/**
 * What the "Calibrate lid" repair view shows. source as for statusOverview, plus
 *   routine   the adjustment of the opening angle this device has open, or null:
 *             { since, abandoned }
 * steps says which buttons the bridge lists right now; a step that is not listed
 * cannot be sent.
 */
function lidOverview(source) {
  const {
    reachable, cause = null, value, listed, target = null, routine = null,
  } = source;
  const live = (cap) => {
    const v = value(cap);
    return v === undefined ? null : v;
  };
  const steps = {};
  for (const [step, cap] of Object.entries(LID_STEPS)) steps[step] = Boolean(reachable) && listed(cap);
  const offset = live('aqc_lid_offset');
  return {
    reachable: Boolean(reachable),
    cause: reachable ? null : text(cause),
    toiletConnected: reachable ? flag(live('aqc_toilet_connected')) : null,
    seated: reachable ? flag(live('aqc_user_present')) : null,
    maintenance: maintenanceOf({ reachable, listed, value }),
    canExitMaintenance: canExitMaintenance({ reachable, listed, value }),
    // Whether the toilet has a motorised lid at all, as far as the bridge lists it.
    lid: reachable ? [...LID_SIGNS, ...Object.values(LID_STEPS)].some((cap) => listed(cap)) : null,
    steps,
    // The adjustment of the opening angle is open on the toilet, as far as this device
    // knows: started from here and not saved since.
    open: Boolean(routine),
    abandoned: Boolean(routine && routine.abandoned),
    offset: Number.isFinite(offset) ? offset : null,
    maintenanceUrl: maintenanceUrl(target && target.host),
  };
}

module.exports = {
  LID_STEPS, SERVICE_ACTIONS, MAINTENANCE_EXIT_CAP, statusOverview, lidOverview, maintenanceUrl, homekitUrl, healthOf, timeOfDay,
  compareVersions, timezoneEntity,
};
