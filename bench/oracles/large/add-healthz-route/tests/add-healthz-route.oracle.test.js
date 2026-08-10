import { test } from 'node:test';
import assert from 'node:assert';
import { routes } from '../routes.js';
import * as handlers from '../src/api/handlers.js';

test('healthz handler returns an ok payload', async () => {
  assert.strictEqual(typeof handlers.healthz, 'function');
  assert.deepStrictEqual(await handlers.healthz({}), { ok: true });
});

test('GET /healthz route is wired to the healthz handler', () => {
  const route = routes.find((entry) => entry.method === 'GET' && entry.path === '/healthz');
  assert.ok(route);
  assert.strictEqual(route.handler, handlers.healthz);
});
