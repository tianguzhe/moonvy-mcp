import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";

import type { MoonvyConfig } from "./config";
import { SERVER_NAME, SERVER_VERSION } from "./constants";
import type { MoonvyClient } from "./core/client";

export interface WebDashboardOptions {
  client: MoonvyClient;
  config: MoonvyConfig;
  getCacheStats?: () => ReturnType<MoonvyClient["getCacheStats"]> & {
    asset?: { entries: number; hits: number; misses: number; inflightDedupes: number };
  };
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
:root{color-scheme:light;--ink:#2d2723;--muted:#786f68;--line:#dfd4c8;--paper:#f7f3ee;--paper-deep:#efe6dc;--panel:#fffdfa;--accent:#d97757;--accent-soft:#f3d5c7;--green:#64836f;--shadow:0 20px 60px rgba(75,52,38,.09)}
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:var(--paper);color:var(--ink);font:14px/1.55 Inter,"Avenir Next",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
body:before{content:"";position:fixed;inset:0;pointer-events:none;opacity:.38;background:radial-gradient(circle at 12% 8%,#fffdfa 0,transparent 34%),radial-gradient(circle at 90% 12%,#efd8ca 0,transparent 28%)}
main{width:min(1160px,calc(100% - 48px));margin:0 auto;padding:30px 0 48px;position:relative}.sitebar{display:flex;align-items:center;justify-content:space-between;gap:20px;margin-bottom:76px}.brand{display:flex;align-items:center;gap:11px;font-size:13px;font-weight:650;letter-spacing:.02em}.brand-mark{display:grid;place-items:center;width:30px;height:30px;border-radius:9px;background:var(--ink);color:#fff8f1;font:600 15px Georgia,serif}.quiet-pill{border:1px solid var(--line);border-radius:999px;padding:7px 12px;color:var(--muted);font-size:10px;letter-spacing:.12em;text-transform:uppercase;background:#fffaf6aa}
.hero{display:grid;grid-template-columns:minmax(0,1fr) 280px;align-items:end;gap:40px;margin-bottom:34px}.eyebrow{color:var(--accent);font-size:10px;font-weight:700;letter-spacing:.2em;text-transform:uppercase}.head h1{font:500 clamp(42px,6vw,72px)/.96 Georgia,"Times New Roman",serif;letter-spacing:-.055em;margin:13px 0 18px;max-width:720px}.head p{color:var(--muted);font-size:15px;max-width:540px;margin:0}.hero-note{align-self:end;border-left:2px solid var(--accent);padding:4px 0 4px 17px;color:var(--muted);font-size:12px}.status{display:inline-flex;align-items:center;gap:8px;color:var(--green);font-size:12px;font-weight:600}.status i{width:8px;height:8px;background:var(--green);border-radius:50%;box-shadow:0 0 0 4px #64836f20;animation:pulse 1.8s infinite}@keyframes pulse{50%{opacity:.45;transform:scale(.82)}}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.card,.panel{background:color-mix(in srgb,var(--panel) 92%,transparent);border:1px solid var(--line);box-shadow:var(--shadow);border-radius:18px}.card{padding:20px 20px 18px;min-height:136px;position:relative;overflow:hidden}.card:after{content:"";position:absolute;width:84px;height:84px;right:-34px;bottom:-45px;border-radius:50%;background:var(--accent-soft)}.label{color:var(--muted);font-size:10px;font-weight:700;letter-spacing:.14em;text-transform:uppercase}.value{font:500 34px/1 Georgia,serif;margin-top:19px;color:var(--ink);position:relative;z-index:1}.sub{color:var(--muted);font-size:11px;margin-top:8px;position:relative;z-index:1}.layout{display:grid;grid-template-columns:1.2fr .8fr;gap:12px;margin-top:12px}.panel{padding:25px 26px}.panel-head{display:flex;align-items:baseline;justify-content:space-between;gap:16px;margin-bottom:12px}.panel h2{font:500 25px/1.1 Georgia,serif;margin:0}.panel-kicker{color:var(--muted);font-size:10px;letter-spacing:.1em;text-transform:uppercase}.metric{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid var(--line);padding:13px 0}.metric:last-child{border-bottom:0}.metric span:first-child{color:var(--muted)}.metric b{font-weight:650;font-variant-numeric:tabular-nums}.ok{color:var(--green)}.warn{color:var(--accent)}.foot{display:flex;justify-content:space-between;color:var(--muted);font-size:11px;margin-top:18px;padding:0 4px}.error{color:#b64f43}.error i{display:none}@media(max-width:820px){.sitebar{margin-bottom:52px}.hero{grid-template-columns:1fr;gap:20px}.hero-note{max-width:400px}.grid{grid-template-columns:repeat(2,1fr)}.layout{grid-template-columns:1fr}}@media(max-width:480px){main{width:min(100% - 28px,1160px);padding-top:20px}.sitebar{margin-bottom:42px}.quiet-pill{font-size:9px}.head h1{font-size:45px}.grid{gap:8px}.card{padding:16px;min-height:120px}.value{font-size:28px}.panel{padding:21px 18px}.foot{display:block}.foot span{display:block;margin-top:5px}}

@media(min-width:821px){body{height:100vh;overflow:hidden}main{height:100vh;min-height:0;padding:24px 0 18px;display:flex;flex-direction:column}.sitebar{margin-bottom:34px}.hero{margin-bottom:20px}.layout{flex:1;min-height:0}.foot{margin-top:12px}}
@media(min-width:821px) and (max-height:900px){.sitebar{margin-bottom:26px}.hero{margin-bottom:16px}.head h1{font-size:clamp(40px,4.6vw,58px);margin:8px 0 11px}.head p{font-size:13px}.card{min-height:116px;padding:17px 18px 15px}.value{font-size:30px;margin-top:13px}.panel{padding:18px 22px}.metric{padding:9px 0}.foot{margin-top:9px}}
</style>
</head><body><main>
<div class="sitebar"><div class="brand"><span class="brand-mark">M</span><span>Moonvy MCP</span></div><div class="quiet-pill">Local / read only</div></div>
<section class="hero"><div class="head"><div class="eyebrow">Moonvy MCP / Observatory</div><h1>A calmer view of your design layers.</h1><p>一个轻量的本地控制台，帮你观察服务状态、设计读取和缓存效率。</p><div class="status"><i></i><span id="status">connecting</span></div></div><div class="hero-note">Design context, made visible.<br />自动刷新 · 3 秒</div></section>
<section class="grid"><div class="card"><div class="label">Design cache</div><div class="value" id="designEntries">—</div><div class="sub" id="designRate">waiting</div></div><div class="card"><div class="label">Listing cache</div><div class="value" id="listingEntries">—</div><div class="sub" id="listingRate">waiting</div></div><div class="card"><div class="label">Cache hits</div><div class="value" id="hits">—</div><div class="sub">design + listing</div></div><div class="card"><div class="label">Uptime</div><div class="value" id="uptime">—</div><div class="sub" id="version">—</div></div></section>
<section class="layout"><div class="panel"><div class="panel-head"><h2>Cache telemetry</h2><span class="panel-kicker">Performance</span></div><div class="metric"><span>Design hits</span><b id="designHits">—</b></div><div class="metric"><span>Design misses</span><b id="designMisses">—</b></div><div class="metric"><span>Design inflight dedupes</span><b id="designDedupe">—</b></div><div class="metric"><span>Listing hits</span><b id="listingHits">—</b></div><div class="metric"><span>Listing misses</span><b id="listingMisses">—</b></div><div class="metric"><span>Listing inflight dedupes</span><b id="listingDedupe">—</b></div><div class="metric"><span>Asset hits · misses</span><b id="assetRate">—</b></div></div><div class="panel"><div class="panel-head"><h2>Runtime</h2><span class="panel-kicker">Service</span></div><div class="metric"><span>API host</span><b id="apiHost">—</b></div><div class="metric"><span>Platform</span><b id="platform">—</b></div><div class="metric"><span>Cache TTL</span><b id="ttl">—</b></div><div class="metric"><span>Asset entries</span><b id="assetEntries">—</b></div><div class="metric"><span>Token</span><b id="token">—</b></div><div class="metric"><span>Process</span><b id="processId">—</b></div><div class="metric"><span>Updated</span><b id="updated">—</b></div></div></section>
<div class="foot"><span>localhost only · read-only</span><span>Moonvy MCP / <span id="footerName">runtime only · resets on restart</span></span></div>
</main><script>
const $=id=>document.getElementById(id);const fmt=n=>new Intl.NumberFormat().format(n??0);const duration=s=>{if(s<60)return Math.floor(s)+'s';if(s<3600)return Math.floor(s/60)+'m '+Math.floor(s%60)+'s';return Math.floor(s/3600)+'h '+Math.floor(s/60)%60+'m'};let lastSuccess=0;
async function refresh(){try{const response=await fetch('/api/health',{cache:'no-store'});if(!response.ok)throw new Error('health '+response.status);const d=await response.json();const c=d.cache??{};const design=c.design??{};const listing=c.listing??{};const asset=c.asset??{};const totalHits=(design.hits??0)+(listing.hits??0);$('status').textContent='online · '+d.name;$('status').className='status';$('designEntries').textContent=fmt(design.entries);$('listingEntries').textContent=fmt(listing.entries);$('hits').textContent=fmt(totalHits);$('uptime').textContent=duration(d.uptimeSeconds);$('version').textContent='v'+d.version;$('designRate').textContent=design.hits||design.misses?fmt(design.hits)+' hits / '+fmt(design.misses)+' misses':'waiting for first design read';$('listingRate').textContent=listing.hits||listing.misses?fmt(listing.hits)+' hits / '+fmt(listing.misses)+' misses':'waiting for first folder read';$('designHits').textContent=fmt(design.hits);$('designMisses').textContent=fmt(design.misses);$('designDedupe').textContent=fmt(design.inflightDedupes);$('listingHits').textContent=fmt(listing.hits);$('listingMisses').textContent=fmt(listing.misses);$('listingDedupe').textContent=fmt(listing.inflightDedupes);$('assetRate').textContent=fmt(asset.hits)+' · '+fmt(asset.misses);$('assetEntries').textContent=fmt(asset.entries);$('apiHost').textContent=d.apiHost;$('platform').textContent=d.platform;$('ttl').textContent=Math.round(d.cacheTtlMs/1000)+'s';$('token').textContent=d.tokenConfigured?'configured':'missing';$('token').className=d.tokenConfigured?'ok':'warn';$('processId').textContent='PID '+d.processId;$('updated').textContent=new Date().toLocaleTimeString();$('footerName').textContent=d.name+' · runtime only';lastSuccess=Date.now();}catch(e){$('status').textContent=lastSuccess?'reconnecting · last data kept':'waiting for server';$('status').className='status error'}}refresh();setInterval(refresh,3000);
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
  getCacheStats,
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
          processId: process.pid,
          uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
          apiHost: new URL(config.apiBase).host,
          platform: config.platform,
          cacheTtlMs: config.cacheTtlMs,
          tokenConfigured: Boolean(config.token),
          cache: getCacheStats?.() ?? client.getCacheStats(),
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
