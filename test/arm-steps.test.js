'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ArmSteps, SETTLE_MS, OPEN_MS, FINISHED_MS } = require('../lib/arm-steps');

const NOTHING = { step: null, moving: false, finished: false };
const at = (arms, code, now, dryer = true) => arms.look(code, { now, dryer });

test('the whole arm cleaning, as a Mera Comfort reports it: 3, 2, 0', () => {
  const arms = new ArmSteps();
  assert.deepEqual(at(arms, 0, 0), NOTHING);
  arms.pressed('arm_start', 0, 1000);
  assert.deepEqual(at(arms, 0, 1500), { ...NOTHING, moving: true });
  assert.deepEqual(at(arms, 3, 3000), { ...NOTHING, step: 'swap' });
  arms.pressed('arm_next', 3, 60000);
  assert.equal(at(arms, 3, 60500).moving, true);
  assert.deepEqual(at(arms, 2, 62000), { ...NOTHING, step: 'dryer_in' });
  arms.pressed('arm_next', 2, 90000);
  assert.equal(at(arms, 2, 90500).moving, true);
  assert.deepEqual(at(arms, 0, 93000), { ...NOTHING, finished: true });
  assert.deepEqual(at(arms, 0, 94000), { ...NOTHING, finished: true });
  assert.deepEqual(at(arms, 0, 93000 + FINISHED_MS), NOTHING);
  arms.pressed('arm_start', 0, 1e7);
  assert.equal(at(arms, 0, 1e7 + 100).finished, false, 'a new start clears the message');
});

test('a cleaning that is due is not taken for one under way', () => {
  assert.deepEqual(at(new ArmSteps(), 3, 0), NOTHING);
  assert.deepEqual(at(new ArmSteps(), 2, 0), NOTHING);
  const arms = new ArmSteps();
  arms.pressed('arm_start', 0, 0);
  at(arms, 3, 1000); at(arms, 0, 2000);
  assert.deepEqual(at(arms, 3, 3000), NOTHING, 'after the end it only says that one is due');
  assert.deepEqual(at(arms, 0, 4000), NOTHING);
});

test('a press that changes nothing is believed again after a while, and never reported as finished', () => {
  const arms = new ArmSteps();
  arms.pressed('arm_start', 0, 0);
  assert.equal(at(arms, 0, SETTLE_MS - 1).moving, true);
  assert.deepEqual(at(arms, 0, SETTLE_MS), NOTHING);
  const due = new ArmSteps();
  due.pressed('arm_start', 3, 0);
  assert.equal(at(due, 3, 100).moving, true);
  assert.equal(at(due, 3, SETTLE_MS).step, 'swap');
});

test('no answer is no news, and after an hour nobody knows', () => {
  const arms = new ArmSteps();
  arms.pressed('arm_start', 0, 0);
  at(arms, 3, 1000);
  assert.deepEqual(at(arms, null, 2000), NOTHING);
  assert.equal(at(arms, 3, 3000).step, 'swap');
  assert.deepEqual(at(arms, 3, OPEN_MS), NOTHING);
});

test('a toilet without a dryer arm has nothing to swap', () => {
  for (const code of [1, 3]) {
    const arms = new ArmSteps();
    arms.pressed('arm_start', 0, 0);
    assert.equal(at(arms, code, 1000, false).step, 'shower_in');
    arms.pressed('arm_next', code, 2000);
    assert.equal(at(arms, 0, 3000, false).finished, true);
  }
});
