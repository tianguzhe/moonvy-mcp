import { describe, expect, it } from "vitest";

import { loadConfig } from "../../src/config";
import {
  DEFAULT_API_BASE,
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_MAX_GENOME_BYTES,
  DEFAULT_RPX_BASE_WIDTH,
} from "../../src/constants";
import { parseDotEnv } from "../../src/utils/env";

describe("loadConfig", () => {
  it("applies defaults when no variables are set", () => {
    expect(loadConfig({})).toEqual({
      token: "",
      clientId: "",
      apiBase: DEFAULT_API_BASE,
      cacheTtlMs: DEFAULT_CACHE_TTL_MS,
      maxGenomeBytes: DEFAULT_MAX_GENOME_BYTES,
      maxGenomeUncompressedBytes: 200 * 1024 * 1024,
      cssUnit: "auto",
      rpxBaseWidth: DEFAULT_RPX_BASE_WIDTH,
      rpxScale: null,
      platform: "web",
      designRatio: null,
      debug: false,
    });
  });

  it("reads the target platform and ignores invalid values", () => {
    expect(loadConfig({ MOONVY_PLATFORM: " Android ", MOONVY_DESIGN_RATIO: "3" })).toMatchObject({
      platform: "android",
      designRatio: 3,
    });
    expect(loadConfig({ MOONVY_PLATFORM: "symbian", MOONVY_DESIGN_RATIO: "-1" })).toMatchObject({
      platform: "web",
      designRatio: null,
    });
  });

  it("reads every supported variable", () => {
    const config = loadConfig({
      MOONVY_TOKEN: " Bearer secret.token.value ",
      MOONVY_CLIENT_ID: " web:test-client ",
      MOONVY_API_BASE: "https://proxy.example.com/v2/",
      MOONVY_ALLOW_CUSTOM_API: "1",
      MOONVY_CACHE_TTL_MS: "1000",
      MOONVY_MAX_GENOME_BYTES: "2048",
      MOONVY_CSS_UNIT: "RPX",
      MOONVY_RPX_BASE_WIDTH: "375",
      MOONVY_RPX_SCALE: "1.5",
      MOONVY_DEBUG: "true",
    });
    expect(config).toMatchObject({
      token: "secret.token.value",
      clientId: "web:test-client",
      apiBase: "https://proxy.example.com/v2",
      cacheTtlMs: 1000,
      maxGenomeBytes: 2048,
      cssUnit: "rpx",
      rpxBaseWidth: 375,
      rpxScale: 1.5,
      debug: true,
    });
  });

  it("falls back to defaults for invalid values instead of failing", () => {
    const config = loadConfig({
      MOONVY_CACHE_TTL_MS: "-5",
      MOONVY_MAX_GENOME_BYTES: "abc",
      MOONVY_CSS_UNIT: "em",
      MOONVY_RPX_BASE_WIDTH: "0",
      MOONVY_RPX_SCALE: "0",
      MOONVY_DEBUG: "no",
    });
    expect(config).toMatchObject({
      cacheTtlMs: DEFAULT_CACHE_TTL_MS,
      maxGenomeBytes: DEFAULT_MAX_GENOME_BYTES,
      maxGenomeUncompressedBytes: 200 * 1024 * 1024,
      cssUnit: "auto",
      rpxBaseWidth: DEFAULT_RPX_BASE_WIDTH,
      rpxScale: null,
      debug: false,
    });
  });
});

describe("parseDotEnv", () => {
  it("parses assignments, quotes, comments and blank lines", () => {
    const parsed = parseDotEnv(
      [
        "# comment",
        "",
        "MOONVY_TOKEN=abc",
        'MOONVY_API_BASE="https://a.example.com/v2"',
        "EMPTY=",
        "SPACED = 'x y' ",
      ].join("\n"),
    );
    expect(parsed).toEqual({
      MOONVY_TOKEN: "abc",
      MOONVY_API_BASE: "https://a.example.com/v2",
      EMPTY: "",
      SPACED: "x y",
    });
  });
});
