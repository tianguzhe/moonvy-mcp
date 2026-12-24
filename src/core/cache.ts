/** 带 TTL 和容量上限的内存缓存，超出容量时淘汰最久未使用的条目。 */
export interface TtlCache<K, V> {
  get: (key: K) => V | undefined;
  set: (key: K, value: V) => void;
  has: (key: K) => boolean;
  delete: (key: K) => boolean;
  clear: () => void;
  readonly size: number;
}

export interface TtlCacheOptions {
  ttlMs: number;
  maxEntries?: number;
  now?: () => number;
}

interface Entry<V> {
  value: V;
  /** 写入时间戳。 */
  loadedAt: number;
}

export const createTtlCache = <K, V>({
  ttlMs,
  maxEntries = Number.POSITIVE_INFINITY,
  now = Date.now,
}: TtlCacheOptions): TtlCache<K, V> => {
  const entries = new Map<K, Entry<V>>();
  const isExpired = (entry: Entry<V>): boolean => now() - entry.loadedAt >= ttlMs;
  const purgeExpired = (): void => {
    for (const [key, entry] of entries) {
      if (isExpired(entry)) entries.delete(key);
    }
  };

  const get = (key: K): V | undefined => {
    const entry = entries.get(key);
    if (!entry) return undefined;
    if (isExpired(entry)) {
      entries.delete(key);
      return undefined;
    }
    // Map 按插入顺序迭代，重新插入即标记为最近使用。
    entries.delete(key);
    entries.set(key, entry);
    return entry.value;
  };

  const set = (key: K, value: V): void => {
    entries.delete(key);
    entries.set(key, { value, loadedAt: now() });
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next();
      if (oldest.done) break;
      entries.delete(oldest.value);
    }
  };

  return {
    get,
    set,
    has: (key) => get(key) !== undefined,
    delete: (key) => entries.delete(key),
    clear: () => entries.clear(),
    get size() {
      purgeExpired();
      return entries.size;
    },
  };
};
