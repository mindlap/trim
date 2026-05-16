import { normalize } from './util.js';
import { loadProfile, invalidate } from './repository.js';

export async function submitForm(data) {
  const title = normalize(data?.title);
  if (!title) throw new Error('title required');
  return { ok: true, title };
}

export async function getProfile(id) {
  if (!id) throw new Error('id required');
  return loadProfile(id);
}

export async function listUsers(opts = {}) {
  const limit = opts.limit ?? 25;
  const out = [];
  for (let i = 0; i < limit; i++) out.push({ id: `u${i}`, name: `user-${i}` });
  return out;
}

export async function deleteUser(id) {
  if (!id) throw new Error('id required');
  invalidate();
  return { id, deleted: true };
}
