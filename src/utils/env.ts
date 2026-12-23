import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

/** 解析 `.env` 文件内容。 */
export const parseDotEnv = (source: string): Record<string, string> => {
  const parsed: Record<string, string> = {};
  for (const [key, value] of Object.entries(parseEnv(source))) {
    if (value !== undefined) parsed[key] = value;
  }
  return parsed;
};

/** 把 `.env` 加载到 `env`，不覆盖已有变量；文件不存在时忽略。 */
export const loadDotEnv = (
  path = ".env",
  env: Record<string, string | undefined> = process.env,
): Record<string, string> => {
  let source: string;
  try {
    source = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }

  const parsed = parseDotEnv(source);
  for (const [key, value] of Object.entries(parsed)) {
    env[key] ??= value;
  }
  return parsed;
};
