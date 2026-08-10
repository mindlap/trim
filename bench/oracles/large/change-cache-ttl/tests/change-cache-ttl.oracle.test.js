import { test } from 'node:test';
import assert from 'node:assert';
import { DEFAULT_CACHE_TTL_MS } from '../src/config.js';

test('default cache ttl is five minutes', () => {
  assert.strictEqual(DEFAULT_CACHE_TTL_MS, 300_000);
});
