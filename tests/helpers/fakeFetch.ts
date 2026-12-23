import type { Fetch } from "../../src/core/http";

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  /** 请求体解析后的 JSON。 */
  body: unknown;
}

export interface FakeFetch {
  fetch: Fetch;
  requests: RecordedRequest[];
}

type Responder = (request: RecordedRequest) => Response | Promise<Response>;

/** 构造 JSON 响应。 */
export const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** 构造记录请求的 `fetch` 替身，由 `respond` 返回响应。 */
export const createFakeFetch = (respond: Responder): FakeFetch => {
  const requests: RecordedRequest[] = [];
  const fetch: Fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    // data: 地址不需要网络，交给原生 fetch。
    if (url.startsWith("data:")) return globalThis.fetch(input, init);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const rawBody = typeof init?.body === "string" ? init.body : undefined;
    const request: RecordedRequest = {
      url,
      method: init?.method ?? "GET",
      headers,
      body: rawBody === undefined ? undefined : JSON.parse(rawBody),
    };
    requests.push(request);
    return respond(request);
  };
  return { fetch, requests };
};
