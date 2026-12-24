// 把设计稿中的切图导出为 1x、2x 的 PNG，按画板分目录。
// 用法：MOONVY_TOKEN=<token> bun examples/client/export-slices.mjs <url> <outputDir>
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const [url, outputDir] = process.argv.slice(2);
if (!url || !outputDir) {
  console.error(
    "Usage: MOONVY_TOKEN=<token> bun examples/client/export-slices.mjs <url> <outputDir>",
  );
  process.exit(1);
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["dist/index.js"],
  env: { ...process.env, MOONVY_TOKEN: process.env.MOONVY_TOKEN ?? "" },
  stderr: "pipe",
});
const client = new Client({ name: "moonvy-example", version: "0.0.0" });

try {
  await client.connect(transport);
  const result = await client.callTool({
    name: "moonvy_export_slices",
    arguments: { url, outputDir, formats: ["png"], scales: [1, 2], groupByFrame: true },
  });
  const summary = JSON.parse(result.content[0].text);
  const { saved, unchanged, skipped, failed } = summary;
  console.log(`saved ${saved}, unchanged ${unchanged}, skipped ${skipped}, failed ${failed}`);
  for (const file of summary.files) console.log(`${file.status}\t${file.path ?? file.reason}`);
} finally {
  await client.close();
}
