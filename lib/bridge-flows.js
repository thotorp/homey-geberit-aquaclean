'use strict';

// Run listeners and trigger firing for the Bridge device type's Flow cards.
//
// The card set and its titles in all 13 languages come from the Homey app that ships
// with the bridge firmware by barloew
// (https://github.com/barloew/geberit-aquaclean-bridge-for-esp, MIT; its homey/lib/flows.js
// is the model for this file). tools/gen-bridge-flow.js writes those cards into app.json
// and writes lib/bridge-flow.json, which maps every card to our aqc_* capabilities. This
// file only reads that map, so the listeners always match the cards in app.json.

const CARDS = require('./bridge-flow.json');
const bridgeTexts = require('./bridge-texts');
const { translate } = require('./i18n');

// 'below' and 'visit' are this app's own cards, cloned from the proxy's by
// tools/gen-bridge-flow.js: a counter crossing a threshold on the way down, and a visit
// that lasted longer than a number of minutes. 'link_lost', 'link_restored' and
// 'reachable' are this app's own too: they are about the connection between Homey and
// the bridge, which no bridge entity can report (the firmware's "Toilet connected" is
// the Bluetooth link between bridge and toilet, one step further on). So are
//   'start' / 'stop'       the firmware only has toggle buttons; these press one only
//                          when its "running" sensor says the function is not running
//                          (start) or is running (stop), so a Flow can say what it wants;
//   'fault_on' / 'fault_off' / 'fault'   the toilet's fault with its code and what is
//                          wrong, read from the "Last error" text (lib/bridge-faults.js);
//   'busy'                 a status sensor that is not at its idle text ("descaling is
//                          active"), in whatever language the firmware speaks.
// 'any' and 'one' are the source's cards for the remote control's buttons, an ESPHome
// event entity: fired from onEvent, not from a value.
// The 'stored_*' kinds are the cards for the stored settings: the base settings and the
// six user profiles, about a hundred entities behind four cards. Such a card carries
// `settings` (setting id -> profile -> capability id), and its setting and profile
// arguments pick the entity. 'enroll' starts the two minutes in which a phone or
// watch hands its key to a profile.
const LINK_TRIGGERS = { link_lost: 'lost', link_restored: 'restored' };
const FAULT_TRIGGERS = { fault_on: 'occurred', fault_off: 'cleared' };
const EVENT_TRIGGERS = new Set(['any', 'one']);
const TRIGGERS = new Set(['on', 'off', 'changed', 'below', 'visit', ...EVENT_TRIGGERS,
  ...Object.keys(LINK_TRIGGERS), ...Object.keys(FAULT_TRIGGERS)]);
const CONDITIONS = new Set(['is_on', 'above', 'equals', 'reachable', 'fault', 'busy', 'stored_above', 'stored_is_on']);
const ACTIONS = new Set(['press', 'turn_on', 'turn_off', 'toggle', 'set', 'start', 'stop', 'stored_set', 'stored_switch', 'enroll']);
// A condition on a stored setting compares like the one on a session setting.
const READ_AS = { stored_above: 'above', stored_is_on: 'is_on' };

// Autocomplete args arrive as the chosen { name, id } object; plain args as the value.
const argValue = (v) => (v && typeof v === 'object' ? (v.id !== undefined ? v.id : v.name) : v);

/**
 * Why a capability has no value or takes no command: the device knows whether the
 * bridge is away or the toilet simply has no entity for it (a capability the device
 * removed for that reason is not even there any more).
 */
function unavailable(device, cap) {
  if (typeof device.bridgeUnavailableError === 'function') return device.bridgeUnavailableError(cap);
  return new Error(translate(device.homey, 'error.bridge.entity_unavailable'));
}

/**
 * The capability a card acts on: fixed, picked by the card's profile argument, or for a
 * stored setting by its setting and profile arguments. Not every profile has every
 * setting: asking for one it lacks fails with a message that says so.
 */
function capOf(card, args) {
  if (card.settings) {
    const perProfile = card.settings[String(argValue(args.setting))];
    if (!perProfile) throw new Error(`Unknown setting ${argValue(args.setting)}`);
    const cap = perProfile[String(argValue(args.profile))];
    if (!cap) throw new Error(translate(args.device && args.device.homey, 'error.bridge.setting_not_in_profile'));
    return cap;
  }
  if (!card.profiles) return card.cap;
  const cap = card.profiles[String(args.profile)];
  if (!cap) throw new Error(`Unknown profile ${args.profile}`);
  return cap;
}

class BridgeFlows {

  constructor(homey, cards = CARDS) {
    this.homey = homey;
    this.triggers = new Map(); // card id -> device trigger card
    this.byCap = new Map();    // capability -> [{ card, profile }] for the triggers it can fire
    this.linkCards = {};       // 'lost' / 'restored' -> the card a bridge device fires
    this.faultCards = {};      // 'occurred' / 'cleared' -> the card a bridge device fires
    this.eventCards = new Map(); // event entity id -> { any, one } cards
    for (const card of cards) this._register(card);
  }

  _register(card) {
    const { flow } = this.homey;
    if (TRIGGERS.has(card.kind)) {
      const trigger = flow.getDeviceTriggerCard(card.id);
      if (card.profiles) {
        trigger.registerRunListener(async (args, state) => String(args.profile) === String(state.profile));
      } else if (card.kind === 'below') {
        // Fired on every drop; each flow's own threshold decides whether this drop
        // crossed it, so a flow does not fire again on every later drop.
        trigger.registerRunListener(async (args, state) => state.current < args.days && state.previous >= args.days);
      } else if (card.kind === 'visit') {
        trigger.registerRunListener(async (args, state) => state.seconds > args.minutes * 60);
      } else if (card.kind === 'one') {
        trigger.registerRunListener(async (args, state) => String(argValue(args.button)) === state.eventType);
      }
      this.triggers.set(card.id, trigger);
      if (EVENT_TRIGGERS.has(card.kind)) {
        if (!this.eventCards.has(card.cap)) this.eventCards.set(card.cap, {});
        this.eventCards.get(card.cap)[card.kind] = card;
        return; // fired by the device for every event of the entity
      }
      if (FAULT_TRIGGERS[card.kind]) {
        this.faultCards[FAULT_TRIGGERS[card.kind]] = card;
        return; // fired by the device when the toilet's fault comes or goes
      }
      if (card.kind === 'visit') {
        this.visitCard = card;
        return; // fired by the device when a visit ends, not from a capability value
      }
      if (LINK_TRIGGERS[card.kind]) {
        this.linkCards[LINK_TRIGGERS[card.kind]] = card;
        return; // fired by the device when its connection to the bridge goes or returns
      }
      const targets = card.profiles ? Object.entries(card.profiles) : [[null, card.cap]];
      for (const [profile, cap] of targets) {
        if (!this.byCap.has(cap)) this.byCap.set(cap, []);
        this.byCap.get(cap).push({ card, profile });
      }
    } else if (CONDITIONS.has(card.kind)) {
      const condition = flow.getConditionCard(card.id);
      condition.registerRunListener(async (args) => BridgeFlows.condition(card, args));
      if (card.options) this._autocomplete(condition, card);
    } else if (ACTIONS.has(card.kind)) {
      const action = flow.getActionCard(card.id);
      action.registerRunListener(async (args) => BridgeFlows.action(card, args));
      if (card.options) this._autocomplete(action, card);
    } else {
      throw new Error(`Unknown bridge flow card kind ${card.kind} (${card.id})`);
    }
  }

  /**
   * The options of a card's value argument. The device knows them best: the options
   * its own toilet has, labelled in the user's language (the light modes differ per
   * model), or the texts a status sensor can show in the firmware's language. Without a
   * device that can say (it is away, or the entity is not listed) the card's static
   * list is offered: the options of an enum carry their name in every language there,
   * and Homey's is shown. free: what was typed is offered too, so a text the list does
   * not know can still be compared with.
   */
  _autocomplete(flowCard, card) {
    const fixedIn = (language) => card.options.map((o) => {
      if (typeof o === 'string') {
        const text = bridgeTexts.show(card.cap, o, language);
        return { name: text, id: text };
      }
      const name = o.name && typeof o.name === 'object' ? (o.name[language] || o.name.en) : o.name;
      return { name: name === undefined || name === null ? String(o.id) : name, id: o.id };
    });
    const free = card.free === true;
    flowCard.registerArgumentAutocompleteListener('value', async (query, args) => {
      let options = null;
      try {
        const device = args && args.device;
        if (device && typeof device.bridgeOptions === 'function') options = device.bridgeOptions(capOf(card, args));
      } catch (err) {
        options = null; // no profile chosen yet, or a device that cannot say
      }
      if (!Array.isArray(options) || !options.length) options = fixedIn(this._language());
      const typed = String(query || '').trim();
      const q = typed.toLowerCase();
      const out = options.filter((o) => String(o.name).toLowerCase().includes(q));
      if (free && typed && !options.some((o) => String(o.name).toLowerCase() === q)) out.push({ name: typed, id: typed });
      return out;
    });
  }

  static condition(card, args) {
    const { device } = args;
    const reachable = typeof device.isBridgeReachable === 'function' ? device.isBridgeReachable() : true;
    if (card.kind === 'reachable') return reachable;
    const cap = capOf(card, args);
    // Without a connection to the bridge the capabilities hold the last values Homey
    // saw, possibly hours old. Fail the card rather than answer from those.
    if (!reachable) throw unavailable(device, cap);
    if (card.kind === 'fault' || card.kind === 'busy') {
      // The device reads these out of a text in the firmware's language; null when it
      // cannot tell, and then the card fails like any other card without a value.
      const fn = card.kind === 'fault' ? device.hasFault : device.isBusy;
      const answer = typeof fn === 'function' ? fn.call(device, cap) : null;
      if (answer !== true && answer !== false) throw unavailable(device, cap);
      return answer;
    }
    // A Flow-only entity (a stored setting, the welcome light of a profile) has no
    // capability: the device gives the value its entity reported in this session.
    let value;
    if (typeof device.bridgeValue === 'function') value = device.bridgeValue(cap);
    else value = device.hasCapability(cap) ? device.getCapabilityValue(cap) : null;
    // With no value yet, fail the card instead of answering false: Homey would turn
    // false into true for the inverted form ("is not on"), acting on an unknown state.
    // "Not a number" is what the bridge sends for a setting it has not read yet.
    if (value === null || value === undefined || Number.isNaN(value)) throw unavailable(device, cap);
    const kind = READ_AS[card.kind] || card.kind;
    if (kind === 'is_on') return value === true;
    if (kind === 'above') return Number(value) > Number(args.value);
    // A text of the firmware is known in every language: a Flow that says "No error"
    // still matches when the tile says "Ingen feil".
    return bridgeTexts.same(cap, value, argValue(args.value));
  }

  static action(card, args) {
    const { device } = args;
    const cap = capOf(card, args);
    switch (card.kind) {
      case 'press':
      case 'turn_on':
        return device.sendBridgeCommand(cap, true);
      case 'turn_off':
        return device.sendBridgeCommand(cap, false);
      case 'toggle':
        // Homey throws on reading a capability the device does not have.
        if (!device.hasCapability(cap)) throw unavailable(device, cap);
        return device.sendBridgeCommand(cap, device.getCapabilityValue(cap) !== true);
      case 'set':
        return device.sendBridgeCommand(cap, argValue(args.value));
      case 'stored_set':
        return device.sendBridgeCommand(cap, Number(args.value));
      case 'stored_switch':
        return device.sendBridgeCommand(cap, argValue(args.state) === 'on');
      case 'enroll':
        return device.startDeviceLink(String(args.profile), argValue(args.kind));
      case 'start':
      case 'stop': {
        // The button is a toggle, so whether to press it depends on what the toilet
        // says is running now. Without a connection that is an old value, and without
        // a value there is nothing to decide on: fail rather than toggle blind.
        const reachable = typeof device.isBridgeReachable === 'function' ? device.isBridgeReachable() : true;
        if (!reachable) throw unavailable(device, cap);
        const running = device.hasCapability(card.active) ? device.getCapabilityValue(card.active) : null;
        if (running !== true && running !== false) throw unavailable(device, card.active);
        if (running === (card.kind === 'start')) return true; // already as asked
        return device.sendBridgeCommand(cap, true);
      }
      default:
        throw new Error(`Unknown bridge action ${card.kind}`);
    }
  }

  /**
   * Called by a bridge device for every state it applies to a capability.
   * prev: the previous value since the device connected; undefined right after the
   * device (re)starts, which has no baseline and fires nothing.
   * fresh: true for the first value on a new bridge connection. A value that comes back
   * unchanged after a reconnect is not an event; one that changed while away still fires.
   * stored: the capability value Homey kept from before, used by the threshold cards only.
   */
  onState(device, cap, value, prev, fresh = false, stored = undefined) {
    const hits = this.byCap.get(cap);
    if (!hits || value === null) return;
    for (const { card, profile } of hits) {
      let tokens = {};
      let state = { profile };
      if (card.kind === 'below') {
        // stored: the value Homey kept from before the app (re)started. Comparing with
        // it, like the proxy does, keeps a crossing during a restart from being lost.
        const before = Number.isFinite(prev) ? prev : stored;
        if (!Number.isFinite(value) || !Number.isFinite(before) || value >= before) continue;
        tokens = { days: value };
        state = { previous: before, current: value };
      } else if (prev === undefined || prev === null) {
        continue; // no baseline on this run: not a change
      } else if (card.kind === 'on') {
        if (value !== true || prev === true) continue;
      } else if (card.kind === 'off') {
        if (value !== false || prev === false) continue;
      } else {
        // 'changed'. An event-like sensor (the last remote button, which the firmware
        // publishes on every press) fires on a repeat of the same value too.
        if (value === prev && (fresh || !card.everyUpdate)) continue;
        // An option whose id only numbers its position goes out under its label.
        const label = typeof device.bridgeLabel === 'function' ? device.bridgeLabel(cap, value) : null;
        tokens = { value: card.token === 'number' ? Number(value) : String(label === null || label === undefined ? value : label) };
      }
      this.triggers.get(card.id).trigger(device, tokens, state)
        .catch((err) => device.error(`trigger ${card.id}:`, err.message));
    }
  }

  /**
   * Called by a bridge device when its connection to the bridge has been gone for a
   * while ('lost'), and when it is back after that ('restored').
   */
  fireLink(device, what) {
    const card = this.linkCards[what];
    if (!card) return;
    this.triggers.get(card.id)
      .trigger(device, {}, {})
      .catch((err) => device.error(`trigger ${card.id}:`, err.message));
  }

  /**
   * Called by a bridge device when the toilet's fault comes ('occurred') or goes
   * ('cleared'). tokens: { code, hex, description }, as on the proxy's cards.
   */
  fireFault(device, what, tokens) {
    const card = this.faultCards[what];
    if (!card) return;
    this.triggers.get(card.id)
      .trigger(device, tokens, {})
      .catch((err) => device.error(`trigger ${card.id}:`, err.message));
  }

  /**
   * Called by a bridge device for every event of an event entity (the remote control's
   * buttons). eventType: the firmware's key of the button, with "_long" for a long
   * press ("shower", "shower_long"); "unknown" for a code the firmware cannot name,
   * which fires nothing, as in the firmware's own Homey app.
   */
  onEvent(device, cap, eventType) {
    const cards = this.eventCards.get(cap);
    const type = String(eventType || '');
    if (!cards || !type || type === 'unknown') return;
    if (cards.any) {
      const labels = (cards.any.labels || {})[type] || {};
      const button = labels[this._language()] || labels.en || type;
      this.triggers.get(cards.any.id)
        .trigger(device, { button, long: type.endsWith('_long') }, { eventType: type })
        .catch((err) => device.error(`trigger ${cards.any.id}:`, err.message));
    }
    if (cards.one) {
      this.triggers.get(cards.one.id)
        .trigger(device, {}, { eventType: type })
        .catch((err) => device.error(`trigger ${cards.one.id}:`, err.message));
    }
  }

  _language() {
    try {
      return this.homey.i18n.getLanguage();
    } catch (err) {
      return 'en';
    }
  }

  /** Called by a bridge device when a visit it timed from start to end is over. */
  fireVisit(device, seconds) {
    if (!this.visitCard) return;
    this.triggers.get(this.visitCard.id)
      .trigger(device, { minutes: Math.round(seconds / 60), seconds }, { seconds })
      .catch((err) => device.error(`trigger ${this.visitCard.id}:`, err.message));
  }

}

module.exports = { BridgeFlows, capOf, argValue };
