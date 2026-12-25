export type MoonvyErrorCode =
  /** 缺少 MOONVY_TOKEN。 */
  | "AUTH_MISSING"
  /** 月维链接不合法。 */
  | "INVALID_URL"
  /** 参数不满足业务规则。 */
  | "VALIDATION"
  /** 月维 API 返回非 2xx 状态码。 */
  | "API_ERROR"
  /** 下载返回非 2xx 状态码。 */
  | "HTTP_ERROR"
  /** 节点、画板或资源不存在。 */
  | "NOT_FOUND"
  /** 数据解码失败。 */
  | "DECODE_ERROR"
  /** 超出大小或数量上限。 */
  | "LIMIT_EXCEEDED"
  /** 文件写入失败。 */
  | "IO_ERROR"
  /** 图片处理组件 sharp 无法加载。 */
  | "SHARP_UNAVAILABLE";

export interface MoonvyErrorOptions extends ErrorOptions {
  /** HTTP 状态码。 */
  readonly status?: number;
}

/** 核心层抛出的业务错误，会原样返回给模型，消息中不得包含凭据。 */
export class MoonvyError extends Error {
  readonly code: MoonvyErrorCode;
  readonly status?: number;

  constructor(code: MoonvyErrorCode, message: string, options?: MoonvyErrorOptions) {
    super(message, options);
    this.name = "MoonvyError";
    this.code = code;
    this.status = options?.status;
  }
}

export const isMoonvyError = (error: unknown): error is MoonvyError => error instanceof MoonvyError;

/** 从任意异常中取出可读的消息。 */
export const toErrorMessage = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return "Unknown error";
  }
};
