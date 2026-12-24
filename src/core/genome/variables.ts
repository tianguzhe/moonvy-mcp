import type { Genome, GenomeNode } from "../../types/moonvy";
import type { DesignVariable } from "../../types/style";
import { asRecord, getString, isRecord, records } from "../../utils/record";
import { colorToCss } from "./fill";

type Value = string | number | boolean;

/** 变量可以引用其他变量；限制层数，避免循环引用。 */
const MAX_ALIAS_DEPTH = 16;

const variableOf = (genome: Genome, id: string): Record<string, unknown> =>
  asRecord(asRecord(asRecord(genome.variables).all)[id]);

const collectionOf = (
  genome: Genome,
  variable: Record<string, unknown>,
): Record<string, unknown> => {
  const { collections } = asRecord(genome.variables);
  const id = variable.collectionId;
  return Array.isArray(collections)
    ? asRecord(records(collections).find((item) => item.id === id))
    : asRecord(asRecord(collections)[String(id)]);
};

const aliasOf = (value: unknown): string | null =>
  isRecord(value) && value.r === undefined ? getString(value.id) : null;

/** 解析一个取值；引用缺失或循环时返回 null，不用其他模式的值顶替。 */
const resolveValue = (
  genome: Genome,
  raw: unknown,
  modeId: string,
  byteChannels: boolean,
  depth = 0,
): Value | null => {
  if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") return raw;
  const alias = aliasOf(raw);
  if (!alias) return isRecord(raw) ? colorToCss(raw, 1, byteChannels) : null;
  if (depth >= MAX_ALIAS_DEPTH) return null;
  const target = variableOf(genome, alias);
  const values = asRecord(target.valuesByMode);
  const own = Object.keys(values);
  const fallback = getString(collectionOf(genome, target).defaultModeId);
  // 被引用的变量常在另一个集合中，模式 ID 不同；只有默认模式或唯一模式才是确定的。
  const mode = [modeId, fallback, own.length === 1 ? own[0] : null].find(
    (id) => id && own.includes(id),
  );
  return mode ? resolveValue(genome, values[mode], modeId, byteChannels, depth + 1) : null;
};

const modeNamesOf = (collection: Record<string, unknown>): Map<string, string> => {
  const { modes } = collection;
  const entries: [unknown, unknown][] = Array.isArray(modes)
    ? records(modes).map((mode) => [mode.modeId ?? mode.id, mode.name])
    : Object.entries(asRecord(modes)).map(([id, mode]) => [id, isRecord(mode) ? mode.name : mode]);
  return new Map(
    entries.flatMap(([id, name]) => (getString(name) ? [[String(id), String(name)]] : [])),
  );
};

/** 变量在各模式（如浅色、深色）下的取值；没有名称的变量返回 null。 */
export const describeVariable = (
  genome: Genome,
  id: string,
  byteChannels: boolean,
): DesignVariable | null => {
  const variable = variableOf(genome, id);
  const name = getString(variable.name);
  if (!name) return null;
  const names = modeNamesOf(collectionOf(genome, variable));
  const modes = Object.entries(asRecord(variable.valuesByMode)).map(
    ([modeId, raw]): [string, Value | null] => [
      names.get(modeId) ?? modeId,
      resolveValue(genome, raw, modeId, byteChannels),
    ],
  );
  return { name, modes: Object.fromEntries(modes) };
};

/**
 * `owner` 的属性所绑定的变量。设计师可能在绑定后又单独改值，绑定关系却仍保留，
 * 因此取值与变量的任何模式都不一致时忽略，否则会误导为使用主题变量。
 */
const bindingsOf = (genome: Genome, owner: unknown, byteChannels: boolean): string[] => {
  const source = asRecord(owner);
  return Object.entries(asRecord(source.varBind)).flatMap(([key, bind]) => {
    const id = getString(asRecord(bind).variableId);
    if (!id) return [];
    const raw = source[key];
    const actual = isRecord(raw) ? colorToCss(raw, 1, byteChannels) : raw;
    const { modes = {} } = describeVariable(genome, id, byteChannels) ?? {};
    if (actual !== undefined && !Object.values(modes).includes(actual as Value)) return [];
    return [id];
  });
};

/** 纯色填充所绑定的变量名。 */
export const boundColorName = (
  genome: Genome,
  fill: unknown,
  byteChannels: boolean,
): string | undefined => {
  const { type, varBind } = asRecord(fill);
  if (type !== "color") return undefined;
  const id = getString(asRecord(asRecord(varBind).color).variableId);
  if (!id || !bindingsOf(genome, fill, byteChannels).includes(id)) return undefined;
  return describeVariable(genome, id, byteChannels)?.name;
};

/** 图层自身（不含子图层）用到的全部变量 ID，去重。 */
export const boundVariableIds = (
  genome: Genome,
  node: GenomeNode,
  byteChannels: boolean,
): string[] => {
  const segments = records(asRecord(node.textbox).segments);
  const strokes = records(node.strokes);
  const owners = [
    node,
    node.autoLayout,
    ...records(node.effects),
    ...strokes,
    ...segments,
    ...[node, ...strokes, ...segments].flatMap((owner) => records(asRecord(owner).fills)),
  ];
  return [...new Set(owners.flatMap((owner) => bindingsOf(genome, owner, byteChannels)))];
};
