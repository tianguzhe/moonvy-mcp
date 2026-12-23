import { tool } from "./response";
import { designUrlSchema, listingLimitSchema, maxApiPagesSchema } from "./schemas";
import type { ToolModule } from "./types";

/** `moonvy_parse_url`、`moonvy_list_pages`：项目导航。 */
export const registerProjectTools: ToolModule = (server, { client }) => {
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
    "moonvy_list_pages",
    {
      title: "List Moonvy project pages",
      description:
        "List folders and design files below a Moonvy project or directory URL. Call this first when only a project URL is known, then pick a design file URL for the other tools.",
      inputSchema: {
        url: designUrlSchema,
        limit: listingLimitSchema,
        maxApiPages: maxApiPagesSchema,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(async ({ url, limit, maxApiPages }) =>
      client.listProjectNodes(url, { limit, maxApiPages }),
    ),
  );
};
