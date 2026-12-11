// LRU cache with TTL support.
// Task C1: implement single-flight getOrLoad(key, loader, ttlMs).

export class LruTtlCache {
  constructor(maxEntries = 100) {
    this.maxEntries = Math.max(1, maxEntries);
    this.store = new Map();
  }

  get(key, nowMs = Date.now()) {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= nowMs) {
      this.store.delete(key);
      return undefined;
    }
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key, value, ttlMs, nowMs = Date.now()) {
    if (ttlMs <= 0) return;
    if (this.store.has(key)) this.store.delete(key);
    this.store.set(key, { value, expiresAt: nowMs + ttlMs });
    while (this.store.size > this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      this.store.delete(oldestKey);
    }
  }

  async getOrLoad(_key, _loader, _ttlMs) {
    throw new Error("Not implemented");
  }
}
