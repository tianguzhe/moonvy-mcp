import { tool } from "./response";
import type { ToolModule } from "./types";

/** `moonvy_clear_cache`：清空设计稿缓存。 */
export const registerCacheTools: ToolModule = (server, { client, assetCache, assetInflight }) => {
  server.registerTool(
    "moonvy_cache_stats",
    {
      title: "Get Moonvy cache statistics",
      description:
        "Return current in-memory design, directory and asset cache entries plus cumulative hits, misses, concurrent request deduplication, errors and latency since server start. No design data or credentials are returned.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    tool(async () => ({ ...client.getCacheStats(), asset: assetCache.stats() })),
  );

  server.registerTool(
    "moonvy_clear_cache",
    {
      title: "Clear Moonvy runtime caches",
      description:
        "Clear the in-memory design, directory and asset caches. Rarely needed: re-uploaded designs are detected within seconds. Call it when a folder listing (cached for 30 seconds) or a design still looks outdated.",
      inputSchema: {},
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    tool(async () => {
      client.clearCache();
      assetCache.clear();
      assetInflight.clear();
      return { cleared: true };
    }),
  );
};
