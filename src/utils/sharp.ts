import { MoonvyError, toErrorMessage } from "../errors";

type SharpFactory = typeof import("sharp").default;

/**
 * 用到时才加载 sharp：它依赖各平台的原生文件，装不上时只应影响图片类工具，不能让整个服务无法启动。
 * 须在会把异常转为“图片无法读取”的 try 之外调用，否则真正的原因会被盖住。
 */
export const loadSharp = async (): Promise<SharpFactory> => {
  try {
    return (await import("sharp")).default;
  } catch (cause) {
    throw new MoonvyError(
      "SHARP_UNAVAILABLE",
      `The image library sharp could not be loaded, so pictures and slices are unavailable; tools that only read layers and styles still work. Tell the user to reinstall this MCP server without omitting optional dependencies. Reason: ${toErrorMessage(cause).split("\n")[0]}`,
      { cause },
    );
  }
};
