import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requestBytes, postJson } from "../../src/core/http";
import { isMoonvyError, MoonvyError } from "../../src/errors";
import { createFakeFetch, jsonResponse } from "../helpers/fakeFetch";

const TOKEN = "secret-token-123";

describe("requestBytes", () => {
  it("returns status, content type and bytes", async () => {
    const { fetch, requests } = createFakeFetch(
      () => new Response("hello", { headers: { "content-type": "text/plain" } }),
    );
    const response = await requestBytes(
      "https://a.moonvy.com/x",
      { timeoutMs: 1000, label: "Test" },
      fetch,
    );
    expect(response).toEqual({
      status: 200,
      contentType: "text/plain",
      bytes: new TextEncoder().encode("hello"),
    });
    expect(requests[0]?.method).toBe("GET");
  });

  it("reports non-2xx statuses with a redacted snippet", async () => {
    const { fetch } = createFakeFetch(
      () => new Response(`denied for Bearer ${TOKEN}`, { status: 403 }),
    );
    const error = await requestBytes(
      "https://a.moonvy.com/x",
      { timeoutMs: 1000, label: "Download" },
      fetch,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MoonvyError);
    expect(error).toMatchObject({ code: "HTTP_ERROR", status: 403 });
    expect((error as Error).message).toBe(
      "Download returned HTTP 403: denied for Bearer [REDACTED].",
    );
  });

  it("truncates long error bodies instead of dropping them", async () => {
    const jwt = `eyJ${"a".repeat(600)}.${"b".repeat(20)}.${"c".repeat(20)}`;
    const { fetch } = createFakeFetch(
      () => new Response(`expired ${jwt} ${"x".repeat(100_000)}`, { status: 401 }),
    );
    const error = await requestBytes(
      "https://fs.moonvy.com/a",
      { timeoutMs: 1_000, label: "Download" },
      fetch,
    ).catch((e: unknown) => e as Error);
    expect(error).toMatchObject({ status: 401 });
    const message = (error as Error).message;
    // 必须先脱敏再截断，否则被切断的 JWT 无法识别。
    expect(message).toContain("HTTP 401: expired [REDACTED_JWT] xxx");
    expect(message.length).toBeLessThan(500);
  });

  it("enforces maxBytes even without a content-length header", async () => {
    const { fetch } = createFakeFetch(() => new Response("0123456789"));
    await expect(
      requestBytes(
        "https://a.moonvy.com/x",
        { timeoutMs: 1000, maxBytes: 5, label: "Download" },
        fetch,
      ),
    ).rejects.toMatchObject({ code: "LIMIT_EXCEEDED" });
  });

  it("rejects early when content-length exceeds maxBytes", async () => {
    const { fetch } = createFakeFetch(
      () => new Response("x", { headers: { "content-length": "999" } }),
    );
    await expect(
      requestBytes(
        "https://a.moonvy.com/x",
        { timeoutMs: 1000, maxBytes: 5, label: "Download" },
        fetch,
      ),
    ).rejects.toThrowError(/exceeds the configured limit of 5 bytes/);
  });

  it("maps network failures and timeouts to HTTP_ERROR", async () => {
    const failing = createFakeFetch(() => {
      throw new Error("getaddrinfo ENOTFOUND a.test");
    });
    await expect(
      requestBytes("https://a.moonvy.com/x", { timeoutMs: 1000, label: "Download" }, failing.fetch),
    ).rejects.toMatchObject({ code: "HTTP_ERROR" });

    const aborting = createFakeFetch(() => {
      const error = new Error("The operation was aborted");
      error.name = "AbortError";
      throw error;
    });
    await expect(
      requestBytes(
        "https://a.moonvy.com/x",
        { timeoutMs: 1000, label: "Download" },
        aborting.fetch,
      ),
    ).rejects.toThrowError(/timed out after 1000 ms/);
  });
});

describe("requestBytes retries", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout"] }));
  afterEach(() => void vi.useRealTimers());

  const request = async (statuses: number[]) => {
    let call = 0;
    const { fetch, requests } = createFakeFetch(
      () => new Response("body", { status: statuses[call++] ?? 200 }),
    );
    const settle = async (): Promise<unknown> => {
      try {
        return await requestBytes(
          "https://a.moonvy.com/x",
          { timeoutMs: 1000, label: "Test" },
          fetch,
        );
      } catch (error) {
        return error;
      }
    };
    const pending = settle();
    await vi.runAllTimersAsync();
    return { result: await pending, calls: requests.length };
  };

  it("retries transient statuses until they succeed", async () => {
    const { result, calls } = await request([429, 503, 200]);
    expect(result).toMatchObject({ status: 200 });
    expect(calls).toBe(3);
  });

  it("gives up after a bounded number of attempts", async () => {
    const { result, calls } = await request([503, 503, 503, 200]);
    expect(result).toMatchObject({ code: "HTTP_ERROR", status: 503 });
    expect(calls).toBe(3);
  });

  it("replaces a stalled download once", async () => {
    let calls = 0;
    const fetch = (async (_url: string, init: RequestInit) => {
      calls += 1;
      if (calls > 1) return new Response("ok");
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    }) as unknown as typeof globalThis.fetch;
    const init = { timeoutMs: 60_000, stallMs: 10_000, label: "Download" };
    const pending = requestBytes("https://a.moonvy.com/x", init, fetch);
    await vi.runAllTimersAsync();
    expect((await pending).bytes).toEqual(new TextEncoder().encode("ok"));
    expect(calls).toBe(2);
  });

  it("does not retry permanent failures", async () => {
    const { result, calls } = await request([401, 200]);
    expect(result).toMatchObject({ status: 401 });
    expect(calls).toBe(1);
  });
});

describe("requestBytes timeouts", () => {
  const timeoutMessage = "Download timed out after 20 ms.";

  it("reports a timeout while waiting for the response", async () => {
    const hang = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as unknown as typeof fetch;
    await expect(
      requestBytes("https://a.moonvy.com/x", { timeoutMs: 20, label: "Download" }, hang),
    ).rejects.toMatchObject({ code: "HTTP_ERROR", message: timeoutMessage });
  });

  it("reports a timeout while reading the body", async () => {
    const stall = (async (_url: string, init: RequestInit) =>
      new Response(
        new ReadableStream({
          start(controller) {
            init.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
          },
        }),
      )) as unknown as typeof fetch;
    await expect(
      requestBytes("https://a.moonvy.com/x", { timeoutMs: 20, label: "Download" }, stall),
    ).rejects.toMatchObject({ code: "HTTP_ERROR", message: timeoutMessage });
  });
});

describe("postJson", () => {
  const init = { token: TOKEN, body: { a: 1 }, path: "/anynode/get", timeoutMs: 1000 };

  it("sends a bearer-authenticated JSON body and parses the response", async () => {
    const { fetch, requests } = createFakeFetch(() => jsonResponse({ ok: true }));
    await expect(postJson("https://a.moonvy.com/anynode/get", init, fetch)).resolves.toEqual({
      ok: true,
    });
    expect(requests[0]).toMatchObject({
      url: "https://a.moonvy.com/anynode/get",
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TOKEN}`,
      },
      body: { a: 1 },
    });
  });

  it("maps API failures to API_ERROR without leaking the token", async () => {
    const { fetch } = createFakeFetch(() => new Response(`Bearer ${TOKEN}`, { status: 401 }));
    const error = await postJson("https://a.moonvy.com/anynode/get", init, fetch).catch(
      (e: unknown) => e,
    );
    expect(isMoonvyError(error)).toBe(true);
    expect(error).toMatchObject({ code: "API_ERROR", status: 401 });
    expect((error as Error).message).not.toContain(TOKEN);
  });

  it("maps non-JSON responses to DECODE_ERROR", async () => {
    const { fetch } = createFakeFetch(() => new Response("<html>gateway</html>"));
    await expect(postJson("https://a.moonvy.com/anynode/get", init, fetch)).rejects.toMatchObject({
      code: "DECODE_ERROR",
    });
  });
});

describe("filesystem helpers", () => {
  const dir = join(tmpdir(), `mcp-server-moonvy-fs-${process.pid}`);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("writeFileExclusive creates a file once and refuses to overwrite", async () => {
    const { ensureDirectory, resolveOutputDir, writeFileExclusive } =
      await import("../../src/utils/fs");
    await rm(dir, { recursive: true, force: true });
    const root = resolveOutputDir(dir);
    await ensureDirectory(join(root, "nested"));
    await writeFileExclusive(join(root, "nested", "a.png"), new TextEncoder().encode("abc"));

    expect(await readFile(join(root, "nested", "a.png"), "utf8")).toBe("abc");
    await expect(
      writeFileExclusive(join(root, "nested", "a.png"), new TextEncoder().encode("zzz")),
    ).rejects.toMatchObject({ code: "IO_ERROR" });
    expect(await readFile(join(root, "nested", "a.png"), "utf8")).toBe("abc");
  });

  it("resolveOutputDir rejects relative paths", async () => {
    const { resolveOutputDir } = await import("../../src/utils/fs");
    expect(() => resolveOutputDir("assets")).toThrowError(/absolute/);
  });
});
