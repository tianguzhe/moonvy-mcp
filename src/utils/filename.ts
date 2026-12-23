import { RESERVED_FILENAME_RE } from "../constants";

/** 文件名长度上限。 */
const MAX_FILENAME_LENGTH = 120;
// Windows 不允许的字符及 ASCII 控制字符。
// oxlint-disable-next-line no-control-regex -- 需要匹配控制字符
const UNSAFE_CHARS_RE = /[<>:"/\\|?*\u0000-\u001f]/g;
const WHITESPACE_RE = /\s+/g;
const EDGE_DOTS_RE = /^\.+|\.+$/g;

/** 把图层名转为安全的文件名：替换非法字符，空白转为 `_`，去掉首尾的点并限制长度。 */
export const sanitizeFilename = (value: unknown): string => {
  const safe = String(value || "asset")
    .trim()
    .replace(UNSAFE_CHARS_RE, "_")
    .replace(WHITESPACE_RE, "_")
    .replace(EDGE_DOTS_RE, "")
    .slice(0, MAX_FILENAME_LENGTH)
    .trim();
  return safe || "asset";
};

/** 导出用的文件名：去掉结尾的点，并为 Windows 保留名加 `_` 前缀。 */
export const toSafeStem = (value: unknown): string => {
  const name = sanitizeFilename(value).replace(/[. ]+$/, "") || "asset";
  return RESERVED_FILENAME_RE.test(name) ? `_${name}` : name;
};
