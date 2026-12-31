'use strict';

// How wrong the toilet's own clock is, worked out from showers and new faults
// (lib/toilet-clock.js), and set by the owner until then.

const test = require('node:test');
const assert = require('node:assert/strict');
const { ToiletClock, STORE_KEY, SHOWER, DRYER } = require('../lib/toilet-clock');
const { watchFaults } = require('../lib/fault-watch');
const { presentToiletLog } = require('../lib/toilet-log');

const MIN = 60 * 1000;
const START = Date.parse('2026-03-14T10:00:00Z');
const AHEAD = 10 * MIN;
const ARM = 0x040b;

function setup(store = {}) {
  const dev = { store, getStoreValue: (key) => store[key], setStoreValue: async (key, value) => { store[key] = JSON.parse(JSON.stringify(value)); } };
  const world = { now: START };
  const clock = new ToiletClock(dev, () => world.now);
  const after = (ms) => { world.now += ms; };
  const run = (kind, ms = 40 * 1000) => { clock.onRun(kind, true); after(ms); clock.onRun(kind, false); };
  // What the toilet writes for a fault right now.
  const fault = (code = ARM, off = 0, ahead = AHEAD) => ({ seconds: Math.round((world.now + ahead + off) / 1000), code });
  const known = () => (store[STORE_KEY] || {}).ahead ?? null;
  return { dev, world, clock, after, run, fault, known, store };
}
const raw = (...faults) => ({ faults, descalings: [], ahead: null, readAt: START });

test('a new fault at the end of a shower gives the difference, and every time is corrected', async () => {
  const s = setup();
  await s.clock.learn([]);
  s.after(5 * MIN); s.run(SHOWER);
  const fresh = s.fault(ARM, 4000);
  s.after(40 * 1000);
  const old = { seconds: Date.parse('2026-03-08T01:15:00Z') / 1000, code: 0x0128 };
  assert.equal(s.clock.state(raw(fresh)), 'waiting');
  await s.clock.learn([fresh]);
  assert.ok(Math.abs(s.known() - AHEAD) <= 5000, String(s.known()));
  assert.equal(s.clock.state(raw(fresh)), 'found');
  const shown = presentToiletLog(raw(fresh, old), { language: 'no', timeZone: 'Europe/Oslo', clock: s.clock, now: s.world.now });
  assert.deepEqual([shown.clockMinutes, shown.clockState], [10, 'found']);
  assert.ok(shown.faults.some((f) => f.last === '8. mars 02:04' || f.last === '8. mars 02:05'), 'the old ones too');
});

test('nothing is guessed', async () => {
  const cases = {
    'no reading since the app started': async (s) => { s.run(SHOWER); return [s.fault()]; },
    'no shower': async (s) => { await s.clock.learn([]); s.after(MIN); return [s.fault()]; },
    'a fault of another part': async (s) => { await s.clock.learn([]); s.run(SHOWER); return [s.fault(0x0128)]; },
    'the dryer is not the shower': async (s) => { await s.clock.learn([]); s.run(DRYER); return [s.fault()]; },
    'two showers and one fault': async (s) => { await s.clock.learn([]); s.run(SHOWER); s.after(5 * MIN); s.run(SHOWER); return [s.fault()]; },
    'a shower that still runs': async (s) => { await s.clock.learn([]); s.clock.onRun(SHOWER, true); s.after(MIN); return [s.fault()]; },
  };
  for (const [name, play] of Object.entries(cases)) {
    const s = setup();
    const fresh = await play(s);
    s.after(40 * 1000);
    await s.clock.learn(fresh);
    assert.deepEqual([s.known(), s.clock.state(raw(...fresh))], [null, 'failed'], name);
  }
});

test('a shower from before the last reading does not count; several faults settle several showers', async () => {
  const s = setup();
  s.run(SHOWER); s.after(MIN);
  await s.clock.learn([]);
  s.after(MIN); s.run(SHOWER);
  const first = s.fault(ARM, 3000);
  s.after(7 * MIN); s.run(SHOWER);
  const second = s.fault(ARM, 2000);
  s.after(MIN);
  await s.clock.learn([second, first]);
  assert.ok(Math.abs(s.known() - AHEAD) <= 5000, String(s.known()));
});

test('what is known stays while it fits, and changes when the clock does', async () => {
  const s = setup({ [STORE_KEY]: { serial: null, ahead: AHEAD, by: 'homey', failed: false } });
  const visit = async (...args) => { await s.clock.learn([]); s.run(SHOWER); const f = s.fault(...args); s.after(MIN); await s.clock.learn([f]); };
  await visit(ARM, 8000);
  assert.equal(s.known(), AHEAD, 'some seconds move nothing');
  await visit(0x0128, 90 * MIN);
  assert.equal(s.known(), AHEAD, 'nor a fault that cannot be compared');
  await visit(ARM, 0, -3 * MIN);
  assert.equal(s.known(), AHEAD, 'one fault is not enough: it may come from outside a shower');
  await visit(ARM, 0, -3 * MIN);
  assert.ok(Math.abs(s.known() + 3 * MIN) <= 1000, 'the toilet has a new clock');
  // Another toilet starts over.
  await s.clock.learn([], { serial: 'A' });
  s.store[STORE_KEY].serial = 'A';
  await s.clock.learn([], { serial: 'B' });
  assert.equal(s.known(), null);
});

test('set by the owner until the app knows', async () => {
  const s = setup();
  await s.clock.set(20);
  assert.deepEqual([s.known(), s.clock.state(raw(s.fault()))], [20 * MIN, 'owner']);
  await s.clock.learn([]);
  await s.clock.learn([s.fault()]);
  assert.equal(s.clock.state(raw(s.fault())), 'owner', 'a fault that tells nothing takes nothing away');
  s.run(SHOWER); const f = s.fault(); s.after(MIN);
  await s.clock.learn([f]);
  assert.deepEqual([Math.round(s.known() / MIN), s.clock.state(raw(f))], [10, 'found']);
  // Worked out while the page was open: a late tap on plus does not take it away.
  await s.clock.set(1);
  assert.deepEqual([Math.round(s.known() / MIN), s.clock.state(raw(f))], [10, 'found']);
  await assert.rejects(s.clock.set('x'), TypeError);
  const far = setup();
  await far.clock.set(1e9);
  assert.equal(far.known(), 720 * MIN);
});

test('nearly right by hand is not taken for right', async () => {
  const s = setup();
  await s.clock.set(12);
  await s.clock.learn([]);
  s.after(MIN); s.run(SHOWER, 90 * 1000); const f = s.fault(); s.after(MIN);
  await s.clock.learn([f]);
  assert.deepEqual([Math.round(s.known() / MIN), s.clock.state(raw(f))], [10, 'found']);
});

test('a shower that was not followed to its end tells nothing', async () => {
  const s = setup();
  await s.clock.learn([]);
  s.clock.onRun(SHOWER, true); s.after(20 * 1000);
  s.clock.lost();
  const f = s.fault();
  s.after(12 * MIN); s.clock.onRun(SHOWER, false); s.after(MIN);
  await s.clock.learn([f]);
  assert.deepEqual([s.known(), s.clock.state(raw(f))], [null, 'failed']);
  // From the next reading on it is followed again.
  s.after(MIN); s.run(SHOWER); const next = s.fault(); s.after(MIN);
  await s.clock.learn([next]);
  assert.equal(Math.round(s.known() / MIN), 10);
});

test('a shower that ends while the list is being read is not forgotten', async () => {
  const s = setup();
  await s.clock.learn([]);
  s.after(MIN); s.clock.onRun(SHOWER, true); s.after(20 * 1000);
  const at = s.world.now; // the list is asked for here, without the fault
  s.after(5000); s.clock.onRun(SHOWER, false); const f = s.fault(); s.after(15 * 1000);
  await s.clock.learn([], { at });
  s.after(4 * MIN); s.run(SHOWER); s.after(MIN);
  await s.clock.learn([f]);
  assert.equal(s.known(), null, 'two showers and one fault');
});

test('a toilet that says what its clock is, one that keeps no time, and an empty list', async () => {
  const s = setup({ [STORE_KEY]: { ahead: AHEAD, by: 'homey' } });
  const said = { ...raw(s.fault()), ahead: 3 * MIN };
  assert.equal(s.clock.correct(said), said);
  assert.equal(s.clock.state(said), 'toilet');
  assert.equal(s.clock.state(raw({ seconds: 4000, code: ARM })), null);
  assert.equal(s.clock.state(raw()), null);
  const other = setup();
  await other.clock.learn([]);
  await other.clock.learn([{ seconds: 4000, code: ARM }]);
  assert.deepEqual(other.store, {});
});

test('the fault that gives the difference is itself told with the right time', async () => {
  const s = setup({ toiletFaults: { serial: null, keys: [] } });
  const times = [];
  Object.assign(s.dev, {
    hasCapability: () => false, getName: () => 'WC', error: assert.fail,
    homey: { __: (key) => key, notifications: { createNotification: async () => {} } },
  });
  const read = (...faults) => watchFaults(s.dev, raw(...faults), {
    language: 'no', timeZone: 'Europe/Oslo', clock: s.clock, fire: async (tokens) => { times.push(tokens.time); },
  });
  await read();
  s.run(SHOWER); const f = s.fault(); s.after(MIN);
  await read(f);
  assert.deepEqual(times, ['14. mars 11:00']);
});
