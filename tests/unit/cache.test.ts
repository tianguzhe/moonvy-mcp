import { describe, expect, it, vi } from "vitest";

import { createTtlCache } from "../../src/core/cache";

describe("createTtlCache", () => {
  it("stores and retrieves values", () => {
    const cache = createTtlCache<string, number>({ ttlMs: 1000 });
    expect(cache.get("a")).toBeUndefined();
    cache.set("a", 1);
    expect(cache.get("a")).toBe(1);
    expect(cache.has("a")).toBe(true);
    expect(cache.size).toBe(1);
  });

  it("expires entries after the TTL", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const cache = createTtlCache<string, number>({ ttlMs: 1000 });
      cache.set("a", 1);
      vi.setSystemTime(999);
      expect(cache.get("a")).toBe(1);
      vi.setSystemTime(1000);
      expect(cache.get("a")).toBeUndefined();
      expect(cache.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("evicts the least recently used entry beyond maxEntries", () => {
    let now = 0;
    const cache = createTtlCache<string, number>({ ttlMs: 1000, maxEntries: 2, now: () => now });
    cache.set("a", 1);
    now = 1;
    cache.set("b", 2);
    now = 2;
    expect(cache.get("a")).toBe(1); // touch "a": "b" becomes the oldest
    now = 3;
    cache.set("c", 3);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe(1);
    expect(cache.get("c")).toBe(3);
  });

  it("deletes and clears entries", () => {
    const cache = createTtlCache<string, number>({ ttlMs: 1000 });
    cache.set("a", 1);
    cache.set("b", 2);
    expect(cache.delete("a")).toBe(true);
    expect(cache.delete("a")).toBe(false);
    expect(cache.size).toBe(1);
    cache.clear();
    expect(cache.size).toBe(0);
  });
});
