import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { MoonvyClient } from "../core/client";
import type { GenomeReader } from "../core/genome/reader";
import type { Fetch } from "../core/http";
import type { Genome } from "../types/moonvy";

/** 工具处理器共用的依赖。 */
export interface ToolContext {
  client: MoonvyClient;
  /** 按单位配置创建 genome 读取器。 */
  createReader: (genome: Genome) => GenomeReader;
  /** 可注入的 `fetch`，用于下载资源。 */
  fetchImpl?: Fetch;
}

/** 向服务注册一组工具。 */
export type ToolModule = (server: McpServer, context: ToolContext) => void;
