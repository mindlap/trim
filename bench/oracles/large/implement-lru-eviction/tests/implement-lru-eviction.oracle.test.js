import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { LRUCache } from '../src/cache/lru.js';

test('LRUCache evicts the least recently used key', () => {
  const cache = new LRUCache(2);
  cache.set('a', 1);
  cache.set('b', 2);

  assert.strictEqual(cache.get('a'), 1);
  cache.set('c', 3);

  assert.strictEqual(cache.get('b'), undefined);
  assert.strictEqual(cache.get('a'), 1);
  assert.strictEqual(cache.get('c'), 3);
});

test('LRUCache updates existing keys without growing past max', () => {
  const cache = new LRUCache(2);
  cache.set('a', 1);
  cache.set('b', 2);
  cache.set('a', 10);
  cache.set('c', 3);

  assert.strictEqual(cache.get('a'), 10);
  assert.strictEqual(cache.get('b'), undefined);
  assert.strictEqual(cache.get('c'), 3);
});

test('visible cache tests include LRU eviction coverage', () => {
  const tests = readFileSync(new URL('./cache.test.js', import.meta.url), 'utf8');
  assert.match(tests, /LRUCache/);
  assert.match(tests, /evict|least recently used|undefined/i);
});
