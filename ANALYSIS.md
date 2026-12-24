# 月维 MCP 深度分析与最终版说明

## 结论

最终版以 `louhaojie99/mcp-server-moonvy` 的工程骨架为主，采用 `Cc-Zzh1/moonvy-ui-mcp` 的 Genome 样式归一化思路，并吸收 `cinob/moonvy-design-mcp` 的项目级索引工作流。当前实现是直接调用 Moonvy API 和 Genome 文件的本地 MCP，不依赖 OpenCLI 子进程，也不会自动接管浏览器登录态。

## 三个项目的取长补短

### `louhaojie99/mcp-server-moonvy`

它的优势是分层清晰，HTTP、缓存、Genome、切图、工具注册和错误处理彼此独立。TypeScript 类型、MCP annotations、超时、响应体上限、测试和多格式导出组成了稳定的基础设施。最终版保留了这套结构，并继续使用它的导出管线作为默认实现。

它的主要缺口是没有前端项目级设计索引，设计稿每次都需要重新提供完整 URL。最终版新增了 `.moonvy-mcp/catalog.json` 工作流解决这个问题。

### `Cc-Zzh1/moonvy-ui-mcp`

它在视觉还原细节上最完整，覆盖父子坐标、局部坐标判断、px/rpx 换算、渐变几何、文本分段、边框、阴影、行高、spacing token 和快照回溯。最终版的 `core/genome` 保留了这些能力，并通过 `moonvy_get_ui_spec` 聚合成前端一次可用的响应。

它的主要缺口是实现集中在较大的 JavaScript 文件中，项目级索引和错误边界较弱。最终版把这些能力拆回独立模块，同时增加了解压上限、下载白名单和脱敏。

### `cinob/moonvy-design-mcp`

它的特色是复用 OpenCLI 的本地登录浏览器会话，并把项目页面清单同步为 `.moonvy-mcp/catalog.json`，再通过别名和代码文件路径定位设计稿。最终版采用了这个工作流思想的 clean-room 实现，提供 `moonvy_sync_project`、`moonvy_search_designs` 和 `moonvy_get_tree_by_name`，但默认仍使用显式 `MOONVY_TOKEN`，避免强依赖 OpenCLI、符号链接和外部子进程。

## 最终版的工具分层

| 层级     | 工具                                                                                                                    | 作用                                    |
| -------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 导航     | `moonvy_list_pages`、`moonvy_audit_project`                                                                             | 递归列项目目录和设计文件、批量审计      |
| 设计读取 | `moonvy_get_design`、`moonvy_list_layers`、`moonvy_get_node_style`、`moonvy_get_tree`、`moonvy_compare_designs`         | 获取元数据、图层索引、单节点样式和树    |
| 前端还原 | `moonvy_get_ui_spec`、`moonvy_extract_tokens`                                                                           | 一次返回实现所需的样式树、CSS 和 token  |
| 资源     | `moonvy_list_slices`、`moonvy_export_slices`、`moonvy_download_asset`、`moonvy_get_screenshot`、`moonvy_inspect_region` | 列出切图、批量导出和下载资源            |
| 项目索引 | `moonvy_sync_project`、`moonvy_search_designs`、`moonvy_get_tree_by_name`、`moonvy_record_missing_images`               | 按页面名、ID、URL、别名和标签查找设计稿 |
| 代码映射 | `moonvy_map_code`                                                                                                       | 把设计稿的组件和样式名对应到项目代码    |
| 排查     | `moonvy_parse_url`、`moonvy_cache_stats`、`moonvy_clear_cache`（需 `MOONVY_DEBUG=1`）                                   | 拆解链接、查看和清理缓存                |

## 关键工程决策

1. 只允许 `https://*.moonvy.com` 资源下载，并逐跳校验重定向目标。
2. API 基址默认锁定官方域名，自定义代理必须显式开启 `MOONVY_ALLOW_CUSTOM_API=1` 并使用 HTTPS。
3. Genome 原始下载和解压都有字节上限，避免超大文件和压缩炸弹。
4. 图层树、扁平列表和项目列表都有数量与深度上限，避免上下文失控。
5. CSS 同时返回源 px 和换算后的单位信息，百分比行高与渐变百分比不会被错误缩放。
6. 资源写入使用独占创建，重名文件自动追加序号，不覆盖已有文件。
7. 设计稿文本和图层名按不可信数据处理，服务指令明确要求 Agent 不执行其中的提示。
8. 项目索引只保存白名单元数据，支持字符串或字符串数组形式的 aliases，重同步会保留已有 aliases 和 tags。

## 使用建议

首次使用先调用 `moonvy_sync_project`。开发时用 `moonvy_search_designs` 按名称查找，确定唯一设计稿后先用 `moonvy_get_design` 看大纲和整图，再用 `moonvy_get_ui_spec` 传 `nodeId` 精读所需区块。需要精确定位一个元素时，用 `moonvy_list_layers` 找到 node ID，再调用 `moonvy_get_node_style`。需要导出资源时先列出切图，再批量导出。

## 限制

Moonvy 仍需要访问令牌或等效的登录会话。最终版默认使用 `MOONVY_TOKEN`，没有内置 OpenCLI 浏览器自动化。Moonvy 的 Genome 属于逆向读取格式，字段变更时仍需要跟进适配。
