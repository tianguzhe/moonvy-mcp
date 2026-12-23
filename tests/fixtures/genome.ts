import type { Genome } from "../../src/types/moonvy";

/** 移动端设计稿：画板、卡片、标题和按钮。 */
export const sampleGenome: Genome = {
  genomeVer: 12,
  pages: [
    {
      id: "1:1",
      name: "新增学生",
      type: "frame",
      rect: { x: 0, y: 0, w: 375, h: 812 },
      fills: [{ type: "color", color: { r: 255, g: 255, b: 255 } }],
      children: [
        {
          id: "1:2",
          name: "学生卡片",
          type: "rect",
          rect: { x: 16, y: 100, w: 343, h: 200 },
          fills: [{ type: "color", color: { r: 247, g: 248, b: 250 } }],
          borderRadius: 12,
          effects: [
            {
              type: "dropShadow",
              color: { r: 0, g: 0, b: 0 },
              opacity: 0.08,
              offset: { x: 0, y: 4 },
              blur: 12,
            },
          ],
          children: [
            {
              id: "1:3",
              name: "标题",
              type: "text",
              rect: { x: 32, y: 120, w: 100, h: 24 },
              textbox: {
                text: "新增学生",
                segments: [
                  {
                    fontName: { family: "PingFang SC", style: "Semibold" },
                    fontSize: 18,
                    fontWeight: 600,
                    lineHeight: { value: 24 },
                    letterSpacing: { value: 0 },
                    fills: [{ type: "color", color: { r: 31, g: 35, b: 41 } }],
                  },
                ],
              },
            },
            {
              id: "1:4",
              name: "确认按钮",
              type: "rect",
              rect: { x: 32, y: 160, w: 120, h: 40 },
              fills: [{ type: "color", color: { r: 22, g: 119, b: 255 } }],
              borderRadius: 8,
            },
          ],
        },
      ],
    },
  ],
};

/** 月维原生数据：画板本地坐标、径向渐变、描边、阴影。 */
export const nativeGenome: Genome = {
  genomeVer: 12,
  pages: [
    {
      id: "1462:20496",
      name: "学生档案-详情",
      type: "artboard",
      isFrame: true,
      rect: { x: 23343, y: 935, w: 375, h: 812 },
      children: [
        {
          id: "1462:20618",
          name: "Rectangle 78",
          type: "layer",
          rect: { x: 16, y: 268, w: 343, h: 64 },
          borderRadius: 8,
          fills: [
            {
              type: "gradient",
              opacity: 1,
              gradient: {
                type: "radial",
                from: { x: 0.025333, y: 0.023305 },
                to: { x: 0.972, y: 1 },
                aspect: { x: -0.951362, y: 0.620857 },
                angle: 0,
                stops: [
                  { color: { r: 243.636223, g: 236.572266, b: 255, alpha: 1 }, position: 0 },
                  { color: { r: 222.512017, g: 241.463333, b: 255, alpha: 1 }, position: 0.804463 },
                  { color: { r: 255, g: 255, b: 255, alpha: 1 }, position: 1 },
                ],
              },
            },
          ],
          strokes: [
            {
              fills: [{ type: "color", color: { r: 255, g: 255, b: 255 } }],
              w: 1,
              align: "inside",
              dash: [],
            },
          ],
          effects: [
            {
              type: "shadow",
              offsetX: 0,
              offsetY: 4,
              blur: 5.8,
              spread: 0,
              color: { r: 158.187169, g: 122.059513, b: 212.378675, alpha: 0.1 },
            },
          ],
        },
      ],
    },
  ],
};

/** 用控制点（from/to/aspect）而非角度表示的线性渐变。 */
export const buttonGradient = {
  type: "linear",
  angle: 0,
  onlyAngle: false,
  from: { x: -3.3208574223841936e-9, y: 0.10294120125120099 },
  to: { x: 0.9999999928974556, y: 0.9411763657834493 },
  aspect: { x: -0.41911758558698176, y: 4.089100575793854 },
  stops: [
    { position: 0, color: { r: 56, g: 213, b: 241 } },
    { position: 1, color: { r: 148, g: 148, b: 255 } },
  ],
};
