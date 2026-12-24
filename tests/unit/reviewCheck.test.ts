import sharp from "sharp";
import { describe, expect, it } from "vitest";

import type { DesignReview, ReviewItem } from "../../src/core/review";
import { applyVerdicts, buildChecks } from "../../src/core/reviewCheck";
import { renderReview } from "../../src/core/reviewPage";
import { pngDataUrl } from "../helpers/resources";

const box = { page: 0, left: 10, top: 20, width: 20, height: 10 };
const item = async (
  kind: ReviewItem["kind"],
  name: string,
  extra: Partial<ReviewItem> = {},
): Promise<ReviewItem> => ({
  kind,
  name,
  detail: "88×42",
  count: 1,
  boxes: [box],
  closeup: await pngDataUrl(20, 20, "#ff4db5"),
  ...extra,
});
const design = async (name: string, items: ReviewItem[]): Promise<DesignReview> => ({
  name,
  url: "https://moonvy.com/x",
  pages: [{ name, image: await pngDataUrl(300, 600, "#ffffff") }],
  fonts: [],
  items,
});

describe("buildChecks", () => {
  it("asks only about what the data cannot decide, once per name and size", async () => {
    const { checks, sheets, omitted } = await buildChecks([
      await design("会员", [
        await item("icon", "对勾"),
        await item("outline", "矩形备份 7"),
        await item("dynamic", "封面"),
        await item("picture", "光效", { boxes: [] }),
      ]),
      await design("充值", [
        await item("outline", "矩形", { closeup: await pngDataUrl(20, 20, "#ffffff") }),
        await item("picture", "位图"),
      ]),
    ]);
    expect(checks).toMatchObject([
      { number: 1, problem: "形状不明确", layer: "矩形备份 7", places: 2 },
      { number: 2, problem: "图片没标切图", layer: "位图", places: 1 },
    ]);
    expect(new Set(checks.map(({ id }) => id)).size).toBe(2);
    expect(omitted).toBe(0);
    expect(sheets).toHaveLength(1);
    expect(await sharp(sheets[0]).metadata()).toMatchObject({ format: "jpeg", width: 940 });
  });

  it("says how many looks and layers are left out", async () => {
    const looks = await Promise.all(
      ["#ff0000", "#00ff00", "#0000ff", "#ffffff"].map(async (color) =>
        item("outline", "蒙版", { closeup: await pngDataUrl(20, 20, color) }),
      ),
    );
    const many = await Promise.all(
      Array.from({ length: 60 }, (_, index) => item("picture", `图${index}`)),
    );
    const { checks, sheets, omitted } = await buildChecks([
      await design("首页", [...looks, ...many]),
    ]);
    expect(checks[0]).toMatchObject({ places: 4, looksNotShown: 1 });
    expect(checks).toHaveLength(60);
    expect(omitted).toBe(1);
    expect(sheets).toHaveLength(5);
  });
});

describe("applyVerdicts", () => {
  const verdictFor = async (result: "fix" | "ask" | "ignore") => {
    const designs = [
      await design("会员", [await item("icon", "对勾"), await item("outline", "矩形")]),
    ];
    const id = (await buildChecks(designs)).checks[0]?.id ?? "";
    return applyVerdicts(designs, [{ id, result, reason: "<b>普通矩形</b>" }]);
  };

  it("moves the problem but keeps ignored ones visible with the reason", async () => {
    const page = async (result: "fix" | "ask" | "ignore") =>
      renderReview((await verdictFor(result)).designs, { truncated: false });
    expect(await page("fix")).toContain("<h1>2 个要改</h1>");
    expect(await page("ask")).toContain("<h1>1 个要改，1 个需要确认</h1>");
    const ignored = await page("ignore");
    expect(ignored).toContain("<h1>1 个要改</h1>");
    expect(ignored).toContain("AI 看图后判断不用处理（1）");
    expect(ignored).toContain("AI 判断：&lt;b&gt;普通矩形&lt;/b&gt;");
  });

  it("cannot cancel problems the data proves, and reports ids that match nothing", async () => {
    const designs = [await design("会员", [await item("icon", "对勾")])];
    const result = applyVerdicts(designs, [{ id: "deadbeef", result: "ignore", reason: "x" }]);
    expect(result.unknown).toEqual(["deadbeef"]);
    expect(result.designs).toEqual(designs);
  });
});
