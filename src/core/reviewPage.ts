import { createHash } from "node:crypto";

import type { FontUsage } from "../types/style";
import type { DesignReview, ReviewBox, ReviewItem, ReviewKind } from "./review";

/** 按处理方式分类，顺序即报告中的先后。 */
export const KINDS = {
  icon: {
    title: "图标漏标切图",
    action: "开发拿不到源文件。在 Sketch 里标为切图，再重新上传月维。",
  },
  slice: {
    title: "切图不完整",
    action: "检查切图范围和图层是否完整，再重新上传月维。",
  },
  picture: {
    title: "图片没标切图",
    action: "开发拿不到源文件。固定不变的图请标为切图后重新上传；如果由后端下发，点“不用改”。",
  },
  outline: {
    title: "形状不明确",
    action:
      "月维没有记录轮廓，开发可能画成方块。如果是矩形或椭圆，点“不用改”；其他形状请标为切图后重新上传。",
  },
  dynamic: {
    title: "其他图片，一般不用处理",
    action:
      "多为后端下发的封面、头像、视频画面，或弹窗下方的页面底图。这是推测的，如果有固定不变的图，请标为切图。",
  },
} as const;

/** AI 判为不用处理的仍然列出，判错时 UI 还能看到。 */
const IGNORED = {
  title: "AI 看图后判断不用处理",
  action: "判断可能有误，请抽查。如果需要切图，请标为切图后重新上传。",
} as const;

/** 字体出现在多少个以内的设计稿时列出稿名，便于核对误用。 */
const MAX_NAMED_DESIGNS = 5;
/** 有问题的设计稿不多时放大显示；太多时放大就失去了重点。 */
const MAX_FEATURED = 8;

const kindClass = (kind: ReviewKind): "must" | "ask" | "guess" =>
  kind === "icon" || kind === "slice" ? "must" : kind === "dynamic" ? "guess" : "ask";

/** AI 可以把待确认的判为要改或不用处理，但不能取消由数据确定的问题。 */
export const classOf = ({
  kind,
  verdict,
}: Pick<ReviewItem, "kind" | "verdict">): "must" | "ask" | "guess" => {
  const initial = kindClass(kind);
  if (initial !== "ask" || !verdict || verdict.result === "ask") return initial;
  return verdict.result === "fix" ? "must" : "guess";
};

/** 各类问题的数量；重复的只算一个。 */
export const countKinds = (designs: readonly DesignReview[]): Record<ReviewKind, number> => {
  const counts = { icon: 0, slice: 0, picture: 0, outline: 0, dynamic: 0 };
  const seen = new Set<string>();
  for (const { kind, group } of designs.flatMap(({ items }) => items)) {
    if (group !== undefined && seen.has(group)) continue;
    if (group !== undefined) seen.add(group);
    counts[kind] += 1;
  }
  return counts;
};

const escapeHtml = (value: unknown): string =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/**
 * 整份报告是一块画布：设计稿铺成一面墙，镜头在问题之间移动。
 *
 * 画布压暗，让设计稿成为唯一的光源；红、蓝、绿只表示要改、确认、已处理。
 * `--k` 是当前缩放，标注用它抵消缩放，保持固定的屏幕大小。
 */
const STYLE = `
:root{color-scheme:dark;--bg:#191a1f;--panel:#25272e;--raise:#31343d;--ink:#f3f4f6;--soft:#a5abb8;--line:rgb(255 255 255/.1);--must:#ff5a4f;--ask:#5c9dff;--guess:#fff;--done:#3fcb8b;--k:1}
*{box-sizing:border-box}
html,body{height:100%;margin:0;overflow:hidden;background:var(--bg)}
body{color:var(--ink);font:14px/1.55 -apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased}
h1,h2,h3,p,ul{margin:0}ul{padding:0;list-style:none}h1,h2,h3{font-weight:600}
a{color:inherit;text-decoration:none}button,input{font:inherit;color:inherit}button{border:0;background:none;padding:0;cursor:pointer}
[hidden]{display:none!important}
:focus-visible{outline:2px solid #fff;outline-offset:2px}
.soft{color:var(--soft);font-size:13px}.must{color:var(--must)}.ask{color:var(--ask)}.guess{color:var(--guess)}.why{display:block}

.stage{position:fixed;inset:0;overflow:clip;cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none}
.stage.drag{cursor:grabbing}.stage.drag *{cursor:inherit}
.wall{position:absolute;left:0;top:0;width:max-content;display:grid;grid-template-columns:repeat(8,420px);grid-auto-rows:909px;grid-auto-flow:dense;gap:130px 60px;transform-origin:0 0}
.moving .wall{will-change:transform}
.board{position:relative;transition:opacity .35s}
.board.big{grid-area:span 2/span 2}
.quiet .sheet{opacity:.42}.quiet:hover .sheet,.quiet:focus-within .sheet,.quiet.on .sheet{opacity:1}
.clip{position:absolute;inset:0;clip-path:inset(var(--cut,calc(-40px/var(--k))) calc(-40px/var(--k)) 0)}
.sheet{position:relative;translate:0 var(--up,0);transition:translate .45s,opacity .25s;background:#fff;box-shadow:0 0 0 calc(1px/var(--k)) var(--line)}.sheet img{display:block;width:100%}
.blank{height:100%;display:grid;place-content:center;padding:40px;background:var(--panel);color:var(--soft);font-size:30px;text-align:center;overflow-wrap:anywhere}
.hit{position:absolute;inset:0}
.label{position:absolute;left:0;bottom:calc(100% + 8px/var(--k));width:calc(100%*var(--k));transform:scale(calc(1/var(--k)));transform-origin:0 100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:12px;line-height:1.4;color:var(--soft);pointer-events:none}
.big .label{font-size:14px;font-weight:500;color:var(--ink)}
.focus .board{opacity:.07;pointer-events:none}.focus .board.on{opacity:1;z-index:2;pointer-events:auto}.focus .board.on .clip{clip-path:none}.focus .board.on .sheet{translate:0 0}
.focus .label,.tiny .board:not(.big) .label{visibility:hidden}

.mark{position:absolute;inset:0;pointer-events:none}
.mark svg{position:absolute;inset:0;width:100%;height:100%;fill:rgb(14 15 19/.64);opacity:0;transition:opacity .35s}
.spot{position:absolute;pointer-events:auto}
.spot::before{content:"";position:absolute;inset:calc(-5px/var(--k));border:calc(2.5px/var(--k)) solid;border-radius:calc(6px/var(--k))}
.pin{position:absolute;right:100%;bottom:100%;display:grid;place-items:center;min-width:26px;height:26px;padding:0 6px;border-radius:13px 13px 3px 13px;background:currentColor;box-shadow:0 0 0 2px var(--bg),0 4px 14px rgb(0 0 0/.5);transform:scale(calc(1/var(--k)));transform-origin:100% 100%;font-size:13px;font-weight:700;line-height:1}
.pin span{color:#14151a}
.mark.guess .spot{visibility:hidden}.mark.guess.on .spot{visibility:visible}
.mark.on{z-index:3}.mark.on svg{opacity:1}.sheet:has(.mark.on) .mark:not(.on){visibility:hidden}
.done:is(.mark,.chip){color:var(--done)}
.mark.on .spot::before{animation:lock .5s .35s cubic-bezier(.2,.9,.2,1) backwards}
@keyframes lock{from{inset:calc(-46px/var(--k));opacity:0}}

.top{position:fixed;z-index:5;top:0;left:0;right:0;display:flex;justify-content:space-between;align-items:flex-start;gap:24px;padding:24px 28px;pointer-events:none}.top>*{pointer-events:auto}
.top h1{font-size:28px;line-height:1.25;letter-spacing:-.01em}.top p{margin-top:4px}.focus .intro{display:none}.focus .tools{visibility:hidden}body:not(.focus) .back{display:none}
.tools{display:flex;gap:8px;margin-left:auto}
.pill{display:inline-flex;align-items:center;gap:8px;height:38px;padding:0 16px;border-radius:19px;background:var(--panel);box-shadow:0 0 0 1px var(--line);font-size:13px;font-weight:500;white-space:nowrap}.pill:hover{background:var(--raise)}
kbd{padding:0 5px;border-radius:4px;background:rgb(255 255 255/.1);color:var(--soft);font:inherit;font-size:11px;line-height:18px}

.dock{position:fixed;z-index:5;left:50%;bottom:24px;transform:translateX(-50%);display:flex;align-items:center;gap:10px;max-width:calc(100vw - 48px);padding:8px;border-radius:20px;background:var(--panel);box-shadow:0 0 0 1px var(--line),0 24px 60px rgb(0 0 0/.5)}
.focus .dock{left:calc(50% - 190px);max-width:calc(100vw - 428px)}
.chips{display:flex;gap:6px;overflow:auto;scrollbar-width:none;padding:2px}
.chip{position:relative;flex:none;display:grid;place-items:center;width:60px;height:60px;border-radius:12px;background:var(--raise);overflow:hidden}
.chip img{display:block;max-width:36px;max-height:36px;min-width:22px;border-radius:3px}
.chip::after{content:"";position:absolute;left:0;right:0;bottom:0;height:3px;background:currentColor}
.chip:hover{background:#3c404b}.chip[aria-current=true]{box-shadow:0 0 0 2px #fff}.chip.done img{opacity:.35}
.chip b{position:absolute;right:4px;top:4px;padding:0 5px;border-radius:8px;background:var(--bg);color:var(--ink);font-size:11px;font-weight:600;line-height:16px}
.chip.done::before{content:"✓";position:absolute;z-index:1;font-size:24px;font-weight:700}
.go{flex:none;display:inline-flex;align-items:center;height:60px;padding:0 24px;border-radius:12px;background:#fff;color:#14151a;font-size:15px;font-weight:600}.go:hover{background:#dfe2e8}
.arrow{flex:none;width:36px;height:60px;border-radius:12px;font-size:20px;color:var(--soft)}.arrow:hover{background:var(--raise);color:var(--ink)}
.focus .dock .go,body:not(.focus) .arrow{display:none}

.panel{position:fixed;z-index:6;top:24px;right:24px;bottom:24px;width:356px;display:flex;flex-direction:column;border-radius:20px;background:var(--panel);box-shadow:0 0 0 1px var(--line),0 24px 60px rgb(0 0 0/.5);overflow:hidden;animation:enter .4s cubic-bezier(.2,.9,.2,1)}
@keyframes enter{from{transform:translateX(40px);opacity:0}}
.scroll{overflow:auto;padding:24px 20px;scrollbar-width:thin;scrollbar-color:var(--raise) transparent}
.panel h2{padding-right:36px;font-size:18px;line-height:1.4;overflow-wrap:anywhere}.panel .link{color:var(--soft);font-size:13px;text-decoration:underline;text-underline-offset:3px}.panel .link:hover{color:var(--ink)}
.close{position:absolute;z-index:1;top:20px;right:16px;display:grid;place-items:center;width:32px;height:32px;border-radius:16px;font-size:20px;color:var(--soft)}.close:hover{background:var(--raise);color:var(--ink)}
.task{margin-top:12px;border-radius:14px;background:var(--raise);overflow:hidden}.link+.task{margin-top:20px}
.task>a{display:block;padding:14px 16px;font-weight:600}.task .soft{display:block;font-weight:400;overflow-wrap:anywhere}
.more{padding:0 16px 16px}.task:not(.on) .more{display:none}
.look{display:grid;place-items:center;height:168px;margin-bottom:14px;border-radius:10px;background:#d9dbe0}.look img{display:block;min-width:88px;max-width:80%;max-height:136px;object-fit:contain}
.copy{margin:10px 0 14px;color:var(--soft);font-size:13px;text-decoration:underline;text-underline-offset:3px}.copy:hover{color:var(--ink)}
.places{margin-top:12px;padding:12px 14px;border-radius:10px;background:rgb(255 255 255/.06);font-size:13px}.places ul{margin-top:6px}.places a{display:block;padding:3px 0;color:var(--soft);overflow-wrap:anywhere}.places a:hover{color:var(--ink);text-decoration:underline;text-underline-offset:3px}.places a[aria-current]{color:var(--ink);font-weight:600}
.acts{display:grid;grid-template-columns:1fr 1fr;gap:8px}.acts button{height:42px;border-radius:10px;background:rgb(255 255 255/.1);font-weight:600}.acts button:hover{background:rgb(255 255 255/.17)}.acts button:first-child{background:#fff;color:#14151a}.acts button:first-child:hover{background:#dfe2e8}.acts button[aria-pressed=true]{background:var(--done);color:#10231a}
.others{margin-top:24px}.others h3{font-size:14px}.others>p{margin-top:4px}.others ul{margin:10px -8px 0}
.row{display:grid;grid-template-columns:48px minmax(0,1fr);gap:12px;align-items:center;padding:6px 8px;border-radius:10px;overflow-wrap:anywhere}.row:hover{background:var(--raise)}.row.on{background:#fff;color:#14151a}.row.on .soft{color:#5d6370}
.row .shot{display:grid;place-items:center;width:48px;height:48px;border-radius:8px;background:var(--raise);overflow:hidden}.row .shot img{display:block;max-width:48px;max-height:48px}.row .soft{display:block;font-size:12px}
.panel .note{margin-top:20px}

dialog{width:min(1040px,calc(100vw - 48px));max-height:calc(100vh - 96px);padding:40px;border:0;border-radius:24px;background:var(--panel);color:var(--ink);box-shadow:0 0 0 1px var(--line),0 40px 100px rgb(0 0 0/.6);overflow:auto}dialog::backdrop{background:rgb(14 15 19/.7)}
dialog h2{font-size:24px}dialog>p{margin-top:6px}
.fonts li{display:grid;grid-template-columns:minmax(0,1.1fr) 90px minmax(0,1.4fr);gap:24px;align-items:baseline;padding:16px 0;border-top:1px solid var(--line)}.fonts ul{margin-top:28px}.fonts strong{font-size:26px;line-height:1.25;font-weight:600;letter-spacing:-.01em;overflow-wrap:anywhere}.fonts li a{text-decoration:underline;text-decoration-color:var(--soft);text-underline-offset:3px}
.find{width:min(560px,calc(100vw - 48px));padding:16px;margin-top:12vh}.find input{width:100%;height:48px;padding:0 16px;border:0;border-radius:12px;background:var(--raise);font-size:16px}.find ul{margin-top:10px}.find .none{padding:12px 8px}
.find li a{display:grid;grid-template-columns:36px minmax(0,1fr);gap:14px;align-items:center;padding:6px 8px;border-radius:10px;overflow-wrap:anywhere}.find li a:hover,.find li a:focus-visible{background:var(--raise)}.find img,.find i{display:block;width:36px;height:48px;border-radius:4px;background:var(--raise)}

@media(max-width:860px){.top{padding:16px;flex-direction:column-reverse;gap:14px}.focus .top{flex-direction:row}.tools{margin-left:0}.top h1{font-size:22px}.tools .pill{padding:0 12px}kbd{display:none}.panel{top:auto;left:8px;right:8px;bottom:8px;width:auto;height:46vh}.look{display:none}.focus .dock{display:none}.dock{bottom:16px;max-width:calc(100vw - 24px)}dialog{padding:24px}.fonts li{grid-template-columns:minmax(0,1fr) auto;gap:4px 16px}.fonts li>:last-child{grid-column:1/-1}}
@media(prefers-reduced-motion:reduce){*,*::before{animation:none!important;transition:none!important}}
`;

/**
 * 页面状态全部取自网址的 `#` 部分，前进、后退和分享链接都可用。
 * 只操作已转义的静态 HTML，不拼接标签。
 */
const SCRIPT = `
"use strict";
(() => {
const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];
const body = document.body, stage = $(".stage"), wall = $(".wall"), boards = $$(".board"), panels = $$(".panel");
const chips = $$(".chip"), tasks = chips.map((c) => c.dataset.task), headline = $("h1"), go = $(".go"), firstTitle = headline.textContent;
const still = matchMedia("(prefers-reduced-motion:reduce)"), narrow = matchMedia("(max-width:860px)");

// Keyed by report time: a new report re-checks everything, so old answers must not carry over.
const KEY = "moonvy-review:" + body.dataset.time;
let done = {}, restored = false;
// Never touch localStorage while the page loads. When opening the report also starts Chrome,
// an early read can bind the page to a store that is not ready, and later answers are lost on reload.
const restore = () => {
  if (restored) return;
  restored = true;
  // Storage may be blocked for local files; answers then last until the page is closed.
  try { done = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}
  refresh();
};
// One task may cover several places: the same icon in different designs.
const taskOf = (at) => $(".task[data-at='" + at + "']")?.dataset.task;
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(done)); } catch {} };

// Camera: world point at the centre of the window, and scale.
let cam = { x: 0, y: 0, k: 1 }, frame = 0;
const apply = () => {
  wall.style.transform = "translate(" + (innerWidth / 2 - cam.x * cam.k) + "px," + (innerHeight / 2 - cam.y * cam.k) + "px) scale(" + cam.k + ")";
  wall.style.setProperty("--k", cam.k);
  // Labels keep their size on screen; below this scale they no longer fit between the rows.
  stage.classList.toggle("tiny", cam.k < 0.17);
};
const stop = () => { cancelAnimationFrame(frame); body.classList.remove("moving"); };
// Smooth zoom between two views (van Wijk & Nuij 2003): pulls back when the target is far away.
const fly = (to) => {
  stop();
  if (still.matches) { cam = to; apply(); return; }
  const from = cam, w0 = innerWidth / from.k, w1 = innerWidth / to.k, dx = to.x - from.x, dy = to.y - from.y, d = Math.hypot(dx, dy), R = 1.25;
  let S, at;
  if (d < 1) {
    S = Math.log(w1 / w0) / R;
    at = (s) => [0, w0 * Math.exp(R * s * Math.sign(S))];
  } else {
    const b0 = (w1 * w1 - w0 * w0 + R ** 4 * d * d) / (2 * w0 * R * R * d), b1 = (w1 * w1 - w0 * w0 - R ** 4 * d * d) / (2 * w1 * R * R * d);
    const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0), r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
    S = (r1 - r0) / R;
    at = (s) => [w0 / (R * R * d) * (Math.cosh(r0) * Math.tanh(R * s + r0) - Math.sinh(r0)), w0 * Math.cosh(r0) / Math.cosh(R * s + r0)];
  }
  const total = Math.abs(S), time = Math.min(1300, Math.max(350, total * 420)), start = performance.now();
  body.classList.add("moving");
  const tick = (now) => {
    const p = Math.min(1, Math.max(0, (now - start) / time)), e = p < 0.5 ? 4 * p ** 3 : 1 - (2 - 2 * p) ** 3 / 2;
    if (p === 1) { cam = to; apply(); stop(); return; }
    const [u, w] = at(e * total);
    cam = { x: from.x + u * dx, y: from.y + u * dy, k: innerWidth / w };
    apply();
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
};
// The part of the window not covered by the panel and the bars.
const free = (focus) => {
  const t = focus ? 76 : Math.max(120, $(".intro").offsetHeight + (narrow.matches ? 116 : 72)), side = narrow.matches ? 16 : 40;
  const r = focus && !narrow.matches ? 420 : side, b = focus && narrow.matches ? innerHeight * 0.46 + 24 : 116;
  return { w: Math.max(80, innerWidth - side - r), h: Math.max(80, innerHeight - t - b), cx: (side + innerWidth - r) / 2, cy: (t + innerHeight - b) / 2 };
};
const look = (x, y, k, area) => ({ x: x - (area.cx - innerWidth / 2) / k, y: y - (area.cy - innerHeight / 2) / k, k });

// Pick the column count that shows the wall as large as possible.
const arrange = () => {
  const cells = boards.reduce((n, b) => n + (b.classList.contains("big") ? 4 : 1), 0), area = free(false);
  const least = $(".big") ? 2 : 1, guess = Math.round(Math.sqrt(cells * (area.w / area.h) * (1039 / 480)));
  let best = { k: 0, cols: least };
  for (let cols = Math.max(least, guess - 4); cols <= Math.max(least, guess + 5); cols++) {
    wall.style.gridTemplateColumns = "repeat(" + cols + ",420px)";
    const k = Math.min(area.w / wall.offsetWidth, area.h / wall.offsetHeight);
    if (k > best.k) best = { k, cols };
  }
  wall.style.gridTemplateColumns = "repeat(" + best.cols + ",420px)";
  // On a long page, slide a problem below the fold into view. Its number sits at the top corner,
  // so a problem taller than the board is aligned by its top instead of its centre.
  for (const board of boards) {
    const spot = $(".mark:not(.guess) .spot", board), sheet = $(".sheet", board), tall = board.offsetHeight;
    if (!spot || spot.offsetTop < tall * 0.6 || spot.offsetTop + spot.offsetHeight < tall * 0.92) continue;
    board.style.setProperty("--up", -Math.min(sheet.offsetHeight - tall, spot.offsetTop + spot.offsetHeight / 2 - tall / 2, spot.offsetTop - tall * 0.15) + "px");
    board.style.setProperty("--cut", "0px");
  }
};
const overview = () => {
  const area = free(false), w = wall.offsetWidth, h = wall.offsetHeight;
  return look(w / 2, h / 2, Math.min(1, area.w / w, area.h / h), area);
};
const viewBoard = (board) => {
  const area = free(true), w = board.offsetWidth, h = $(".sheet", board).offsetHeight;
  // Long pages start at the top at a readable width instead of shrinking to a strip.
  if (h / w > 2.6) { const k = Math.min(420, area.w) / w; return look(board.offsetLeft + w / 2, board.offsetTop + area.h / 2 / k, k, area); }
  return look(board.offsetLeft + w / 2, board.offsetTop + h / 2, Math.min(area.w / w, area.h / h), area);
};
const viewSpot = (board, mark) => {
  const area = free(true), spots = $$(".spot", mark), w = board.offsetWidth;
  const s = spots[0], sheet = $(".sheet", board);
  const k = Math.min(660 / w, area.w * 0.7 / s.offsetWidth, area.h * 0.7 / s.offsetHeight);
  // Centre the problem, but keep the page itself centred when it fits.
  const along = (start, size, room, at) => { const half = room / 2 / k; return size <= half * 2 ? start + size / 2 : Math.min(start + size - half, Math.max(start + half, start + at)); };
  const x = along(board.offsetLeft, w, area.w, s.offsetLeft + s.offsetWidth / 2);
  const y = along(board.offsetTop, sheet.offsetHeight, area.h, s.offsetTop + s.offsetHeight / 2);
  return look(x, y, k, area);
};

const refresh = () => {
  const left = tasks.filter((t) => !done[t]);
  for (const el of $$("[data-task]")) el.classList.toggle("done", !!done[el.dataset.task]);
  for (const pin of $$(".mark .pin")) { const t = pin.closest(".mark").dataset.task; pin.firstChild.textContent = done[t] ? "✓" : pin.dataset.n; }
  for (const b of $$("[data-answer]")) b.setAttribute("aria-pressed", done[b.closest("[data-task]").dataset.task] === b.dataset.answer);
  if (!tasks.length) return;
  headline.textContent = left.length === tasks.length ? firstTitle : left.length ? "还剩 " + left.length + " 个" : "都处理完了";
  go.textContent = left.length === tasks.length ? "开始走查" : left.length ? "继续走查" : "复制处理结果";
};
const state = () => /^#d(\\d+)(?:-(\\d+))?$/.exec(location.hash);
const open = (at) => { location.hash = at; };
const show = (jump) => {
  const now = state(), at = now && now[0].slice(1), d = now && "d" + now[1];
  const panel = panels.find((p) => p.dataset.at === d);
  body.classList.toggle("focus", !!panel);
  for (const p of panels) p.hidden = p !== panel;
  for (const el of $$(".mark,.task,.row")) el.classList.toggle("on", el.dataset.for === at || el.dataset.at === at);
  const mark = $(".mark.on"), board = panel && (mark ? mark.closest(".board") : boards.find((b) => b.dataset.for === d));
  for (const b of boards) b.classList.toggle("on", b === board);
  const task = now && taskOf(at);
  for (const c of chips) { const is = c.dataset.task === task; c.setAttribute("aria-current", is); if (is) c.scrollIntoView({ block: "nearest", inline: "nearest" }); }
  const current = panel && $(".on", panel);
  if (current) current.scrollIntoView({ block: "nearest" });
  for (const dialog of $$("dialog")) if (dialog.open && "#" + dialog.dataset.at !== location.hash) dialog.close();
  const dialog = $$("dialog").find((x) => "#" + x.dataset.at === location.hash);
  if (dialog && !dialog.open) dialog.showModal();
  const to = !board ? overview() : mark ? viewSpot(board, mark) : viewBoard(board);
  if (jump) { stop(); cam = to; apply(); } else fly(to);
};
const step = (by) => {
  if (!tasks.length) return;
  const now = state(), i = now ? tasks.indexOf(taskOf(now[0].slice(1))) : -1;
  open(tasks[i < 0 ? (by > 0 ? 0 : tasks.length - 1) : (i + by + tasks.length) % tasks.length]);
};
const copy = async (text, button) => {
  try { await navigator.clipboard.writeText(text); } catch {
    const area = document.createElement("textarea");
    area.value = text; body.append(area); area.select();
    const ok = document.execCommand("copy");
    area.remove();
    if (!ok) { prompt("复制下面的内容", text); return; }
  }
  const label = button.textContent;
  if (label === "已复制") return;
  button.textContent = "已复制";
  setTimeout(() => { button.textContent = label; }, 1500);
};

document.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.answer) {
    // Answered before the delayed restore: load the earlier answers first, or saving would erase them.
    restore();
    const t = b.closest("[data-task]").dataset.task;
    if (done[t] === b.dataset.answer) { delete done[t]; save(); refresh(); return; }
    done[t] = b.dataset.answer; save(); refresh();
    const i = tasks.indexOf(t), next = [...tasks.slice(i + 1), ...tasks.slice(0, i)].find((x) => !done[x]);
    open(next || "");
  } else if (b.dataset.copy) copy(b.dataset.copy, b);
  else if (b.dataset.step) step(+b.dataset.step);
  else if (b === go) {
    const next = tasks.find((t) => !done[t]);
    if (next) open(next);
    else copy(chips.map((c) => c.title + "：" + (done[c.dataset.task] === "fixed" ? "已改好" : "不用改")).join("\\n"), go);
  }
});
const field = $(".find input");
field.addEventListener("input", () => {
  const q = field.value.trim().toLowerCase();
  let any = false;
  for (const li of $$(".find li")) { li.hidden = !li.textContent.toLowerCase().includes(q); any ||= !li.hidden; }
  $(".find .none").hidden = any;
});
field.addEventListener("keydown", (e) => { const hit = $(".find li:not([hidden]) a"); if (e.key === "Enter" && hit) hit.click(); else if (e.key === "Escape") { e.preventDefault(); open(""); } });
for (const dialog of $$("dialog")) {
  dialog.addEventListener("close", () => { if ("#" + dialog.dataset.at === location.hash) open(""); });
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
}
addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.target.matches("input") || $("dialog[open]")) return;
  if (e.key === "ArrowRight") step(1);
  else if (e.key === "ArrowLeft") step(-1);
  else if (e.key === "Escape") open("");
  else if (e.key === "/") { e.preventDefault(); open("find"); }
});

const zoomAt = (x, y, by) => {
  const k = Math.min(6, Math.max(0.03, cam.k * by)), px = x - innerWidth / 2, py = y - innerHeight / 2;
  cam = { x: cam.x + px / cam.k - px / k, y: cam.y + py / cam.k - py / k, k };
  apply();
};
stage.addEventListener("wheel", (e) => {
  e.preventDefault(); stop();
  const unit = e.deltaMode === 1 ? 16 : 1;
  if (e.ctrlKey || e.metaKey) zoomAt(e.clientX, e.clientY, Math.exp(-Math.max(-60, Math.min(60, e.deltaY * unit)) * 0.01));
  else { cam = { ...cam, x: cam.x + e.deltaX * unit / cam.k, y: cam.y + e.deltaY * unit / cam.k }; apply(); }
}, { passive: false });
const fingers = new Map();
let moved = 0;
stage.addEventListener("dragstart", (e) => e.preventDefault());
stage.addEventListener("pointerdown", (e) => { if (e.button) return; if (!fingers.size) moved = 0; fingers.set(e.pointerId, e); });
addEventListener("pointermove", (e) => {
  const last = fingers.get(e.pointerId);
  if (!last) return;
  const dx = e.clientX - last.clientX, dy = e.clientY - last.clientY;
  moved += Math.hypot(dx, dy);
  // Capturing at once would retarget plain clicks from the boards to the stage.
  if (moved < 5) return;
  if (!stage.hasPointerCapture(e.pointerId)) stage.setPointerCapture(e.pointerId);
  stop(); stage.classList.add("drag");
  const other = [...fingers].find(([id]) => id !== e.pointerId)?.[1];
  if (other) {
    const gap = (p) => Math.hypot(p.clientX - other.clientX, p.clientY - other.clientY);
    zoomAt((e.clientX + other.clientX) / 2, (e.clientY + other.clientY) / 2, gap(e) / Math.max(1, gap(last)));
  }
  const share = fingers.size;
  cam = { ...cam, x: cam.x - dx / share / cam.k, y: cam.y - dy / share / cam.k }; apply();
  fingers.set(e.pointerId, e);
});
for (const type of ["pointerup", "pointercancel"]) addEventListener(type, (e) => { fingers.delete(e.pointerId); if (!fingers.size) stage.classList.remove("drag"); });
stage.addEventListener("click", (e) => {
  if (moved >= 5) { e.preventDefault(); e.stopPropagation(); } else if (!e.target.closest("a")) open("");
}, true);
addEventListener("hashchange", () => show(false));
addEventListener("resize", () => { arrange(); show(true); });

const begin = () => {
  refresh(); arrange(); show(true);
  setTimeout(restore, 1000);
  if (!still.matches && !state()) { const to = cam; cam = { ...to, k: to.k * 1.35 }; apply(); fly(to); }
};
// Board heights are only known once the embedded pictures are read.
if (document.readyState === "complete") begin(); else addEventListener("load", begin);
})();
`;

const SCRIPT_HASH = createHash("sha256").update(SCRIPT).digest("base64");
/** 禁止联网，且只允许运行上面这段脚本：即使设计稿名称里混入代码也不会执行。 */
const POLICY = `default-src 'none';img-src data:;style-src 'unsafe-inline';script-src 'sha256-${SCRIPT_HASH}'`;

const titleOf = ({ folder, name }: DesignReview): string =>
  escapeHtml(folder ? `${folder} / ${name}` : name);

const detailOf = ({ detail, count }: ReviewItem): string =>
  `${escapeHtml(detail)}${count > 1 ? `，共 ${count} 处` : ""}`;

const verdictOf = ({ verdict }: ReviewItem): string =>
  verdict ? `<span class="soft why">AI 判断：${escapeHtml(verdict.reason)}</span>` : "";

interface Place {
  /** 网址中的位置，如 `d2-1`。 */
  at: string;
  design: DesignReview;
  item: ReviewItem;
}

/** 一件要处理的事；相同的内容出现在多处时合为一件。 */
interface Task {
  number: number;
  places: [Place, ...Place[]];
}

type TaskIndex = ReadonlyMap<string, Task>;

/** 压暗整页、只留出各处问题；位置完全相同的只留一次，否则会互相抵消。 */
const dimPath = (boxes: readonly ReviewBox[]): string => {
  const holes = boxes.map(
    ({ left, top, width, height }) =>
      `M${left.toFixed(2)} ${top.toFixed(2)}h${width.toFixed(2)}v${height.toFixed(2)}h-${width.toFixed(2)}z`,
  );
  return `M0 0h100v100h-100z${[...new Set(holes)].join("")}`;
};

const renderMarks = (design: DesignReview, index: number, page: number, tasks: TaskIndex): string =>
  design.items
    .map((entry, item) => {
      const here = entry.boxes.filter((box) => box.page === page);
      if (here.length === 0) return "";
      const at = `d${index}-${item + 1}`;
      const task = tasks.get(at);
      const number = task?.number;
      const spots = here.map(({ left, top, width, height }, spot) => {
        // 同一项有多处时只标一次编号，也只占一次 Tab 焦点。
        const pin =
          number !== undefined && spot === 0
            ? `<span class="pin" data-n="${number}"><span>${number}</span></span>`
            : "";
        const label =
          number !== undefined && spot === 0
            ? ` aria-label="问题 ${number}"`
            : ' tabindex="-1" aria-hidden="true"';
        return `<a class="spot" href="#${at}"${label} style="left:${left.toFixed(2)}%;top:${top.toFixed(2)}%;width:${width.toFixed(2)}%;height:${height.toFixed(2)}%">${pin}</a>`;
      });
      return `<div class="mark ${classOf(entry)}" data-for="${at}"${task ? ` data-task="${task.places[0].at}"` : ""}><svg viewBox="0 0 100 100" preserveAspectRatio="none" fill-rule="evenodd" aria-hidden="true"><path d="${dimPath(here)}"/></svg>${spots.join("")}</div>`;
    })
    .join("");

const renderBoards = (
  design: DesignReview,
  index: number,
  size: "big" | "" | "quiet",
  tasks: TaskIndex,
): string => {
  const wrap = (label: string, content: string): string =>
    `<div class="board ${size}" data-for="d${index}"><div class="clip"><a class="hit" href="#d${index}" aria-label="${label}"></a>${content}</div><span class="label">${label}</span></div>`;
  if (design.pages.length === 0) {
    const reason = design.error
      ? `<span class="must">没有检查成功</span><br>${escapeHtml(design.error)}`
      : "没有可用的预览图";
    return wrap(titleOf(design), `<div class="sheet blank"><p>${reason}</p></div>`);
  }
  return design.pages
    .map(({ name, image }, page) => {
      const label =
        design.pages.length > 1 ? `${titleOf(design)} / ${escapeHtml(name)}` : titleOf(design);
      return wrap(
        label,
        image
          ? `<div class="sheet"><img src="${image}" alt="" draggable="false"><a class="hit" href="#d${index}" tabindex="-1" aria-hidden="true"></a>${renderMarks(design, index, page, tasks)}</div>`
          : '<div class="sheet blank"><p>没有可用的预览图，请到月维查看</p></div>',
      );
    })
    .join("");
};

const renderPlaces = ({ places }: Task, current: string): string =>
  places.length > 1
    ? `<div class="places">${places[0]?.item.kind === "icon" ? "同一个图标，处理一次即可" : "名称和尺寸相同，请逐处看一眼"}。出现在 ${places.length} 处：<ul>${places.map(({ at, design }) => `<li><a href="#${at}"${at === current ? ' aria-current="true"' : ""}>${titleOf(design)}</a></li>`).join("")}</ul></div>`
    : "";

const renderPanel = (design: DesignReview, index: number, tasks: TaskIndex): string => {
  const entries = design.items.map((item, number) => ({ item, at: `d${index}-${number + 1}` }));
  const sections = entries.flatMap(({ item, at }) => {
    const task = tasks.get(at);
    if (!task) return [];
    const { title, action } = KINDS[item.kind];
    const picture = item.closeup
      ? `<div class="look"><img src="${item.closeup}" alt=""></div>`
      : "";
    const [box] = item.boxes;
    const hint = !box
      ? "这个图层无法在画面上定位，请复制图层名到 Sketch 里搜索。"
      : box.approximate
        ? "图层有翻转等变换，标出的是大概范围。"
        : "";
    const place = hint ? `<p class="soft">${hint}</p>` : "";
    return [
      `<section class="task" data-at="${at}" data-for="${at}" data-task="${task.places[0].at}"><a href="#${at}"><span class="${classOf(item)}">${title}</span><span class="soft">${escapeHtml(item.name)}，${detailOf(item)}</span></a><div class="more">${picture}${place}${verdictOf(item)}<p>${action}</p>${renderPlaces(task, at)}<button class="copy" data-copy="${escapeHtml(item.name)}">复制图层名</button><div class="acts"><button data-answer="fixed" aria-pressed="false">已改好</button><button data-answer="skip" aria-pressed="false">不用改</button></div></div></section>`,
    ];
  });
  const isDynamic = ({ item }: { item: ReviewItem }): boolean => item.kind === "dynamic";
  const guesses = entries.filter(({ item }) => classOf(item) === "guess");
  const groups = [
    { ...IGNORED, rows: guesses.filter((entry) => !isDynamic(entry)) },
    { ...KINDS.dynamic, rows: guesses.filter(isDynamic) },
  ];
  const others = groups.flatMap(({ title, action, rows }) => {
    if (rows.length === 0) return [];
    const list = rows.map(
      ({ item, at }) =>
        `<li><a class="row" href="#${at}" data-at="${at}"><span class="shot">${item.closeup ? `<img src="${item.closeup}" alt="">` : ""}</span><span>${escapeHtml(item.name)}<span class="soft">${detailOf(item)}</span>${verdictOf(item)}</span></a></li>`,
    );
    return [
      `<div class="others"><h3>${title}（${rows.length}）</h3><p class="soft">${action}</p><ul>${list.join("")}</ul></div>`,
    ];
  });
  const notes = [
    ...(design.error ? [`<p class="note must">没有检查成功：${escapeHtml(design.error)}</p>`] : []),
    ...(design.truncated ? ['<p class="note must">图层太多，没有检查完，请拆分后再查。</p>'] : []),
    ...(!design.error && !design.truncated && design.items.length === 0
      ? ['<p class="note">没有发现问题。</p>']
      : []),
  ];
  return `<aside class="panel" data-at="d${index}" aria-label="${titleOf(design)}" hidden><a class="close" href="#" aria-label="返回全览">×</a><div class="scroll"><h2>${titleOf(design)}</h2><a class="link" href="${escapeHtml(design.url)}" target="_blank" rel="noreferrer">在月维中打开</a>${notes.join("")}${sections.join("")}${others.join("")}</div></aside>`;
};

const renderFonts = (designs: readonly DesignReview[]): string => {
  const fonts = new Map<string, { font: FontUsage; links: string[] }>();
  for (const [index, design] of designs.entries()) {
    for (const font of design.fonts) {
      const key = [font.fontFamily, font.fontWeight, font.italic].join("|");
      const entry = fonts.get(key) ?? { font, links: [] };
      entry.links.push(`<a href="#d${index}">${escapeHtml(design.name)}</a>`);
      fonts.set(key, entry);
    }
  }
  const rows = [...fonts.values()]
    .toSorted((a, b) => b.links.length - a.links.length)
    .map(({ font, links }) => {
      const where = links.length <= MAX_NAMED_DESIGNS ? `：${links.join("、")}` : "";
      return `<li><strong>${escapeHtml(font.fontFamily)}</strong><span>${escapeHtml(font.fontWeight ?? "未知")}${font.italic ? " 斜体" : ""}</span><span class="soft">${links.length} 个设计稿${where}</span></li>`;
    });
  return `<dialog class="fonts" data-at="fonts" aria-label="用到的字体"><a class="close" href="#" aria-label="关闭">×</a><h2>用到的字体</h2><p class="soft">请把字体文件交给开发。只在个别设计稿出现的字体可能是误用，请核对。</p><ul>${rows.join("")}</ul></dialog>`;
};

/** 生成单个 HTML，图片和脚本内嵌，发给别人后可离线打开。 */
export const renderReview = (
  designs: readonly DesignReview[],
  { truncated }: { truncated: boolean },
): string => {
  /** 要改的在前，其次要确认的，没查成的紧随其后，不能混在没问题的里面。 */
  const rank = (design: DesignReview): number => {
    const classes = new Set(design.items.map(classOf));
    if (classes.has("must")) return 0;
    if (classes.has("ask")) return 1;
    return design.error || design.truncated ? 2 : 3;
  };
  const shown = designs
    .map((design, index) => ({ design, index, rank: rank(design) }))
    .toSorted((a, b) => a.rank - b.rank);
  const places = shown
    .flatMap(({ design, index }) =>
      design.items.map((item, number): Place => ({ at: `d${index}-${number + 1}`, design, item })),
    )
    .filter(({ item }) => classOf(item) !== "guess")
    .toSorted((a, b) => Number(classOf(a.item) === "ask") - Number(classOf(b.item) === "ask"));
  const merged = new Map<string, Task>();
  for (const place of places) {
    const key = place.item.group ?? place.at;
    const task = merged.get(key);
    if (task) task.places.push(place);
    else merged.set(key, { number: merged.size + 1, places: [place] });
  }
  const tasks = [...merged.values()];
  const must = tasks.filter(({ places: [{ item }] }) => classOf(item) === "must").length;
  const ask = tasks.length - must;
  const taskIndex: TaskIndex = new Map(
    tasks.flatMap((task) => task.places.map(({ at }): [string, Task] => [at, task])),
  );
  const featured = shown.filter((entry) => entry.rank < 2).length;
  const sizeOf = (order: number): "big" | "" | "quiet" => {
    if (order === 3) return tasks.length > 0 ? "quiet" : "";
    return order < 2 && featured <= MAX_FEATURED ? "big" : "";
  };

  const failed = designs.filter(({ error }) => error).length;
  const incomplete = designs.filter((design) => design.truncated).length;
  const warnings = [
    ...(truncated
      ? [`设计稿太多，只检查了前 ${designs.length} 个设计稿。请按文件夹分别检查。`]
      : []),
    ...(failed > 0 ? [`${failed} 个设计稿没有检查成功。`] : []),
    ...(incomplete > 0 ? [`${incomplete} 个设计稿图层太多，没有检查完。`] : []),
  ];
  const headline = [
    ...(must > 0 ? [`${must} 个要改`] : []),
    ...(ask > 0 ? [`${ask} 个需要确认`] : []),
  ];
  const chips = tasks.map(({ number, places: [first, ...others] }) => {
    const { at, design, item } = first;
    const total = others.length + 1;
    const where = total > 1 ? `${titleOf(design)}等 ${total} 处` : titleOf(design);
    const label = `${where}，${KINDS[item.kind].title}，${escapeHtml(item.name)}`;
    const content = item.closeup ? `<img src="${item.closeup}" alt="">` : String(number);
    const badge = total > 1 ? `<b>×${total}</b>` : "";
    return `<a class="chip ${classOf(item)}" href="#${at}" data-task="${at}" title="${label}" aria-label="${label}">${content}${badge}</a>`;
  });
  const dock =
    tasks.length > 0
      ? `<div class="dock"><button class="arrow" data-step="-1" aria-label="上一处">‹</button><div class="chips">${chips.join("")}</div><button class="arrow" data-step="1" aria-label="下一处">›</button><button class="go">开始走查</button></div>`
      : '<button class="go" hidden></button>';
  const found = shown.map(
    ({ design, index }) =>
      `<li><a href="#d${index}">${design.thumb ? `<img src="${design.thumb}" alt="">` : "<i></i>"}<span>${titleOf(design)}</span></a></li>`,
  );
  const now = new Date();
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>设计稿走查</title><style>${STYLE}</style><noscript><style>html,body{overflow:auto}.stage,.top{position:static}</style></noscript></head><body data-time="${now.getTime()}">
<header class="top"><div class="intro"><h1>${headline.join("，") || "没有发现需要处理的问题"}</h1>${warnings.map((text) => `<p class="must">${text}</p>`).join("")}<p class="soft">共检查 ${designs.length} 个设计稿，${escapeHtml(now.toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" }))}。漏画的页面、状态和文案仍要人工确认。</p><noscript><p class="must">当前预览不支持交互，请用浏览器打开这个文件。</p></noscript></div><a class="pill back" href="#">返回全览 <kbd>Esc</kbd></a><div class="tools"><a class="pill" href="#find">查找设计稿 <kbd>/</kbd></a><a class="pill" href="#fonts">用到的字体</a></div></header>
<main class="stage"><div class="wall">${shown.map(({ design, index, rank: order }) => renderBoards(design, index, sizeOf(order), taskIndex)).join("\n")}</div></main>
${dock}
${designs.map((design, index) => renderPanel(design, index, taskIndex)).join("\n")}
${renderFonts(designs)}
<dialog class="find" data-at="find" aria-label="查找设计稿"><input type="search" placeholder="输入设计稿名称" aria-label="设计稿名称" autofocus><ul>${found.join("")}</ul><p class="none soft" hidden>没有找到，换个名称试试。</p></dialog>
<script>${SCRIPT}</script></body></html>
`;
};
