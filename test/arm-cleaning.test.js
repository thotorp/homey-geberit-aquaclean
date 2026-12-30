'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const arm = require('../lib/arm-cleaning');

test('the date is noted when the counter goes up, not at the first reading', () => {
  let s = arm.counted({}, 6, '2026-12-25');
  assert.deepEqual(s, { count: 6, since: '2026-12-25', checked: '2026-12-25' });
  assert.deepEqual(arm.counted({ count: 6 }, 6, '2026-12-25'), s);
  assert.equal(arm.counted(s, 6, '2026-12-26'), s);
  for (const none of [null, NaN, undefined, -1]) assert.equal(arm.counted(s, none, '2026-12-26'), s);
  s = arm.counted(s, 7, '2026-12-26');
  assert.deepEqual(s, { count: 7, date: '2026-12-26', checked: '2026-12-26' });
});

test('one bad low reading is no cleaning; a real reset counts on from there', () => {
  const s = { count: 7, date: '2026-12-01', checked: '2026-12-20' };
  const low = arm.counted(s, 0, '2026-12-26');
  assert.equal(low.date, '2026-12-01');
  assert.deepEqual(arm.counted(low, 7, '2026-12-26'), s);
  assert.equal(arm.counted(low, 1, '2026-12-27').date, '2026-12-27');
});

test('another toilet has no date; the same one keeps its own', () => {
  const s = { count: 7, date: '2026-12-01', checked: '2026-12-20', unsure: true };
  assert.deepEqual(arm.counted(s, 7, '2026-12-26'), { count: 7, date: '2026-12-01', checked: '2026-12-20' });
  assert.deepEqual(arm.counted(s, 9, '2026-12-26'), { count: 9, since: '2026-12-26', checked: '2026-12-26' });
});

test('days, weeks and calendar months, due again each time they have passed', () => {
  assert.equal(arm.later('2026-12-26', 1, 'weeks'), '2027-01-02');
  assert.equal(arm.later('2027-01-31', 1, 'months'), '2027-02-28');
  assert.equal(arm.later('2026-12-31', 14, 'months'), '2028-02-29');
  const due = (from, to) => arm.isDue({ last: '2026-12-26', from, to }, 1, 'weeks');
  assert.deepEqual([due('2026-12-31', '2027-01-01'), due('2027-01-01', '2027-01-02'), due('2027-01-02', '2027-01-03')], [false, true, false]);
  assert.equal(due('2026-12-30', '2027-01-09'), true, 'Homey was off on the day itself');
  assert.equal(due('2027-01-08', '2027-01-09'), true, 'still not cleaned a week later');
  const run = (weeks) => Array.from({ length: 80 }, (_, i) => i).filter((i) => arm.isDue({ last: '2026-12-26', from: arm.later('2026-12-26', i, 'days'), to: arm.later('2026-12-26', i + 1, 'days') }, weeks, 'weeks')).map((i) => i + 1);
  assert.deepEqual(run(4), [28, 56]);
  assert.deepEqual(run(8), [56]);
  assert.equal(arm.isDue({ last: '2026-12-26', from: '2026-12-26', to: '2027-01-09' }, 1, 'years'), false);
});
