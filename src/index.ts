#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";

import { loadConfig } from "./config";
import { SERVER_NAME, SERVER_VERSION } from "./constants";
import { runStdioServer } from "./server";
import { loadDotEnv } from "./utils/env";
import { createLogger } from "./utils/logger";

const HELP = `
${SERVER_NAME} ${SERVER_VERSION}
MCP server (stdio) for reading Moonvy designs and exporting slices.

Usage:
  moonvy-mcp-final             Start the server on stdio
  moonvy-mcp-final --version   Print the version
  moonvy-mcp-final --help      Show this help

Configuration (environment variables only; set MOONVY_ENV_FILE to explicitly load a file):
  MOONVY_TOKEN                 Moonvy access token (required by design tools)
  MOONVY_CLIENT_ID             Optional web client ID for x-client-id API checks
  MOONVY_API_BASE              API base URL
  MOONVY_CSS_UNIT              "auto" (default), "px" or "rpx"
  MOONVY_RPX_BASE_WIDTH        rpx width a mobile artboard is mapped onto (default 750)
  MOONVY_RPX_SCALE             fixed px -> rpx factor (default: derived from the artboard)
  MOONVY_PLATFORM              "web" (default), "android" or "ios"
  MOONVY_DESIGN_RATIO          design scale such as 2 (default: read from the design)
  MOONVY_CACHE_TTL_MS          Genome cache lifetime in ms (default 300000)
  MOONVY_MAX_GENOME_BYTES      Maximum genome download size in bytes
  MOONVY_DEBUG                 Set to 1 to write debug logs to stderr
`;

const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: {
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });
  if (values.help) {
    process.stdout.write(HELP);
    return;
  }
  if (values.version) {
    process.stdout.write(`${SERVER_VERSION}\n`);
    return;
  }

  const envFile = process.env.MOONVY_ENV_FILE;
  if (envFile) loadDotEnv(envFile);
  const config = loadConfig(process.env);
  const logger = createLogger(config.debug);
  logger.debug("starting server", { version: SERVER_VERSION });
  // 变量也可能已由客户端直接传入，因此只提示，不中止启动。
  if (envFile && !existsSync(envFile)) logger.error(`MOONVY_ENV_FILE ${envFile} does not exist`);
  if (!config.token) {
    logger.error(
      "MOONVY_TOKEN is not set; design tools will report an auth error until it is configured",
    );
  }

  const server = await runStdioServer({ config });
  const shutdown = async (): Promise<void> => {
    await server.close();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
};

await main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[${SERVER_NAME}] failed to start: ${message}\n`);
  process.exitCode = 1;
});
