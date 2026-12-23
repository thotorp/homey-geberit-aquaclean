'use strict';

// Users, stored profiles and pairing of a bridge device (firmware by barloew), for the
// device's repair views and its Flow cards. Pure functions over what a bridge device
// knows, so they can be tested without a bridge.
//
// How the firmware recognizes a user (components/geberit_aquaclean/users.cpp): each of
// the six profiles can be linked to a phone, watch or tracker. Such a device changes
// its Bluetooth address every few minutes, so it is known by its Identity Resolving Key
// (IRK). When a linked device comes closer than the "user recognition signal strength",
// the bridge loads that profile into the session and blinks the welcome light. The key
// gets into a profile in one of two ways:
//   - capture: the bridge advertises for two minutes as a heart rate sensor (Apple) or
//     a keyboard (Android); the phone pairs with it once and hands its key over
//     (irk_capture.cpp);
//   - entry: a key that is known already is written to the profile's "Enter IRK" field.
// An IRK is a credential: whoever has it can follow the device. So nothing here keeps,
// logs or returns one. cleanDeviceKey only checks its form.
//
// Why a repair view and not a group of device settings, as the proxy has for its
// profiles: a settings page is a fixed form. It cannot take the range of a level from
// the entity (three spray levels on some toilets), cannot leave out what a profile does
// not have (profiles 4 to 6 store other settings than 1 to 3), shows what was true when
// it was opened, and cannot step through linking a device. The view can, and the
// stored values are also reachable from the Flow cards.

const CARDS = require('./bridge-flow.json');
const {
  STORED_SETTINGS, PROFILES, WELCOME_OPTIONS, storedCap,
} = require('./bridge-entities');
const optionTable = require('./bridge-options');
const { homekitUrl } = require('./bridge-service');

// How long the firmware waits for the phone (irk_capture.cpp IRK_CAPTURE_MS).
const CAPTURE_SECONDS = 120;

const STORED_BY_ID = new Map(STORED_SETTINGS.map((s) => [s.id, s]));

/**
 * A device key as the firmware takes it, or null when it is not one. '' removes the
 * stored key. Accepted, as in users.cpp set_user_irk_text: 32 hex digits, most
 * significant byte first (what Home Assistant's Private BLE Device shows), or the
 * base64 of the 16 bytes (the iOS keychain form). Spaces, colons, dashes and an "irk:"
 * prefix are dropped here, so the firmware gets the bare key.
 */
function cleanDeviceKey(text) {
  let key = String(text === null || text === undefined ? '' : text).trim();
  if (/^irk\s*:/i.test(key)) key = key.replace(/^irk\s*:/i, '');
  key = key.replace(/[\s:-]/g, '');
  if (key === '') return '';
  if (/^[0-9a-f]{32}$/i.test(key)) return key.toLowerCase();
  if (/^[A-Za-z0-9+/]{22}==$/.test(key)) return key;
  return null;
}

/**
 * The setup code for Apple Home out of the firmware's "HomeKit code" text, or null. The
 * text is empty while Apple Home is off, and else the code, followed once the bridge
 * knows its own address by a dot and the address of its QR code page
 * ("123-45-678 · http://<bridge>/homekit", homekit.cpp). Only the code is taken: the
 * view links to the page at the address this device connects to.
 */
function setupCodeOf(value) {
  if (typeof value !== 'string') return null;
  const code = value.split('\u00b7')[0].trim();
  return code === '' ? null : code;
}

/** The label of a stored setting in a Homey language, from the Flow card that lists it. */
function settingLabel(id, language = 'en') {
  for (const card of CARDS) {
    const label = card.labels && card.settings && card.labels[id];
    if (label) return label[language] || label.en;
  }
  const setting = STORED_BY_ID.get(id);
  return setting ? setting.name : String(id);
}

/** The welcome light options by position, named in a Homey language: [{ id, name }]. */
function welcomeOptions(language = 'en', count = WELCOME_OPTIONS.length) {
  const titles = optionTable.titlesFor(['welcome_light'], WELCOME_OPTIONS);
  return WELCOME_OPTIONS.slice(0, count).map((id, i) => ({ id, name: (titles[i] && (titles[i][language] || titles[i].en)) || id }));
}

/**
 * What the repair views show. source: what the device knows right now,
 *   reachable        whether Homey has a session with the bridge
 *   entity(cap)      the bridge entity behind a capability id, or undefined
 *   value(cap)       the value it reported in this session, or undefined / null
 *   keyEvents(cap)   how often a profile's key sensor reported in this session
 *   language         Homey's language
 *   target           { host, port } the link connects to (for the bridge's own pages)
 * Returns plain data: nothing in it is, or is derived from, a device key.
 */
function overview(source) {
  const {
    reachable, entity, value, keyEvents = () => 0, language = 'en', target = null,
  } = source;
  // No value, or the "not a number" the firmware sends for a setting it has not read yet.
  const known = (v) => (v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? null : v);
  const listed = (cap) => Boolean(entity(cap));

  const settingsOf = (profile) => STORED_SETTINGS
    .filter((s) => s.profiles.includes(profile) && listed(storedCap(s.id, profile)))
    .map((s) => {
      const cap = storedCap(s.id, profile);
      const out = {
        id: s.id, kind: s.kind, label: settingLabel(s.id, language), value: known(value(cap)),
      };
      if (s.kind === 'number') {
        // The range is the toilet's to say: three spray levels on some models, not five.
        const { minValue, maxValue, step } = entity(cap).config || {};
        const usable = Number.isFinite(minValue) && Number.isFinite(maxValue) && maxValue > minValue;
        out.min = usable ? minValue : s.min;
        out.max = usable ? maxValue : s.max;
        out.step = Number.isFinite(step) && step > 0 ? step : 1;
      }
      return out;
    });

  const profiles = PROFILES.map((p) => {
    const cap = (name) => `aqc_profile_${p}_${name}`;
    const settings = settingsOf(p);
    const welcomeEntity = entity(cap('welcome_light'));
    const count = welcomeEntity && Array.isArray((welcomeEntity.config || {}).optionsList)
      ? Math.min(welcomeEntity.config.optionsList.length, WELCOME_OPTIONS.length) : WELCOME_OPTIONS.length;
    const name = known(value(cap('name')));
    const nameMax = Number(((entity(cap('name')) || {}).config || {}).maxLength);
    return {
      profile: p,
      // A toilet profile (1 to 3) the toilet does not answer is not listed at all.
      listed: ['name', 'welcome_light', 'capture', 'linked', 'recognized'].some((n) => listed(cap(n))) || settings.length > 0,
      name: typeof name === 'string' ? name : null,
      canRename: listed(cap('name')),
      nameMax: Number.isFinite(nameMax) && nameMax > 0 ? nameMax : null,
      recognized: known(value(cap('recognized'))),
      seated: known(value(cap('seated'))),
      signal: Number.isFinite(value(cap('rssi'))) ? value(cap('rssi')) : null,
      linked: listed(cap('linked')) ? known(value(cap('linked'))) : null,
      keyEvents: keyEvents(cap('linked')),
      canCapture: listed(cap('capture')),
      canEnterKey: listed(cap('key')),
      canClear: listed(cap('clear')),
      canStore: listed(cap('store')),
      welcome: welcomeEntity ? { value: known(value(cap('welcome_light'))), options: welcomeOptions(language, count) } : null,
      settings,
    };
  });

  const thresholdEntity = entity('aqc_recognition_threshold');
  let threshold = null;
  if (thresholdEntity) {
    const { minValue, maxValue } = thresholdEntity.config || {};
    const usable = Number.isFinite(minValue) && Number.isFinite(maxValue) && maxValue > minValue;
    threshold = { value: known(value('aqc_recognition_threshold')), min: usable ? minValue : -100, max: usable ? maxValue : -30 };
  }

  return {
    reachable: Boolean(reachable),
    toiletConnected: known(value('aqc_toilet_connected')),
    captureSeconds: CAPTURE_SECONDS,
    threshold,
    androidCapture: listed('aqc_capture_android'),
    profiles,
    defaults: { settings: settingsOf(0) },
    pairing: {
      canPairToilet: listed('aqc_pair_toilet'),
      canPairRemote: listed('aqc_remote_pairing'),
      remotePairing: listed('aqc_remote_pairing') ? known(value('aqc_remote_pairing')) : null,
      canUnpairRemote: listed('aqc_remote_unpair'),
      remoteConnected: listed('aqc_remote_connected') ? known(value('aqc_remote_connected')) : null,
      // For a bridge that was moved, or that latched onto a neighbour's toilet.
      canSearchToilet: listed('aqc_search_toilet'),
      canRediscover: listed('aqc_rediscover'),
      // A firmware with a button that opens the window in which the Geberit Home app
      // can add the toilet (lib/bridge-entities.js OWN_BUILD_SPECS). Without it the
      // window only opens on a long press of + that reaches the toilet.
      canAddApp: listed('aqc_app_pairing'),
    },
    // Apple Home: the firmware's switch, its setup code while it is on, and the
    // bridge's own page with the QR code.
    homekit: {
      listed: listed('aqc_homekit'),
      on: listed('aqc_homekit') ? known(value('aqc_homekit')) : null,
      code: listed('aqc_homekit_code') ? setupCodeOf(value('aqc_homekit_code')) : null,
      url: homekitUrl(target && target.host),
    },
  };
}

module.exports = {
  CAPTURE_SECONDS, cleanDeviceKey, settingLabel, welcomeOptions, setupCodeOf, overview,
};
