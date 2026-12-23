import { describe, expect, it } from "vitest";

import { redact, redactSecrets } from "../../src/utils/redact";

describe("redact", () => {
  it("masks values under sensitive keys at any depth", () => {
    const input = {
      token: "abc",
      nested: { access_token: "abc", refreshToken: "abc", Authorization: "abc", keep: "x" },
      list: [{ password: "abc" }, { cookie: "abc" }],
    };
    expect(redact(input)).toEqual({
      token: "[REDACTED]",
      nested: {
        access_token: "[REDACTED]",
        refreshToken: "[REDACTED]",
        Authorization: "[REDACTED]",
        keep: "x",
      },
      list: [{ password: "[REDACTED]" }, { cookie: "[REDACTED]" }],
    });
  });

  it("does not mask keys that merely contain a sensitive word", () => {
    expect(redact({ tokenizer: "x", mySecretSauce: "x" })).toEqual({
      tokenizer: "x",
      mySecretSauce: "x",
    });
  });

  it("strips query strings and credentials from URL-like fields", () => {
    expect(redact({ url: "https://fs.moonvy.com/a.png?sign=secret#h" })).toEqual({
      url: "https://fs.moonvy.com/a.png",
    });
    expect(redact({ preview: "https://u:p@moonvy.com/x?token=1" })).toEqual({
      preview: "https://moonvy.com/x",
    });
  });

  it("scrubs bearer tokens and JWTs from strings", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc_-DEF";
    expect(redact({ message: `Authorization failed for Bearer ${jwt}` })).toEqual({
      message: "Authorization failed for Bearer [REDACTED]",
    });
    expect(redactSecrets(`got ${jwt} back`)).toBe("got [REDACTED_JWT] back");
  });

  it("passes primitives through unchanged", () => {
    expect(redact({ n: 1, b: true, nil: null, s: "plain" })).toEqual({
      n: 1,
      b: true,
      nil: null,
      s: "plain",
    });
  });
});

describe("tool 结果包装", () => {
  it("返回值序列化为 JSON 文本，异常转换为 isError 结果", async () => {
    const { fail, ok, tool } = await import("../../src/tools/response");
    const wrapped = tool(async (value: { token: string }) => ({ token: value.token }));

    expect(await wrapped({ token: "secret" })).toEqual({
      content: [{ type: "text", text: '{\n  "token": "[REDACTED]"\n}' }],
    });
    expect(ok({ a: 1 }).isError).toBeUndefined();
    expect(fail(new Error("Bearer abc.def"))).toEqual({
      isError: true,
      content: [{ type: "text", text: "Moonvy MCP error: Bearer [REDACTED]" }],
    });
  });
});

describe("tool 结果包装", () => {
  it("返回值序列化为 JSON 文本，异常转换为 isError 结果", async () => {
    const { fail, ok, tool } = await import("../../src/tools/response");
    const wrapped = tool(async (value: { token: string }) => ({ token: value.token }));

    expect(await wrapped({ token: "secret" })).toEqual({
      content: [{ type: "text", text: '{\n  "token": "[REDACTED]"\n}' }],
    });
    expect(ok({ a: 1 }).isError).toBeUndefined();
    expect(fail(new Error("Bearer abc.def"))).toEqual({
      isError: true,
      content: [{ type: "text", text: "Moonvy MCP error: Bearer [REDACTED]" }],
    });
  });
});
