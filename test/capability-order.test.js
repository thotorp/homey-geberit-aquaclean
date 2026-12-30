'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { putInOrder, finishMove } = require('../lib/capability-order');

function device(caps, values) {
  const store = {};
  const dev = {
    caps, values, store, noAdd: null, noValue: null,
    log() {}, error() {},
    hasCapability: (cap) => caps.includes(cap),
    getCapabilities: () => [...caps],
    getCapabilityValue: (cap) => (cap in values ? values[cap] : null),
    setCapabilityValue: async (cap, value) => { if (cap === dev.noValue) throw new Error('busy'); values[cap] = value; },
    addCapability: async (cap) => { if (cap === dev.noAdd) throw new Error('busy'); caps.push(cap); },
    removeCapability: async (cap) => { caps.splice(caps.indexOf(cap), 1); delete values[cap]; },
    getStoreValue: (key) => store[key],
    setStoreValue: async (key, value) => { store[key] = value; },
  };
  return dev;
}
const keep = { keep: 'moving' };

test('switches are put in order with their values, and not touched again after that', async () => {
  const dev = device(['b', 'a', 'x', 'c'], { a: true, b: false, c: true });
  assert.deepEqual(await putInOrder(dev, ['a', 'b', 'c'], keep), ['a', 'b', 'c']);
  assert.deepEqual([dev.caps, dev.values, dev.store.moving], [['x', 'a', 'b', 'c'], { a: true, b: false, c: true }, null]);
  assert.deepEqual(await putInOrder(dev, ['a', 'b', 'c'], keep), []);
});

test('a switch that cannot be added keeps its value waiting, also over several starts', async () => {
  const dev = device(['b', 'a'], { a: true, b: false });
  dev.noAdd = 'a';
  await putInOrder(dev, ['a', 'b'], keep);
  assert.deepEqual(dev.store.moving, { a: true });
  await finishMove(dev, 'moving');
  assert.deepEqual(dev.store.moving, { a: true }, 'still missing at the next start');
  dev.noAdd = null;
  await dev.addCapability('a');
  await finishMove(dev, 'moving');
  assert.deepEqual([dev.values.a, dev.store.moving], [true, null]);
});

test('a value that Homey refuses once is put back at the next start', async () => {
  const dev = device(['b', 'a'], { a: true, b: false });
  dev.noValue = 'a';
  await putInOrder(dev, ['a', 'b'], keep);
  assert.deepEqual(dev.store.moving, { a: true });
  dev.noValue = null;
  await finishMove(dev, 'moving');
  assert.deepEqual([dev.values.a, dev.store.moving], [true, null]);
});
