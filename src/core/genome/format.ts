import type { LayerTreeNode } from "../../types/style";
import { asRecord, childrenOf, stringify, type JsonObject } from "../../utils/record";

type ShortenId = (id: string) => string;
const keepId: ShortenId = (id) => id;

/** 设计工具自动生成的图层名。`Path`、`Shape` 等不在此列，识别缺图要靠它们。 */
const AUTO_NAME_RE = /^(frame|rectangle|group|矩形|编组|组)(\s*(copy|复制|备份)|\s*\d+)*$/i;
const BARE_WORD_RE = /^[\w:;.-]+$/;

/** 图层名和 ID 来自设计稿，含空白或引号时必须转义，避免伪造出额外的节点行。 */
const word = (value: unknown): string => {
  const text = stringify(value);
  return BARE_WORD_RE.test(text) ? text : JSON.stringify(text);
};

/** 有意义的图层名；自动生成或与文字内容相同时返回 null。 */
const meaningfulName = (node: { name?: unknown; text?: unknown }): string | null => {
  const name = stringify(node.name).trim();
  return name === "" || name === node.text || AUTO_NAME_RE.test(name) ? null : name;
};

const omit = (source: JsonObject, keys: readonly string[]): JsonObject =>
  Object.fromEntries(Object.entries(source).filter(([key]) => !keys.includes(key)));

/** 节点在父图层中的位置；重复的子树只有这部分不同。 */
const positionOf = (node: JsonObject): JsonObject => {
  if (node.css) {
    const { left, top } = asRecord(node.css);
    return { left, top };
  }
  if (node.frame) {
    const { x, y } = asRecord(node.frame);
    return { x, y };
  }
  return { x: node.relativeX, y: node.relativeY };
};

const withoutPosition = (node: JsonObject): JsonObject => ({
  ...omit(node, ["relativeX", "relativeY"]),
  ...(node.css ? { css: omit(asRecord(node.css), ["left", "top"]) } : {}),
  ...(node.frame ? { frame: omit(asRecord(node.frame), ["x", "y"]) } : {}),
});

/**
 * 把图层树写成每个节点一行的文本，用缩进表示层级，省去重复的键名和括号。
 * 除 ID、名称和位置外完全相同的子树只展开一次，之后用 `sameAs` 指向首次出现的节点。
 */
export const formatTree = (roots: readonly JsonObject[], shortenId: ShortenId = keepId): string => {
  // 把子树内容映射为序号：父节点只需拼接子节点的序号，避免深层内容被反复序列化。
  const shapeIds = new Map<string, number>();
  const shapes = new Map<JsonObject, number>();
  const intern = (key: string): number => {
    const id = shapeIds.get(key) ?? shapeIds.size;
    shapeIds.set(key, id);
    return id;
  };
  const measure = (node: JsonObject): number => {
    const children = childrenOf(node).map((child) => [
      measure(child),
      meaningfulName(child),
      positionOf(child),
    ]);
    const own = omit(withoutPosition(node), ["id", "name", "children"]);
    const shape = intern(JSON.stringify([own, children]));
    shapes.set(node, shape);
    return shape;
  };
  roots.forEach(measure);

  const lines: string[] = [];
  const firstSeen = new Map<number, string>();
  const write = (node: JsonObject, depth: number): void => {
    const name = meaningfulName(node);
    const id = word(shortenId(stringify(node.id)));
    const head = `${"  ".repeat(depth)}[${word(node.type)}]${name ? ` ${JSON.stringify(name)}` : ""} #${id}`;
    const children = childrenOf(node);
    const shape = shapes.get(node) ?? -1;
    const original = children.length > 0 ? firstSeen.get(shape) : undefined;
    if (original !== undefined) {
      lines.push(`${head} sameAs=#${original} at=${JSON.stringify(positionOf(node))}`);
      return;
    }
    firstSeen.set(shape, id);
    const fields = Object.entries(omit(node, ["id", "name", "type", "children"]))
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => ` ${key}=${JSON.stringify(value)}`);
    lines.push(`${head}${fields.join("")}`);
    for (const child of children) write(child, depth + 1);
  };
  for (const root of roots) write(root, 0);
  return lines.join("\n");
};

/** 大纲中文字内容的最大长度，足以认出图层即可。 */
const OUTLINE_TEXT_LENGTH = 40;

/**
 * 图层大纲：每层一行，只含类型、名称、ID、位置尺寸和文字。
 * 坐标相对画板而不是父图层，这样才能与整图上看到的位置直接对应。
 */
export const formatOutline = (
  roots: readonly LayerTreeNode[],
  shortenId: ShortenId = keepId,
): string => {
  const lines: string[] = [];
  const write = (node: LayerTreeNode, depth: number, x: number, y: number): void => {
    const name = meaningfulName(node);
    lines.push(
      [
        `${"  ".repeat(depth)}[${word(node.type)}]`,
        ...(name ? [JSON.stringify(name)] : []),
        `#${word(shortenId(node.id))}`,
        `${Math.round(x)},${Math.round(y)}`,
        `${Math.round(node.width)}x${Math.round(node.height)}`,
        ...(node.text ? [`text=${JSON.stringify(node.text.slice(0, OUTLINE_TEXT_LENGTH))}`] : []),
        ...(node.component && node.component !== name
          ? [`component=${JSON.stringify(node.component)}`]
          : []),
        ...(node.hasSlice ? ["slice"] : []),
        ...(node.childCount === undefined ? [] : [`children=${node.childCount}`]),
      ].join(" "),
    );
    for (const child of node.children ?? []) {
      write(child, depth + 1, x + child.relativeX, y + child.relativeY);
    }
  };
  for (const root of roots) write(root, 0, 0, 0);
  return lines.join("\n");
};
