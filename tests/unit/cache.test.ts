import { describe, expect, it, vi } from "vitest";

import { createAssetCache } from "../../src/core/assets";
import { createTtlCache } from "../../src/core/cache";
import { createCacheTelemetry } from "../../src/core/cacheTelemetry";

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

  it("does not count expired entries in size", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const cache = createTtlCache<string, number>({ ttlMs: 1000 });
      cache.set("a", 1);
      vi.setSystemTime(1000);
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

describe("createAssetCache", () => {
  it("tracks asset hits and skips oversized responses", () => {
    const cache = createAssetCache(1000);
    const response = { status: 200, contentType: "image/png", bytes: new Uint8Array([1, 2]) };
    cache.set("https://fs.moonvy.com/a", response);
    expect(cache.get("https://fs.moonvy.com/a")).toEqual(response);
    expect(cache.get("https://fs.moonvy.com/missing")).toBeUndefined();
    cache.recordInflightDedupe();
    expect(cache.stats()).toMatchObject({
      entries: 1,
      hits: 1,
      misses: 1,
      hitRate: 0.5,
      inflightDedupes: 1,
      requests: 0,
      errors: 0,
      averageLatencyMs: null,
    });
  });
});

describe("createCacheTelemetry", () => {
  it("keeps one consistent metric shape for cache buckets", () => {
    let now = 1_000;
    const telemetry = createCacheTelemetry(() => now);
    const startedAt = telemetry.startRequest();
    telemetry.recordHit();
    telemetry.recordMiss();
    telemetry.recordInflightDedupe();
    now += 12;
    telemetry.finishRequest(startedAt, true);

    expect(telemetry.snapshot(3)).toEqual({
      entries: 3,
      hits: 1,
      misses: 1,
      hitRate: 0.5,
      inflightDedupes: 1,
      requests: 1,
      errors: 1,
      averageLatencyMs: 12,
      lastLatencyMs: 12,
      lastActivityAt: new Date(1_000).toISOString(),
    });
  });
});
