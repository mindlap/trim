// Request pipeline: authMiddleware → rateLimitMiddleware → handler.

import { rateLimit } from './rate-limit.js';

export function authMiddleware(req, _res, next) {
  // Toy auth: every request gets a stub user with a couple of perms.
  req.user = { id: 'u1', perms: ['user:read', 'form:write'] };
  return next();
}

export function rateLimitMiddleware(req, _res, next) {
  if (!rateLimit(req.ip || 'unknown')) {
    throw new Error('429: too many requests');
  }
  return next();
}

export function errorMiddleware(err, _req, res) {
  res.status = err.code === 'NOT_FOUND' ? 404 : 500;
  res.body = { error: err.message };
  return res;
}
