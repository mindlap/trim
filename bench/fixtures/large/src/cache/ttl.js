// TTLCache with a single `onExpire` callback slot.
// Prompt 11 converts this to a multi-listener subscribe pattern.

export class TTLCache {
  constructor(ttlMs) {
    this.ttlMs = ttlMs;
    this.map = new Map();
    this.onExpire = null; // single callback, replaced on reassignment
  }

  set(key, value) {
    this.map.set(key, { value, expiresAt: Date.now() + this.ttlMs });
    setTimeout(() => {
      const rec = this.map.get(key);
      if (!rec || rec.expiresAt > Date.now()) return;
      this.map.delete(key);
      if (this.onExpire) this.onExpire(key);
    }, this.ttlMs).unref?.();
  }

  get(key) {
    const rec = this.map.get(key);
    if (!rec) return undefined;
    if (rec.expiresAt <= Date.now()) { this.map.delete(key); return undefined; }
    return rec.value;
  }

  has(key) {
    return this.get(key) !== undefined;
  }
}
