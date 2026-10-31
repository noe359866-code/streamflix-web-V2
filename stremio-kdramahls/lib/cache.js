'use strict';

/** Caché en memoria con TTL y tamaño acotado. */
class Cache {
  constructor(ttlMs, max = 500) {
    this.ttl = ttlMs;
    this.max = max;
    this.map = new Map(); // k -> { at, v }
  }

  get(k) {
    const e = this.map.get(k);
    if (!e) return undefined;
    if (Date.now() - e.at > this.ttl) {
      this.map.delete(k);
      return undefined;
    }
    return e.v;
  }

  set(k, v) {
    if (this.map.size >= this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(k, { at: Date.now(), v });
    return v;
  }

  async getOrSet(k, fn) {
    const hit = this.get(k);
    if (hit !== undefined) return hit;
    const v = await fn();
    // No cachear vacíos (puede ser un fallo temporal)
    if (v === undefined || v === null) return v;
    if (Array.isArray(v) && v.length === 0) return v;
    return this.set(k, v);
  }

  clear() {
    this.map.clear();
  }
}

module.exports = { Cache };
