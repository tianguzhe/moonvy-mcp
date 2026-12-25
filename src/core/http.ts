import { RETRY_DELAYS_MS } from "../constants";
import { MoonvyError, toErrorMessage } from "../errors";
import { redactSecrets } from "../utils/redact";

/** 可注入的 `fetch`，测试时不访问网络。 */
export type Fetch = typeof fetch;

export interface RequestInitEx {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
  /** 超过该时长没有收到数据即中止并重试一次；仅用于下载。 */
  stallMs?: number;
  /** 响应体字节上限。 */
  maxBytes?: number;
  /** 用于错误消息的请求名称。 */
  label: string;
}

export interface BytesResponse {
  status: number;
  contentType: string;
  bytes: Uint8Array;
}

/** 错误消息中保留的响应体长度上限。 */
const ERROR_SNIPPET_LENGTH = 400;
/** 为生成片段最多读取的字节数；多读一些，保证片段内的令牌完整，能被脱敏识别。 */
const ERROR_BODY_BYTES = 8_192;

/** 下载 URL 白名单：仅 https 且 *.moonvy.com，拒私网/回环字面量。 */
export const assertAllowedDownloadUrl = (value: string): URL => {
  if (value.startsWith("data:image/")) return new URL("https://fs.moonvy.com/data-url");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new MoonvyError("VALIDATION", "Download URL is invalid.");
  }
  const host = url.hostname.toLowerCase();
  const ipLiteral = /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":");
  if (
    url.protocol !== "https:" ||
    ipLiteral ||
    (host !== "moonvy.com" && !host.endsWith(".moonvy.com"))
  ) {
    throw new MoonvyError(
      "VALIDATION",
      `Download host is not allowed: ${host}. Only https://*.moonvy.com is permitted.`,
    );
  }
  return url;
};

/** `AbortSignal.timeout()` 抛出 `TimeoutError`，部分运行时仍抛出 `AbortError`。 */
const isTimeoutError = (error: unknown): boolean =>
  error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");

/** 连接未断开但长时间没有数据。 */
class StallError extends Error {
  override readonly name = "StallError";
}

/** 把网络异常转为 `HTTP_ERROR`。 */
const toRequestError = (
  error: unknown,
  { label, timeoutMs }: Pick<RequestInitEx, "label" | "timeoutMs">,
): MoonvyError => {
  const reason = isTimeoutError(error)
    ? `timed out after ${timeoutMs} ms`
    : `failed: ${redactSecrets(toErrorMessage(error))}`;
  return new MoonvyError("HTTP_ERROR", `${label} ${reason}.`, { cause: error });
};

const exceedsLimit = (label: string, maxBytes: number): MoonvyError =>
  new MoonvyError("LIMIT_EXCEEDED", `${label} exceeds the configured limit of ${maxBytes} bytes.`);

/** 读取响应体，超过字节上限时中止。 */
const readBody = async (
  response: Response,
  maxBytes: number | undefined,
  label: string,
  onData: () => void = () => undefined,
): Promise<Uint8Array> => {
  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (maxBytes !== undefined && buf.byteLength > maxBytes) throw exceedsLimit(label, maxBytes);
    return buf;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onData();
    total += value.byteLength;
    if (maxBytes !== undefined && total > maxBytes) {
      await reader.cancel();
      throw exceedsLimit(label, maxBytes);
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
};

/** 读取错误响应的开头部分，脱敏后再截断；读取失败时返回空字符串，不掩盖原始状态码。 */
const readErrorSnippet = async (response: Response): Promise<string> => {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (let total = 0; total < ERROR_BODY_BYTES;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      text += decoder.decode(value, { stream: true });
    }
    await reader.cancel();
  } catch {
    // 片段仅用于辅助定位，保留已读到的部分。
  }
  return redactSecrets(text).trim().slice(0, ERROR_SNIPPET_LENGTH);
};

/** 限流与网关类错误通常很快恢复，其余状态码重试没有意义。 */
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

/**
 * 发起请求并返回原始响应体，临时性状态码会有限次重试。
 * 本服务对月维只读，POST 也只用于查询，因此重试不会产生副作用。
 * 抛出 `HTTP_ERROR`、`LIMIT_EXCEEDED`。
 */
export const requestBytes = async (
  url: string,
  init: RequestInitEx,
  fetchImpl: Fetch = globalThis.fetch,
): Promise<BytesResponse> => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await requestOnce(url, init, fetchImpl);
    } catch (error) {
      const delay = RETRY_DELAYS_MS[attempt];
      // 卡死通常是单条连接的问题，换一条即可；只重试一次，避免总耗时超过客户端超时。
      const stalled =
        attempt === 0 && error instanceof MoonvyError && error.cause instanceof StallError;
      const retryable =
        stalled ||
        (error instanceof MoonvyError &&
          error.status !== undefined &&
          RETRYABLE_STATUSES.has(error.status));
      if (!retryable || delay === undefined) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
};

const requestOnce = async (
  url: string,
  init: RequestInitEx,
  fetchImpl: Fetch,
): Promise<BytesResponse> => {
  const { stallMs } = init;
  if (stallMs === undefined) return send(url, init, fetchImpl);

  const controller = new AbortController();
  const abort = (): void => controller.abort(new StallError(`no data for ${stallMs} ms`));
  let timer = setTimeout(abort, stallMs);
  const onData = (): void => {
    clearTimeout(timer);
    timer = setTimeout(abort, stallMs);
  };
  try {
    return await send(url, init, fetchImpl, { signal: controller.signal, onData });
  } finally {
    clearTimeout(timer);
  }
};

const send = async (
  url: string,
  init: RequestInitEx,
  fetchImpl: Fetch,
  stall?: { signal: AbortSignal; onData: () => void },
): Promise<BytesResponse> => {
  let response: Response;
  try {
    // 逐跳校验重定向目标，防 SSRF 跳转到内网。
    let current = url;
    for (let hop = 0; ; hop += 1) {
      response = await fetchImpl(current, {
        method: init.method ?? "GET",
        headers: init.headers,
        body: init.body,
        redirect: "manual",
        signal: AbortSignal.any([
          AbortSignal.timeout(init.timeoutMs),
          ...(stall ? [stall.signal] : []),
        ]),
      });
      if (response.status < 300 || response.status >= 400) break;
      const location = response.headers.get("location");
      if (!location || hop >= 3)
        throw new MoonvyError("HTTP_ERROR", `${init.label} redirect limit exceeded.`);
      current = assertAllowedDownloadUrl(new URL(location, current).toString()).toString();
    }
  } catch (error) {
    throw toRequestError(error, init);
  }

  if (!response.ok) {
    // 附带脱敏后的响应片段，便于定位问题。
    const snippet = await readErrorSnippet(response);
    throw new MoonvyError(
      "HTTP_ERROR",
      `${init.label} returned HTTP ${response.status}${snippet ? `: ${snippet}` : ""}.`,
      { status: response.status },
    );
  }

  const declared = Number(response.headers.get("content-length") ?? 0);
  if (init.maxBytes !== undefined && declared > init.maxBytes) {
    // 超出上限时提前终止读取。
    await response.body?.cancel();
    throw exceedsLimit(init.label, init.maxBytes);
  }

  let bytes: Uint8Array;
  try {
    bytes = await readBody(response, init.maxBytes, init.label, stall?.onData);
  } catch (error) {
    // 超时信号同样覆盖响应体读取；超限错误保持原样。
    throw error instanceof MoonvyError ? error : toRequestError(error, init);
  }
  return {
    status: response.status,
    contentType: response.headers.get("content-type") ?? "",
    bytes,
  };
};

const TOKEN_REJECTED =
  "Moonvy rejected the token, which has probably expired. Tell the user to: 1) open a design on moonvy.com while logged in and run copy(window.app?.api?.$options?.token) in the browser console; 2) set it as MOONVY_TOKEN in the env of this MCP server; 3) restart the MCP server. If a new token is rejected too, also set MOONVY_CLIENT_ID to window.app?.api?.$options?.clientId.";

/** 携带令牌发起 JSON 请求。抛出 `API_ERROR`、`DECODE_ERROR`。 */
export const postJson = async (
  url: string,
  init: Omit<RequestInitEx, "method" | "body" | "label"> & {
    token: string;
    clientId?: string;
    body: unknown;
    /** API 路径，用于错误消息。 */
    path: string;
  },
  fetchImpl: Fetch = globalThis.fetch,
): Promise<unknown> => {
  let bytes: Uint8Array;
  try {
    const response = await requestBytes(
      url,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${init.token}`,
          ...(init.clientId ? { "x-client-id": init.clientId } : {}),
        },
        body: JSON.stringify(init.body),
        timeoutMs: init.timeoutMs,
        maxBytes: init.maxBytes,
        label: `Moonvy API ${init.path}`,
      },
      fetchImpl,
    );
    bytes = response.bytes;
  } catch (error) {
    if (!(error instanceof MoonvyError) || error.code !== "HTTP_ERROR") throw error;
    const { message, status } = error;
    if (status === undefined) {
      throw new MoonvyError(
        "HTTP_ERROR",
        `${message} Check the network or proxy and try again; this is not a token problem.`,
        { cause: error },
      );
    }
    const hint = status === 401 ? ` ${TOKEN_REJECTED}` : "";
    throw new MoonvyError("API_ERROR", `${message}${hint}`, { status, cause: error });
  }

  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (cause) {
    throw new MoonvyError("DECODE_ERROR", `Moonvy API ${init.path} returned non-JSON data.`, {
      cause,
    });
  }
};
