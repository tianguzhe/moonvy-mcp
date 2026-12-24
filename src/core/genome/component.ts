import type { Genome, GenomeNode } from "../../types/moonvy";
import { asRecord, getString, isRecord } from "../../utils/record";

/** Figma 的变体以 `Size=Large, State=Default` 命名，组件名写在所属的组件集上。 */
const VARIANT_NAME_RE = /^[^=,]+=[^=,]*(,[^=,]+=[^=,]*)*$/;

const parseVariantName = (name: string): Record<string, string> =>
  Object.fromEntries(
    name.split(",").map((pair) => {
      const [key = "", value = ""] = pair.split("=");
      return [key.trim(), value.trim()];
    }),
  );

/** 变体属性；取值可能直接给出，也可能包在 `value` 中，其他结构不作猜测。 */
const readProps = (raw: unknown): Record<string, string> =>
  Object.fromEntries(
    Object.entries(asRecord(raw)).flatMap(([key, item]) => {
      const value = isRecord(item) ? item.value : item;
      return ["string", "number", "boolean"].includes(typeof value) ? [[key, String(value)]] : [];
    }),
  );

/** 组件实例的组件名和变体属性，用于对应代码组件及其参数。 */
export const readComponent = (
  genome: Genome,
  node: GenomeNode,
): { component?: string; variant?: Record<string, string> } => {
  const common = asRecord(genome.common);
  const master = asRecord(common[String(node.masterId)]);
  const masterName = getString(node.masterName) ?? getString(master.name);
  if (!masterName) return {};
  const set = asRecord(common[String(node.componentSetId ?? master.componentSetId)]);
  const named = VARIANT_NAME_RE.test(masterName) ? parseVariantName(masterName) : {};
  const variant = { ...named, ...readProps(master.varsProps), ...readProps(node.varsProps) };
  return {
    component: getString(set.name) ?? masterName,
    ...(Object.keys(variant).length > 0 ? { variant } : {}),
  };
};
