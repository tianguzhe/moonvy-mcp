import { createHash } from "node:crypto";

import { loadSharp } from "../utils/sharp";
import { decodeImage, fingerprintOf, looksSame } from "./fingerprint";
import type { DesignReview, ReviewBox, ReviewItem } from "./review";
import { KINDS } from "./reviewPage";

/** AI 看图后的判断：要改、问 UI、不用处理。 */
export const CHECK_RESULTS = ["fix", "ask", "ignore"] as const;

export interface CheckVerdict {
  id: string;
  result: (typeof CHECK_RESULTS)[number];
  reason: string;
}

/** 一个需要看图判断的问题，编号与截图上的一致。 */
export interface ReviewCheck {
  id: string;
  number: number;
  problem: string;
  layer: string;
  detail: string;
  /** 出现的位置数。 */
  places: number;
  /** 画面不同的位置没有全部截出时的剩余数量。 */
  looksNotShown?: number;
}

/** 复制图层时 Sketch 会追加“备份 2”之类的后缀。 */
export const baseName = (name: string): string =>
  name.replace(/\s*(备份|副本|copy)\s*\d*$/i, "").trim() || name;

/** 名称和尺寸相同的图片或形状只问一次。 */
export const identityOf = ({ kind, name, detail }: ReviewItem): string =>
  `${kind}|${baseName(name)}|${detail}`;

/** 只由内容决定，因此两次走查之间保持不变。 */
const checkIdOf = (item: ReviewItem): string =>
  createHash("sha256").update(identityOf(item)).digest("hex").slice(0, 8);

/**
 * 只有需要确认的才交给 AI。图标漏标和切图问题由数据确定，不能被取消；
 * 后端下发的推测本来就不要求处理。
 */
const isCheckable = ({ kind }: ReviewItem): boolean => kind === "picture" || kind === "outline";

/** 每张截图的格子数和总数上限；再多会占满模型上下文，其余仍由 UI 确认。 */
const COLUMNS = 4;
const CELLS_PER_SHEET = 12;
const MAX_CHECKS = 60;
/** 同名同尺寸的图层可能是不同的东西，一格里并排放几个不同的画面。 */
const MAX_LOOKS = 3;
const CELL = { width: 460, height: 300, title: 30, gap: 10 } as const;

interface Look {
  image: string;
  box: ReviewBox;
}

const cropLook = async ({ image, box }: Look, width: number): Promise<Buffer> => {
  const sharp = await loadSharp();
  const source = decodeImage(image);
  const size = await sharp(source).metadata();
  const x = (box.left / 100) * size.width;
  const y = (box.top / 100) * size.height;
  const w = (box.width / 100) * size.width;
  const h = (box.height / 100) * size.height;
  // 留出周围的画面，才看得出轮廓和用途。
  const margin = Math.max(40, Math.min(w, h) / 2);
  const left = Math.max(0, Math.floor(x - margin));
  const top = Math.max(0, Math.floor(y - margin));
  const region = {
    left,
    top,
    width: Math.min(size.width - left, Math.ceil(w + margin * 2)),
    height: Math.min(size.height - top, Math.ceil(h + margin * 2)),
  };
  const scale = Math.max(region.width / width, region.height / CELL.height);
  const frame = `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}"><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="#00c853" stroke-width="${2 * scale}" stroke-dasharray="${8 * scale} ${6 * scale}"/></svg>`;
  // sharp 总是先裁剪再叠加，因此分两步。
  const framed = await sharp(source)
    .composite([{ input: Buffer.from(frame) }])
    .png()
    .toBuffer();
  return sharp(framed)
    .extract(region)
    .resize(width, CELL.height, { fit: "contain", background: "#555555" })
    .png()
    .toBuffer();
};

const renderSheet = async (
  cells: readonly { number: number; looks: Look[] }[],
): Promise<Buffer> => {
  const sharp = await loadSharp();
  const layers = await Promise.all(
    cells.map(async ({ number, looks }, index) => {
      const left = (index % COLUMNS) * (CELL.width + CELL.gap);
      const top = Math.floor(index / COLUMNS) * (CELL.title + CELL.height + CELL.gap);
      const width = Math.floor((CELL.width - (looks.length - 1) * CELL.gap) / looks.length);
      // 只写编号：图层名需要中文字体，部分系统没有。
      const title = `<svg xmlns="http://www.w3.org/2000/svg" width="${CELL.width}" height="${CELL.title}"><rect width="100%" height="100%" fill="#222222"/><text x="8" y="22" font-size="22" font-family="Arial, Helvetica, sans-serif" fill="#ffffff">${number}</text></svg>`;
      const crops = await Promise.all(
        looks.map(async (look, order) => ({
          input: await cropLook(look, width),
          left: left + order * (width + CELL.gap),
          top: top + CELL.title,
        })),
      );
      return [{ input: Buffer.from(title), left, top }, ...crops];
    }),
  );
  const rows = Math.ceil(cells.length / COLUMNS);
  return sharp({
    create: {
      width: Math.min(cells.length, COLUMNS) * (CELL.width + CELL.gap),
      height: rows * (CELL.title + CELL.height + CELL.gap),
      channels: 3,
      background: "#000000",
    },
  })
    .composite(layers.flat())
    .jpeg({ quality: 82, chromaSubsampling: "4:4:4" })
    .toBuffer();
};

/** 把需要确认的问题截成带编号的图，供 AI 逐项判断。无法定位的不包含在内，仍由 UI 确认。 */
export const buildChecks = async (
  designs: readonly DesignReview[],
): Promise<{ checks: ReviewCheck[]; sheets: Buffer[]; omitted: number }> => {
  const found = new Map<
    string,
    { item: ReviewItem; places: number; looks: (Look & { pixels: Buffer })[] }
  >();
  for (const { items, pages } of designs) {
    for (const item of items) {
      const box = item.boxes[0];
      const image = box && pages[box.page]?.image;
      if (!isCheckable(item) || !item.closeup) continue;
      if (!box || box.approximate || !image) continue;
      const id = checkIdOf(item);
      const entry = found.get(id) ?? { item, places: 0, looks: [] };
      found.set(id, entry);
      entry.places += item.count;
      const pixels = await fingerprintOf(item.closeup);
      if (!entry.looks.some((look) => looksSame(look.pixels, pixels))) {
        entry.looks.push({ image, box, pixels });
      }
    }
  }
  const selected = [...found].slice(0, MAX_CHECKS);
  const cells = selected.map(([, { looks }], index) => ({
    number: index + 1,
    looks: looks.slice(0, MAX_LOOKS),
  }));
  const sheets: Buffer[] = [];
  for (let start = 0; start < cells.length; start += CELLS_PER_SHEET) {
    sheets.push(await renderSheet(cells.slice(start, start + CELLS_PER_SHEET)));
  }
  return {
    checks: selected.map(([id, { item, places, looks }], index) => ({
      id,
      number: index + 1,
      problem: KINDS[item.kind].title,
      layer: item.name,
      detail: item.detail,
      places,
      ...(looks.length > MAX_LOOKS ? { looksNotShown: looks.length - MAX_LOOKS } : {}),
    })),
    sheets,
    omitted: found.size - selected.length,
  };
};

/** 把判断写入对应的问题；`unknown` 是对不上的 ID，可能是设计稿已更新或 ID 有误。 */
export const applyVerdicts = (
  designs: readonly DesignReview[],
  verdicts: readonly CheckVerdict[],
): { designs: DesignReview[]; unknown: string[] } => {
  const byId = new Map(verdicts.map((verdict) => [verdict.id, verdict]));
  const used = new Set<string>();
  const applied = designs.map((design) => ({
    ...design,
    items: design.items.map((item): ReviewItem => {
      const verdict = isCheckable(item) ? byId.get(checkIdOf(item)) : undefined;
      if (!verdict) return item;
      used.add(verdict.id);
      return { ...item, verdict: { result: verdict.result, reason: verdict.reason } };
    }),
  }));
  return { designs: applied, unknown: [...byId.keys()].filter((id) => !used.has(id)) };
};
