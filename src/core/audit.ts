import type { DesignData, GenomeNode } from "../types/moonvy";
import type { DesignMeta, Platform } from "../types/style";
import { stringify } from "../utils/record";
import type { GenomeReader } from "./genome/reader";
import { findMissingImages } from "./missingImages";
import { listSlices } from "./slices";

export interface AuditIssue {
  code: string;
  severity: "info" | "warning";
  nodeId?: string;
  name?: string;
  message: string;
}

export interface DesignAudit {
  design: DesignMeta;
  frames: Array<
    DesignMeta["frames"][number] & { orientation: "portrait" | "landscape" | "square" }
  >;
  units: { platform: Platform; sourceUnit: "px"; unit: string; scale: number };
  files: { id: string; name: string; type: string }[];
  missingImages: ReturnType<typeof findMissingImages>["images"];
  slices: ReturnType<typeof listSlices>;
  duplicateNames: { name: string; count: number; nodeIds: string[] }[];
  issues: AuditIssue[];
  summary: { nodes: number; visibleNodes: number; hiddenNodes: number; issueCount: number };
}

const nameOf = (node: GenomeNode): string => stringify(node.name, "Untitled");
const isHidden = (node: GenomeNode): boolean => node.visible === false || node.hidden === true;

export const auditDesign = (
  design: DesignData,
  reader: GenomeReader,
  platform: Platform,
  files: DesignAudit["files"] = [],
): DesignAudit => {
  const meta = reader.extractDesignMeta(design.node);
  const frames = meta.frames.map((frame) => ({
    ...frame,
    orientation:
      frame.width === frame.height
        ? ("square" as const)
        : frame.width > frame.height
          ? ("landscape" as const)
          : ("portrait" as const),
  }));
  const rows = reader.flatten({ maxNodes: 10_000, includeHidden: true }).nodes;
  const missingImages = findMissingImages(reader, {}, design).images;
  const slices = listSlices(reader);
  const issues: AuditIssue[] = [];
  const nameMap = new Map<string, string[]>();
  let hiddenNodes = 0;

  for (const row of rows) {
    const found = reader.findNode(row.id);
    if (!found) continue;
    const node = found.node;
    const name = nameOf(node);
    if (isHidden(node)) hiddenNodes += 1;
    if (name.trim()) nameMap.set(name, [...(nameMap.get(name) ?? []), row.id]);
    const style = reader.extractNodeStyle(node, found.parent);
    if (
      style.layout.coordinateSpace === "parent" &&
      (style.layout.relativeX < 0 ||
        style.layout.relativeY < 0 ||
        (style.layout.right !== null && style.layout.right < 0) ||
        (style.layout.bottom !== null && style.layout.bottom < 0))
    ) {
      issues.push({
        code: "out_of_bounds",
        severity: "warning",
        nodeId: row.id,
        name,
        message: "图层超出父级边界",
      });
    }
    if (isHidden(node) && /备份|backup|copy|副本|old|旧版/i.test(name)) {
      issues.push({
        code: "hidden_backup",
        severity: "info",
        nodeId: row.id,
        name,
        message: "隐藏图层疑似备份或旧版本",
      });
    }
    if (
      row.type.toLowerCase() === "text" &&
      style.typography?.singleLine &&
      style.layout.width > 0 &&
      style.typography.fontSize &&
      style.typography.text
    ) {
      const estimate = [...style.typography.text].length * style.typography.fontSize * 0.62;
      if (estimate > style.layout.width * 1.08) {
        issues.push({
          code: "text_overflow_risk",
          severity: "warning",
          nodeId: row.id,
          name,
          message: "单行文本长度可能超过图层宽度，请对照预览确认",
        });
      }
    }
  }
  for (const [name, nodeIds] of nameMap) {
    if (nodeIds.length > 1)
      issues.push({
        code: "duplicate_name",
        severity: "info",
        name,
        message: `同名图层 ${nodeIds.length} 个`,
      });
  }
  for (const image of missingImages) {
    issues.push({
      code: "missing_asset",
      severity: "warning",
      nodeId: image.nodeId,
      name: image.name,
      message: image.snapshotAvailable
        ? "原始资源缺失，但有渲染快照可用于视觉对照"
        : "原始资源和渲染快照都不可用",
    });
  }
  const units = reader.unitsFor(null);
  return {
    design: meta,
    frames,
    units: { platform, sourceUnit: "px", unit: units.cssUnit, scale: units.scale },
    files,
    missingImages,
    slices,
    duplicateNames: [...nameMap]
      .filter(([, ids]) => ids.length > 1)
      .map(([name, nodeIds]) => ({ name, count: nodeIds.length, nodeIds })),
    issues,
    summary: {
      nodes: rows.length,
      visibleNodes: rows.length - hiddenNodes,
      hiddenNodes,
      issueCount: issues.length,
    },
  };
};
