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

export const SKETCH_IDS = {
  board: "AAAAAAAA-0000-4000-8000-000000000001",
  button: "AAAAAAAA-0000-4000-8000-000000000002",
  title: "AAAAAAAA-0000-4000-8000-000000000003",
  cover: "AAAAAAAA-0000-4000-8000-000000000004",
  hidden: "AAAAAAAA-0000-4000-8000-000000000005",
  icon: "AAAAAAAA-0000-4000-8000-000000000006",
} as const;

const visible = { blendMode: "normal", opacity: 1, visible: true };
const sketchText = (start: number, end: number, r: number) => ({
  start,
  end,
  fontName: { family: "Akrobat", style: "ExtraBold", postscriptName: "Akrobat-ExtraBold" },
  fontSize: 32,
  fills: [{ type: "color", opacity: 1, visible: true, color: { r, g: 0, b: 0 } }],
  lineHeight: { unit: "px", value: 40 },
  textDecoration: "underline",
});

/** Sketch 来源的真实字段结构（内容为虚构）：UUID 图层 ID、`blend.visible`、`filter*Blur` 等。 */
export const sketchGenome: Genome = {
  genomeVer: 12,
  pages: [
    {
      id: SKETCH_IDS.board,
      name: "Board",
      type: "artboard",
      isFrame: true,
      snapshot: "snap-hash",
      rect: { x: 9472, y: 1239, w: 750, h: 1624 },
      blend: visible,
      children: [
        {
          id: SKETCH_IDS.button,
          name: "Button",
          type: "layer",
          rect: { x: 10, y: 20, w: 424, h: 88 },
          blend: visible,
          extraData: { layerStyleName: "Theme Gradient" },
          transform: { rotate: -90 },
          fills: [
            { type: "color", opacity: 1, visible: true, color: { r: 254, g: 88, b: 45 } },
            {
              type: "gradient",
              opacity: 1,
              visible: true,
              gradient: {
                type: "linear",
                angle: 0,
                onlyAngle: false,
                from: { x: 1, y: 0.5 },
                to: { x: 0, y: 0.5 },
                aspect: { x: 1, y: 1 },
                stops: [
                  { color: { r: 253, g: 117, b: 36 }, position: 0 },
                  { color: { r: 255, g: 54, b: 54 }, position: 1 },
                ],
              },
            },
          ],
          effects: [
            {
              type: "shadow",
              visible: true,
              inset: true,
              offsetX: 0,
              offsetY: 0,
              blur: 1,
              spread: 0,
              color: { r: 255, g: 255, b: 255 },
            },
            { type: "filterBackdropBlur", visible: true, blur: 32 },
            { type: "filterBlur", visible: true, blur: 11 },
          ],
        },
        {
          id: SKETCH_IDS.title,
          name: "Title",
          type: "text",
          rect: { x: 10, y: 120, w: 100, h: 40 },
          blend: visible,
          textbox: { text: "Ep.1 | 36", segments: [sketchText(0, 4, 255), sketchText(4, 9, 0)] },
        },
        {
          id: SKETCH_IDS.cover,
          name: "Cover",
          type: "layer",
          rect: { x: 0, y: 200, w: 100, h: 100 },
          blend: visible,
          // 图片填充导出后只剩这两个字段。
          fills: [{ opacity: 1, visible: true }],
        },
        {
          id: SKETCH_IDS.hidden,
          name: "Hidden",
          type: "layer",
          rect: { x: 0, y: 0, w: 1, h: 1 },
          blend: { ...visible, visible: false },
        },
        {
          id: SKETCH_IDS.icon,
          name: "Icon",
          type: "instance",
          masterName: "video/play",
          rect: { x: 0, y: 0, w: 24, h: 24 },
          blend: visible,
          slices: { base: { id: "icon-hash", ratio: 2 } },
        },
      ],
    },
  ],
};
