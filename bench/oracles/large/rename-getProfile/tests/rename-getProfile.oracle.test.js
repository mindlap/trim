import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as repository from '../src/cache/repository.js';

test('profile lookup is renamed to fetchProfile only', () => {
  assert.strictEqual(typeof repository.fetchProfile, 'function');
  assert.strictEqual('getProfile' in repository, false);
});

test('source no longer defines or references getProfile', () => {
  const source = readFileSync(new URL('../src/cache/repository.js', import.meta.url), 'utf8');
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /\bgetProfile\b/);
  assert.match(code, /\bfetchProfile\b/);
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
