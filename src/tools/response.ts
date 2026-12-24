import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type {
  CallToolResult,
  ImageContent,
  ServerNotification,
  ServerRequest,
} from "@modelcontextprotocol/sdk/types.js";

import { formatTree } from "../core/genome/format";
import { toErrorMessage } from "../errors";
import type { TaskControl } from "../utils/concurrency";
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

/** 图片内容块；截图统一为 JPEG。 */
export const imageBlock = (data: Buffer): ImageContent => ({
  type: "image",
  data: data.toString("base64"),
  mimeType: "image/jpeg",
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

/** 请求附带的取消信号、进度标识等。 */
export type ToolExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

/** 把请求的取消信号和进度通知交给批量任务；客户端没有索要进度时不发送。 */
export const taskControl = ({ signal, _meta, sendNotification }: ToolExtra): TaskControl => {
  const progressToken = _meta?.progressToken;
  if (progressToken === undefined) return { signal };
  const notify = async (progress: number, total: number): Promise<void> => {
    try {
      await sendNotification({
        method: "notifications/progress",
        params: { progressToken, progress, total },
      });
    } catch {
      // 进度只是辅助信息，连接断开时由 SDK 处理，不应中断任务。
    }
  };
  return {
    signal,
    onProgress: (progress, total) => void notify(progress, total),
  };
};

const wrap =
  <Args, Result>(
    handler: (args: Args, extra: ToolExtra) => Result | Promise<Result>,
    toResult: (value: Result) => CallToolResult,
  ) =>
  async (args: Args, extra: ToolExtra): Promise<CallToolResult> => {
    try {
      return toResult(await handler(args, extra));
    } catch (error) {
      return fail(error);
    }
  };

/** 包装工具处理器：返回值转为 JSON 结果，异常转为 isError 结果。 */
export const tool = <Args>(handler: (args: Args, extra: ToolExtra) => unknown) => wrap(handler, ok);

/** 同 `tool`，但处理器返回的是已经由 `serialize` 脱敏并序列化的文本。 */
export const textTool = <Args>(
  handler: (args: Args, extra: ToolExtra) => string | Promise<string>,
) => wrap(handler, textResult);
