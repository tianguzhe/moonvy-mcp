import { TRAVERSAL_LIMITS } from "../constants";
import type { DesignData, GenomeNode } from "../types/moonvy";
import type { DesignMeta, Platform } from "../types/style";
import { stringify } from "../utils/record";
import type { GenomeReader } from "./genome/reader";
import { isNodeVisible } from "./genome/style";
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
  design: Omit<DesignMeta, "frames">;
  frames: Array<DesignMeta["frames"][number] & { orientation: ReturnType<typeof orientationOf> }>;
  units: { platform: Platform; sourceUnit: "px"; unit: string; scale: number };
  missingImages: ReturnType<typeof findMissingImages>["images"];
  slices: ReturnType<typeof listSlices>;
  duplicateNames: { name: string; count: number; nodeIds: string[] }[];
  issues: AuditIssue[];
  summary: {
    nodes: number;
    visibleNodes: number;
    hiddenNodes: number;
    issueCount: number;
    /** 图层数超过遍历上限，其余图层未检查。 */
    truncated: boolean;
  };
}

export const orientationOf = ({
  width,
  height,
}: {
  width: number;
  height: number;
}): "portrait" | "landscape" | "square" => {
  if (width === height) return "square";
  return width > height ? "landscape" : "portrait";
};

const nameOf = (node: GenomeNode): string => stringify(node.name, "Untitled");
/** 越界容差（源 px），吸收取整误差。 */
const BOUNDS_TOLERANCE = 1;
/** 估算宽度超出图层多少才提示，吸收字距和取整误差。 */
const OVERFLOW_RATIO = 1.15;

const FULL_WIDTH_RE =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}/u;

/** 在比例字体中明显比其他字符窄的标点和字母。 */
const NARROW_RE = /[\s.,:;'"`!|()[\]{}/\\ijlftrI1-]/;

/**
 * 单行文字宽度的下限（em）。全角字符在各字体中基本都是 1em；西文字宽随字体差异很大，
 * 按常见字体的平均值估算会把窄体字（如 Akrobat）大量误报，因此只取窄体字也能达到的宽度。
 */
const minimumWidth = (text: string): number =>
  [...text].reduce((total, char) => {
    if (FULL_WIDTH_RE.test(char)) return total + 1;
    return total + (NARROW_RE.test(char) ? 0.15 : 0.3);
  }, 0);

export const auditDesign = (
  design: DesignData,
  reader: GenomeReader,
  platform: Platform,
): DesignAudit => {
  const { frames: metaFrames, ...meta } = reader.extractDesignMeta(design.node);
  const frames = metaFrames.map((frame) => ({ ...frame, orientation: orientationOf(frame) }));
  const { nodes: rows, truncated } = reader.flatten({
    maxNodes: TRAVERSAL_LIMITS.hardMaxNodes,
    includeHidden: true,
  });
  const missingImages = findMissingImages(reader, {}, design).images;
  const slices = listSlices(reader);
  const issues: AuditIssue[] = [];
  const nameMap = new Map<string, string[]>();
  let hiddenNodes = 0;
  /** 当前隐藏子树的根深度；`rows` 为先序排列，更深的图层都在该子树内。 */
  let hiddenDepth: number | null = null;

  for (const row of rows) {
    const found = reader.findNode(row.id);
    if (!found) continue;
    const node = found.node;
    const name = nameOf(node);
    const hidden = !isNodeVisible(node);
    if (hiddenDepth !== null && row.depth <= hiddenDepth) hiddenDepth = null;
    if (hidden) hiddenDepth ??= row.depth;
    if (hiddenDepth !== null) hiddenNodes += 1;
    if (name.trim()) nameMap.set(name, [...(nameMap.get(name) ?? []), row.id]);
    const style = reader.extractNodeStyle(node, found.parent);
    const { relativeX, relativeY, right, bottom } = style.layout;
    if (Math.min(relativeX, relativeY, right ?? 0, bottom ?? 0) < -BOUNDS_TOLERANCE) {
      issues.push({
        code: "out_of_bounds",
        severity: "warning",
        nodeId: row.id,
        name,
        message: "图层超出父级边界",
      });
    }
    if (hidden && /备份|backup|copy|副本|old|旧版/i.test(name)) {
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
      const estimate = minimumWidth(style.typography.text) * style.typography.fontSize;
      if (estimate > style.layout.width * OVERFLOW_RATIO) {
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
      truncated,
    },
  };
};
