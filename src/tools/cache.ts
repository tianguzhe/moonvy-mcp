import { tool } from "./response";
import type { ToolModule } from "./types";

/** `moonvy_clear_cache`：清空设计稿缓存。 */
export const registerCacheTools: ToolModule = (server, { client }) => {
  server.registerTool(
    "moonvy_cache_stats",
    {
      title: "Get Moonvy cache statistics",
      description:
        "Return current in-memory design and directory cache entries plus cumulative hits, misses and concurrent request deduplication counts since server start. No design data or credentials are returned.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    tool(async () => client.getCacheStats()),
  );

  server.registerTool(
    "moonvy_clear_cache",
    {
      title: "Clear Moonvy genome cache",
      description:
        "Clear the in-memory design cache. Call it when a design changed in Moonvy and must be fetched again.",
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
      return { cleared: true };
    }),
  );
};
