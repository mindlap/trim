// Fixed-window rate limiter.

import { RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS } from '../config.js';

const hits = new Map();

export function rateLimit(key) {
  const now = Date.now();
  const rec = hits.get(key) || { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
  if (now > rec.resetAt) {
    rec.count = 0;
    rec.resetAt = now + RATE_LIMIT_WINDOW_MS;
  }
  rec.count++;
  hits.set(key, rec);
  return rec.count <= RATE_LIMIT_MAX;
}

export function _reset() {
  hits.clear();
}
