# 示例

| 路径                                                                                       | 说明                         |
| ------------------------------------------------------------------------------------------ | ---------------------------- |
| [`claude-desktop/claude_desktop_config.json`](./claude-desktop/claude_desktop_config.json) | Claude Desktop 配置          |
| [`client/list-tools.mjs`](./client/list-tools.mjs)                                         | 启动服务、列出工具并解析链接 |
| [`client/export-slices.mjs`](./client/export-slices.mjs)                                   | 通过 stdio 调用切图导出工具  |
| [`sdk-embed.mjs`](./sdk-embed.mjs)                                                         | 在进程内嵌入服务             |

运行示例前先构建：

```bash
bun run build
bun examples/client/list-tools.mjs
bun examples/sdk-embed.mjs
```

`export-slices.mjs` 需要令牌：

```bash
MOONVY_TOKEN=<token> bun examples/client/export-slices.mjs <url> <outputDir>
```
