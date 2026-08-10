import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { parseToken, signToken } from '../src/auth/tokens.js';

test('parseToken returns null for an empty token', () => {
  assert.strictEqual(parseToken(''), null);
});

test('parseToken keeps accepting signed JWT-ish tokens', () => {
  const parsed = parseToken(signToken({ sub: 'x' }));
  assert.ok(parsed);
  assert.strictEqual(parsed.valid, true);
  assert.strictEqual(parsed.parts.length, 3);
});

test('visible auth tests include the empty-token regression case', () => {
  const tests = readFileSync(new URL('./auth.test.js', import.meta.url), 'utf8');
  assert.match(tests, /parseToken\(['"`]['"`]\)/);
  assert.match(tests, /null/);
});
