import pkg from "../package.json";
import type { MoonvyConfig } from "./config";
import { createMoonvyClient } from "./core/client";
import type { Fetch } from "./core/http";
import { isMoonvyError, toErrorMessage } from "./errors";
import { redactSecrets } from "./utils/redact";
import { loadSharp } from "./utils/sharp";

export interface DoctorOptions {
  config: MoonvyConfig;
  /** 月维链接；接口都需要项目 ID，不传就无法验证令牌。 */
  url?: string;
  nodeVersion?: string;
  fetchImpl?: Fetch;
  checkSharp?: () => Promise<unknown>;
}

export interface DoctorReport {
  ok: boolean;
  lines: string[];
}

const MIN_NODE = pkg.engines.node.replace(/^\D+/, "");

const isSupportedNode = (version: string): boolean => {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  const [minMajor = 0, minMinor = 0] = MIN_NODE.split(".").map(Number);
  return major > minMajor || (major === minMajor && minor >= minMinor);
};

/** 按错误类型给出下一步。 */
const adviceFor = (error: unknown): string => {
  if (!isMoonvyError(error)) return "这可能是本工具的问题，请反馈给维护者。";
  const { code, status } = error;
  if (status === 401) {
    return "token 已失效：登录月维，在浏览器控制台执行 copy(window.app?.api?.$options?.token) 重新复制，更新 MOONVY_TOKEN 后重启客户端。刚复制的也不行时，再设置 MOONVY_CLIENT_ID。";
  }
  // 月维对不存在的项目返回 400。
  const isLinkStatus = status === 400 || status === 403 || status === 404;
  if (isLinkStatus || code === "NOT_FOUND" || code === "INVALID_URL") {
    return "请确认链接是设计稿、目录或项目的地址，并且当前账号有权限打开。";
  }
  if (code === "DECODE_ERROR") return "月维接口可能已变更：先升级到最新版，仍不行请反馈给维护者。";
  if (code === "HTTP_ERROR" && status === undefined) return "请检查网络或代理后重试。";
  return "月维服务暂时异常或超出限制，请稍后重试。";
};

/** 逐项检查运行环境，供 MCP 在客户端里无法启动时在终端排查。输出中不含令牌。 */
export const runDoctor = async ({
  config,
  url,
  nodeVersion = process.versions.node,
  fetchImpl,
  checkSharp = loadSharp,
}: DoctorOptions): Promise<DoctorReport> => {
  const lines: string[] = [];
  let ok = true;
  const pass = (text: string): void => void lines.push(`✓ ${text}`);
  const fail = (text: string, advice: string): void => {
    ok = false;
    lines.push(`✗ ${text}`, `  ${advice}`);
  };

  if (isSupportedNode(nodeVersion)) pass(`Node.js ${nodeVersion}`);
  else fail(`Node.js ${nodeVersion} 版本过低`, `请升级到 ${MIN_NODE} 或更高版本。`);

  try {
    await checkSharp();
    pass("图片组件 sharp 可用");
  } catch (error) {
    fail(
      `图片组件 sharp 无法加载：${redactSecrets(toErrorMessage(error))}`,
      "切图和截图不可用，读取图层不受影响。请重新安装，且不要跳过可选依赖。",
    );
  }

  if (!config.token) {
    fail("没有设置 MOONVY_TOKEN", "在命令前加上 MOONVY_TOKEN=<your-token> 再运行。");
    return { ok, lines };
  }
  if (!url) {
    lines.push("- 已设置 MOONVY_TOKEN，但未验证是否有效：在命令后加上一个月维链接即可验证");
    return { ok, lines };
  }

  try {
    const client = createMoonvyClient({ config, fetchImpl });
    if (client.parseUrl(url).fileId) await client.getDesignData(url);
    else await client.listProjectNodes(url, { limit: 1, maxApiPages: 1 });
    pass("token 有效，可以读取这个链接");
  } catch (error) {
    fail(`读取链接失败：${redactSecrets(toErrorMessage(error))}`, adviceFor(error));
  }
  return { ok, lines };
};
