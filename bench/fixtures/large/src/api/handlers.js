import { fetchJson } from '../util/fetchJson.js';
import { formatHuman } from '../util/dates.js';
import { hasPermission } from '../auth/permissions.js';

// NOTE: handlers currently use bare `throw new Error(...)` and inline
// `hasPermission` checks. Prompts 9 and 10 refactor them.

export async function getUser(req) {
  if (!hasPermission(req.user, 'user:read')) {
    throw new Error('forbidden: user:read required');
  }
  const data = await fetchJson(`/users/${req.params.id}`);
  return { ...data, lastSeenHuman: formatHuman(data.lastSeen) };
}

export async function submitForm(req) {
  if (!hasPermission(req.user, 'form:write')) {
    throw new Error('forbidden: form:write required');
  }
  if (!req.body) throw new Error('body required');
  return fetchJson('/submit', {
    method: 'POST',
    body: JSON.stringify(req.body),
  });
}

export async function deleteUser(req) {
  if (!hasPermission(req.user, 'user:delete')) {
    throw new Error('forbidden: user:delete required');
  }
  return fetchJson(`/users/${req.params.id}`, { method: 'DELETE' });
}
