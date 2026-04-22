// BUG (prompt 13): two concurrent getProfile(id) calls both trigger a fetch.

import { fetchJson } from '../util/fetchJson.js';
import { TTLCache } from './ttl.js';
import { DEFAULT_CACHE_TTL_MS } from '../config.js';

const profiles = new TTLCache(DEFAULT_CACHE_TTL_MS);

export async function getProfile(id) {
  const hit = profiles.get(id);
  if (hit) return hit;
  const data = await fetchJson(`/profile/${id}`);
  profiles.set(id, data);
  return data;
}

export async function listUsers() {
  return fetchJson('/users');
}

export function invalidateProfile(id) {
  profiles.map.delete(id);
}
