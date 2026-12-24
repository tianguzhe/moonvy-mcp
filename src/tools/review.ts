import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";

import { createAssetCache } from "../core/assets";
import { reviewUrl } from "../core/review";
import { tool } from "./response";
import { designUrlSchema, outputDirSchema } from "./schemas";
import type { ToolModule } from "./types";

/** 返回给模型的问题条数上限；完整清单在报告里。 */
const MAX_PROBLEMS = 50;
/** 只需覆盖一次走查，用完即释放，不把整个目录的图片留在常驻进程里。 */
const CACHE_TTL_MS = 600_000;
const CACHE_ENTRIES = 256;

/** `moonvy_review_designs`：生成给 UI 走查的网页报告。 */
export const registerReviewTools: ToolModule = (server, context) => {
  server.registerTool(
    "moonvy_review_designs",
    {
      title: "Review Moonvy designs",
      description:
        "Check a design, folder or project for artwork the UI designer must fix, and write one self-contained HTML report that opens offline in any browser. Use it when the user asks to review or check designs (走查), or to re-check after a re-upload: it always reads the latest version. Takes up to a few minutes for large folders. Afterwards give the user the report path and summarize problems: must = has to be fixed, confirm = ask the designer (a picture that may come from the backend, or a shape that may be a plain rectangle). unlikely counts guesses that usually need no action, and failed designs were not checked, so never report them as fine. It cannot find missing pages, states or wrong copy. The report contains design images: do not upload it anywhere.",
      inputSchema: {
        url: designUrlSchema,
        outputDir: outputDirSchema.describe(
          "Absolute directory the report is written to. Every run writes a new file.",
        ),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    tool(async ({ url, outputDir }: { url: string; outputDir: string }) => {
      const directory = resolve(outputDir);
      await mkdir(directory, { recursive: true });
      const stamp = new Date().toISOString().replaceAll(/[-:.Z]/g, "");
      const report = join(directory, `moonvy-review-${stamp}.html`);
      const { problems, designs, failed, truncated, ...counts } = await reviewUrl(url, report, {
        client: context.client,
        // 报告只看画面和切图，与代码平台无关。
        createReader: (genome) => context.createReader(genome, "web"),
        fetchImpl: context.fetchImpl,
        assetCache: createAssetCache(CACHE_TTL_MS, CACHE_ENTRIES),
        assetInflight: new Map(),
      });
      return {
        report,
        designs,
        failed,
        truncated,
        must: counts.icon + counts.slice,
        confirm: counts.picture + counts.outline,
        unlikely: counts.dynamic,
        problems: problems.slice(0, MAX_PROBLEMS),
        ...(problems.length > MAX_PROBLEMS
          ? { omittedProblems: problems.length - MAX_PROBLEMS }
          : {}),
      };
    }),
  );
};
