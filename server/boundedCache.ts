export interface BoundedTtlCacheOptions {
  maxEntries?: number;
  defaultTtlMs?: number;
}

export class BoundedTtlCache<K = string, V = unknown> {
  private readonly maxEntries: number;
  private readonly defaultTtlMs: number;
  private readonly store = new Map<K, { value: V; expiresAt: number }>();

  constructor(optionsOrMaxEntries: BoundedTtlCacheOptions | number = {}, ttlMs = 15 * 60 * 1000) {
    if (typeof optionsOrMaxEntries === 'number') {
      this.maxEntries = optionsOrMaxEntries;
      this.defaultTtlMs = ttlMs;
    } else {
      this.maxEntries = optionsOrMaxEntries.maxEntries ?? 250;
      this.defaultTtlMs = optionsOrMaxEntries.defaultTtlMs ?? ttlMs;
    }
  }

  public get(key: K, now = Date.now()): V | undefined {
    const entry = this.store.get(key);
    if (!entry) {
      return undefined;
    }
    if (now >= entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  public set(key: K, value: V, customTtlMs?: number, now = Date.now()): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    const effectiveTtl = typeof customTtlMs === 'number' && customTtlMs > 0 ? customTtlMs : this.defaultTtlMs;
    this.store.set(key, {
      value,
      expiresAt: now + effectiveTtl,
    });
  }

  public clear(): void {
    this.store.clear();
  }
}
