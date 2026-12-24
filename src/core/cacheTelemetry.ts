/** 缓存桶的运行时遥测，不包含缓存内容。 */
export interface CacheBucketStats {
  entries: number;
  hits: number;
  misses: number;
  hitRate: number | null;
  inflightDedupes: number;
  requests: number;
  errors: number;
  averageLatencyMs: number | null;
  lastLatencyMs: number | null;
  lastActivityAt: string | null;
}

interface Metrics {
  hits: number;
  misses: number;
  inflightDedupes: number;
  requests: number;
  errors: number;
  totalLatencyMs: number;
  lastLatencyMs: number | null;
  lastActivityAt: string | null;
}

export interface CacheTelemetry {
  recordHit: () => void;
  recordMiss: () => void;
  recordInflightDedupe: () => void;
  startRequest: () => number;
  finishRequest: (startedAt: number, failed: boolean) => void;
  snapshot: (entries: number) => CacheBucketStats;
}

/** 创建可注入时钟的缓存遥测，方便生产统计和确定性测试共用一套逻辑。 */
export const createCacheTelemetry = (now: () => number = Date.now): CacheTelemetry => {
  const metrics: Metrics = {
    hits: 0,
    misses: 0,
    inflightDedupes: 0,
    requests: 0,
    errors: 0,
    totalLatencyMs: 0,
    lastLatencyMs: null,
    lastActivityAt: null,
  };

  return {
    recordHit: () => {
      metrics.hits += 1;
    },
    recordMiss: () => {
      metrics.misses += 1;
    },
    recordInflightDedupe: () => {
      metrics.inflightDedupes += 1;
    },
    startRequest: () => {
      const startedAt = now();
      metrics.requests += 1;
      metrics.lastActivityAt = new Date(startedAt).toISOString();
      return startedAt;
    },
    finishRequest: (startedAt, failed) => {
      const duration = Math.max(0, now() - startedAt);
      metrics.totalLatencyMs += duration;
      metrics.lastLatencyMs = duration;
      if (failed) metrics.errors += 1;
    },
    snapshot: (entries) => {
      const samples = metrics.hits + metrics.misses;
      return {
        entries,
        hits: metrics.hits,
        misses: metrics.misses,
        hitRate: samples === 0 ? null : Number((metrics.hits / samples).toFixed(4)),
        inflightDedupes: metrics.inflightDedupes,
        requests: metrics.requests,
        errors: metrics.errors,
        averageLatencyMs:
          metrics.requests === 0
            ? null
            : Number((metrics.totalLatencyMs / metrics.requests).toFixed(2)),
        lastLatencyMs: metrics.lastLatencyMs,
        lastActivityAt: metrics.lastActivityAt,
      };
    },
  };
};
