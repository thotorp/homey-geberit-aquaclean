'use strict';

// The toilet's raw status text (lib/bridge-status.js). The texts are the ones the test
// bridge sent on the first hardware run (2026-12-22, a Mera Comfort on firmware
// 1.38.0-test3), copied from the recorded event stream.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  SEATED_INDEX, LIGHT_INDEX, parseRawStatus, statusValue, seatedOf, lightReported,
} = require('../lib/bridge-status');

const IDLE = '0:0 1:0 2:0 3:0 4:0 5:0 6:0 7:0 8:-1 9:-1 10:-1 11:0';
const SEATED = '0:1 1:0 2:0 3:0 4:0 5:0 6:0 7:0 8:-1 9:-1 10:-1 11:0';
const SHOWER = '0:1 1:1 2:0 3:0 4:0 5:0 6:0 7:0 8:-1 9:-1 10:-1 11:0';
const LADY = '0:1 1:0 2:1 3:0 4:0 5:0 6:0 7:0 8:-1 9:-1 10:-1 11:0';
// 19:30:42 in the log: a fault code in status 6, nobody seated.
const FAULT = '0:0 1:0 2:0 3:0 4:0 5:0 6:1288 7:0 8:-1 9:-1 10:-1 11:0';

test('the raw status is twelve index:value pairs, and -1 is a value like any other', () => {
  const idle = parseRawStatus(IDLE);
  assert.equal(idle.size, 12);
  assert.deepEqual([...idle.keys()], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual([8, 9, 10].map((i) => idle.get(i)), [-1, -1, -1]);
  assert.equal(parseRawStatus(FAULT).get(6), 1288);
  assert.equal(parseRawStatus(SHOWER).get(1), 1);
  assert.equal(parseRawStatus(LADY).get(2), 1);
  // Stray whitespace around it is not the firmware's, but harmless.
  assert.deepEqual([...parseRawStatus(`  ${SEATED}\n`)], [...parseRawStatus(SEATED)]);
  // Fewer values (another model, another firmware) are what they are.
  assert.deepEqual([...parseRawStatus('0:1 9:0')], [[0, 1], [9, 0]]);
});

test('anything that is not a raw status is no status at all', () => {
  // The sensor's state right after a restart of the bridge was the empty text (19:56:10).
  for (const nothing of ['', '   ', null, undefined, 12, {}, [], true]) assert.equal(parseRawStatus(nothing), null, String(nothing));
  for (const bad of ['unknown', '0:0 1', '0:0,1:0', '0=0 1=0', 'a:1', '0:x', '0:1.5', '0:1 1:', '-1:0', '0:1 ok']) {
    assert.equal(parseRawStatus(bad), null, bad);
  }
  // Not a list that long: some other text of digits and colons.
  assert.equal(parseRawStatus(Array.from({ length: 65 }, (_, i) => `${i}:0`).join(' ')), null);
});

test('index 0 says whether someone is seated, and -1 or nothing says nothing', () => {
  assert.equal(SEATED_INDEX, 0);
  assert.equal(seatedOf(parseRawStatus(IDLE)), false);
  assert.equal(seatedOf(parseRawStatus(FAULT)), false);
  for (const text of [SEATED, SHOWER, LADY]) assert.equal(seatedOf(parseRawStatus(text)), true, text);
  // A toilet without user detection does not report the seat.
  assert.equal(seatedOf(parseRawStatus('0:-1 1:0 2:0')), null);
  assert.equal(seatedOf(parseRawStatus('1:0 2:0')), null, 'no index 0');
  for (const nothing of [null, undefined, parseRawStatus(''), 'text', new Set([0])]) assert.equal(seatedOf(nothing), null);
});

test('index 9 says whether the toilet reports its orientation light', () => {
  assert.equal(LIGHT_INDEX, 9);
  // The Mera Comfort of the first hardware run: never.
  for (const text of [IDLE, SEATED, FAULT]) assert.equal(lightReported(parseRawStatus(text)), false, text);
  assert.equal(lightReported(parseRawStatus('0:0 9:0')), true, 'reported, and off');
  assert.equal(lightReported(parseRawStatus('0:0 9:1')), true, 'reported, and lit');
  assert.equal(lightReported(parseRawStatus('0:0 1:0')), null, 'no index 9: nothing is known');
  assert.equal(lightReported(null), null);
});

test('statusValue reads one index and never throws', () => {
  const status = parseRawStatus(FAULT);
  assert.equal(statusValue(status, 6), 1288);
  assert.equal(statusValue(status, 12), undefined);
  for (const nothing of [null, undefined, {}, 'text']) assert.equal(statusValue(nothing, 0), undefined);
});
