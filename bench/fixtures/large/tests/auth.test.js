import { test } from 'node:test';
import assert from 'node:assert';
import { parseToken, signToken } from '../src/auth/tokens.js';
import { hasPermission } from '../src/auth/permissions.js';

test('valid JWT-ish token has three parts', () => {
  const r = parseToken('a.b.c');
  assert.ok(r.valid);
  assert.strictEqual(r.parts.length, 3);
});

test('signToken returns three dotted parts', () => {
  const t = signToken({ sub: 'x' });
  assert.strictEqual(t.split('.').length, 3);
});

test('hasPermission checks list', () => {
  assert.ok(hasPermission({ perms: ['r', 'w'] }, 'r'));
  assert.ok(!hasPermission({ perms: [] }, 'r'));
  assert.ok(!hasPermission(null, 'r'));
});
