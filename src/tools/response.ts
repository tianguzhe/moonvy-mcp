import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { formatTree } from "../core/genome/format";
import { toErrorMessage } from "../errors";
import { asRecord, records } from "../utils/record";
import { redact, redactSecrets } from "../utils/redact";

/** 图层树的输出格式。 */
export type OutputFormat = "json" | "tree";

/** 脱敏并序列化；不缩进，避免空白占用模型上下文。`tree` 格式的首行为其余字段的 JSON。 */
export const serialize = (
  value: unknown,
  format: OutputFormat = "json",
  shortenId?: (id: string) => string,
): string => {
  const safe = redact(value);
  if (format === "json") return JSON.stringify(safe);
  const { tree, ...rest } = asRecord(safe);
  return `${JSON.stringify(rest)}\nTREE\n${formatTree(records(tree), shortenId)}`;
};

const textResult = (text: string): CallToolResult => ({ content: [{ type: "text", text }] });

/** 把结果序列化为脱敏后的 JSON 文本。 */
export const ok = (value: unknown): CallToolResult => textResult(serialize(value));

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

const wrap =
  <Args, Result>(
    handler: (args: Args) => Result | Promise<Result>,
    toResult: (value: Result) => CallToolResult,
  ) =>
  async (args: Args): Promise<CallToolResult> => {
    try {
      return toResult(await handler(args));
    } catch (error) {
      return fail(error);
    }
  };

/** 包装工具处理器：返回值转为 JSON 结果，异常转为 isError 结果。 */
export const tool = <Args>(handler: (args: Args) => unknown) => wrap(handler, ok);

/** 同 `tool`，但处理器返回的是已经由 `serialize` 脱敏并序列化的文本。 */
export const textTool = <Args>(handler: (args: Args) => string | Promise<string>) =>
  wrap(handler, textResult);
