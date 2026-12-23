import { tool } from "./response";
import type { ToolModule } from "./types";

/** `moonvy_clear_cache`：清空设计稿缓存。 */
export const registerCacheTools: ToolModule = (server, { client }) => {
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
