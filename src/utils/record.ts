import type { JsonObject } from "../types/moonvy";

export type { JsonObject };

/** 判断是否为非数组对象。 */
export const isRecord = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 转为对象，非对象返回空对象。 */
export const asRecord = (value: unknown): JsonObject => (isRecord(value) ? value : {});

/** 转为数组，非数组返回空数组。 */
export const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** 取出数组中的对象元素。 */
export const records = (value: unknown): JsonObject[] => asArray(value).filter(isRecord);

/** 子节点列表。 */
export const childrenOf = (node: JsonObject | null | undefined): JsonObject[] =>
  records(node?.children);

/** 按顺序取第一个有值的别名；月维不同版本字段名不同，因此需要别名列表。 */
export const pickDefined = (source: unknown, keys: readonly string[]): unknown => {
  const record = asRecord(source);
  for (const key of keys) {
    const value = record[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return null;
};

/** 取非空字符串，否则返回 null。 */
export const getString = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

/** 转为字符串，空值返回 `fallback`。 */
export const stringify = (value: unknown, fallback = ""): string =>
  value === undefined || value === null ? fallback : String(value);
