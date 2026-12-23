import { describe, expect, it } from "vitest";

import { compactTree } from "../../src/core/genome/compact";
import { createGenomeReader } from "../../src/core/genome/reader";
import type { UnitConfig } from "../../src/types/style";

type Box = [x: number, y: number, w: number, h: number];

/** 坐标相对容器；第一个画板提供单位，容器放在其中。 */
const layoutOf = (
  [width, height]: [number, number],
  boxes: Box[],
  {
    unit = {},
    extra = {},
    tree = {},
  }: { unit?: Partial<UnitConfig>; extra?: object; tree?: object } = {},
) => {
  const children = boxes.map(([x, y, w, h], index) => ({
    id: `c${index}`,
    type: "layer",
    rect: { x: x + 1000, y: y + 1000, w, h },
    ...(index === 0 ? extra : {}),
  }));
  const box = {
    id: "box",
    type: "group",
    rect: { x: 1000, y: 1000, w: width, h: height },
    children,
  };
  const page = {
    id: "page",
    type: "artboard",
    rect: { x: 0, y: 0, w: 3000, h: 3000 },
    children: [box],
  };
  const reader = createGenomeReader(
    { meta: { designRatio: 2 }, pages: [page] },
    { cssUnit: "px", rpxBaseWidth: 750, rpxScale: null, ...unit },
  );
  return compactTree(reader.buildTree({ nodeId: "box", ...tree })).tree[0]?.layout;
};

describe("inferred layout", () => {
  it("detects rows in visual order regardless of paint order", () => {
    // 图标在左，但绘制顺序在后。
    expect(
      layoutOf(
        [144, 32],
        [
          [34, 2, 98, 28],
          [6, 6, 20, 20],
        ],
      ),
    ).toEqual({
      mode: "row",
      gap: "8px",
      align: "center",
      padding: ["2px", "12px", "2px", "6px"],
      items: [1, 0],
    });
  });

  it("detects columns and lists uneven gaps", () => {
    expect(
      layoutOf(
        [678, 162],
        [
          [0, 0, 566, 40],
          [0, 50, 504, 36],
          [0, 98, 678, 64],
        ],
      ),
    ).toMatchObject({
      mode: "column",
      gap: "11px",
      align: "start",
      items: [0, 1, 2],
    });
    expect(
      layoutOf(
        [100, 200],
        [
          [0, 0, 100, 20],
          [0, 30, 100, 20],
          [0, 90, 100, 20],
        ],
      ),
    ).toMatchObject({
      gaps: ["10px", "40px"],
      align: "stretch",
    });
  });

  it("nests a text column beside a cover", () => {
    expect(
      layoutOf(
        [670, 266],
        [
          [0, 0, 200, 266],
          [230, 24, 440, 44],
          [230, 82, 440, 93],
          [230, 216, 398, 32],
        ],
      ),
    ).toEqual({
      mode: "row",
      gap: "30px",
      padding: ["0px", "0px", "0px", "0px"],
      items: [0, { mode: "column", gaps: ["14px", "41px"], align: "start", items: [1, 2, 3] }],
    });
  });

  it("splits a grid along the wider gap", () => {
    expect(
      layoutOf(
        [438, 381],
        [
          [0, 0, 206, 274],
          [232, 0, 206, 274],
          [0, 274, 206, 107],
          [232, 274, 206, 107],
        ],
      ),
    ).toMatchObject({
      mode: "row",
      gap: "26px",
      items: [
        { mode: "column", items: [0, 2] },
        { mode: "column", items: [1, 3] },
      ],
    });
  });

  it("ignores a background that fills the container", () => {
    expect(
      layoutOf(
        [100, 40],
        [
          [0, 0, 100, 40],
          [10, 10, 20, 20],
          [40, 10, 20, 20],
        ],
      ),
    ).toMatchObject({
      mode: "row",
      items: [1, 2],
    });
  });

  it("describes a single centered content on a background as padding", () => {
    const button: Box[] = [
      [0, 0, 516, 92],
      [59, 22, 398, 48],
    ];
    expect(layoutOf([516, 92], button)).toEqual({
      mode: "row",
      align: "center",
      justify: "center",
      padding: ["22px", "59px", "22px", "59px"],
      items: [1],
    });
    // 左对齐的标题栏：只有垂直方向居中。
    const bar = layoutOf(
      [400, 60],
      [
        [0, 0, 400, 60],
        [20, 10, 100, 40],
      ],
    );
    expect(bar).toMatchObject({ mode: "row", align: "center", items: [1] });
    expect(bar).not.toHaveProperty("justify");
  });

  it("does not treat dividers, off-center marks or overflowing content as padded", () => {
    const background: Box = [0, 0, 100, 40];
    const contents: Box[] = [
      [0, 0, 100, 1],
      [60, 25, 20, 10],
      [-10, 10, 120, 20],
    ];
    for (const content of contents) {
      expect(layoutOf([100, 40], [background, content])).toBeUndefined();
    }
    // 铺满的文字或分组本身就是内容，不是底色。
    const text = { extra: { type: "text" } };
    expect(layoutOf([100, 40], [background, [10, 10, 80, 20]], text)).toBeUndefined();
  });

  it("stays silent when the arrangement is not a clear row or column", () => {
    const badge: Box[] = [
      [8, 32, 110, 48],
      [86, 0, 40, 32],
    ];
    const overlap: Box[] = [
      [0, 0, 44, 23],
      [46, 7, 3, 8],
      [4, 4, 36, 15],
    ];
    const diagonal: Box[] = [
      [0, 0, 10, 10],
      [20, 20, 10, 10],
    ];
    const single: Box[] = [[0, 0, 10, 10]];
    for (const boxes of [badge, overlap, diagonal, single]) {
      expect(layoutOf([126, 112], boxes)).toBeUndefined();
    }
  });

  it("omits the layout when rotation or missing children make bounds unreliable", () => {
    const row: Box[] = [
      [0, 0, 10, 10],
      [20, 0, 10, 10],
    ];
    expect(layoutOf([30, 10], row, { extra: { transform: { rotate: 45 } } })).toBeUndefined();
    expect(layoutOf([30, 10], row, { extra: { transform: { rotate: 0 } } })).toBeDefined();
    expect(layoutOf([30, 10], row, { tree: { maxNodes: 2 } })).toBeUndefined();
    expect(layoutOf([30, 10], row, { tree: { withStyle: false } })).toBeUndefined();
  });

  it("drops the padding when content overflows the container", () => {
    const layout = layoutOf(
      [25, 10],
      [
        [0, 0, 10, 10],
        [20, 0, 10, 10],
      ],
    );
    expect(layout).toMatchObject({ mode: "row", gap: "10px" });
    expect(layout).not.toHaveProperty("padding");
  });

  it("uses dp / pt numbers on native platforms", () => {
    expect(
      layoutOf(
        [144, 32],
        [
          [34, 2, 98, 28],
          [6, 6, 20, 20],
        ],
        { unit: { platform: "ios" } },
      ),
    ).toMatchObject({ gap: 4, padding: [1, 6, 1, 3] });
  });
});
