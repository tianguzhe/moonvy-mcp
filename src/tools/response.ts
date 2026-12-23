import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { toErrorMessage } from "../errors";
import { redact, redactSecrets } from "../utils/redact";

/** 把结果序列化为脱敏后的 JSON 文本；不缩进，避免空白占用模型上下文。 */
export const ok = (value: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(redact(value)) }],
});

/** 把异常转换为 MCP 错误结果。 */
export const fail = (error: unknown): CallToolResult => ({
  isError: true,
  content: [
    {
      type: "text",
      text: `Moonvy MCP error: ${redactSecrets(toErrorMessage(error))}`,
    },
  ],
});

/** 包装工具处理器：返回值转为 JSON 结果，异常转为 isError 结果。 */
export const tool =
  <Args>(handler: (args: Args) => unknown | Promise<unknown>) =>
  async (args: Args): Promise<CallToolResult> => {
    try {
      return ok(await handler(args));
    } catch (error) {
      return fail(error);
    }
  };
