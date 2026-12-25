import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";

import pkg from "../../package.json";

/** 构建产物中的 CLI 入口。 */
const BIN = join(process.cwd(), "dist", "index.js");

const run = (args: string[], cwd = process.cwd(), env = process.env) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });

describe("CLI (dist/index.js)", () => {
  it("starts with Node.js, so that both npx and bunx can run it", async () => {
    // bunx 也认这一行；写成 bun 时，只装了 Node.js 的电脑会无法启动。
    expect((await readFile(BIN, "utf8")).split("\n")[0]).toBe("#!/usr/bin/env node");
  });

  it("prints the version and help without starting a server", async () => {
    const version = await run(["--version"]);
    expect(version.stdout.trim()).toBe(pkg.version);

    const help = await run(["--help"]);
    expect(help.stdout).toContain("moonvy-mcp doctor");
    expect(help.stdout).toContain("MOONVY_TOKEN");
    expect(help.stderr).toBe("");
  });

  it("explains wrong review usage and unknown commands", async () => {
    const usage = await run(["review"]);
    expect(usage).toMatchObject({ code: 1, stdout: "" });
    expect(usage.stderr).toContain("usage: review <url> [report.html]");

    const unknown = await run(["reviw"]);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("unknown command reviw");
  });

  it("starts without sharp, and doctor names it as the problem", async () => {
    const dir = await mkdtemp(join(tmpdir(), "moonvy-no-sharp-"));
    try {
      const hook = join(dir, "block-sharp.cjs");
      // 模拟原生文件没有装上：任何对 sharp 的加载都失败。
      await writeFile(
        hook,
        `require("node:module").registerHooks({ resolve(name, context, next) {
          if (name === "sharp") throw new Error("sharp is blocked");
          return next(name, context);
        } });`,
      );
      const env = {
        ...process.env,
        MOONVY_TOKEN: "",
        NODE_OPTIONS: `--require "${hook.replaceAll("\\", "/")}"`,
      };
      const version = await run(["--version"], undefined, env);
      expect(version).toMatchObject({ code: 0, stderr: "" });
      const doctor = await run(["doctor"], undefined, env);
      expect(doctor.code).toBe(1);
      expect(doctor.stdout).toContain("sharp is blocked");
      expect(doctor.stdout).toContain("没有设置 MOONVY_TOKEN");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reports an explicit env file that does not exist", async () => {
    const path = join(tmpdir(), "moonvy-no-such-file.env");
    const { code, stderr } = await run([], undefined, { ...process.env, MOONVY_ENV_FILE: path });
    expect(code).toBe(0);
    expect(stderr).toContain(`MOONVY_ENV_FILE ${path} does not exist`);
  });

  it("serves the stdio protocol and reads configuration from an explicit env file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mcp-server-moonvy-e2e-"));

    try {
      await writeFile(join(dir, ".env"), "MOONVY_TOKEN=env-file-token\n");

      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [BIN],
        cwd: dir,
        env: { ...process.env, MOONVY_ENV_FILE: join(dir, ".env"), MOONVY_DEBUG: "1" },
      });
      const client = new Client({ name: "e2e", version: "0.0.0" });
      await client.connect(transport);

      const { tools } = await client.listTools();
      expect(tools).toHaveLength(26);

      const parsed = await client.callTool({
        name: "moonvy_parse_url",
        arguments: { url: "https://moonvy.com/project/p/d/f" },
      });
      expect(parsed.isError).toBeUndefined();
      expect(JSON.parse(String((parsed.content as { text: string }[])[0]?.text))).toMatchObject({
        projectId: "p",
        fileId: "f",
      });
      await client.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("warns on stderr when the token is missing and stays usable", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN],
      cwd: tmpdir(),
      env: { PATH: process.env.PATH ?? "", MOONVY_DEBUG: "1" },
      stderr: "pipe",
    });
    const client = new Client({ name: "e2e", version: "0.0.0" });
    const stderr: string[] = [];
    transport.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk.toString()));
    await client.connect(transport);

    const parsed = await client.callTool({
      name: "moonvy_parse_url",
      arguments: { url: "https://moonvy.com/project/p/d/f" },
    });
    expect(parsed.isError).toBeUndefined();
    const denied = await client.callTool({
      name: "moonvy_get_design",
      arguments: { url: "https://moonvy.com/project/p/d/f" },
    });
    expect(denied.isError).toBe(true);
    await client.close();
    expect(stderr.join("")).toContain("MOONVY_TOKEN is not set");
  });
});
