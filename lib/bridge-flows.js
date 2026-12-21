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
const { translate } = require('./i18n');

// 'below' and 'visit' are this app's own cards, cloned from the proxy's by
// tools/gen-bridge-flow.js: a counter crossing a threshold on the way down, and a visit
// that lasted longer than a number of minutes.
const TRIGGERS = new Set(['on', 'off', 'changed', 'below', 'visit']);
const CONDITIONS = new Set(['is_on', 'above', 'equals']);
const ACTIONS = new Set(['press', 'turn_on', 'turn_off', 'toggle', 'set']);

// Autocomplete args arrive as the chosen { name, id } object; plain args as the value.
const argValue = (v) => (v && typeof v === 'object' ? (v.id !== undefined ? v.id : v.name) : v);

/** The capability a card acts on: fixed, or picked by the card's profile argument. */
function capOf(card, args) {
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
      }
      this.triggers.set(card.id, trigger);
      if (card.kind === 'visit') {
        this.visitCard = card;
        return; // fired by the device when a visit ends, not from a capability value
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

  _autocomplete(flowCard, card) {
    flowCard.registerArgumentAutocompleteListener('value', async (query) => {
      const q = String(query || '').toLowerCase();
      return card.options
        .filter((o) => o.toLowerCase().includes(q))
        .map((o) => ({ name: o, id: o }));
    });
  }

  static condition(card, args) {
    const { device } = args;
    const cap = capOf(card, args);
    const value = device.hasCapability(cap) ? device.getCapabilityValue(cap) : null;
    // With no value yet, fail the card instead of answering false: Homey would turn
    // false into true for the inverted form ("is not on"), acting on an unknown state.
    if (value === null || value === undefined) {
      throw new Error(translate(device.homey, 'error.bridge.entity_unavailable'));
    }
    if (card.kind === 'is_on') return value === true;
    if (card.kind === 'above') return Number(value) > Number(args.value);
    return String(value).trim().toLowerCase() === String(argValue(args.value)).trim().toLowerCase();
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
        return device.sendBridgeCommand(cap, device.getCapabilityValue(cap) !== true);
      case 'set':
        return device.sendBridgeCommand(cap, argValue(args.value));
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
        tokens = { value: card.token === 'number' ? Number(value) : String(value) };
      }
      this.triggers.get(card.id).trigger(device, tokens, state)
        .catch((err) => device.error(`trigger ${card.id}:`, err.message));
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
