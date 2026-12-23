import { describe, expect, it } from "vitest";

import { sanitizeFilename, toSafeStem } from "../../src/utils/filename";
import {
  clamp,
  roundTo,
  toFiniteNumber,
  toPositiveInteger,
  uniqueByKey,
  uniqueSortedNumbers,
  uniqueSortedStrings,
} from "../../src/utils/number";
import {
  asArray,
  asRecord,
  childrenOf,
  isRecord,
  pickDefined,
  records,
  stringify,
} from "../../src/utils/record";

describe("number utils", () => {
  it("toFiniteNumber accepts numbers and numeric strings only", () => {
    expect(toFiniteNumber(12.5)).toBe(12.5);
    expect(toFiniteNumber(" 12 ")).toBe(12);
    for (const value of [null, undefined, true, false, "", "  ", [], {}, "abc", NaN, Infinity]) {
      expect(toFiniteNumber(value)).toBeNull();
    }
  });

  it("roundTo rounds to the requested precision", () => {
    expect(roundTo(1.005, 2)).toBe(1); // binary floating point: 1.005 is slightly below
    expect(roundTo(2.34567, 2)).toBe(2.35);
    expect(roundTo(0.1 + 0.2)).toBe(0.3);
    expect(roundTo("x")).toBeNull();
  });

  it("clamp and toPositiveInteger fall back on invalid input", () => {
    expect(clamp(5, 0, 1, 9)).toBe(1);
    expect(clamp(-5, 0, 1, 9)).toBe(0);
    expect(clamp("x", 0, 1, 9)).toBe(9);
    expect(toPositiveInteger("3", 10)).toBe(3);
    expect(toPositiveInteger(2.5, 10)).toBe(10);
    expect(toPositiveInteger(0, 10)).toBe(10);
  });

  it("uniqueSorted* drops duplicates and nullish values", () => {
    expect(uniqueSortedNumbers([3, null, 1, 3, undefined, 2])).toEqual([1, 2, 3]);
    expect(uniqueSortedStrings(["b", "", "a", "b", null])).toEqual(["a", "b"]);
    expect(uniqueByKey([{ id: 1 }, { id: 1 }, { id: 2 }], (item) => String(item.id))).toEqual([
      { id: 1 },
      { id: 2 },
    ]);
  });
});

describe("record utils", () => {
  it("narrows unknown JSON values", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(asRecord("x")).toEqual({});
    expect(asArray(null)).toEqual([]);
    expect(records([1, { a: 1 }, null, { b: 2 }])).toEqual([{ a: 1 }, { b: 2 }]);
    expect(childrenOf({ children: [{ id: 1 }, "bad"] })).toEqual([{ id: 1 }]);
  });

  it("pickDefined returns the first defined alias", () => {
    expect(pickDefined({ a: null, b: "", c: 0 }, ["a", "b", "c"])).toBe(0);
    expect(pickDefined(undefined, ["a"])).toBeNull();
    expect(stringify(null, "fallback")).toBe("fallback");
    expect(stringify(12)).toBe("12");
  });
});

describe("filename utils", () => {
  it("replaces unsafe characters, whitespace and edge dots", () => {
    expect(sanitizeFilename('a/b\\c:d*e?f"g<h>i|j')).toBe("a_b_c_d_e_f_g_h_i_j");
    expect(sanitizeFilename("  my   icon  ")).toBe("my_icon");
    expect(sanitizeFilename("...hidden...")).toBe("hidden");
    expect(sanitizeFilename("x".repeat(200))).toHaveLength(120);
    expect(sanitizeFilename("")).toBe("asset");
    expect(sanitizeFilename(null)).toBe("asset");
  });

  it("toSafeStem avoids Windows reserved names and trailing dots", () => {
    expect(toSafeStem("CON")).toBe("_CON");
    expect(toSafeStem("nul.png")).toBe("_nul.png");
    expect(toSafeStem("com1")).toBe("_com1");
    expect(toSafeStem("icon.")).toBe("icon");
    expect(toSafeStem("search icon")).toBe("search_icon");
    expect(toSafeStem("...")).toBe("asset");
  });
});
