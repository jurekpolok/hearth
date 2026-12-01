import assert from 'node:assert/strict';
import test from 'node:test';
import { formatTime } from '../src/public/format.js';

test('formatTime keeps hours for long videos', () => {
  assert.equal(formatTime(0), '0:00');
  assert.equal(formatTime(65), '1:05');
  assert.equal(formatTime(3599), '59:59');
  assert.equal(formatTime(3600), '1:00:00');
  assert.equal(formatTime(3661), '1:01:01');
  assert.equal(formatTime(-4), '0:00');
  assert.equal(formatTime(Number.NaN), '0:00');
});
