// Permission check used by every API handler.

export function hasPermission(user, perm) {
  if (!user || !Array.isArray(user.perms)) return false;
  return user.perms.includes(perm);
}
