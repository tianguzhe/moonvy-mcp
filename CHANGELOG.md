# Changelog

## 1.0.0 - 2026-12-23

最终版：取长补短自 louhaojie99/mcp-server-moonvy（骨架，MIT）、Cc-Zzh1/moonvy-ui-mcp（CSS 还原，MIT）、cinob/moonvy-design-mcp（索引工作流思想，clean-room 重写）。

- 新增项目索引工具：`moonvy_sync_project` / `moonvy_search_designs` / `moonvy_get_tree_by_name`（共 15 工具）
- token 手动填 `MOONVY_TOKEN`；不自动加载 cwd `.env`（显式 `MOONVY_ENV_FILE` 才加载）
- 安全：API 基址锁 https 官方域名（自定义需 `MOONVY_ALLOW_CUSTOM_API=1`）；下载 URL 白名单 `*.moonvy.com` + 重定向逐跳校验；解压上限；download 不覆盖 + 扩展名白名单；节点精确匹配多命中报错；脱敏补全
- 样式：多段文本全量、多 fill 多层 background、内阴影 inset、tokens 过滤隐藏 + 频次
- 修复 truncated 误报、initialScope 死代码、URL 编码
