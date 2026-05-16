import { test } from 'node:test';
import assert from 'node:assert';
import { TTLCache } from '../src/cache/ttl.js';

test('TTLCache basic set/get', () => {
  const c = new TTLCache(1000);
  c.set('a', 1);
  assert.strictEqual(c.get('a'), 1);
});

test('TTLCache returns undefined for missing keys', () => {
  const c = new TTLCache(1000);
  assert.strictEqual(c.get('missing'), undefined);
});
