// Tiny in-memory cache keyed 'profile:<id>'.

const cache = new Map();
const ttlMs = 60_000;

export async function loadProfile(id) {
  const key = `profile:${id}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = { id, fetchedAt: Date.now(), name: `profile-${id}` };
  cache.set(key, { value, expires: Date.now() + ttlMs });
  return value;
}

export function invalidate() {
  cache.clear();
}
