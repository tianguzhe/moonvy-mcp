import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toErrorMessage } from "../../src/errors";
import { loadDotEnv, parseDotEnv } from "../../src/utils/env";
import { createLogger } from "../../src/utils/logger";

describe("loadDotEnv", () => {
  let dir: string;
  let envFile: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "mcp-server-moonvy-env-"));
    envFile = join(dir, ".env");
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("returns an empty object when the file does not exist", async () => {
    expect(loadDotEnv(envFile, {})).toEqual({});
  });

  it("loads variables without overriding the real environment", async () => {
    await writeFile(envFile, "MOONVY_TOKEN=from-file\nMOONVY_API_BASE=https://file.test\n");
    const env = { MOONVY_TOKEN: "from-environment" };
    const parsed = loadDotEnv(envFile, env);
    expect(parsed).toEqual({ MOONVY_TOKEN: "from-file", MOONVY_API_BASE: "https://file.test" });
    expect(env).toEqual({
      MOONVY_TOKEN: "from-environment",
      MOONVY_API_BASE: "https://file.test",
    });
  });

  it("does not touch process.env when another target is given", async () => {
    await writeFile(envFile, "MOONVY_UNIT_TEST_PROBE=1\n");
    const previous = process.env.MOONVY_UNIT_TEST_PROBE;
    loadDotEnv(envFile, {});
    expect(process.env.MOONVY_UNIT_TEST_PROBE).toBe(previous);
  });

  it("rethrows filesystem errors other than a missing file", () => {
    // 读取目录会报 EISDIR，不属于文件不存在。
    expect(() => loadDotEnv(dir, {})).toThrowError(/EISDIR|EPERM|EBUSY/);
  });
});

describe("parseDotEnv edge cases", () => {
  it("ignores malformed lines and keeps empty values", () => {
    expect(parseDotEnv("JUST_A_WORD\nEMPTY=\n#comment\nA=1")).toEqual({ EMPTY: "", A: "1" });
    expect(parseDotEnv("")).toEqual({});
  });
});

describe("toErrorMessage", () => {
  it("handles errors, strings, serializable values and failures", () => {
    expect(toErrorMessage(new Error("boom"))).toBe("boom");
    expect(toErrorMessage("plain")).toBe("plain");
    expect(toErrorMessage({ code: 1 })).toBe('{"code":1}');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(toErrorMessage(circular)).toBe("Unknown error");
  });
});

describe("createLogger", () => {
  it("writes info output even when debug is disabled", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    createLogger(false).info("ready", { url: "http://127.0.0.1:8787" });
    expect(write).toHaveBeenCalledWith(
      '[moonvy-mcp-final] info ready {"url":"http://127.0.0.1:8787"}\n',
    );
    write.mockRestore();
  });

  it("writes debug output to stderr only when debug is enabled", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      createLogger(false).debug("hidden", { a: 1 });
      expect(write).not.toHaveBeenCalled();

      createLogger(true).debug("visible", { a: 1 });
      expect(write).toHaveBeenCalledTimes(1);
      expect(String(write.mock.calls[0]?.[0])).toMatch(
        /\[moonvy-mcp-final\] debug visible {"a":1}/,
      );

      createLogger(false).error("failed", new Error("reason"));
      createLogger(false).error("failed-without-reason");
      expect(write).toHaveBeenCalledTimes(3);
      expect(String(write.mock.calls[1]?.[0])).toContain("error failed: reason");
      expect(String(write.mock.calls[2]?.[0])).toContain("error failed-without-reason");
    } finally {
      write.mockRestore();
    }
  });
});
