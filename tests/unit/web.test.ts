import { describe, expect, it } from "vitest";

import { loadConfig } from "../../src/config";
import type { MoonvyClient } from "../../src/core/client";
import { startWebDashboard } from "../../src/web";

describe("web dashboard", () => {
  it("serves a local health API and the dashboard shell", async () => {
    const client = {
      getCacheStats: () => ({
        design: { entries: 2, hits: 4, misses: 3, inflightDedupes: 1 },
        listing: { entries: 1, hits: 5, misses: 2, inflightDedupes: 0 },
      }),
    } as Pick<MoonvyClient, "getCacheStats"> as MoonvyClient;
    const server = await startWebDashboard({
      client,
      config: loadConfig({ MOONVY_TOKEN: "secret", MOONVY_PLATFORM: "web" }),
      port: 0,
    });
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("dashboard did not bind");
      const base = `http://127.0.0.1:${address.port}`;
      const [page, health] = await Promise.all([fetch(`${base}/`), fetch(`${base}/api/health`)]);
      expect(page.headers.get("content-type")).toContain("text/html");
      expect(await page.text()).toContain("Moonvy MCP / Control Room");
      expect(health.headers.get("cache-control")).toBe("no-store");
      expect(await health.json()).toMatchObject({
        apiHost: "api.moonvy.com",
        tokenConfigured: true,
        cache: { design: { hits: 4 }, listing: { entries: 1 } },
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("returns 404 for unknown routes", async () => {
    const client = {
      getCacheStats: () => ({ design: {}, listing: {} }),
    } as unknown as MoonvyClient;
    const server = await startWebDashboard({ client, config: loadConfig({}), port: 0 });
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("dashboard did not bind");
      const response = await fetch(`http://127.0.0.1:${address.port}/missing`);
      expect(response.status).toBe(404);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("keeps the dashboard read-only", async () => {
    const client = {
      getCacheStats: () => ({ design: {}, listing: {} }),
    } as unknown as MoonvyClient;
    const server = await startWebDashboard({ client, config: loadConfig({}), port: 0 });
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("dashboard did not bind");
      const response = await fetch(`http://127.0.0.1:${address.port}/api/health`, {
        method: "POST",
      });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, HEAD");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
