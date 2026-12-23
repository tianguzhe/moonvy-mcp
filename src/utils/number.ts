/** 转为有限数值，只接受数字和数字字符串；空值、布尔、数组、对象返回 null。 */
export const toFiniteNumber = (value: unknown): number | null => {
  let number: number;
  if (typeof value === "number") {
    number = value;
  } else if (typeof value === "string" && value.trim() !== "") {
    number = Number(value);
  } else {
    return null;
  }
  return Number.isFinite(number) ? number : null;
};

/** 保留 `precision` 位小数，非数值返回 null。 */
export const roundTo = (value: unknown, precision = 4): number | null => {
  const number = toFiniteNumber(value);
  if (number === null) return null;
  const factor = 10 ** precision;
  return Math.round(number * factor) / factor;
};

/** 限制在 `[min, max]` 内，非数值返回 `fallback`。 */
export const clamp = (value: unknown, min: number, max: number, fallback: number): number => {
  const number = toFiniteNumber(value);
  return number === null ? fallback : Math.min(max, Math.max(min, number));
};

/** 取正整数，否则返回 `fallback`。 */
export const toPositiveInteger = (value: unknown, fallback: number): number => {
  const number = toFiniteNumber(value);
  return number !== null && Number.isInteger(number) && number > 0 ? number : fallback;
};

/** 去重并升序排列，忽略空值。 */
export const uniqueSortedNumbers = (values: readonly (number | null | undefined)[]): number[] => {
  const distinct = new Set<number>();
  for (const value of values) {
    if (value !== null && value !== undefined) distinct.add(value);
  }
  return [...distinct].sort((a, b) => a - b);
};

/** 去重并排序，忽略空字符串。 */
export const uniqueSortedStrings = (values: readonly (string | null | undefined)[]): string[] => {
  const distinct = new Set<string>();
  for (const value of values) {
    if (value) distinct.add(value);
  }
  return [...distinct].sort((a, b) => a.localeCompare(b));
};

/** 按 key 去重，保持原顺序。 */
export const uniqueByKey = <T>(items: readonly T[], key: (item: T) => string): T[] => {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of items) {
    const id = key(item);
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(item);
  }
  return result;
};
