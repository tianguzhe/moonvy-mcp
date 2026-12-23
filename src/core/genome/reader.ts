import { TRAVERSAL_LIMITS } from "../../constants";
import { MoonvyError } from "../../errors";
import type { GenomeNode, JsonObject } from "../../types/moonvy";
import type {
  DesignMeta,
  DesignTokens,
  DesignUnits,
  EffectStyle,
  FlatLayerIndex,
  LayerRow,
  LayerTree,
  LayerTreeNode,
  LineHeightDetail,
  NamedStyle,
  NodeStyle,
  ScopeOptions,
  TraversalOptions,
  TreeOptions,
  UnitConfig,
} from "../../types/style";
import { roundTo, uniqueByKey, uniqueSortedNumbers, uniqueSortedStrings } from "../../utils/number";
import {
  asRecord,
  childrenOf,
  getString,
  isRecord,
  pickDefined,
  records,
  stringify,
} from "../../utils/record";
import { getRect, relativeMetrics } from "./layout";
import { extractNodeStyle, isNodeVisible } from "./style";
import { inferDesignUnits } from "./units";

/** 节点及其父图层。 */
export interface FoundNode {
  node: GenomeNode;
  parent: GenomeNode | null;
}

const nodeIdOf = (node: GenomeNode): string => stringify(node.id ?? node.nodeId);

/** 取 genome 的顶层画板。 */
export const getGenomePages = (genome: unknown): GenomeNode[] => {
  if (!isRecord(genome)) return [];
  if (Array.isArray(genome.pages)) return records(genome.pages);
  return records(asRecord(genome.document).children);
};

const hasSlices = (node: GenomeNode): boolean => Object.keys(asRecord(node.slices)).length > 0;

const containsNode = (root: GenomeNode, target: GenomeNode): boolean => {
  if (root === target || nodeIdOf(root) === nodeIdOf(target)) return true;
  return childrenOf(root).some((child) => containsNode(child, target));
};

/** `node` 所在的画板，找不到时取第一个。 */
const findContainingPage = (
  pages: readonly GenomeNode[],
  node: GenomeNode | null,
): GenomeNode | null => {
  if (!node) return pages[0] ?? null;
  return pages.find((page) => containsNode(page, node)) ?? pages[0] ?? null;
};

/** 把遍历参数限制在允许范围内，无效时取默认值。 */
const bounded = (value: number | undefined, fallback: number, min: number, max: number): number => {
  const number = roundTo(value);
  return number === null ? fallback : Math.min(max, Math.max(min, number));
};

const pagesInScope = (
  pages: readonly GenomeNode[],
  frameId: string | null | undefined,
): GenomeNode[] => {
  if (!frameId) return [...pages];
  const scoped = pages.filter((page) => nodeIdOf(page) === frameId);
  if (scoped.length === 0) {
    throw new MoonvyError("NOT_FOUND", `Frame ${frameId} was not found in the design.`);
  }
  return scoped;
};

/** 收集间距：子图层到父图层边缘的距离，以及相邻图层间的间隙。 */
const collectSpacing = (node: GenomeNode, values: number[]): void => {
  const children = childrenOf(node).filter(
    (child) => child.visible !== false && child.hidden !== true,
  );
  if (children.length > 0) {
    const parentRect = getRect(node);
    const rects = children.map((child) => relativeMetrics(child, node));
    const left = Math.min(...rects.map((rect) => rect.relativeX));
    const top = Math.min(...rects.map((rect) => rect.relativeY));
    const right = parentRect.width - Math.max(...rects.map((rect) => rect.relativeX + rect.width));
    const bottom =
      parentRect.height - Math.max(...rects.map((rect) => rect.relativeY + rect.height));
    for (const value of [left, top, right, bottom]) {
      if (value > 0) values.push(roundTo(value) ?? value);
    }

    const byX = [...rects].sort((a, b) => a.relativeX - b.relativeX);
    for (let index = 1; index < byX.length; index += 1) {
      const previous = byX[index - 1];
      const current = byX[index];
      if (!previous || !current) continue;
      const gap = current.relativeX - (previous.relativeX + previous.width);
      if (gap > 0) values.push(roundTo(gap) ?? gap);
    }
    const byY = [...rects].sort((a, b) => a.relativeY - b.relativeY);
    for (let index = 1; index < byY.length; index += 1) {
      const previous = byY[index - 1];
      const current = byY[index];
      if (!previous || !current) continue;
      const gap = current.relativeY - (previous.relativeY + previous.height);
      if (gap > 0) values.push(roundTo(gap) ?? gap);
    }
  }
  for (const child of children) collectSpacing(child, values);
};

/** genome 读取器。 */
export interface GenomeReader {
  /** 顶层画板。 */
  readonly pages: readonly GenomeNode[];
  /** 遍历范围内的画板。 */
  pagesInScope: (frameId?: string | null) => GenomeNode[];
  /** `node` 所在画板的单位换算。 */
  unitsFor: (node: GenomeNode | null) => DesignUnits;
  /** 按 ID 查找图层，找不到返回 null。 */
  findNode: (targetId: string) => FoundNode | null;
  /** 图层的完整样式。 */
  extractNodeStyle: (node: GenomeNode, parent?: GenomeNode | null) => NodeStyle;
  /** 扁平图层索引。 */
  flatten: (options?: TraversalOptions) => FlatLayerIndex;
  /** 嵌套图层树。 */
  buildTree: (options?: TreeOptions) => LayerTree;
  /** 范围内的设计 Token，默认整张设计稿。 */
  extractTokens: (scope?: ScopeOptions) => DesignTokens;
  /** 文件元数据与画板列表。 */
  extractDesignMeta: (nodeMeta?: JsonObject) => DesignMeta;
}

/** 把 genome 与单位配置绑定，提供样式与遍历的读取方法。 */
export const createGenomeReader = (genome: unknown, unitConfig: UnitConfig): GenomeReader => {
  const pages = getGenomePages(genome);

  // 派生结果只依赖 genome 和调用参数。在同一个设计稿上连续调用 UI spec、
  // layer tree、token 等工具时复用结果，避免重复遍历和样式解析。
  const flattenCache = new Map<string, FlatLayerIndex>();
  const treeCache = new Map<string, LayerTree>();
  const tokensCache = new Map<string, DesignTokens>();
  const DERIVED_CACHE_LIMIT = 8;
  const remember = <T>(cache: Map<string, T>, key: string, value: T): T => {
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > DERIVED_CACHE_LIMIT) {
      const oldest = cache.keys().next();
      if (oldest.done) break;
      cache.delete(oldest.value);
    }
    return value;
  };

  // 预先建立节点索引，避免每次取样式都从根节点重复遍历整棵树。
  const pageByNode = new WeakMap<GenomeNode, GenomeNode>();
  const exactById = new Map<string, FoundNode>();
  const fuzzyById = new Map<string, FoundNode[]>();
  // 其他来源的设计稿可能完全没有 `subType`，此时不能据此判断位图。
  let hasSubTypes = false;
  const indexNode = (node: GenomeNode, parent: GenomeNode | null, page: GenomeNode): void => {
    pageByNode.set(node, page);
    if (node.subType !== undefined) hasSubTypes = true;
    const id = nodeIdOf(node);
    if (id !== "") {
      const found = { node, parent };
      if (!exactById.has(id)) exactById.set(id, found);
      const shortId = id.split(";").pop() ?? id;
      const matches = fuzzyById.get(shortId) ?? [];
      matches.push(found);
      fuzzyById.set(shortId, matches);
    }
    for (const child of childrenOf(node)) indexNode(child, node, page);
  };
  for (const page of pages) indexNode(page, null, page);

  const designMeta = asRecord(asRecord(genome).meta);
  const unitsFor = (node: GenomeNode | null): DesignUnits => {
    const page = node
      ? (pageByNode.get(node) ?? findContainingPage(pages, node))
      : (pages[0] ?? null);
    return inferDesignUnits(getRect(page).width, unitConfig, designMeta.designRatio);
  };

  const findNode = (targetId: string): FoundNode | null => {
    const wanted = targetId.trim();
    if (!wanted) return null;
    const exact = exactById.get(wanted);
    if (exact) return exact;
    const shortId = wanted.split(";").pop() ?? wanted;
    const fuzzy = fuzzyById.get(shortId) ?? [];
    if (fuzzy.length === 1) return fuzzy[0] ?? null;
    if (fuzzy.length > 1) {
      throw new MoonvyError(
        "VALIDATION",
        `Node ID ${wanted} is ambiguous (${fuzzy.length} matches). Use a full exact ID.`,
      );
    }
    return null;
  };

  /** 遍历的起点；子树保留父图层，使相对位置仍然正确。 */
  const rootsInScope = ({ frameId, nodeId }: ScopeOptions): FoundNode[] => {
    if (!nodeId) return pagesInScope(pages, frameId).map((node) => ({ node, parent: null }));
    const found = findNode(nodeId);
    if (!found) {
      throw new MoonvyError("NOT_FOUND", `Node ${nodeId} was not found in the design.`);
    }
    return [found];
  };

  const extractNodeStyleFor = (node: GenomeNode, parent: GenomeNode | null = null): NodeStyle =>
    extractNodeStyle(asRecord(genome), node, parent, unitsFor(node), {
      markBitmaps: hasSubTypes,
    });

  const computeFlatten = (options: TraversalOptions = {}): FlatLayerIndex => {
    const maxNodes = bounded(
      options.maxNodes,
      TRAVERSAL_LIMITS.defaultMaxNodes,
      1,
      TRAVERSAL_LIMITS.hardMaxNodes,
    );
    const includeHidden = options.includeHidden === true;
    const rows: LayerRow[] = [];

    let hasMore = false;
    const visit = (node: GenomeNode, parent: GenomeNode | null, depth: number): void => {
      if (rows.length >= maxNodes) {
        hasMore = true;
        return;
      }
      const style = extractNodeStyleFor(node, parent);
      // 父图层隐藏时子图层同样不可见，整棵子树都跳过。
      if (!includeHidden && !style.visible) return;
      rows.push({
        id: nodeIdOf(node),
        name: stringify(node.name),
        type: stringify(node.type),
        depth,
        ...style.layout,
      });
      for (const child of childrenOf(node)) visit(child, node, depth + 1);
    };

    for (const { node, parent } of rootsInScope(options)) visit(node, parent, 0);
    return { nodes: rows, truncated: hasMore, maxNodes };
  };

  const computeBuildTree = (options: TreeOptions = {}): LayerTree => {
    const maxDepth = bounded(
      options.maxDepth,
      TRAVERSAL_LIMITS.defaultMaxDepth,
      0,
      TRAVERSAL_LIMITS.hardMaxDepth,
    );
    const maxNodes = bounded(
      options.maxNodes,
      TRAVERSAL_LIMITS.defaultMaxNodes,
      1,
      TRAVERSAL_LIMITS.hardMaxNodes,
    );
    const withStyle = options.withStyle !== false;
    const includeHidden = options.includeHidden === true;
    const isShown = (node: GenomeNode): boolean => includeHidden || isNodeVisible(node);
    /** 切图可整体导出，内部图形没有还原价值；文字和嵌套切图除外，它们需要单独处理。 */
    const hasReadableContent = (node: GenomeNode): boolean =>
      childrenOf(node).some(
        (child) =>
          isShown(child) &&
          (child.type === "text" || hasSlices(child) || hasReadableContent(child)),
      );

    interface Pending {
      node: GenomeNode;
      parent: GenomeNode | null;
      depth: number;
      siblings: LayerTreeNode[];
      /** 额度用完时执行，在父节点上标记子树不完整。 */
      markCut: () => void;
    }
    const tree: LayerTreeNode[] = [];
    const queue: Pending[] = rootsInScope(options)
      .filter(({ node }) => isShown(node))
      .map(({ node, parent }) => ({
        node,
        parent,
        depth: 0,
        siblings: tree,
        markCut: () => undefined,
      }));
    let count = 0;
    let truncated = false;

    // 按层遍历：额度不足时先丢弃深层细节。深度优先会让靠前的分支耗尽额度，页面后半部分整段消失。
    // 遍历过程中会继续向 queue 追加子节点。
    for (const { node, parent, depth, siblings, markCut } of queue) {
      if (count >= maxNodes) {
        truncated = true;
        markCut();
        continue;
      }
      count += 1;

      const style = extractNodeStyleFor(node, parent);
      const output: LayerTreeNode = {
        id: nodeIdOf(node),
        name: stringify(node.name),
        type: stringify(node.type),
        ...style.layout,
      };
      if (style.typography?.text) output.text = style.typography.text;
      if (hasSlices(node)) output.hasSlice = true;
      const component = getString(node.masterName);
      if (component) output.component = component;
      if (withStyle) output.style = style;
      siblings.push(output);

      const children = childrenOf(node).filter(isShown);
      if (children.length === 0) continue;
      const markChildrenCut = (): void => {
        output.childCount = children.length;
      };
      // 起点不折叠，否则无法用 nodeId 查看切图内部。
      const collapsed =
        options.collapseSlices === true &&
        depth > 0 &&
        output.hasSlice === true &&
        !hasReadableContent(node);
      if (depth >= maxDepth || collapsed) {
        markChildrenCut();
        continue;
      }
      const nested: LayerTreeNode[] = [];
      for (const child of children) {
        queue.push({
          node: child,
          parent: node,
          depth: depth + 1,
          siblings: nested,
          markCut: () => {
            markChildrenCut();
            if (nested.length === 0) delete output.children;
          },
        });
      }
      output.children = nested;
    }

    return { tree, nodeCount: count, truncated, maxDepth, maxNodes };
  };

  const computeExtractTokens = (scope: ScopeOptions): DesignTokens => {
    const roots = rootsInScope(scope);
    const namedStyles = new Map<string, NamedStyle>();
    const addNamedStyle = (
      kind: NamedStyle["kind"],
      name: string | undefined,
      css: Record<string, string | undefined>,
    ): void => {
      if (!name) return;
      const key = `${kind}|${name}`;
      const existing = namedStyles.get(key);
      if (existing) {
        existing.count += 1;
        return;
      }
      const defined = Object.entries(css).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      );
      namedStyles.set(key, { kind, name, css: Object.fromEntries(defined), count: 1 });
    };
    const colors: string[] = [];
    const gradients: string[] = [];
    const fontFamilies: string[] = [];
    const fontSizes: number[] = [];
    const fontWeights: string[] = [];
    const lineHeights: number[] = [];
    const lineHeightDetails: LineHeightDetail[] = [];
    const letterSpacings: number[] = [];
    const radii: number[] = [];
    const spacing: number[] = [];
    const shadows: EffectStyle[] = [];

    const visit = (node: GenomeNode): void => {
      const style = extractNodeStyleFor(node);
      if (!style.visible) return;
      addNamedStyle("fill", style.styleNames?.fill, { background: style.css.background });
      addNamedStyle("layer", style.styleNames?.layer, {
        background: style.css.background,
        border: style.css.border,
        borderImage: style.css.borderImage,
        boxShadow: style.css.boxShadow,
      });
      addNamedStyle("text", style.styleNames?.text, {
        fontFamily: style.css.fontFamily,
        fontSize: style.css.fontSize,
        fontWeight: style.css.fontWeight,
        lineHeight: style.css.lineHeight,
        letterSpacing: style.css.letterSpacing,
      });
      for (const fill of style.fills) {
        if (fill.includes("gradient(")) gradients.push(fill);
        else if (!fill.startsWith("image:")) colors.push(fill);
      }
      for (const border of style.borders) if (border.color) colors.push(border.color);

      const typography = style.typography;
      if (typography) {
        if (typography.color?.includes("gradient(")) gradients.push(typography.color);
        else if (typography.color && !typography.color.startsWith("image:")) {
          colors.push(typography.color);
        }
        if (typography.fontFamily) fontFamilies.push(typography.fontFamily);
        if (typography.fontSize !== null) fontSizes.push(typography.fontSize);
        if (typography.fontWeight !== null) fontWeights.push(String(typography.fontWeight));
        if (typography.lineHeight !== null) lineHeights.push(typography.lineHeight);
        if (typography.lineHeightUnit !== null) {
          lineHeightDetails.push({
            value: typography.lineHeight,
            unit: typography.lineHeightUnit,
            css: style.css.lineHeight ?? null,
          });
        }
        if (typography.letterSpacing !== null) letterSpacings.push(typography.letterSpacing);
      }

      const radius = style.borderRadius;
      if (Array.isArray(radius)) radii.push(...radius);
      else if (radius !== null) radii.push(radius);

      shadows.push(...style.effects.filter((effect) => effect.kind === "shadow"));
      for (const child of childrenOf(node)) visit(child);
    };

    for (const { node } of roots) {
      visit(node);
      collectSpacing(node, spacing);
    }

    const countOf = <T>(arr: T[]): { value: T; count: number }[] => {
      const map = new Map<string, { value: T; count: number }>();
      for (const v of arr) {
        const k = JSON.stringify(v);
        const e = map.get(k);
        if (e) e.count += 1;
        else map.set(k, { value: v, count: 1 });
      }
      return [...map.values()].sort((a, b) => b.count - a.count);
    };
    return {
      units: unitsFor(roots[0]?.node ?? null),
      namedStyles: [...namedStyles.values()].sort((a, b) => b.count - a.count),
      colorCounts: countOf(colors),
      fontSizeCounts: countOf(fontSizes),
      spacingCounts: countOf(spacing),
      colors: uniqueSortedStrings(colors),
      gradients: uniqueSortedStrings(gradients),
      fontFamilies: uniqueSortedStrings(fontFamilies),
      fontSizes: uniqueSortedNumbers(fontSizes),
      fontWeights: uniqueSortedStrings(fontWeights),
      lineHeights: uniqueSortedNumbers(lineHeights),
      lineHeightDetails: uniqueByKey(lineHeightDetails, (detail) => JSON.stringify(detail)),
      letterSpacings: uniqueSortedNumbers(letterSpacings),
      radii: uniqueSortedNumbers(radii),
      spacing: uniqueSortedNumbers(spacing),
      shadows: uniqueByKey(shadows, (effect) => JSON.stringify(effect)),
    };
  };

  const flatten = (options: TraversalOptions = {}): FlatLayerIndex => {
    const maxNodes = bounded(
      options.maxNodes,
      TRAVERSAL_LIMITS.defaultMaxNodes,
      1,
      TRAVERSAL_LIMITS.hardMaxNodes,
    );
    const includeHidden = options.includeHidden === true;
    const frameId = options.frameId ?? null;
    const nodeId = options.nodeId ?? null;
    const key = `${frameId ?? ""}|${nodeId ?? ""}|${maxNodes}|${includeHidden ? 1 : 0}`;
    const cached = flattenCache.get(key);
    if (cached) return cached;
    return remember(
      flattenCache,
      key,
      computeFlatten({ frameId, nodeId, maxNodes, includeHidden }),
    );
  };

  const buildTree = (options: TreeOptions = {}): LayerTree => {
    const maxDepth = bounded(
      options.maxDepth,
      TRAVERSAL_LIMITS.defaultMaxDepth,
      0,
      TRAVERSAL_LIMITS.hardMaxDepth,
    );
    const maxNodes = bounded(
      options.maxNodes,
      TRAVERSAL_LIMITS.defaultMaxNodes,
      1,
      TRAVERSAL_LIMITS.hardMaxNodes,
    );
    const withStyle = options.withStyle !== false;
    const includeHidden = options.includeHidden === true;
    const collapseSlices = options.collapseSlices === true;
    const frameId = options.frameId ?? null;
    const nodeId = options.nodeId ?? null;
    const key = `${frameId ?? ""}|${nodeId ?? ""}|${maxDepth}|${maxNodes}|${withStyle ? 1 : 0}|${includeHidden ? 1 : 0}|${collapseSlices ? 1 : 0}`;
    const cached = treeCache.get(key);
    if (cached) return cached;
    return remember(
      treeCache,
      key,
      computeBuildTree({
        frameId,
        nodeId,
        maxDepth,
        maxNodes,
        withStyle,
        includeHidden,
        collapseSlices,
      }),
    );
  };

  const extractTokens = (scope: ScopeOptions = {}): DesignTokens => {
    const key = `${scope.frameId ?? ""}|${scope.nodeId ?? ""}`;
    return tokensCache.get(key) ?? remember(tokensCache, key, computeExtractTokens(scope));
  };

  const extractDesignMeta = (nodeMeta: JsonObject = {}): DesignMeta => {
    const frames = pages.map((page) => ({
      id: nodeIdOf(page),
      name: stringify(page.name, "Untitled"),
      ...getRect(page),
      childCount: childrenOf(page).length,
    }));
    const preview = asRecord(nodeMeta.preview);
    const rawUpdatedAt =
      pickDefined(nodeMeta, [
        "updatedAt",
        "updated_at",
        "updateTime",
        "_updateDate",
        "modifDate",
        "mtime",
      ]) ?? pickDefined(asRecord(nodeMeta.meta), ["uploadDate"]);
    const rawVersion = pickDefined(nodeMeta, ["versionId", "version_id"]);
    const source = asRecord(genome);
    const rawGenomeVersion = source.genomeVer ?? source.version;
    const isScalar = (value: unknown): value is string | number =>
      typeof value === "string" || typeof value === "number";

    return {
      id: stringify(pickDefined(nodeMeta, ["id", "nodeId"])),
      title: stringify(pickDefined(nodeMeta, ["name", "title"]), frames[0]?.name ?? "Untitled"),
      genomeVersion: isScalar(rawGenomeVersion) ? rawGenomeVersion : null,
      frameCount: frames.length,
      frames,
      units: unitsFor(null),
      designRatio: roundTo(designMeta.designRatio),
      designPlatform: getString(designMeta.designPlatform),
      preview: getString(preview.large) ?? getString(preview.normal),
      updatedAt: isScalar(rawUpdatedAt) ? rawUpdatedAt : null,
      version: {
        id: getString(rawVersion),
        number: roundTo(nodeMeta.versionLastNo),
        count: roundTo(nodeMeta.versionLen),
      },
    };
  };

  return {
    pages,
    pagesInScope: (frameId) => pagesInScope(pages, frameId),
    unitsFor,
    findNode,
    extractNodeStyle: extractNodeStyleFor,
    flatten,
    buildTree,
    extractTokens,
    extractDesignMeta,
  };
};
