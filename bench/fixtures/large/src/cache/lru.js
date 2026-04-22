// LRUCache stub. Prompt 15 implements it.
//
// Required API:
//   new LRUCache(max)
//   cache.get(key)                  → value | undefined (counts as access)
//   cache.set(key, value)           → evicts least-recently-used when size > max
//
// See tests/cache.test.js for the test skeleton.

export class LRUCache {
  constructor(max) {
    this.max = max;
    // TODO: implement with access-order eviction.
  }
}
