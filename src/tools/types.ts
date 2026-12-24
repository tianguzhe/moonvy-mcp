import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { AssetCache } from "../core/assets";
import type { MoonvyClient } from "../core/client";
import type { GenomeReader } from "../core/genome/reader";
import type { BytesResponse, Fetch } from "../core/http";
import type { Genome } from "../types/moonvy";
import type { Platform } from "../types/style";

/** 工具处理器共用的依赖。 */
export interface ToolContext {
  client: MoonvyClient;
  /** 创建 genome 读取器；未指定平台时使用服务配置。 */
  createReader: (genome: Genome, platform?: Platform) => GenomeReader;
  defaultPlatform: Platform;
  /** 是否提供排查问题用的工具。 */
  debug: boolean;
  /** 可注入的 `fetch`，用于下载资源。 */
  fetchImpl?: Fetch;
  /** 共享资源字节缓存，跨截图、下载和切图导出复用。 */
  assetCache: AssetCache;
  assetInflight: Map<string, Promise<BytesResponse>>;
}

/** 向服务注册一组工具。 */
export type ToolModule = (server: McpServer, context: ToolContext) => void;
