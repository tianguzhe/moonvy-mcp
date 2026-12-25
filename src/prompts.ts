import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { GetPromptResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const urlSchema = z.string().min(1).describe("月维设计稿链接");
const workspaceSchema = z.string().min(1).describe("前端项目根目录的绝对路径");

const userMessage = (lines: readonly string[]): GetPromptResult => ({
  messages: [{ role: "user", content: { type: "text", text: lines.join("\n") } }],
});

/** 注册常用流程的提示词，由用户在客户端里主动选用。 */
export const registerPrompts = (server: McpServer): void => {
  server.registerPrompt(
    "implement_design",
    {
      title: "还原设计稿",
      description: "按设计稿实现页面或区块，并与设计图对比核对",
      argsSchema: {
        url: urlSchema,
        workspaceDir: workspaceSchema,
        nodeId: z.string().min(1).optional().describe("只实现某个区块时填写图层 ID"),
      },
    },
    ({ url, workspaceDir, nodeId }) =>
      userMessage([
        `请在项目 ${workspaceDir} 中还原这个月维设计稿：${url}`,
        ...(nodeId ? [`只实现图层 ${nodeId}。`] : []),
        "",
        "1. 先看项目的技术栈、目录约定和现有组件，确定目标平台。",
        "2. 用 moonvy_get_design 看整图和大纲，划分区块。",
        "3. 用 moonvy_map_code 查看未对应的组件和样式名；打开候选文件确认无误后再保存，拿不准的不要保存。",
        "4. 逐个区块调用 moonvy_get_ui_spec（传 nodeId、workspaceDir、format=tree）并实现，优先复用 codeComponents 和 codeTokens。",
        "5. 用 moonvy_export_slices 导出切图。没有源文件的图片和图标按铁律画红色占位，不得自行仿画。",
        "6. 运行页面并按设计图宽度截图，用 moonvy_compare_screenshot 对比，按 worstRegions 中的图层逐处修正。",
        "7. 完成后用 moonvy_diff_design 保存基准，方便以后改稿时对比。",
        "",
        "最后说明实现了哪些内容、对比结果，并逐条列出全部缺图和待确认项。",
      ]),
  );

  server.registerPrompt(
    "review_design",
    {
      title: "走查设计稿",
      description: "检查设计稿或整个目录，生成给 UI 的走查报告",
      argsSchema: {
        url: urlSchema.describe("月维设计稿、目录或项目链接"),
        outputDir: z
          .string()
          .min(1)
          .optional()
          .describe("保存报告的目录，绝对路径；默认为当前项目的 .moonvy-mcp/review/"),
      },
    },
    ({ url, outputDir }) =>
      userMessage([
        `请走查这些月维设计稿：${url}`,
        outputDir
          ? `报告保存到 ${outputDir}。`
          : "报告保存到当前项目：workspaceDir 传项目根目录，不传 outputDir。",
        "",
        "1. 调用 moonvy_review_designs。",
        "2. 逐格查看返回的编号截图，带 verdicts 再调用一次；拿不准的一律选 ask。",
        "3. 只给我最后一份报告的路径，并分别概括必须修改和需要确认的问题，注明所在设计稿。",
        "",
        "检查失败的设计稿要单独列出，不能算作没有问题。",
      ]),
  );

  server.registerPrompt(
    "update_design",
    {
      title: "按新稿更新页面",
      description: "设计师改稿后，只修改有变化的部分",
      argsSchema: { url: urlSchema, workspaceDir: workspaceSchema },
    },
    ({ url, workspaceDir }) =>
      userMessage([
        `这个月维设计稿更新了：${url}`,
        `请同步修改项目 ${workspaceDir} 中对应的页面。`,
        "",
        "1. 用 moonvy_diff_design 列出改动。如果返回的是首次保存基准，说明没有旧版可比，请先告诉我，不要当作没有改动。",
        "2. 先说明改动内容和涉及的代码文件，再修改；没有变化的部分不要动。",
        "3. 改动的区块用 moonvy_get_ui_spec（传 nodeId、workspaceDir）取精确值，新增的切图重新导出。",
        "4. 用 moonvy_compare_screenshot 核对改动的区块。",
        "5. 全部完成后再用 saveBaseline=true 更新基准。",
        "",
        "最后逐条对应说明每处改动如何处理，并列出缺图和待确认项。",
      ]),
  );
};
