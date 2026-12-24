import { SERVER_NAME } from "../constants";

/** 日志输出到 stderr（stdout 用于 MCP 协议），默认静默，不得传入凭据。 */
export interface Logger {
  info: (message: string, details?: Record<string, unknown>) => void;
  debug: (message: string, details?: Record<string, unknown>) => void;
  error: (message: string, error?: unknown) => void;
}

const write = (level: string, message: string, details?: unknown): void => {
  const line = details === undefined ? message : `${message} ${safeJson(details)}`;
  process.stderr.write(`[${SERVER_NAME}] ${level} ${line}\n`);
};

const safeJson = (value: unknown): string => {
  try {
    return JSON.stringify(value);
  } catch {
    return '"[unserializable]"';
  }
};

export const createLogger = (debug: boolean): Logger => ({
  info: (message, details) => write("info", message, details),
  debug: (message, details) => {
    if (debug) write("debug", message, details);
  },
  error: (message, error) => {
    const reason = error instanceof Error ? error.message : undefined;
    write("error", reason ? `${message}: ${reason}` : message);
  },
});
