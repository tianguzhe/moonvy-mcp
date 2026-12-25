import { describe, expect, it } from "vitest";

import { loadConfig } from "../../src/config";
import { runDoctor, type DoctorOptions } from "../../src/doctor";
import { sampleGenome } from "../fixtures/genome";
import { createFakeFetch, jsonResponse } from "../helpers/fakeFetch";

const FILE_URL = "https://moonvy.com/project/p/d/f";
const FOLDER_URL = "https://moonvy.com/project/p/d";
const GENOME_URL = "https://fs.moonvy.com/genome.json";

const check = (respond: () => Response, options: Partial<DoctorOptions> = {}) =>
  runDoctor({
    config: loadConfig({ MOONVY_TOKEN: "s3cret-token" }),
    fetchImpl: createFakeFetch((request) =>
      request.url === GENOME_URL ? jsonResponse(sampleGenome) : respond(),
    ).fetch,
    ...options,
  });

const design = () =>
  jsonResponse({ data: { node: { id: "f", files: { genome: { url: GENOME_URL } } } } });

describe("runDoctor", () => {
  it("passes when a design or a folder can be read, without printing the token", async () => {
    const file = await check(design, { url: FILE_URL });
    expect(file.ok).toBe(true);
    expect(file.lines).toHaveLength(3);
    expect(file.lines.join("\n")).not.toContain("s3cret-token");
    const folder = await check(() => jsonResponse({ list: [] }), { url: FOLDER_URL });
    expect(folder.ok).toBe(true);
  });

  it("gives different advice for each kind of failure", async () => {
    const advice = async (respond: () => Response, url = FILE_URL) => {
      const { ok, lines } = await check(respond, { url });
      expect(ok).toBe(false);
      return lines.at(-1);
    };
    expect(await advice(() => jsonResponse({}, 401))).toContain("token 已失效");
    expect(await advice(() => jsonResponse({}, 403))).toContain("有权限");
    // 月维对不存在的项目返回 400，而不是 404。
    expect(await advice(() => jsonResponse({ message: "not found project." }, 400))).toContain(
      "请确认链接",
    );
    expect(await advice(design, "https://example.com/x")).toContain("请确认链接");
    expect(await advice(() => jsonResponse({ changed: true }))).toContain("接口可能已变更");
    expect(
      await advice(() => {
        throw new TypeError("fetch failed");
      }),
    ).toContain("网络或代理");
  });

  it("does not claim the token works when it was not tested", async () => {
    const { ok, lines } = await check(design);
    expect(ok).toBe(true);
    expect(lines.at(-1)).toContain("未验证");
    const missing = await check(design, { config: loadConfig({}), url: FILE_URL });
    expect(missing.ok).toBe(false);
    expect(missing.lines.join("\n")).toContain("没有设置 MOONVY_TOKEN");
  });

  it("keeps checking after an old Node.js or a broken sharp", async () => {
    const { ok, lines } = await check(design, {
      url: FILE_URL,
      nodeVersion: "20.18.1",
      checkSharp: () => Promise.reject(new Error("no binary")),
    });
    expect(ok).toBe(false);
    expect(lines.join("\n")).toMatch(/版本过低[\s\S]*no binary[\s\S]*token 有效/);
    expect((await check(design, { nodeVersion: "20.19.0" })).ok).toBe(true);
  });
});
