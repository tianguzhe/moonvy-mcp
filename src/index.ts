#!/usr/bin/env bun
import { parseArgs } from "node:util";

import { loadConfig } from "./config";
import { SERVER_NAME, SERVER_VERSION } from "./constants";
import { runStdioServerWithRuntime } from "./server";
import { loadDotEnv } from "./utils/env";
import { createLogger } from "./utils/logger";
import { openWebDashboard, startWebDashboard } from "./web";

const HELP = `
${SERVER_NAME} ${SERVER_VERSION}
MCP server (stdio) for reading Moonvy designs and exporting slices.

Usage:
  moonvy-mcp-final             Start the server on stdio
  moonvy-mcp-final --web      Start stdio and a local web dashboard
  moonvy-mcp-final --web --no-open  Start the dashboard without opening a browser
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
  --web                        Open the local dashboard at http://127.0.0.1:8787
  --web-port <port>            Dashboard port (default 8787)
  --no-open                    Do not open the dashboard in the default browser
`;

const DEFAULT_WEB_PORT = 8787;

const parseWebPort = (value: string | undefined): number => {
  if (value === undefined) return DEFAULT_WEB_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("--web-port must be an integer between 1 and 65535");
  }
  return port;
};

const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: {
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
      web: { type: "boolean", default: false },
      "web-port": { type: "string" },
      "no-open": { type: "boolean", default: false },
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

  if (process.env.MOONVY_ENV_FILE) loadDotEnv(process.env.MOONVY_ENV_FILE);
  const config = loadConfig(process.env);
  const webPort = parseWebPort(values["web-port"]);
  const logger = createLogger(config.debug);
  logger.debug("starting server", { version: SERVER_VERSION });
  if (!config.token) {
    logger.error(
      "MOONVY_TOKEN is not set; design tools will report an auth error until it is configured",
    );
  }

  const runtime = await runStdioServerWithRuntime({ config });
  const dashboard = values.web
    ? await startWebDashboard({
        client: runtime.client,
        config,
        getCacheStats: () => ({
          ...runtime.client.getCacheStats(),
          asset: runtime.assetCache.stats(),
        }),
        port: webPort,
      })
    : null;
  if (dashboard) {
    const url = `http://127.0.0.1:${webPort}`;
    logger.info("web dashboard listening", { url });
    if (!values["no-open"]) openWebDashboard(url);
  }
  const shutdown = async (): Promise<void> => {
    dashboard?.close();
    await runtime.server.close();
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
