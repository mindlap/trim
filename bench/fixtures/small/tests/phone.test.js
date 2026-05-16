import { test } from 'node:test';
import assert from 'node:assert';
import { PHONE_REGEX } from '../src/constants.js';

test('digits with separators pass', () => {
  assert.ok(PHONE_REGEX.test('(555) 123-4567'));
  assert.ok(PHONE_REGEX.test('+1 555 1234567'));
});

test('letters fail', () => {
  assert.ok(!PHONE_REGEX.test('abcdefg'));
});
