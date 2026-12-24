import { z } from "zod";

import { RESPONSE_CHARS } from "../constants";
import { suggestCodeMap, writeCodeMap } from "../core/codeMap";
import { trimLists } from "./budget";
import { loadDesign } from "./load";
import { tool } from "./response";
import { designUrlSchema, frameIdSchema, scopeNodeIdSchema, workspaceDirSchema } from "./schemas";
import type { ToolModule } from "./types";

/** `moonvy_map_code`：把设计稿的组件和样式名对应到项目代码。 */
export const registerCodeMapTools: ToolModule = (server, context) => {
  server.registerTool(
    "moonvy_map_code",
    {
      title: "Map Moonvy components and tokens to code",
      description:
        "Connect design components and named styles or variables to existing project code, so later calls return codeComponents and codeTokens instead of layers to rebuild. Without components or tokens it only reads: it lists what is not mapped yet, with candidate files and CSS/SCSS/Less variables found in the workspace. Candidates are guesses from names and color values: open the file and check before saving. Call again with components and/or tokens to save them to <workspaceDir>/.moonvy-mcp/components.json and tokens.json; other entries are kept and replaced ones are returned with their previous value. Only save matches you verified, and leave the rest unmapped.",
      inputSchema: {
        url: designUrlSchema,
        workspaceDir: workspaceDirSchema,
        frameId: frameIdSchema,
        nodeId: scopeNodeIdSchema,
        components: z
          .record(
            z.string().min(1),
            z.union([
              z.string().min(1),
              z.object({
                import: z.string().min(1),
                component: z.string().min(1).optional(),
                usage: z.string().min(1).optional(),
                notes: z.string().min(1).optional(),
              }),
            ]),
          )
          .optional()
          .describe(
            'Verified mappings to save, keyed by design component name (or "prefix/*"): an import path, or an object with import, component, usage and notes.',
          ),
        tokens: z
          .record(z.string().min(1), z.string().min(1))
          .optional()
          .describe(
            'Verified mappings to save, keyed by the design style or variable name, e.g. {"Brand/Primary": "var(--color-primary)"}.',
          ),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    tool(async ({ url, workspaceDir, frameId, nodeId, components, tokens }) => {
      const saved =
        components || tokens ? await writeCodeMap(workspaceDir, { components, tokens }) : null;
      const { reader } = await loadDesign(context, url);
      const { value, omitted } = trimLists(
        await suggestCodeMap(workspaceDir, reader, { frameId, nodeId }),
        RESPONSE_CHARS.default,
      );
      return {
        ...(saved ? { saved } : {}),
        ...value,
        ...(Object.keys(omitted).length > 0 ? { omittedItems: omitted } : {}),
      };
    }),
  );
};
