import { registerAssetTools } from "./assets";
import { registerCacheTools } from "./cache";
import { registerCatalogTools } from "./catalog";
import { registerDesignTools } from "./design";
import { registerFolderTools } from "./folder";
import { registerProjectTools } from "./project";
import { registerReviewTools } from "./review";
import type { ToolModule } from "./types";

/** 全部工具模块。 */
export const toolModules: readonly ToolModule[] = [
  registerProjectTools,
  registerDesignTools,
  registerFolderTools,
  registerAssetTools,
  registerReviewTools,
  registerCatalogTools,
  registerCacheTools,
];
