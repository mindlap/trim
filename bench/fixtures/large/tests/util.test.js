import { test } from 'node:test';
import assert from 'node:assert';
import { PHONE_REGEX, isEmail, isNonEmpty } from '../src/util/validators.js';
import { parseISO, toISO, formatHuman } from '../src/util/dates.js';

test('phone regex accepts typical formats', () => {
  assert.ok(PHONE_REGEX.test('(555) 123-4567'));
  assert.ok(PHONE_REGEX.test('+1 555 1234567'));
});

test('email validation', () => {
  assert.ok(isEmail('a@b.co'));
  assert.ok(!isEmail('no-at-sign'));
});

test('isNonEmpty', () => {
  assert.ok(isNonEmpty('x'));
  assert.ok(!isNonEmpty('   '));
});

test('dates roundtrip', () => {
  const d = parseISO('2026-04-22T12:00:00.000Z');
  assert.strictEqual(toISO(d), '2026-04-22T12:00:00.000Z');
  assert.ok(typeof formatHuman(d) === 'string');
});
