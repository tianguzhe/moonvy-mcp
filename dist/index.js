#!/usr/bin/env node
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { SERVER_NAME, SERVER_VERSION, createAssetCache, createGenomeReader, createMoonvyClient, engines, isMoonvyError, loadConfig, loadDotEnv, loadSharp, redactSecrets, reviewUrl, runStdioServer, toErrorMessage } from "./env-5c345d91.js";
// src/doctor.ts
const MIN_NODE = engines.node.replace(/^\D+/, "");
const isSupportedNode = (version) => {
	const [major = 0, minor = 0] = version.split(".").map(Number);
	const [minMajor = 0, minMinor = 0] = MIN_NODE.split(".").map(Number);
	return major > minMajor || major === minMajor && minor >= minMinor;
};
/** 按错误类型给出下一步。 */
const adviceFor = (error) => {
	if (!isMoonvyError(error)) return "这可能是本工具的问题，请反馈给维护者。";
	const { code, status } = error;
	if (status === 401) return "token 已失效：登录月维，在浏览器控制台执行 copy(window.app?.api?.$options?.token) 重新复制，更新 MOONVY_TOKEN 后重启客户端。刚复制的也不行时，再设置 MOONVY_CLIENT_ID。";
	if (status === 400 || status === 403 || status === 404 || code === "NOT_FOUND" || code === "INVALID_URL") return "请确认链接是设计稿、目录或项目的地址，并且当前账号有权限打开。";
	if (code === "DECODE_ERROR") return "月维接口可能已变更：先升级到最新版，仍不行请反馈给维护者。";
	if (code === "HTTP_ERROR" && status === void 0) return "请检查网络或代理后重试。";
	return "月维服务暂时异常或超出限制，请稍后重试。";
};
/** 逐项检查运行环境，供 MCP 在客户端里无法启动时在终端排查。输出中不含令牌。 */
const runDoctor = async ({ config, url, nodeVersion = process.versions.node, fetchImpl, checkSharp = loadSharp }) => {
	const lines = [];
	let ok = true;
	const pass = (text) => void lines.push(`✓ ${text}`);
	const fail = (text, advice) => {
		ok = false;
		lines.push(`✗ ${text}`, `  ${advice}`);
	};
	if (isSupportedNode(nodeVersion)) pass(`Node.js ${nodeVersion}`);
	else fail(`Node.js ${nodeVersion} 版本过低`, `请升级到 ${MIN_NODE} 或更高版本。`);
	try {
		await checkSharp();
		pass("图片组件 sharp 可用");
	} catch (error) {
		fail(`图片组件 sharp 无法加载：${redactSecrets(toErrorMessage(error))}`, "切图和截图不可用，读取图层不受影响。请重新安装，且不要跳过可选依赖。");
	}
	if (!config.token) {
		fail("没有设置 MOONVY_TOKEN", "在命令前加上 MOONVY_TOKEN=<your-token> 再运行。");
		return {
			ok,
			lines
		};
	}
	if (!url) {
		lines.push("- 已设置 MOONVY_TOKEN，但未验证是否有效：在命令后加上一个月维链接即可验证");
		return {
			ok,
			lines
		};
	}
	try {
		const client = createMoonvyClient({
			config,
			fetchImpl
		});
		if (client.parseUrl(url).fileId) await client.getDesignData(url);
		else await client.listProjectNodes(url, {
			limit: 1,
			maxApiPages: 1
		});
		pass("token 有效，可以读取这个链接");
	} catch (error) {
		fail(`读取链接失败：${redactSecrets(toErrorMessage(error))}`, adviceFor(error));
	}
	return {
		ok,
		lines
	};
};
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
  moonvy-mcp                   Start the server on stdio
  moonvy-mcp review <url> [report.html]
                               Check a design or folder and write a report for UI designers
  moonvy-mcp doctor [url]      Check Node.js, sharp and, with a Moonvy URL, the token
  moonvy-mcp --version         Print the version
  moonvy-mcp --help            Show this help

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
	if (command === "doctor") {
		const [url, ...rest] = args;
		if (rest.length > 0) throw new Error("usage: doctor [url]");
		const { ok, lines } = await runDoctor({
			config: loadConfig(process.env),
			url
		});
		process.stdout.write(`${lines.join("\n")}\n`);
		if (!ok) process.exitCode = 1;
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