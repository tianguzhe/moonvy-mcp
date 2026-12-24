import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { DesignReview } from "../../src/core/review";
import { renderReview } from "../../src/core/reviewPage";
import { pngDataUrl } from "../helpers/resources";

const CHROME = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
].find((path) => path && existsSync(path));

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 有限次重试：浏览器启动和页面切换没有可等待的统一信号。 */
const until = async <T>(read: () => Promise<T | undefined>, label: string): Promise<T> => {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    const value = await read().catch(() => undefined);
    if (value) return value;
    await wait(100);
  }
  throw new Error(`timed out: ${label}`);
};

const designsOf = async (): Promise<DesignReview[]> => {
  const image = await pngDataUrl(420, 909, "#ffffff");
  const box = { page: 0, left: 10, top: 20, width: 10, height: 5 };
  const base = { url: "https://moonvy.com/x", pages: [{ name: "页", image }], fonts: [] };
  const icon = { kind: "icon" as const, name: "对勾", detail: "9×9", count: 1, boxes: [box] };
  return [
    { ...base, name: "甲", items: [{ ...icon, group: "icon-0" }] },
    { ...base, name: "乙", items: [{ ...icon, group: "icon-0" }] },
    { ...base, name: "丙", items: [{ ...icon, kind: "picture", name: "默认头像" }] },
    { ...base, name: "丁", items: [] },
  ];
};

// 不为此引入浏览器依赖：直接用本机的 Chrome，没有就跳过。
describe.skipIf(!CHROME)("review page in a browser", () => {
  let dir = "";
  let chrome: ChildProcess;
  let socket: WebSocket;
  let nextId = 0;
  const pending = new Map<number, (message: { result?: unknown; error?: unknown }) => void>();
  const problems: string[] = [];

  const send = <T>(method: string, params: object = {}): Promise<T> =>
    new Promise((resolve, reject) => {
      nextId += 1;
      pending.set(nextId, ({ result, error }) =>
        error ? reject(new Error(JSON.stringify(error))) : resolve(result as T),
      );
      socket.send(JSON.stringify({ id: nextId, method, params }));
    });
  const run = async <T>(expression: string): Promise<T> => {
    const { result } = await send<{ result: { value: T } }>("Runtime.evaluate", {
      expression,
      returnByValue: true,
    });
    return result.value;
  };
  const see = (expression: string) => until(() => run<boolean>(expression), expression);
  const click = (selector: string) =>
    run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const mouse = (type: string, x: number, y: number) =>
    send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: 1, clickCount: 1 });
  const settled = () => see(`!document.body.classList.contains("moving")`);
  const camera = () => run<string>(`document.querySelector(".wall").style.transform`);

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "moonvy-page-"));
    const file = join(dir, "report.html");
    await writeFile(file, renderReview(await designsOf(), { truncated: false }));
    const profile = join(dir, "profile");
    chrome = spawn(
      CHROME ?? "",
      [
        "--headless=new",
        "--no-sandbox",
        "--no-first-run",
        "--window-size=1440,900",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        pathToFileURL(file).href,
      ],
      { stdio: "ignore" },
    );
    const target = await until(async () => {
      const [port] = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n");
      const list = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as {
        url: string;
        webSocketDebuggerUrl: string;
      }[];
      return list.find(({ url }) => url.startsWith("file:"));
    }, "Chrome did not start");
    socket = new WebSocket(target.webSocketDebuggerUrl);
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(String(data)) as {
        id?: number;
        method?: string;
        result?: unknown;
        error?: unknown;
      };
      if (message.id !== undefined) pending.get(message.id)?.(message);
      else if (message.method === "Runtime.exceptionThrown") problems.push(String(data));
    });
    await new Promise((resolve) => socket.addEventListener("open", resolve));
    await send("Runtime.enable");
    await see(`document.querySelector(".wall")?.style.transform`);
    await settled();
  }, 30_000);

  afterAll(async () => {
    socket?.close();
    if (chrome && chrome.exitCode === null) {
      const exited = new Promise((resolve) => chrome.once("exit", resolve));
      chrome.kill();
      await exited;
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it("walks through every problem, answers a shared icon once and keeps the answers", async () => {
    expect(await run(`document.querySelector("h1").textContent`)).toBe("1 个要改，1 个需要确认");
    const start = await camera();
    await click(".go");
    await see(`location.hash === "#d0-1" && !!document.querySelector(".board.on")`);
    await settled();
    expect(await camera()).not.toBe(start);

    // 从另一处回答，两处都算处理过，并直接去下一个问题。
    await run(`location.hash = "d1-1"`);
    await see(`document.querySelector(".panel:not([hidden])")?.dataset.at === "d1"`);
    await click(".panel:not([hidden]) .task.on [data-answer=fixed]");
    await see(`location.hash === "#d2-1"`);
    expect(await run(`document.querySelectorAll(".mark.done").length`)).toBe(2);
    expect(await run(`document.querySelector("h1").textContent`)).toBe("还剩 1 个");

    await see(`!!document.querySelector(".panel:not([hidden]) .task.on")`);
    await click(".panel:not([hidden]) .task.on [data-answer=skip]");
    await see(`document.querySelector("h1").textContent === "都处理完了"`);
    await see(`!document.body.classList.contains("focus")`);

    await run(`window.before = true; location.reload()`);
    await see(`!window.before && document.querySelector("h1")?.textContent === "都处理完了"`);
    await settled();
    expect(problems).toEqual([]);
  });

  it("keeps earlier answers when one is changed right after opening", async () => {
    await run(`window.before = true; location.reload()`);
    await see(`!window.before && document.readyState === "complete"`);
    // 记录要稍后才读取；此时再点一次“已修改”应当只撤销这一条。
    await click("[data-task=d0-1] [data-answer=fixed]");
    expect(await run(`Object.values(localStorage)`)).toEqual([`{"d2-1":"skip"}`]);
    expect(problems).toEqual([]);
  });

  it("drags the canvas without opening a design, and opens one on a plain click", async () => {
    await run(`location.hash = ""`);
    await see(`!document.body.classList.contains("focus")`);
    await settled();
    const { x, y } = await run<{ x: number; y: number }>(
      `(() => { const r = document.querySelector('.board[data-for=d3]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    );
    const before = await camera();
    await mouse("mousePressed", x, y);
    await mouse("mouseMoved", x + 20, y + 10);
    await mouse("mouseMoved", x + 40, y + 20);
    await mouse("mouseReleased", x + 40, y + 20);
    expect(await camera()).not.toBe(before);
    expect(await run(`document.body.classList.contains("focus")`)).toBe(false);

    await mouse("mousePressed", x + 40, y + 20);
    await mouse("mouseReleased", x + 40, y + 20);
    await see(`document.querySelector(".panel:not([hidden])")?.dataset.at === "d3"`);
    expect(problems).toEqual([]);
  });

  it("filters designs by name", async () => {
    await run(`location.hash = "find"`);
    await see(`document.querySelector("dialog.find").open`);
    await run(
      `(() => { const f = document.querySelector(".find input"); f.value = "丙"; f.dispatchEvent(new Event("input")); })()`,
    );
    expect(await run(`document.querySelectorAll(".find li:not([hidden])").length`)).toBe(1);
    await click(".find li:not([hidden]) a");
    await see(`!document.querySelector("dialog[open]") && location.hash === "#d2"`);
    expect(problems).toEqual([]);
  });
});
