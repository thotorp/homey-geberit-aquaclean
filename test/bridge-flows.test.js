'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const app = require('../app.json');
const CARDS = require('../lib/bridge-flow.json');
const { SPECS } = require('../lib/bridge-entities');
const {
  PRESS_TITLES, PRESS_TILE_IS_ACTION, SENSOR_TITLES, SENTENCES,
} = require('../tools/bridge-flow-texts');
const { BridgeFlows, capOf, argValue } = require('../lib/bridge-flows');

const LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];
const allCards = [...app.flow.triggers, ...app.flow.conditions, ...app.flow.actions];
const bridgeCards = allCards.filter((c) => c.id.startsWith('bridge_'));
const bridgeDriver = app.drivers.find((d) => d.id === 'bridge');

// --- A fake homey.flow that records registrations and trigger calls ----------

function fakeHomey() {
  const cards = new Map();
  const fired = [];
  const make = (id) => {
    const card = {
      id,
      run: null,
      autocomplete: null,
      registerRunListener(fn) { this.run = fn; return this; },
      registerArgumentAutocompleteListener(name, fn) { this.autocomplete = fn; return this; },
      async trigger(device, tokens, state) { fired.push({ id, device, tokens, state }); },
    };
    cards.set(id, card);
    return card;
  };
  const get = (id) => cards.get(id) || make(id);
  return {
    cards,
    fired,
    flow: { getDeviceTriggerCard: get, getConditionCard: get, getActionCard: get },
  };
}

function fakeDevice(values = {}) {
  const sent = [];
  return {
    sent,
    values,
    homey: { __: (key) => key },
    hasCapability: (cap) => cap in values,
    getCapabilityValue: (cap) => values[cap],
    async sendBridgeCommand(cap, value) { sent.push({ cap, value }); return true; },
    error() {},
  };
}

const byId = (id) => CARDS.find((c) => c.id === id);
// Every capability id a map entry can act on: its own, one per profile, or for the
// stored-setting cards one per setting and profile.
const targetsOf = (card) => {
  if (card.settings) return Object.values(card.settings).flatMap((perProfile) => Object.values(perProfile));
  return card.profiles ? Object.values(card.profiles) : [card.cap];
};

// --- Card set and map integrity ------------------------------------------------

test('every bridge card in app.json has a map entry and vice versa', () => {
  const inApp = new Set(bridgeCards.map((c) => c.id));
  const inMap = new Set(CARDS.map((c) => c.id));
  assert.deepEqual([...inApp].filter((id) => !inMap.has(id)), []);
  assert.deepEqual([...inMap].filter((id) => !inApp.has(id)), []);
});

test('the map only points at capabilities the bridge driver has', () => {
  // A Flow-only spec (the profile buttons, the remote control's button event) is no
  // capability of the driver: its cards act on the entity through the device.
  const flowOnly = SPECS.filter((s) => s.flowOnly).map((s) => s.cap);
  for (const cap of flowOnly) assert.ok(!bridgeDriver.capabilities.includes(cap), `${cap} must not be a capability`);
  const caps = new Set([...bridgeDriver.capabilities, ...flowOnly]);
  // The cards about the connection between Homey and the bridge are about the device
  // as a whole and have no capability.
  const deviceWide = new Set(['link_lost', 'link_restored', 'reachable']);
  for (const card of CARDS) {
    if (deviceWide.has(card.kind)) {
      assert.ok(!card.cap && !card.profiles, card.id);
      continue;
    }
    for (const cap of targetsOf(card)) assert.ok(caps.has(cap), `${card.id} -> ${cap}`);
  }
});

test('every bridge entity capability has at least one card, except Homey system capabilities', () => {
  const covered = new Set(CARDS.flatMap(targetsOf));
  // Day counters are derived tiles like the proxy's, which have no cards either. Pairing
  // and the device key (noCards) are set up from the repair view, on purpose.
  const missing = SPECS.filter((s) => s.kind !== 'daycount' && !s.system && !s.noCards && !covered.has(s.cap)).map((s) => s.cap);
  assert.deepEqual(missing, []);
  for (const s of SPECS.filter((x) => x.noCards)) assert.ok(!covered.has(s.cap), `${s.cap} must have no card`);
  // Homey gives alarm_problem its own cards; ours would show twice in the Flow editor.
  for (const s of SPECS.filter((x) => x.system)) assert.ok(!covered.has(s.cap), s.cap);
});

test('bridge cards target only the bridge driver, device argument first', () => {
  for (const c of bridgeCards) {
    assert.deepEqual(c.args[0], { name: 'device', type: 'device', filter: 'driver_id=bridge' }, c.id);
    assert.equal(c.args.filter((a) => a.type === 'device').length, 1, c.id);
  }
});

test('the proxy cards are untouched and still target the proxy driver', () => {
  const proxy = allCards.filter((c) => !c.id.startsWith('bridge_'));
  // 55 before the proxy gained its own descaling time, arm cleaning, session level, water
  // hardness and odour run-on cards (60), then the shower lock trigger and condition and the
  // conditions for the descaling time and the arm cleaning status (64). The generators must
  // still leave every one of them alone.
  assert.equal(proxy.length, 64);
  for (const c of proxy) assert.equal(c.args[0].filter, 'driver_id=mera_comfort', c.id);
});

test('bridge card titles: 13 languages, Homey inversion syntax, no em-dashes', () => {
  for (const c of bridgeCards) {
    for (const field of ['title', 'titleFormatted']) {
      if (!c[field]) continue;
      for (const l of LANGS) {
        const s = c[field][l];
        assert.equal(typeof s, 'string', `${c.id}.${field}.${l}`);
        assert.ok(s.length, `${c.id}.${field}.${l}`);
        assert.ok(!/!\{(?!\{)/.test(s), `${c.id}.${field}.${l} single-brace inversion`);
        assert.ok(!s.includes('\u2014'), `${c.id}.${field}.${l} em-dash`);
      }
    }
  }
});

test('no Flow title has parentheses, in any language, on either device type', () => {
  // Homey's App Store guidelines: "Do not use parantheses in Flow titles."
  for (const c of allCards) {
    for (const field of ['title', 'titleFormatted']) {
      for (const [l, s] of Object.entries(c[field] || {})) {
        assert.ok(!/[()\uff08\uff09]/.test(s), `${c.id}.${field}.${l}: ${s}`);
      }
    }
  }
});

test('no two bridge cards of one kind share a title, in any language', () => {
  // "Toggle Dryer" (the session setting) stood beside "Toggle dryer" (the command).
  for (const section of ['triggers', 'conditions', 'actions']) {
    const cards = app.flow[section].filter((c) => c.id.startsWith('bridge_'));
    for (const l of LANGS) {
      const seen = new Map();
      for (const c of cards) {
        const key = c.title[l].trim().toLowerCase().replace(/\s+/g, ' ');
        assert.ok(!seen.has(key), `${section} ${l}: ${seen.get(key)} and ${c.id} are both "${c.title[l]}"`);
        seen.set(key, c.id);
      }
    }
  }
});

// What a capability is called in a card: its title, without an aside in parentheses.
const subjectOf = (cap, l) => app.capabilities[cap].title[l].replace(/\s*\([^()]*\)\s*/g, ' ').trim();

test('a card names its capability as the tile does, in every language', () => {
  // The source's cards use the firmware's vocabulary ("Strålestyrke", "Föhnintensität",
  // "Next descaling in") where the tiles use this app's.
  // Sentences of their own (tools/bridge-flow-texts.js): the two session switches, the
  // buttons whose tile is a bare noun, and the binary sensors, which are not switched.
  // The odor status the device works out takes the proxy's three cards as they are.
  const worded = new Set(['aqc_dryer', 'aqc_odor', 'aqc_shower', 'aqc_lady_shower', 'aqc_stop', 'aqc_flush', 'aqc_filter_reset',
    'aqc_arm_cleaning_next', 'aqc_restart', 'aqc_dryer_toggle', 'aqc_odor_toggle', 'aqc_odor_run_on_toggle', ...SPECS.filter((s) => s.kind === 'binsensor' || s.kind === 'appstate').map((s) => s.cap)]);
  let checked = 0;
  for (const entry of CARDS) {
    if (!entry.cap || !app.capabilities[entry.cap] || worded.has(entry.cap)) continue;
    if (!['changed', 'on', 'off', 'is_on', 'above', 'equals', 'turn_on', 'turn_off', 'toggle', 'set', 'press'].includes(entry.kind)) continue;
    const c = bridgeCards.find((x) => x.id === entry.id);
    for (const field of ['title', 'titleFormatted']) {
      if (!c[field]) continue;
      for (const l of LANGS) {
        assert.ok(c[field][l].includes(subjectOf(entry.cap, l)), `${c.id}.${field}.${l}: "${c[field][l]}" does not name "${subjectOf(entry.cap, l)}"`);
      }
    }
    checked += 1;
  }
  assert.ok(checked > 130, `${checked} cards checked`);
  // The trigger of a value is exactly the tile's title in the source's sentence.
  const days = bridgeCards.find((c) => c.id === 'bridge_days_until_descaling_changed');
  assert.equal(days.title.en, 'Days until descaling changed');
  assert.equal(bridgeCards.find((c) => c.id === 'bridge_spray_intensity_changed').title.no, 'Styrke analdusj endret seg');
  assert.equal(bridgeCards.find((c) => c.id === 'bridge_dryer_intensity_changed').title.de, 'Trocknerintensität: Wert geändert');
});

const cardOf = (id) => bridgeCards.find((c) => c.id === id);
// A condition title as it reads when true: the inversion resolved to its first half.
const plain = (title) => title.replace(/!\{\{([^|}]*)\|[^}]*\}\}/g, '$1');

test('a button\'s card says what pressing it does: no bare noun among the actions', () => {
  // "Shower", "Lady shower" and "Stop" were Then-cards, beside "Start the shower".
  const expected = {
    bridge_shower_toggle_press: ['Start or stop anal shower', 'Start eller stopp analdusj'],
    bridge_lady_shower_toggle_press: ['Start or stop lady shower', 'Start eller stopp damedusj'],
    bridge_stop_all_press: ['Stop shower and dryer', 'Stopp dusj og tørker'],
    bridge_flush_press: ['Flush the toilet', 'Spyl toalettet'],
  };
  for (const [id, [en, no]] of Object.entries(expected)) {
    assert.equal(cardOf(id).title.en, en);
    assert.equal(cardOf(id).title.no, no);
  }
  const buttons = SPECS.filter((s) => s.kind === 'button' && !s.flowOnly);
  for (const s of buttons) {
    const entry = CARDS.find((c) => c.kind === 'press' && c.cap === s.cap);
    assert.ok(entry, `${s.cap} has a press card`);
    const c = cardOf(entry.id);
    const item = entry.id.replace(/^bridge_/, '').replace(/_press$/, '');
    if (PRESS_TILE_IS_ACTION.has(s.cap)) {
      // The tile's title is itself an action, with a verb in it.
      assert.match(s.title.en, /^(Start|Toggle|Continue|Cancel|Unlock)\b/, `${s.cap}: "${s.title.en}" is listed as an action`);
      assert.ok(!PRESS_TITLES[item], `${s.cap} is in both lists`);
      for (const l of LANGS) assert.equal(c.title[l], app.capabilities[s.cap].title[l]);
    } else {
      assert.ok(PRESS_TITLES[item], `${s.cap}: its tile "${s.title.en}" is no action, so its card needs words of its own`);
      for (const l of LANGS) {
        assert.equal(c.title[l], PRESS_TITLES[item].press[l]);
        assert.notEqual(c.title[l], app.capabilities[s.cap].title[l], `${c.id}.${l} is the bare tile title`);
        assert.ok(c.title[l].split(/\s+/).length > 1 || l === 'ko', `${c.id}.${l}: "${c.title[l]}" is one word`);
      }
    }
  }
  // The anal shower is one word on both device types: the cards about it are the
  // proxy's, and the toggle's card names it as its tile does.
  const actions = app.flow.actions.filter((c) => c.id.startsWith('bridge_'));
  for (const [id, from] of [['bridge_shower_start', 'aquaclean_action_anal_shower_start'], ['bridge_shower_stop', 'aquaclean_action_anal_shower_stop'],
    ['bridge_shower_active_on', 'aquaclean_anal_shower_running_true'], ['bridge_shower_active_off', 'aquaclean_anal_shower_running_false'],
    ['bridge_shower_active_is_on', 'aquaclean_condition_anal_shower']]) {
    const proxy = allCards.find((c) => c.id === from);
    assert.deepEqual(cardOf(id).title, proxy.title, id);
    assert.deepEqual(cardOf(id).hint, proxy.hint, id);
  }
  for (const l of LANGS) {
    const word = l === 'no' ? 'analdusj' : app.capabilities.aqc_shower.title[l].toLowerCase();
    assert.ok(cardOf('bridge_shower_toggle_press').title[l].toLowerCase().includes(word), `${l}: ${cardOf('bridge_shower_toggle_press').title[l]}`);
  }
  assert.ok(actions.length > 80);
});

test('a binary sensor is not "turned on": its cards say what happens', () => {
  const sensors = SPECS.filter((s) => s.kind === 'binsensor' && !s.system && !s.profile);
  assert.equal(sensors.length, 9);
  // The switch sentences of the source, per language, around any name.
  const sample = Object.fromEntries(['on', 'off', 'is_on'].map((kind) => [kind, cardOf(`bridge_preflush_${kind}`)]));
  const name = app.capabilities.aqc_preflush.title;
  for (const s of sensors) {
    for (const kind of ['on', 'off', 'is_on']) {
      const entry = CARDS.find((c) => c.cap === s.cap && c.kind === kind);
      assert.ok(entry, `${s.cap} ${kind}`);
      assert.equal(entry.id, `bridge_${s.bridgeKey}_${kind}`, 'the card ids of the source are kept, so Flows keep working');
      const c = cardOf(entry.id);
      assert.deepEqual(c.args, [{ name: 'device', type: 'device', filter: 'driver_id=bridge' }]);
      assert.equal(c.tokens, undefined);
      for (const l of LANGS) {
        assert.ok(c.title[l], `${c.id}.${l}`);
        const asSwitch = sample[kind].title[l].replace(name[l], app.capabilities[s.cap].title[l]);
        assert.notEqual(c.title[l], asSwitch, `${c.id}.${l} is the switch sentence`);
        if (kind === 'is_on') assert.match(c.title[l], /!\{\{[^|}]+\|[^}]+\}\}/, `${c.id}.${l}`);
        else assert.ok(!c.title[l].includes('!{'), `${c.id}.${l}`);
      }
      assert.ok(!/turned o(n|ff)| is !\{\{on\|off\}\}/.test(c.title.en), c.title.en);
      assert.ok(!/ble slått (på|av)| er !\{\{på\|av\}\}/.test(c.title.no), c.title.no);
    }
  }
  // Four take the proxy's words for the same event.
  assert.deepEqual(cardOf('bridge_seated_on').title, allCards.find((c) => c.id === 'aquaclean_user_sitting_true').title);
  assert.deepEqual(cardOf('bridge_seated_off').title, allCards.find((c) => c.id === 'aquaclean_user_sitting_false').title);
  assert.deepEqual(cardOf('bridge_dryer_active_is_on').title, allCards.find((c) => c.id === 'aquaclean_condition_dryer').title);
  assert.deepEqual(cardOf('bridge_lady_shower_active_on').title, allCards.find((c) => c.id === 'aquaclean_lady_shower_running_true').title);
  assert.equal(cardOf('bridge_shower_active_on').title.en, 'The anal shower starts');
  assert.equal(cardOf('bridge_shower_active_off').title.no, 'Analdusjen stopper');
  assert.equal(cardOf('bridge_shower_active_is_on').title.en, 'The anal shower !{{is|isn\'t}} running');
  assert.equal(cardOf('bridge_lady_shower_active_on').title.no, 'Damedusjen starter');
  // Five are worded for the bridge.
  assert.deepEqual(Object.keys(SENSOR_TITLES).sort(), ['app_connected', 'bridge_problem', 'connected', 'remote_connected', 'spray_calibration']);
  assert.equal(cardOf('bridge_connected_on').title.en, 'The toilet connects to the bridge');
  assert.equal(cardOf('bridge_connected_off').title.no, 'Toalettet kobles fra bridgen');
  assert.equal(cardOf('bridge_connected_is_on').title.fr, 'Les toilettes !{{sont|ne sont pas}} connectées au bridge');
  assert.equal(cardOf('bridge_bridge_problem_on').title.en, 'The bridge reports a problem');
  // The first triggers of the list are still the ones a Flow most often starts with.
  assert.deepEqual(app.flow.triggers.filter((c) => c.id.startsWith('bridge_')).slice(0, 2).map((c) => c.id), ['bridge_seated_on', 'bridge_seated_off']);
  // The calibration only shows while maintenance is on, and its cards still say so.
  for (const l of LANGS) assert.ok(cardOf('bridge_spray_calibration_on').hint[l], l);
});

test('no card says the same word twice: "Turn on Seat heating on", "켜기 켜기"', () => {
  for (const l of LANGS) assert.ok(app.capabilities.aqc_seat_heating_on.title[l], l);
  assert.equal(app.capabilities.aqc_seat_heating_on.title.en, 'Seat heating');
  assert.equal(app.capabilities.aqc_seat_heating_on.title.no, 'Setevarme');
  assert.equal(app.capabilities.aqc_seat_heating_on.title.ko, '좌석 난방');
  assert.equal(app.capabilities.aqc_seat_heating.title.en, 'Seat heating level');
  assert.equal(cardOf('bridge_seat_heating_on_turn_on').title.en, 'Turn on Seat heating');
  assert.equal(cardOf('bridge_seat_heating_on_turn_on').title.no, 'Slå på Setevarme');
  assert.equal(cardOf('bridge_seat_heating_on_is_on').title.en, 'Seat heating is !{{on|off}}');
  // The words for on and off, as the switch sentences of each language end.
  const states = (l) => {
    const m = /!\{\{([^|}]*)\|([^}]*)\}\}/.exec(cardOf('bridge_preflush_is_on').title[l]);
    return [m[1].trim(), m[2].trim()];
  };
  for (const c of bridgeCards) {
    for (const l of LANGS) {
      const words = plain(c.title[l]).replace(/[…:]/g, ' ').trim().split(/\s+/);
      for (let i = 1; i < words.length; i++) {
        assert.notEqual(words[i].toLowerCase(), words[i - 1].toLowerCase(), `${c.id}.${l}: "${c.title[l]}" repeats "${words[i]}"`);
      }
      // A title that ends in "on" has no "on" before it, in any language's word for it.
      const last = words.at(-1).toLowerCase();
      if (states(l).map((w) => w.toLowerCase()).includes(last)) {
        assert.ok(!words.slice(0, -1).map((w) => w.toLowerCase()).includes(last), `${c.id}.${l}: "${c.title[l]}" says "${last}" twice`);
      }
    }
  }
});

test('German, French, Italian and Spanish put the name beside a colon, so nothing has to agree with it', () => {
  assert.deepEqual(Object.keys(SENTENCES).sort(), ['de', 'es', 'fr', 'it']);
  const kinds = ['on', 'off', 'is_on', 'turn_on', 'turn_off', 'toggle', 'changed', 'above', 'set'];
  for (const l of Object.keys(SENTENCES)) assert.deepEqual(Object.keys(SENTENCES[l]).sort(), [...kinds].sort(), l);
  // What read wrong: an adjective in the wrong case, a plural with a singular verb, a
  // feminine noun with a masculine participle.
  assert.equal(cardOf('bridge_oscillating_spray_turn_on').title.de, 'Einschalten: Oszillierender Strahl');
  assert.equal(cardOf('bridge_days_until_descaling_changed').title.de, 'Tage bis zur Entkalkung: Wert geändert');
  assert.equal(cardOf('bridge_days_until_descaling_changed').title.fr, 'Jours avant détartrage : valeur modifiée');
  assert.equal(cardOf('bridge_water_temperature_above').titleFormatted.fr, 'Température de l\'eau : valeur !{{supérieure|non supérieure}} à [[value]]');
  assert.equal(cardOf('bridge_water_temperature_above').title.fr, 'Température de l\'eau : valeur !{{supérieure|non supérieure}} à …');
  assert.equal(cardOf('bridge_water_temperature_set').titleFormatted.it, 'Temperatura dell\'acqua: imposta su [[value]]');
  assert.equal(cardOf('bridge_preflush_is_on').title.es, 'Prelavado: !{{sí|no}}');
  assert.equal(cardOf('bridge_preflush_on').title.fr, 'Pré-rinçage : activation');
  let checked = 0;
  for (const entry of CARDS) {
    if (!entry.cap || !app.capabilities[entry.cap] || !kinds.includes(entry.kind)) continue;
    // Worded as a whole: the sensors, the odor status and the two session switches.
    if (['binsensor', 'appstate'].includes(SPECS.find((s) => s.cap === entry.cap).kind) || ['aqc_dryer', 'aqc_odor'].includes(entry.cap)) continue;
    const c = cardOf(entry.id);
    for (const l of Object.keys(SENTENCES)) {
      const subject = subjectOf(entry.cap, l);
      const rest = c.title[l].replace(subject, '');
      // The name is the whole of one side of the colon.
      assert.ok(c.title[l].startsWith(`${subject}${l === 'fr' ? ' :' : ':'} `) || c.title[l].endsWith(`: ${subject}`), `${c.id}.${l}: ${c.title[l]}`);
      assert.ok(rest.includes(':'), `${c.id}.${l}`);
      checked += 1;
    }
  }
  assert.ok(checked > 350, `${checked} titles checked`);
  // The other languages keep the source's sentence.
  assert.equal(cardOf('bridge_preflush_turn_on').title.en, 'Turn on Pre-flush');
  assert.equal(cardOf('bridge_preflush_turn_on').title.pl, 'Włącz: Wstępne spłukiwanie');
});

test('the bridge is called "bridge" in the cards too, not by a translated word', () => {
  // "Broens tilstand", "Bryggans status", "État de la passerelle", "Estado del puente"
  // stood beside the tile "Bridge-tilstand" and the driver name.
  const texts = (l) => bridgeCards.flatMap((c) => [c.title[l], (c.titleFormatted || {})[l], (c.hint || {})[l]].filter(Boolean));
  const other = { no: /\bbro(en|ens)?\b/i, da: /\bbro(en|ens)?\b/i, sv: /\bbrygg/i, fr: /\b(passerelle|pont)\b/i, es: /\bpuente\b/i };
  for (const [l, word] of Object.entries(other)) {
    for (const s of texts(l)) assert.ok(!word.test(s), `${l}: ${s}`);
  }
  for (const id of ['bridge_bridge_health_changed', 'bridge_bridge_health_equals', 'bridge_bridge_problem_on', 'bridge_bridge_problem_off', 'bridge_bridge_problem_is_on']) {
    const c = bridgeCards.find((x) => x.id === id);
    for (const l of ['no', 'da', 'sv', 'fr', 'es', 'de', 'nl', 'it']) assert.match(c.title[l], /bridge/i, `${id}.${l}: ${c.title[l]}`);
    assert.match(c.title.pl, /most/i);
    assert.match(c.title.ru, /мост/i);
  }
});

test('the session switches and their commands read as two different things', () => {
  const title = (id, l = 'en') => bridgeCards.find((c) => c.id === id).title[l];
  assert.equal(title('bridge_dryer_turn_on'), 'Enable the dryer for this session');
  assert.equal(title('bridge_dryer_toggle'), 'Toggle the dryer for this session');
  assert.equal(title('bridge_dryer_toggle_press'), 'Start/stop dryer', 'the command says what it does');
  assert.equal(title('bridge_odor_toggle_press'), 'Start/stop odor extraction');
  assert.equal(title('bridge_odor_run_on_toggle_press'), 'Start/stop odor run-on');
  assert.equal(title('bridge_odor_extraction_run_on_toggle'), 'Toggle Odor run-on');
  assert.notEqual(title('bridge_dryer_turn_off', 'ar'), title('bridge_dryer_stop', 'ar'));
  // Every card of the three switches says what kind of setting it is.
  for (const item of ['dryer', 'odor_extraction', 'odor_extraction_run_on']) {
    for (const kind of ['on', 'off', 'is_on', 'turn_on', 'turn_off', 'toggle']) {
      const c = bridgeCards.find((x) => x.id === `bridge_${item}_${kind}`);
      for (const l of LANGS) assert.ok(c.hint && c.hint[l], `${c.id} hint ${l}`);
    }
  }
  // One English spelling on the bridge.
  for (const [cap, def] of Object.entries(app.capabilities)) {
    if (cap.startsWith('aqc_')) assert.ok(!/odour/i.test(def.title.en), `${cap}: ${def.title.en}`);
  }
});

test('the cards that take a profile are sentences around the profile, with a plain title derived from them', () => {
  const c = bridgeCards.find((x) => x.id === 'bridge_profile_user_recognized_on');
  assert.equal(c.titleFormatted.en, '[[profile]] was recognized');
  assert.equal(c.title.en, 'User profile … was recognized');
  assert.equal(c.title.de, 'Benutzerprofil … wurde erkannt');
  const set = bridgeCards.find((x) => x.id === 'bridge_profile_welcome_light_set');
  assert.equal(set.titleFormatted.en, 'Set the welcome light of [[profile]] to [[value]]');
  assert.equal(set.title.en, 'Set the welcome light of User profile … to …');
  for (const card of bridgeCards.filter((x) => x.args.some((a) => a.name === 'profile'))) {
    for (const l of LANGS) assert.ok(!/\[\[/.test(card.title[l]), `${card.id}.title.${l} still has an argument: ${card.title[l]}`);
  }
});

test('a maintenance hint says "fails" on an action or a condition and "only fires" on a trigger', () => {
  const fails = /Otherwise the card fails\.$/;
  const hinted = (section) => app.flow[section].filter((c) => c.id.startsWith('bridge_') && c.hint && /physical maintenance/.test(c.hint.en));
  assert.deepEqual(hinted('triggers').filter((c) => fails.test(c.hint.en)).map((c) => c.id), []);
  const triggers = hinted('triggers').map((c) => c.id).sort();
  assert.deepEqual(triggers, ['bridge_descaling_state_changed', 'bridge_descaling_time_left_changed', 'bridge_spray_calibration_off', 'bridge_spray_calibration_on']);
  for (const id of triggers) {
    const c = bridgeCards.find((x) => x.id === id);
    assert.match(c.hint.en, /so the card only fires then\.$/);
    assert.equal(new Set(LANGS.map((l) => c.hint[l])).size, LANGS.length, `${id}: one text per language`);
  }
  assert.ok(hinted('actions').length >= 6 && hinted('actions').every((c) => fails.test(c.hint.en)));
  assert.ok(hinted('conditions').length >= 3 && hinted('conditions').every((c) => /fails\.$/.test(c.hint.en)));
});

test('cards with arguments name each one in titleFormatted', () => {
  for (const c of bridgeCards) {
    const named = c.args.filter((a) => a.type !== 'device').map((a) => a.name);
    if (!named.length) continue;
    assert.ok(c.titleFormatted, `${c.id} lacks titleFormatted`);
    for (const name of named) {
      for (const l of LANGS) assert.ok(c.titleFormatted[l].includes(`[[${name}]]`), `${c.id}.${l} lacks [[${name}]]`);
    }
  }
});

test('trigger tokens match what onState sends', () => {
  for (const entry of CARDS.filter((c) => c.kind === 'changed')) {
    const card = bridgeCards.find((c) => c.id === entry.id);
    assert.deepEqual(card.tokens.map((t) => t.name), ['value'], entry.id);
    assert.equal(card.tokens[0].type, entry.token, entry.id);
  }
});

// --- Registration ----------------------------------------------------------------

test('registers every card, with autocomplete only where the card has options', () => {
  const homey = fakeHomey();
  // eslint-disable-next-line no-new
  new BridgeFlows(homey);
  assert.equal(homey.cards.size, CARDS.length);
  for (const entry of CARDS) {
    const card = homey.cards.get(entry.id);
    assert.equal(Boolean(card.autocomplete), Boolean(entry.options), entry.id);
  }
});

test('autocomplete offers the capability options, filtered by the query', async () => {
  const homey = fakeHomey();
  // eslint-disable-next-line no-new
  new BridgeFlows(homey);
  // Without a device that can say, the card's own static list is offered.
  const entry = CARDS.find((c) => c.options && c.kind === 'set' && c.cap === 'aqc_light_color');
  const result = await homey.cards.get(entry.id).autocomplete('', {});
  assert.deepEqual(result, entry.options.map((o) => ({ id: o.id, name: o.name.en })));
  const q = entry.options[0].id.slice(0, 2);
  const filtered = await homey.cards.get(entry.id).autocomplete(q.toUpperCase(), { device: fakeDevice() });
  assert.ok(filtered.length && filtered.every((r) => r.id.toLowerCase().includes(q.toLowerCase())));
  assert.equal((await homey.cards.get(entry.id).autocomplete('no such colour', {})).length, 0, 'an enum takes no free text');
});

// --- Trigger firing --------------------------------------------------------------

const onCard = CARDS.find((c) => c.kind === 'on' && c.cap);
const offCard = CARDS.find((c) => c.kind === 'off' && c.cap === onCard.cap);
const numChanged = CARDS.find((c) => c.kind === 'changed' && c.token === 'number' && c.cap);
const profileOn = CARDS.find((c) => c.kind === 'on' && c.profiles);

test('the first value after (re)connecting fires nothing', () => {
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  flows.onState(fakeDevice(), onCard.cap, true, undefined);
  flows.onState(fakeDevice(), numChanged.cap, 3, undefined);
  assert.equal(homey.fired.length, 0);
});

test('boolean triggers fire only on the matching transition', () => {
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  const device = fakeDevice();
  flows.onState(device, onCard.cap, true, false);
  flows.onState(device, onCard.cap, true, true);  // unchanged: nothing
  flows.onState(device, onCard.cap, false, true);
  assert.deepEqual(homey.fired.map((f) => f.id), [onCard.id, offCard.id]);
});

test('a changed trigger fires on a new value with the value as token', () => {
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  flows.onState(fakeDevice(), numChanged.cap, 4, 4); // same value: nothing
  flows.onState(fakeDevice(), numChanged.cap, 2, 4);
  assert.equal(homey.fired.length, 1);
  assert.equal(homey.fired[0].id, numChanged.id);
  assert.deepEqual(homey.fired[0].tokens, { value: 2 });
});

test('after a reconnect, an unchanged value fires nothing but a changed one does', () => {
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  flows.onState(fakeDevice(), onCard.cap, true, true, true);       // came back unchanged
  flows.onState(fakeDevice(), numChanged.cap, 4, 4, true);
  assert.equal(homey.fired.length, 0);
  flows.onState(fakeDevice(), onCard.cap, true, false, true);      // changed while away
  flows.onState(fakeDevice(), numChanged.cap, 1, 4, true);
  assert.deepEqual(homey.fired.map((f) => f.id), [onCard.id, numChanged.id]);
});

test('the last remote button fires on every press, but not when it comes back after a reconnect', () => {
  const card = byId('bridge_remote_last_button_changed');
  assert.equal(card.everyUpdate, true);
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  flows.onState(fakeDevice(), card.cap, 'Flush (short)', 'Flush (short)', false); // same button again
  flows.onState(fakeDevice(), card.cap, 'Flush (short)', 'Flush (short)', true);  // reconnect replay
  assert.equal(homey.fired.length, 1);
  assert.deepEqual(homey.fired[0].tokens, { value: 'Flush (short)' });
  // Other changed cards still need a new value.
  assert.ok(CARDS.filter((c) => c.everyUpdate).every((c) => c.id === card.id));
});

test('a missing state (null) fires nothing', () => {
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  flows.onState(fakeDevice(), onCard.cap, null, true);
  flows.onState(fakeDevice(), onCard.cap, true, null);
  assert.equal(homey.fired.length, 0);
});

test('profile triggers carry the profile and only match that profile', async () => {
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  flows.onState(fakeDevice(), profileOn.profiles['3'], true, false);
  assert.equal(homey.fired.length, 1);
  assert.deepEqual(homey.fired[0].state, { profile: '3' });
  const run = homey.cards.get(profileOn.id).run;
  assert.equal(await run({ profile: '3' }, { profile: '3' }), true);
  assert.equal(await run({ profile: '2' }, { profile: '3' }), false);
});

// --- Conditions ------------------------------------------------------------------

test('is_on, above and equals conditions read the capability', () => {
  const isOn = CARDS.find((c) => c.kind === 'is_on' && c.cap);
  const above = CARDS.find((c) => c.kind === 'above' && c.cap);
  const equals = CARDS.find((c) => c.kind === 'equals' && c.cap && !c.options);
  const device = fakeDevice({ [isOn.cap]: true, [above.cap]: 5, [equals.cap]: 'Running' });
  assert.equal(BridgeFlows.condition(isOn, { device }), true);
  assert.equal(BridgeFlows.condition(above, { device, value: 4 }), true);
  assert.equal(BridgeFlows.condition(above, { device, value: 5 }), false);
  assert.equal(BridgeFlows.condition(equals, { device, value: ' running ' }), true);
  assert.equal(BridgeFlows.condition(equals, { device, value: 'idle' }), false);
});

test('a condition fails while the capability has no value, so "is not" cannot pass on unknown state', () => {
  const isOn = CARDS.find((c) => c.kind === 'is_on' && c.cap);
  assert.throws(() => BridgeFlows.condition(isOn, { device: fakeDevice({ [isOn.cap]: null }) }),
    /error\.bridge\.entity_unavailable/);
  assert.throws(() => BridgeFlows.condition(isOn, { device: fakeDevice({}) }),
    /error\.bridge\.entity_unavailable/);
});

test('an autocomplete equals condition compares the chosen option id', () => {
  const equals = CARDS.find((c) => c.kind === 'equals' && c.options && c.cap);
  const device = fakeDevice({ [equals.cap]: equals.options[1] });
  const opt = { name: equals.options[1], id: equals.options[1] };
  assert.equal(BridgeFlows.condition(equals, { device, value: opt }), true);
});

// --- Actions ---------------------------------------------------------------------

test('actions route through device.sendBridgeCommand with the right value', async () => {
  const pick = (kind) => CARDS.find((c) => c.kind === kind && c.cap);
  const device = fakeDevice({});
  const toggle = pick('toggle');
  device.values[toggle.cap] = true;
  await BridgeFlows.action(pick('press'), { device });
  await BridgeFlows.action(pick('turn_on'), { device });
  await BridgeFlows.action(pick('turn_off'), { device });
  await BridgeFlows.action(toggle, { device });
  const setNum = CARDS.find((c) => c.kind === 'set' && !c.options && !c.profiles);
  await BridgeFlows.action(setNum, { device, value: 3 });
  const setSel = CARDS.find((c) => c.kind === 'set' && c.options && c.cap);
  await BridgeFlows.action(setSel, { device, value: { name: 'x', id: setSel.options[0] } });
  assert.deepEqual(device.sent, [
    { cap: pick('press').cap, value: true },
    { cap: pick('turn_on').cap, value: true },
    { cap: pick('turn_off').cap, value: false },
    { cap: toggle.cap, value: false },
    { cap: setNum.cap, value: 3 },
    { cap: setSel.cap, value: setSel.options[0] },
  ]);
});

test('a profile action writes the capability of the chosen profile', async () => {
  const setName = byId('bridge_profile_user_name_set');
  assert.ok(setName, 'profile name set card exists');
  const device = fakeDevice({});
  await BridgeFlows.action(setName, { device, profile: '4', value: 'Anna' });
  assert.deepEqual(device.sent, [{ cap: 'aqc_profile_4_name', value: 'Anna' }]);
  assert.throws(() => capOf(setName, { profile: '9' }));
});

test('argValue unwraps autocomplete objects and passes plain values through', () => {
  assert.equal(argValue({ name: 'A', id: 'a' }), 'a');
  assert.equal(argValue({ name: 'A' }), 'A');
  assert.equal(argValue(7), 7);
});

// --- Localization tooling --------------------------------------------------------

test('tools/i18n.js leaves the generated bridge cards alone', () => {
  const { walkAppI18n, collectAppStrings } = require('../tools/i18n');
  const visited = [];
  walkAppI18n(app, (obj) => visited.push(obj));
  const bridgeTitles = new Set(bridgeCards.map((c) => c.title));
  assert.ok(visited.length > 0);
  assert.ok(visited.every((obj) => !bridgeTitles.has(obj)), 'a bridge card title was visited');
  const strings = [];
  collectAppStrings(app, strings);
  const proxyTitle = allCards.find((c) => c.id.startsWith('aquaclean_')).title.en;
  assert.ok(strings.includes(proxyTitle), 'proxy card titles are still extracted');
  const bridgeTitle = bridgeCards.find((c) => c.id === 'bridge_preflush_on').title.en;
  assert.ok(!strings.includes(bridgeTitle), 'bridge card titles are not extracted');
});

// --- Threshold and visit-length cards (cloned from the proxy's) ---------------------

test('the threshold and visit cards are the proxy cards, pointed at the bridge', () => {
  const pairs = {
    bridge_visit_longer_than: 'aquaclean_visit_longer_than',
    bridge_days_until_descaling_below: 'aquaclean_days_until_descaling_below',
    bridge_days_until_filter_below: 'aquaclean_days_until_filter_below',
  };
  for (const [bridgeId, proxyId] of Object.entries(pairs)) {
    const ours = bridgeCards.find((c) => c.id === bridgeId);
    const theirs = allCards.find((c) => c.id === proxyId);
    assert.ok(ours, bridgeId);
    assert.deepEqual(ours.title, theirs.title, bridgeId);
    assert.deepEqual(ours.titleFormatted, theirs.titleFormatted, bridgeId);
    assert.deepEqual(ours.hint, theirs.hint, bridgeId);
    assert.deepEqual(ours.tokens, theirs.tokens, bridgeId);
    assert.deepEqual(ours.args.slice(1), theirs.args.slice(1), bridgeId);
    assert.equal(ours.args[0].filter, 'driver_id=bridge');
  }
});

test('a threshold trigger fires on a drop and its flow decides whether the limit was crossed', async () => {
  const card = byId('bridge_days_until_descaling_below');
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  flows.onState(fakeDevice(), card.cap, 15, 15);   // no change
  flows.onState(fakeDevice(), card.cap, 16, 15);   // went up
  assert.ok(!homey.fired.some((f) => f.id === card.id));
  flows.onState(fakeDevice(), card.cap, 14, 15);   // dropped
  const fired = homey.fired.find((f) => f.id === card.id);
  assert.deepEqual(fired.tokens, { days: 14 });
  assert.deepEqual(fired.state, { previous: 15, current: 14 });
  const run = homey.cards.get(card.id).run;
  assert.equal(await run({ days: 15 }, fired.state), true);  // 15 -> 14 crosses "below 15"
  assert.equal(await run({ days: 14 }, fired.state), false); // 14 is not below 14
  assert.equal(await run({ days: 20 }, fired.state), false); // was already below 20
});

test('a threshold drop while the bridge was away still fires; a first value ever does not', () => {
  const card = byId('bridge_days_until_filter_below');
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  flows.onState(fakeDevice(), card.cap, 10, undefined, true, null); // fresh install
  assert.ok(!homey.fired.some((f) => f.id === card.id));
  flows.onState(fakeDevice(), card.cap, 9, 10, true);
  assert.ok(homey.fired.some((f) => f.id === card.id));
});

test('a threshold crossed while the app restarted fires against the value Homey kept', async () => {
  const card = byId('bridge_days_until_descaling_below');
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  flows.onState(fakeDevice(), card.cap, 14, undefined, true, 15);  // first value after restart
  const fired = homey.fired.find((f) => f.id === card.id);
  assert.deepEqual(fired.state, { previous: 15, current: 14 });
  assert.equal(await homey.cards.get(card.id).run({ days: 15 }, fired.state), true);
  // Other kinds still ignore the first value after a restart.
  const changed = CARDS.find((c) => c.cap === card.cap && c.kind === 'changed');
  assert.ok(!homey.fired.some((f) => f.id === changed.id));
});

test('the visit card fires with minutes and seconds, and its flow compares minutes', async () => {
  const homey = fakeHomey();
  const flows = new BridgeFlows(homey);
  const device = fakeDevice();
  flows.fireVisit(device, 330);
  assert.deepEqual(homey.fired, [{
    id: 'bridge_visit_longer_than', device, tokens: { minutes: 6, seconds: 330 }, state: { seconds: 330 },
  }]);
  const run = homey.cards.get('bridge_visit_longer_than').run;
  assert.equal(await run({ minutes: 5 }, { seconds: 330 }), true);
  assert.equal(await run({ minutes: 6 }, { seconds: 330 }), false);
  // It is not driven by a capability value.
  flows.onState(device, 'aqc_user_present', false, true);
  assert.equal(homey.fired.filter((f) => f.id === 'bridge_visit_longer_than').length, 1);
});
