// 列出服务暴露的工具，并调用一个无需令牌的工具（仅在 MOONVY_DEBUG=1 时提供）。
// 用法：bun examples/client/list-tools.mjs
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["dist/index.js"],
  env: { ...process.env, MOONVY_DEBUG: "1" },
  stderr: "pipe",
});
const client = new Client({ name: "moonvy-example", version: "0.0.0" });

try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  console.log(`${tools.length} tools:`);
  for (const tool of tools) console.log(`- ${tool.name}`);

  const result = await client.callTool({
    name: "moonvy_parse_url",
    arguments: { url: "https://moonvy.com/project/project-id/dir-id/file-id" },
  });
  console.log(JSON.parse(result.content[0].text));
} finally {
  await client.close();
}
