import { test } from 'node:test';
import assert from 'node:assert';
import * as repository from '../src/cache/repository.js';

test('profile lookup is renamed to fetchProfile only', () => {
  assert.strictEqual(typeof repository.fetchProfile, 'function');
  assert.strictEqual('getProfile' in repository, false);
});

test('fetchProfile preserves profile fetch behavior', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return {
      ok: true,
      json: async () => ({ id: 'user-123', name: 'Ada' }),
    };
  };

  try {
    const profile = await repository.fetchProfile('user-123');
    assert.deepStrictEqual(profile, { id: 'user-123', name: 'Ada' });
    assert.strictEqual(calls.length, 1);
    assert.ok(calls[0].endsWith('/profile/user-123'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
