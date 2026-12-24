import { tool } from "./response";
import { designUrlSchema } from "./schemas";
import type { ToolModule } from "./types";

/** 排查问题用的工具，仅在 `MOONVY_DEBUG=1` 时提供，平时不占用模型上下文。 */
export const registerDebugTools: ToolModule = (
  server,
  { client, assetCache, assetInflight, debug },
) => {
  if (!debug) return;
  server.registerTool(
    "moonvy_parse_url",
    {
      title: "Parse Moonvy URL",
      description:
        "Validate a Moonvy URL and return its project, directory and file IDs. Does not require authentication.",
      inputSchema: { url: designUrlSchema },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    tool(async ({ url }) => client.parseUrl(url)),
  );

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
