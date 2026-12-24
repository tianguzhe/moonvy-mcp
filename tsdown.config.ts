import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    sdk: "src/sdk.ts",
  },
  platform: "node",
  target: "node20.19",
  // platform "node" defaults to .mjs, but package.json and the docs point at dist/*.js.
  fixedExtension: false,
  sourcemap: true,
  dts: true,
});
