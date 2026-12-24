#!/usr/bin/env node
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { SERVER_NAME, SERVER_VERSION, createAssetCache, createGenomeReader, createMoonvyClient, loadConfig, loadDotEnv, reviewUrl, runStdioServer } from "./env-c7e9f00f.js";
// src/utils/logger.ts
const write = (level, message, details) => {
	const line = details === void 0 ? message : `${message} ${safeJson(details)}`;
	process.stderr.write(`[${SERVER_NAME}] ${level} ${line}\n`);
};
const safeJson = (value) => {
	try {
		return JSON.stringify(value);
	} catch {
		return "\"[unserializable]\"";
	}
};
const createLogger = (debug) => ({
	info: (message, details) => write("info", message, details),
	debug: (message, details) => {
		if (debug) write("debug", message, details);
	},
	error: (message, error) => {
		const reason = error instanceof Error ? error.message : void 0;
		write("error", reason ? `${message}: ${reason}` : message);
	}
});
// src/index.ts
const HELP = `
${SERVER_NAME} ${SERVER_VERSION}
MCP server (stdio) for reading Moonvy designs and exporting slices.

Usage:
  moonvy-mcp-final             Start the server on stdio
  moonvy-mcp-final review <url> [report.html]
                               Check a design or folder and write a report for UI designers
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
/** `review` 子命令：检查设计稿并生成给 UI 看的网页。 */
const runReview = async (args) => {
	const [url, file = "moonvy-review.html", ...rest] = args;
	if (!url || rest.length > 0) throw new Error("usage: review <url> [report.html]");
	const config = loadConfig(process.env);
	const output = resolve(file);
	process.stderr.write("正在检查，设计稿多时需要一两分钟……\n");
	const summary = await reviewUrl(url, output, {
		client: createMoonvyClient({ config }),
		createReader: (genome) => createGenomeReader(genome, {
			...config,
			platform: "web"
		}),
		assetCache: createAssetCache(config.cacheTtlMs, 256),
		assetInflight: /* @__PURE__ */ new Map()
	});
	process.stdout.write([
		`检查了 ${summary.designs} 个设计稿${summary.failed > 0 ? `，${summary.failed} 个失败` : ""}`,
		`要改：图标未标切图 ${summary.icon}，切图有问题 ${summary.slice}`,
		`待确认：图片未标切图 ${summary.picture}，形状不明确 ${summary.outline}`,
		`一般不用处理：图片 ${summary.dynamic}`,
		`报告：${output}`,
		""
	].join("\n"));
};
const main = async () => {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			help: {
				type: "boolean",
				short: "h",
				default: false
			},
			version: {
				type: "boolean",
				short: "v",
				default: false
			}
		}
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
	const [command, ...args] = positionals;
	if (command === "review") {
		await runReview(args);
		return;
	}
	if (command) throw new Error(`unknown command ${command}; see --help`);
	const config = loadConfig(process.env);
	const logger = createLogger(config.debug);
	logger.debug("starting server", { version: SERVER_VERSION });
	if (envFile && !existsSync(envFile)) logger.error(`MOONVY_ENV_FILE ${envFile} does not exist`);
	if (!config.token) logger.error("MOONVY_TOKEN is not set; design tools will report an auth error until it is configured");
	const server = await runStdioServer({ config });
	const shutdown = async () => {
		await server.close();
		process.exit(0);
	};
	process.once("SIGINT", () => void shutdown());
	process.once("SIGTERM", () => void shutdown());
};
await main().catch((error) => {
	const message = error instanceof Error ? error.message : String(error);
	process.stderr.write(`[${SERVER_NAME}] ${message}\n`);
	process.exitCode = 1;
});
export {};

//# sourceMappingURL=index.js.map