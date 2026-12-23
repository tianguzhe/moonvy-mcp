import { ASSET_TYPES, SLICE_FORMATS, SLICE_SCALES } from "../constants";

/** 松散 JSON 对象。月维数据没有稳定结构，统一按 unknown 读取并收窄。 */
export type JsonObject = Record<string, unknown>;

/** 月维设计数据（Genome）。 */
export type Genome = JsonObject;

/** 图层、画板等节点。 */
export type GenomeNode = JsonObject;

/** 月维链接中的 ID。 */ export interface MoonvyIds {
  projectId: string;
  dirId: string | null;
  fileId: string | null;
  /** 去掉查询串、hash 和凭据的链接。 */
  cleanUrl: string;
}

/** 读取一个设计稿所需的全部数据。 */
export interface DesignData {
  ids: MoonvyIds;
  /** `/anynode/get` 返回的文件元数据。 */
  node: JsonObject;
  genome: Genome;
}

/** 项目目录列表项。 */
export interface ProjectNode {
  id: string;
  name: string;
  type: string;
  parentId: string | null;
  projectId: string;
  url: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface ProjectNodeListing {
  nodes: ProjectNode[];
  /** 达到 `limit` 或 `maxApiPages` 上限时为 true。 */
  truncated: boolean;
  apiPages: number;
}

export type SliceFormat = (typeof SLICE_FORMATS)[number];
export type SliceScale = (typeof SLICE_SCALES)[number];
export type AssetType = (typeof ASSET_TYPES)[number];
