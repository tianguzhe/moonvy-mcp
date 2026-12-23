import { isRecord } from "./record";

/** 敏感字段名。 */
const SENSITIVE_KEY_RE =
  /(^|[_-])(access[_-]?token|api[_-]?key|auth|authorization|cookie|cookies|credential|credentials|csrf|jwt|password|private[_-]?key|pwd|refresh[_-]?token|secret|session|sign|signature|token|x-amz-[a-z-]+)([_-]|$)/i;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._-]+/gi;
const JWT_RE = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;

/** 去掉链接中的凭据、查询串和 hash。 */
const sanitizeUrl = (value: string): string => {
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return value;
  }
};

const redactString = (value: string, key: string): string => {
  // 带签名的资源链接会在查询串中携带令牌。
  if (/url$/i.test(key) || key === "preview") return sanitizeUrl(value);
  return value.replace(BEARER_RE, "Bearer [REDACTED]").replace(JWT_RE, "[REDACTED_JWT]");
};

/** 递归脱敏：掩码敏感字段，擦除 Bearer 令牌与 JWT，去掉链接查询串。 */
export const redact = (value: unknown, key = ""): unknown => {
  if (key && SENSITIVE_KEY_RE.test(key)) return "[REDACTED]";
  if (Array.isArray(value)) return value.map((item) => redact(item));
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, entryValue]) => [
        entryKey,
        redact(entryValue, entryKey),
      ]),
    );
  }
  if (typeof value === "string") return redactString(value, key);
  return value;
};

/** 擦除文本中的 Bearer 令牌与 JWT。 */
export const redactSecrets = (text: string): string =>
  text.replace(BEARER_RE, "Bearer [REDACTED]").replace(JWT_RE, "[REDACTED_JWT]");
