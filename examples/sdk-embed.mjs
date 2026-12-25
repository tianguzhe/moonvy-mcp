// 在同一个进程内使用服务：通过内存传输层连接，不需要子进程。
// 用法：bun examples/sdk-embed.mjs
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer, loadConfig } from "@tianguzhe/moonvy-mcp";

// moonvy_parse_url 无需令牌，但只在 MOONVY_DEBUG=1 时提供。
const server = createMcpServer({ config: loadConfig({ ...process.env, MOONVY_DEBUG: "1" }) });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await server.connect(serverTransport);

const client = new Client({ name: "moonvy-example", version: "0.0.0" });
await client.connect(clientTransport);

const result = await client.callTool({
  name: "moonvy_parse_url",
  arguments: { url: "https://moonvy.com/project/project-id/dir-id/file-id" },
});
console.log(JSON.parse(result.content[0].text));
await client.close();
