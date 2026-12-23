import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    sdk: "src/sdk.ts",
  },
  format: ["esm"],
  platform: "node",
  target: "node20.19",
  outExtension: () => ({ js: ".js" }),
  sourcemap: true,
  clean: true,
  dts: {
    resolve: true,
  },
});
