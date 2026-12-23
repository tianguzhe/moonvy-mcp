import type { JsonObject } from "../../types/moonvy";
import type { LayerTree, LayerTreeNode, TypographySegment } from "../../types/style";

/** 精简后的图层节点，只保留实现界面所需的信息。 */
export interface CompactNode {
  id: string;
  name: string;
  type: string;
  text?: string;
  hidden?: true;
  css?: Record<string, string>;
  /** 指向 `sharedStyles` 的键，需与 `css` 合并。 */
  styleRef?: string;
  /** 设计稿中的样式名，如 `Brand/Primary`。 */
  styleNames?: { fill?: string; text?: string; layer?: string };
  hasSlice?: true;
  component?: string;
  /** 原始变换，未换算进 CSS。 */
  transform?: JsonObject;
  /** 图片填充占位，无法用 CSS 表达。 */
  images?: string[];
  /** 仅多段富文本返回，单段信息已在 CSS 中。 */
  segments?: TypographySegment[];
  relativeX?: number;
  relativeY?: number;
  width?: number;
  height?: number;
  childCount?: number;
  children?: CompactNode[];
}

export interface CompactTree extends Omit<LayerTree, "tree"> {
  /** 被两个及以上节点使用的 CSS。 */
  sharedStyles: Record<string, Record<string, string>>;
  tree: CompactNode[];
}

/** 每个节点各不相同的声明，留在节点上，避免相同外观因位置不同而无法复用。 */
const GEOMETRY_KEYS = new Set(["width", "height", "left", "top", "position"]);

const splitCss = (css: Record<string, string>) => {
  const entries = Object.entries(css);
  return {
    geometry: Object.fromEntries(entries.filter(([key]) => GEOMETRY_KEYS.has(key))),
    visual: Object.fromEntries(entries.filter(([key]) => !GEOMETRY_KEYS.has(key))),
  };
};

/** 把完整图层树压缩为适合模型阅读的形式，并提取重复样式。 */
export const compactTree = ({ tree, ...summary }: LayerTree): CompactTree => {
  const uses = new Map<string, number>();
  const count = (node: LayerTreeNode): void => {
    if (node.style) {
      const key = JSON.stringify(splitCss(node.style.css).visual);
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
    node.children?.forEach(count);
  };
  tree.forEach(count);

  const sharedStyles: CompactTree["sharedStyles"] = {};
  const refs = new Map<string, string>();

  const convert = (node: LayerTreeNode): CompactNode => {
    const output: CompactNode = { id: node.id, name: node.name, type: node.type };
    if (node.text) output.text = node.text;
    if (node.hasSlice) output.hasSlice = true;
    if (node.component) output.component = node.component;

    const style = node.style;
    if (style) {
      const { geometry, visual } = splitCss(style.css);
      const key = JSON.stringify(visual);
      if (Object.keys(visual).length > 0 && (uses.get(key) ?? 0) > 1) {
        let ref = refs.get(key);
        if (!ref) {
          ref = `s${refs.size + 1}`;
          refs.set(key, ref);
          sharedStyles[ref] = visual;
        }
        output.css = geometry;
        output.styleRef = ref;
      } else {
        output.css = style.css;
      }
      if (!style.visible) output.hidden = true;
      if (style.styleNames) output.styleNames = style.styleNames;
      if (style.transform) output.transform = style.transform;
      const images = style.fills.filter((fill) => fill.startsWith("image:"));
      if (images.length > 0) output.images = images;
      const segments = style.typography?.segments ?? [];
      if (segments.length > 1) output.segments = segments;
    } else {
      output.relativeX = node.relativeX;
      output.relativeY = node.relativeY;
      output.width = node.width;
      output.height = node.height;
    }

    if (node.childCount !== undefined) output.childCount = node.childCount;
    if (node.children) output.children = node.children.map(convert);
    return output;
  };

  const compacted = tree.map(convert);
  return { ...summary, sharedStyles, tree: compacted };
};
