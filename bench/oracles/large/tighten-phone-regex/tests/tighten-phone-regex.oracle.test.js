import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { PHONE_REGEX } from '../src/util/validators.js';

test('phone regex still accepts common valid phone formats', () => {
  assert.ok(PHONE_REGEX.test('(555) 123-4567'));
  assert.ok(PHONE_REGEX.test('+1 555 1234567'));
});

test('phone regex requires at least seven digits', () => {
  assert.strictEqual(PHONE_REGEX.test('()()()()'), false);
  assert.strictEqual(PHONE_REGEX.test('(12) 34-56'), false);
  assert.strictEqual(PHONE_REGEX.test('(123) 456-7'), true);
});

test('visible util tests include the all-parens regression case', () => {
  const tests = readFileSync(new URL('./util.test.js', import.meta.url), 'utf8');
  assert.match(tests, /PHONE_REGEX\.test\(['"`][()\s]+['"`]\)/);
  assert.match(tests, /strictEqual|ok/);
});
