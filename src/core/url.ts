import { MOONVY_SITE_ORIGIN } from "../constants";
import { MoonvyError } from "../errors";
import type { MoonvyIds } from "../types/moonvy";

const PROJECT_PATH_RE = /^\/project\/([^/]+)(?:\/([^/]+))?(?:\/([^/]+))?\/?$/;
const MOONVY_HOSTNAME = "moonvy.com";

/**
 * 解析月维链接中的项目、目录和文件 ID，支持以下形式：
 * - `https://moonvy.com/project/:projectId`
 * - `https://moonvy.com/project/:projectId/:dirId`
 * - `https://moonvy.com/project/:projectId/:dirId/:fileId`
 * 链接不合法时抛出 `INVALID_URL`。
 */
export const parseMoonvyUrl = (value: string): MoonvyIds => {
  const input = String(value ?? "").trim();
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new MoonvyError("INVALID_URL", `Invalid Moonvy URL: "${input}".`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new MoonvyError("INVALID_URL", "Moonvy URL must use http or https.");
  }

  const hostname = url.hostname.toLowerCase();
  if (hostname !== MOONVY_HOSTNAME && !hostname.endsWith(`.${MOONVY_HOSTNAME}`)) {
    throw new MoonvyError("INVALID_URL", "URL host must be moonvy.com.");
  }

  const match = PROJECT_PATH_RE.exec(url.pathname);
  if (!match) {
    throw new MoonvyError(
      "INVALID_URL",
      "Expected Moonvy URL format: https://moonvy.com/project/:projectId[/:dirId[/:fileId]]",
    );
  }

  let ids: [string, string | null, string | null];
  try {
    ids = [
      decodeURIComponent(match[1] ?? ""),
      match[2] === undefined ? null : decodeURIComponent(match[2]),
      match[3] === undefined ? null : decodeURIComponent(match[3]),
    ];
  } catch {
    throw new MoonvyError("INVALID_URL", "Moonvy URL contains malformed percent-encoding.");
  }

  const cleanPath = url.pathname.replace(/\/+$/, "");
  return {
    projectId: ids[0],
    dirId: ids[1],
    fileId: ids[2],
    cleanUrl: `${url.origin}${cleanPath}`,
  };
};

/** 拼接项目节点的月维链接。 */
export const buildMoonvyUrl = (
  projectId: string,
  parentId: string | null,
  nodeId: string,
): string => {
  const path = parentId && parentId !== nodeId ? `/${parentId}/${nodeId}` : `/${nodeId}`;
  const enc = (s: string) => encodeURIComponent(s);
  const encPath =
    parentId && parentId !== nodeId ? `/${enc(parentId)}/${enc(nodeId)}` : `/${enc(nodeId)}`;
  void path;
  return `${MOONVY_SITE_ORIGIN}/project/${enc(projectId)}${encPath}`;
};
