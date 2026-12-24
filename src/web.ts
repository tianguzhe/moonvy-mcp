import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";

import type { MoonvyConfig } from "./config";
import { SERVER_NAME, SERVER_VERSION } from "./constants";
import type { MoonvyClient } from "./core/client";

export interface WebDashboardOptions {
  client: MoonvyClient;
  config: MoonvyConfig;
  port?: number;
  host?: string;
}

/** 在默认系统浏览器打开本地控制台。失败时静默，不影响 MCP 服务。 */
export const openWebDashboard = (url: string): void => {
  const command =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  const child = spawn(command, args, { detached: true, stdio: "ignore" });
  child.once("error", () => undefined);
  child.unref();
};

const DASHBOARD_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Moonvy MCP / Control Room</title>
<style>
:root{color-scheme:dark;--ink:#e9f1ed;--muted:#91a39f;--line:#263835;--panel:#10201e;--bg:#071110;--hot:#f4a261;--cool:#72d6c2;--danger:#ff7b72}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at 12% 0%,#18342f 0,#0b1b19 34%,var(--bg) 72%);color:var(--ink);font:14px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;min-height:100vh}
body:before{content:"";position:fixed;inset:0;pointer-events:none;opacity:.18;background-image:linear-gradient(#fff1 1px,transparent 1px),linear-gradient(90deg,#fff1 1px,transparent 1px);background-size:34px 34px;mask-image:linear-gradient(to bottom,#000,transparent 80%)}
main{width:min(1180px,calc(100% - 40px));margin:0 auto;padding:42px 0 56px;position:relative}.eyebrow{color:var(--cool);letter-spacing:.16em;font-size:11px;text-transform:uppercase}.head{display:flex;align-items:end;justify-content:space-between;gap:20px;margin:12px 0 34px}.head h1{font:500 clamp(30px,5vw,56px)/.95 Georgia,serif;letter-spacing:-.04em;margin:0}.head p{color:var(--muted);max-width:430px;margin:0}.pulse{display:inline-flex;align-items:center;gap:8px;color:var(--cool);font-size:12px}.pulse i{width:8px;height:8px;background:var(--cool);border-radius:50%;box-shadow:0 0 18px var(--cool);animation:pulse 1.8s infinite}@keyframes pulse{50%{opacity:.35;transform:scale(.75)}}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.card,.panel{background:linear-gradient(145deg,#142824dd,#0b1716dd);border:1px solid var(--line);box-shadow:0 16px 50px #0004;border-radius:16px}.card{padding:18px;min-height:112px}.label{color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.1em}.value{font-size:30px;margin-top:12px;color:var(--hot)}.sub{color:var(--muted);font-size:11px;margin-top:3px}.layout{display:grid;grid-template-columns:1.25fr .75fr;gap:12px;margin-top:12px}.panel{padding:22px}.panel h2{font:500 22px/1.1 Georgia,serif;margin:0 0 18px}.metric{display:flex;justify-content:space-between;border-bottom:1px solid var(--line);padding:11px 0}.metric:last-child{border-bottom:0}.metric span:first-child{color:var(--muted)}.metric b{font-weight:500}.ok{color:var(--cool)}.warn{color:var(--hot)}.table{width:100%;border-collapse:collapse}.table td{padding:10px 0;border-bottom:1px solid var(--line)}.table td:last-child{text-align:right;color:var(--cool)}.foot{display:flex;justify-content:space-between;color:var(--muted);font-size:11px;margin-top:20px}.error{color:var(--danger)}@media(max-width:800px){.grid{grid-template-columns:repeat(2,1fr)}.layout{grid-template-columns:1fr}.head{display:block}.head p{margin-top:14px}}@media(max-width:460px){main{width:min(100% - 24px,1180px);padding-top:24px}.grid{gap:8px}.card{padding:13px}.value{font-size:24px}}
</style>
</head><body><main>
<div class="eyebrow">Moonvy MCP / Local control room</div>
<div class="head"><div><h1>Signal over layers.</h1><div class="pulse"><i></i><span id="status">connecting</span></div></div><p>一个只读的本地控制台，观察 MCP 服务、目录缓存和设计 Genome 的读取状态。</p></div>
<section class="grid"><div class="card"><div class="label">Design cache</div><div class="value" id="designEntries">—</div><div class="sub" id="designRate">waiting</div></div><div class="card"><div class="label">Listing cache</div><div class="value" id="listingEntries">—</div><div class="sub" id="listingRate">waiting</div></div><div class="card"><div class="label">Cache hits</div><div class="value" id="hits">—</div><div class="sub">design + listing</div></div><div class="card"><div class="label">Uptime</div><div class="value" id="uptime">—</div><div class="sub" id="version">—</div></div></section>
<section class="layout"><div class="panel"><h2>Cache telemetry</h2><div class="metric"><span>Design hits</span><b id="designHits">—</b></div><div class="metric"><span>Design misses</span><b id="designMisses">—</b></div><div class="metric"><span>Design inflight dedupes</span><b id="designDedupe">—</b></div><div class="metric"><span>Listing hits</span><b id="listingHits">—</b></div><div class="metric"><span>Listing misses</span><b id="listingMisses">—</b></div><div class="metric"><span>Listing inflight dedupes</span><b id="listingDedupe">—</b></div></div><div class="panel"><h2>Runtime</h2><div class="metric"><span>API host</span><b id="apiHost">—</b></div><div class="metric"><span>Platform</span><b id="platform">—</b></div><div class="metric"><span>Cache TTL</span><b id="ttl">—</b></div><div class="metric"><span>Token</span><b id="token">—</b></div><div class="metric"><span>Updated</span><b id="updated">—</b></div></div></section>
<div class="foot"><span>localhost only · read-only</span><span>auto refresh 3s</span></div>
</main><script>
const $=id=>document.getElementById(id);const fmt=n=>new Intl.NumberFormat().format(n??0);const duration=s=>{if(s<60)return Math.floor(s)+'s';if(s<3600)return Math.floor(s/60)+'m '+Math.floor(s%60)+'s';return Math.floor(s/3600)+'h '+Math.floor(s/60)%60+'m'};
async function refresh(){try{const d=await fetch('/api/health').then(r=>r.json());const c=d.cache;const totalHits=c.design.hits+c.listing.hits;$('status').textContent='online · '+d.name;$('designEntries').textContent=fmt(c.design.entries);$('listingEntries').textContent=fmt(c.listing.entries);$('hits').textContent=fmt(totalHits);$('uptime').textContent=duration(d.uptimeSeconds);$('version').textContent='v'+d.version;$('designRate').textContent=fmt(c.design.hits)+' hits / '+fmt(c.design.misses)+' misses';$('listingRate').textContent=fmt(c.listing.hits)+' hits / '+fmt(c.listing.misses)+' misses';$('designHits').textContent=fmt(c.design.hits);$('designMisses').textContent=fmt(c.design.misses);$('designDedupe').textContent=fmt(c.design.inflightDedupes);$('listingHits').textContent=fmt(c.listing.hits);$('listingMisses').textContent=fmt(c.listing.misses);$('listingDedupe').textContent=fmt(c.listing.inflightDedupes);$('apiHost').textContent=d.apiHost;$('platform').textContent=d.platform;$('ttl').textContent=Math.round(d.cacheTtlMs/1000)+'s';$('token').textContent=d.tokenConfigured?'configured':'missing';$('token').className=d.tokenConfigured?'ok':'warn';$('updated').textContent=new Date().toLocaleTimeString();}catch(e){$('status').textContent='offline';$('status').className='error'}}refresh();setInterval(refresh,3000);
</script></body></html>`;

const send = (
  response: import("node:http").ServerResponse,
  status: number,
  body: string,
  type: string,
): void => {
  response.writeHead(status, {
    "content-type": `${type}; charset=utf-8`,
    "cache-control": "no-store",
  });
  response.end(body);
};

export const startWebDashboard = async ({
  client,
  config,
  port = 8787,
  host = "127.0.0.1",
}: WebDashboardOptions): Promise<Server> => {
  const startedAt = Date.now();
  const server = createServer((request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.setHeader("allow", "GET, HEAD");
      return send(response, 405, "Method Not Allowed", "text/plain");
    }
    const path = new URL(request.url ?? "/", `http://${host}`).pathname;
    if (path === "/") return send(response, 200, DASHBOARD_HTML, "text/html");
    if (path === "/api/health") {
      return send(
        response,
        200,
        JSON.stringify({
          name: SERVER_NAME,
          version: SERVER_VERSION,
          uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
          apiHost: new URL(config.apiBase).host,
          platform: config.platform,
          cacheTtlMs: config.cacheTtlMs,
          tokenConfigured: Boolean(config.token),
          cache: client.getCacheStats(),
        }),
        "application/json",
      );
    }
    return send(response, 404, "Not found", "text/plain");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  return server;
};
