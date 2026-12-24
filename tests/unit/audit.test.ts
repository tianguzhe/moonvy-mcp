import { describe, expect, it } from "vitest";

import { auditDesign } from "../../src/core/audit";
import { createGenomeReader } from "../../src/core/genome/reader";
import type { GenomeNode } from "../../src/types/moonvy";
import { DEFAULT_UNIT_CONFIG } from "../../src/types/style";

const IDS = {
  projectId: "p",
  dirId: "d",
  fileId: "f",
  cleanUrl: "https://moonvy.com/project/p/d/f",
};
const box = (id: string, rect: number[], extra: GenomeNode = {}): GenomeNode => {
  const [x, y, w, h] = rect;
  return { id, name: id, type: "layer", rect: { x, y, w, h }, ...extra };
};
const label = (id: string, text: string, width: number): GenomeNode =>
  box(id, [16, 300, width, 22], {
    type: "text",
    textbox: { text, segments: [{ fontSize: 16, lineHeight: { value: 22 } }] },
  });
const audit = (children: GenomeNode[]) => {
  const genome = {
    pages: [box("page", [0, 0, 375, 812], { type: "artboard", isFrame: true, children })],
  };
  return auditDesign(
    { ids: IDS, node: {}, genome },
    createGenomeReader(genome, DEFAULT_UNIT_CONFIG),
    "web",
  );
};
const idsOf = (result: ReturnType<typeof audit>, code: string) =>
  result.issues.filter((issue) => issue.code === code).map((issue) => issue.nodeId);

describe("auditDesign", () => {
  it("reports layers outside their parent at any depth, ignoring rounding", () => {
    const result = audit([
      box("group", [20, 100, 100, 100], {
        children: [box("nested", [300, 150, 60, 20]), box("rounded", [19.5, 100, 50, 20])],
      }),
      box("direct", [350, 10, 100, 20]),
    ]);
    expect(idsOf(result, "out_of_bounds")).toEqual(["nested", "direct"]);
  });

  it("flags overflowing text without guessing Latin font widths", () => {
    const result = audit([
      label("latin", "Hello", 36),
      // 取自真实设计稿：窄体字 Akrobat 的平均字宽只有约 0.4em。
      label("condensed", "36 Episodes", 71),
      // 取自真实设计稿：倒计时的冒号，标点比字母窄得多。
      box("colon", [0, 0, 8, 50], {
        type: "text",
        textbox: { text: ":", segments: [{ fontSize: 40, lineHeight: { value: 50 } }] },
      }),
      label("narrow-letters", "illicit", 28),
      label("latin-overflows", "Contact us for more assistance", 60),
      label("cjk-fits", "立即购买", 64),
      label("cjk-overflows", "立即购买", 50),
    ]);
    expect(idsOf(result, "text_overflow_risk")).toEqual(["latin-overflows", "cjk-overflows"]);
  });

  it("counts everything below a hidden layer as hidden", () => {
    const result = audit([
      box("hidden", [0, 0, 10, 10], { visible: false, children: [box("child", [0, 0, 5, 5])] }),
      box("blend-hidden", [0, 0, 10, 10], { blend: { visible: false } }),
      box("shown", [0, 0, 10, 10]),
    ]);
    expect(result.summary).toMatchObject({ nodes: 5, visibleNodes: 2, hiddenNodes: 3 });
    expect(result.summary.truncated).toBe(false);
  });

  it("flags designs larger than the traversal limit", () => {
    const result = audit(Array.from({ length: 20_001 }, (_, i) => box(`n${i}`, [0, 0, 1, 1])));
    expect(result.summary).toMatchObject({ nodes: 20_000, truncated: true });
  });
});
