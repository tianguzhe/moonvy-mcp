import { TRAVERSAL_LIMITS } from "../constants";
import type { GenomeNode } from "../types/moonvy";
import type { LayerTreeNode, Rect } from "../types/style";
import { asRecord } from "../utils/record";
import { getRect, relativeMetrics } from "./genome/layout";
import type { FoundNode, GenomeReader } from "./genome/reader";

/** 图片与图层的宽高比允许的相对误差，仅用于吸收取整。 */
export const ASPECT_TOLERANCE = 0.02;

export const idOf = (node: GenomeNode): string => String(node.id ?? node.nodeId);

/**
 * 图层在所属画板中的范围。旋转或翻转后的实际范围未知，改用包含它的最近一层未变换的父图层。
 */
export const locateInPage = (
  nodeId: string,
  reader: Pick<GenomeReader, "findNode">,
): { page: GenomeNode; box: Rect; transformed: boolean } | null => {
  let current: FoundNode | null = reader.findNode(nodeId);
  if (!current) return null;
  let box: Rect = { ...getRect(current.node), x: 0, y: 0 };
  let transformed = false;
  while (current?.parent) {
    const { node, parent }: FoundNode = current;
    if (parent && Object.values(asRecord(node.transform)).some(Boolean)) {
      transformed = true;
      box = { ...getRect(parent), x: 0, y: 0 };
    } else {
      const { relativeX, relativeY } = relativeMetrics(node, parent);
      box = { ...box, x: box.x + relativeX, y: box.y + relativeY };
    }
    current = parent && reader.findNode(idOf(parent));
  }
  return current && { page: current.node, box, transformed };
};

/** 两个矩形重叠部分的面积。 */
export const overlapOf = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

export interface PlacedLayer {
  node: LayerTreeNode;
  box: Rect;
}

/** `nodeId` 及其子孙的范围，以它的左上角为原点并乘以 `scale`；旋转或翻转的图层位置不确定，不包含在内。 */
export const placeLayers = (
  nodeId: string,
  scale: number,
  reader: Pick<GenomeReader, "buildTree">,
  collapseSlices: boolean,
): PlacedLayer[] => {
  const { tree } = reader.buildTree({
    nodeId,
    maxDepth: TRAVERSAL_LIMITS.hardMaxDepth,
    maxNodes: TRAVERSAL_LIMITS.hardMaxNodes,
    collapseSlices,
  });
  const placed: PlacedLayer[] = [];
  const visit = (node: LayerTreeNode, x: number, y: number): void => {
    if (Object.values(node.style?.transform ?? {}).some(Boolean)) return;
    const box = {
      x: x * scale,
      y: y * scale,
      width: node.width * scale,
      height: node.height * scale,
    };
    placed.push({ node, box });
    for (const child of node.children ?? []) visit(child, x + child.relativeX, y + child.relativeY);
  };
  for (const root of tree) visit(root, 0, 0);
  return placed;
};
