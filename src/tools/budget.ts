import type { LayerTree } from "../types/style";
import { isRecord } from "../utils/record";

/** 重建图层树的次数上限；按比例估算通常两三次即可收敛。 */
const MAX_ATTEMPTS = 8;

/**
 * 在字符预算内返回尽可能多的图层。图层大小差异很大，无法由 `maxNodes` 预估，
 * 因此超出时按比例减少节点数重建；按层遍历保证先舍弃的是深层细节。
 * `render` 的第二个参数表示是否因预算而减少过图层。
 */
export const renderWithinBudget = (
  build: (maxNodes?: number) => LayerTree,
  render: (tree: LayerTree, cut: boolean) => string,
  maxChars: number,
): string => {
  let tree = build();
  let text = render(tree, false);
  if (text.length <= maxChars || tree.nodeCount <= 1) return text;

  // 说明、token 等固定内容不随节点数变化，估算比例时需要扣除。
  const minimal = render(build(1), true);
  for (let attempt = 0; attempt < MAX_ATTEMPTS && tree.nodeCount > 1; attempt += 1) {
    const ratio = (maxChars - minimal.length) / (text.length - minimal.length);
    const next = Math.floor(tree.nodeCount * Math.min(ratio, 1) * 0.95);
    if (next <= 1) break;
    tree = build(next);
    text = render(tree, true);
    if (text.length <= maxChars) return text;
  }
  return minimal;
};

/** 取总长度不超过预算的前若干项，至少一项，否则调用方无法继续推进。 */
export const takeWithinBudget = <T>(
  items: readonly T[],
  maxChars: number,
): { items: T[]; chars: number } => {
  let chars = 0;
  const taken: T[] = [];
  for (const item of items) {
    const size = JSON.stringify(item).length + 1;
    if (taken.length > 0 && chars + size > maxChars) break;
    taken.push(item);
    chars += size;
  }
  return { items: taken, chars };
};

/**
 * 缩短对象中过长的数组，使序列化后不超过预算；较短的数组优先完整保留，余量让给较长的。
 * 只处理对象各级属性上的数组，不进入数组元素；`omitted` 以属性路径为键，值为省略的条数。
 */
export const trimLists = <T extends object>(
  value: T,
  maxChars: number,
): { value: T; omitted: Record<string, number> } => {
  const omitted: Record<string, number> = {};
  const total = JSON.stringify(value).length;
  if (total <= maxChars) return { value, omitted };

  const lists: { path: string; items: unknown[]; size: number }[] = [];
  const collect = (source: object, prefix: string): void => {
    for (const [key, child] of Object.entries(source)) {
      const path = `${prefix}${key}`;
      if (Array.isArray(child)) {
        lists.push({ path, items: child, size: JSON.stringify(child).length });
      } else if (isRecord(child)) collect(child, `${path}.`);
    }
  };
  collect(value, "");

  let remaining = maxChars - (total - lists.reduce((sum, { size }) => sum + size, 0));
  const kept = new Map<string, unknown[]>();
  lists
    .toSorted((a, b) => a.size - b.size)
    .forEach(({ path, items, size }, index) => {
      const share = remaining / (lists.length - index);
      if (size <= share) {
        remaining -= size;
        return;
      }
      let used = 2;
      let count = 0;
      for (const item of items) {
        used += JSON.stringify(item).length + 1;
        if (used > share) break;
        count += 1;
      }
      kept.set(path, items.slice(0, count));
      remaining -= JSON.stringify(items.slice(0, count)).length;
      if (count < items.length) omitted[path] = items.length - count;
    });

  const rebuild = (source: object, prefix: string): object =>
    Object.fromEntries(
      Object.entries(source).map(([key, child]) => {
        const path = `${prefix}${key}`;
        return [key, kept.get(path) ?? (isRecord(child) ? rebuild(child, `${path}.`) : child)];
      }),
    );
  return { value: rebuild(value, "") as T, omitted };
};
