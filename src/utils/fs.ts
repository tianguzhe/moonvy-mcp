import { mkdir, open, readFile, unlink } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

import { isMoonvyError, MoonvyError } from "../errors";

/** 把文件系统异常转为带路径的 `IO_ERROR`。 */
const wrapIoError =
  (action: string, path: string) =>
  (error: unknown): unknown =>
    isMoonvyError(error)
      ? error
      : new MoonvyError("IO_ERROR", `Could not ${action} ${path}: ${describe(error)}`, {
          cause: error,
        });

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** 校验输出目录为绝对路径并规范化。 */
export const resolveOutputDir = (outputDir: string): string => {
  if (!isAbsolute(outputDir)) {
    throw new MoonvyError("VALIDATION", "outputDir must be an absolute path.");
  }
  return resolve(outputDir);
};

/** 读取 JSON 文件；文件不存在时返回 undefined，内容不是合法 JSON 时报错。 */
export const readJsonIfExists = async (path: string): Promise<unknown> => {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw wrapIoError("read", path)(error);
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch (cause) {
    throw new MoonvyError("DECODE_ERROR", `${path} is not valid JSON; fix or delete it.`, {
      cause,
    });
  }
};

/** 递归创建目录。 */
export const ensureDirectory = async (path: string): Promise<void> => {
  try {
    await mkdir(path, { recursive: true });
  } catch (error) {
    throw wrapIoError("create directory", path)(error);
  }
};

/** 尽力删除未写完的文件。 */
const removeQuietly = async (path: string): Promise<void> => {
  try {
    await unlink(path);
  } catch {
    // 删除失败时忽略，保留原始错误。
  }
};

/** 以独占方式创建文件；写入失败时删除残留文件。 */
export const writeFileExclusive = async (path: string, bytes: Uint8Array): Promise<void> => {
  let handle;
  try {
    handle = await open(path, "wx");
  } catch (error) {
    throw wrapIoError("create", path)(error);
  }
  try {
    await handle.writeFile(bytes);
  } catch (error) {
    await handle.close();
    await removeQuietly(path);
    throw wrapIoError("write", path)(error);
  }
  await handle.close();
};
