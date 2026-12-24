import { describe, expect, it } from "vitest";

import { normalizeToken } from "../../src/config";
import { parseMoonvyUrl, buildMoonvyUrl } from "../../src/core/url";
import { MoonvyError } from "../../src/errors";

describe("parseMoonvyUrl", () => {
  it("extracts project, directory and file IDs", () => {
    expect(
      parseMoonvyUrl("https://moonvy.com/project/project-id/dir-id/file-id?ignored=1#top"),
    ).toEqual({
      projectId: "project-id",
      dirId: "dir-id",
      fileId: "file-id",
      cleanUrl: "https://moonvy.com/project/project-id/dir-id/file-id",
    });
  });

  it("accepts project and directory URLs with fewer segments", () => {
    expect(parseMoonvyUrl("https://moonvy.com/project/p")).toMatchObject({
      projectId: "p",
      dirId: null,
      fileId: null,
    });
    expect(parseMoonvyUrl("https://moonvy.com/project/p/d/")).toMatchObject({
      dirId: "d",
      fileId: null,
    });
  });

  it("normalizes trailing slashes to the same cache URL", () => {
    expect(parseMoonvyUrl("https://moonvy.com/project/p/d/").cleanUrl).toBe(
      "https://moonvy.com/project/p/d",
    );
  });

  it("decodes percent-encoded identifiers and drops credentials", () => {
    const parsed = parseMoonvyUrl("https://user:pass@moonvy.com/project/a%20b/c");
    expect(parsed.projectId).toBe("a b");
    expect(parsed.cleanUrl).toBe("https://moonvy.com/project/a%20b/c");
  });

  it("rejects foreign hosts, malformed paths and unsupported protocols", () => {
    const invalid = [
      "https://example.com/project/a/b/c",
      "https://moonvy.com.evil.com/project/a",
      "https://moonvy.com/file/a/b",
      "https://moonvy.com/project/",
      "not a url",
      "ftp://moonvy.com/project/a",
      "https://moonvy.com/project/%E0%A4%A",
    ];
    const errorCode = (url: string): string | null => {
      try {
        parseMoonvyUrl(url);
        return null;
      } catch (error) {
        return (error as MoonvyError).code;
      }
    };
    expect(invalid.map(errorCode)).toEqual(invalid.map(() => "INVALID_URL"));
    expect(() => parseMoonvyUrl("https://example.com/project/a/b/c")).toThrowError(/moonvy\.com/);
  });
});

describe("buildMoonvyUrl", () => {
  it("nests a node under its parent unless both are the same", () => {
    expect(buildMoonvyUrl("p", "d", "f")).toBe("https://moonvy.com/project/p/d/f");
    expect(buildMoonvyUrl("p", "d", "d")).toBe("https://moonvy.com/project/p/d");
    expect(buildMoonvyUrl("p", null, "d")).toBe("https://moonvy.com/project/p/d");
  });
});

describe("normalizeToken", () => {
  it("accepts a raw token or a Bearer-prefixed one", () => {
    expect(normalizeToken("abc.def.ghi")).toBe("abc.def.ghi");
    expect(normalizeToken("Bearer abc.def.ghi")).toBe("abc.def.ghi");
    expect(normalizeToken("  bearer   abc.def.ghi  ")).toBe("abc.def.ghi");
    expect(normalizeToken(undefined)).toBe("");
  });
});
