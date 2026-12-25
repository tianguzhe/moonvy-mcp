# moonvy-mcp

月维（Moonvy）设计稿 MCP Server 最终版：让 AI 读取设计稿图层、精确样式、CSS、设计 Token，导出切图，并按名字索引整个项目。

取长补短自三个开源实现（见文末致谢），token 手动输入，不抓取浏览器登录状态，也不依赖 OpenCLI。

## 快速开始

需要 Git，以及 Node.js ≥ 20.19 或 Bun ≥ 1.5 其中一个。不用下载代码，下面的配置会直接从 GitHub 运行；升级时改掉 `#v2.2.0` 即可。

第一次运行要下载依赖，可能要一分钟，请先在终端执行一次，再打开 AI 客户端：

```bash
npx -y --allow-git=root "git+https://github.com/tianguzhe/moonvy-mcp.git#v2.2.0" --version
```

npm 12 起默认禁止从 git 安装，不加 `--allow-git=root` 会报 `EALLOWGIT`；旧版 npm 加上也能正常运行。

用 Bun 的话，把配置里的 `command` 换成 `bunx`，`args` 换成 `["@tianguzhe/moonvy-mcp@git+https://github.com/tianguzhe/moonvy-mcp.git#v2.2.0"]`。

登录月维打开任意设计稿，在浏览器控制台执行并复制 token：

```js
copy(window.app?.api?.$options?.token);
```

token 等同账号凭据，只放本机 MCP 配置的 env，不要提交到 Git。

Claude Code：

```bash
claude mcp add -s project moonvy --env MOONVY_TOKEN=<your-token> -- npx -y --allow-git=root "git+https://github.com/tianguzhe/moonvy-mcp.git#v2.2.0"
```

Cursor / Claude Desktop / Cherry Studio（`mcpServers` JSON）：

```json
{
  "mcpServers": {
    "moonvy": {
      "command": "npx",
      "args": ["-y", "--allow-git=root", "git+https://github.com/tianguzhe/moonvy-mcp.git#v2.2.0"],
      "env": {
        "MOONVY_TOKEN": "<your-token>",
        "MOONVY_CLIENT_ID": "<window-client-id>"
      }
    }
  }
}
```

Codex（`~/.codex/config.toml`）：

```toml
[mcp_servers.moonvy]
command = "npx"
args = ["-y", "--allow-git=root", "git+https://github.com/tianguzhe/moonvy-mcp.git#v2.2.0"]
env = { MOONVY_TOKEN = "<your-token>", MOONVY_CLIENT_ID = "<window-client-id>" }
startup_timeout_sec = 120
tool_timeout_sec = 180
```

OpenCode（`opencode.json`，2.x 格式）：

```json
{
  "mcp": {
    "servers": {
      "moonvy": {
        "type": "local",
        "command": [
          "npx",
          "-y",
          "--allow-git=root",
          "git+https://github.com/tianguzhe/moonvy-mcp.git#v2.2.0"
        ],
        "environment": {
          "MOONVY_TOKEN": "<your-token>",
          "MOONVY_CLIENT_ID": "<window-client-id>"
        },
        "timeout": { "startup": 120000 }
      }
    }
  }
}
```

Antigravity（`mcp_config.json`）：与上面的 `mcpServers` JSON 相同。

连不上或读不到设计稿时，可以运行自检，会检查 Node.js 版本、图片组件和 token，并给出处理办法：

```bash
MOONVY_TOKEN=<your-token> npx -y --allow-git=root "git+https://github.com/tianguzhe/moonvy-mcp.git#v2.2.0" doctor <月维链接>
```

它只验证命令里给的 token，不会读取客户端的配置文件；不带链接时不验证 token。

本地开发（需要 Bun）：`bun install && bun run build && bun run test`。

缓存统计只覆盖同一个 MCP 进程启动以来的内存缓存。设置 `MOONVY_DEBUG=1` 后可调用 `moonvy_cache_stats` 查看命中、未命中、并发去重、错误和延迟。重启服务会清空统计。

## 工具（23 个，另有 3 个排查用）

| 工具                           | 用途                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `moonvy_list_pages`            | BFS 列项目目录与设计文件                                                                                           |
| `moonvy_audit_project`         | 对设计文件、目录或项目做一次统一审计，检查画板、越界、同名、文本风险、缺图、切片和单位                             |
| `moonvy_get_design`            | 第一步：标题、画板、版本 + 图层名大纲 + 整图；`overview: false` 只取元数据                                         |
| `moonvy_list_layers`           | 扁平图层索引；`query` 按名称、文字或类型查找图层                                                                   |
| `moonvy_get_node_style`        | 单节点精确样式 + 可直接用的 CSS（多段文本全量）                                                                    |
| `moonvy_get_tree`              | 嵌套图层树，默认精简；`nodeId` 取子树，`detail: "full"` 取完整样式                                                 |
| `moonvy_extract_tokens`        | 样式名/设计变量（含深浅色等各模式取值）/颜色/渐变/字体/字号/行高/圆角/间距/阴影 + 频次，可按范围                   |
| `moonvy_get_ui_spec`           | 第二步：传 `nodeId` 精读一个区块，返回 tokens + 样式树 + 实现说明                                                  |
| `moonvy_compare_designs`       | 比较两个设计稿或两个图层（如普通态与选中态），列出新增、删除、改动和只移动了位置的图层                             |
| `moonvy_get_folder_layers`     | 一次读取整个项目或文件夹下的所有设计图层，受并发和总量限制                                                         |
| `moonvy_list_slices`           | 列已标记切图及 variant                                                                                             |
| `moonvy_export_slices`         | 批量导出 png/jpeg/webp/avif/jxl/svg/pdf × 1/2/3x，不覆盖、相同内容不重复写入、逐项容错                             |
| `moonvy_download_asset`        | 下载切图/快照/图片填充/整文件，不覆盖、扩展名白名单                                                                |
| `moonvy_get_screenshot`        | 返回图层快照或整稿预览图；长页面自动分段，保证文字看得清                                                           |
| `moonvy_inspect_region`        | 按坐标或多个图层裁出一块区域，返回原图、带编号的标注图和对应的图层清单                                             |
| `moonvy_compare_screenshot`    | 将本地实现截图与渲染预览做像素对比，返回内容相似度、差异区域对应的图层和左右对照图；缺图占位和系统状态栏不计入差异 |
| `moonvy_review_designs`        | 检查设计稿或整个目录，生成给 UI 走查的网页报告，并返回要改和待确认的问题                                           |
| `moonvy_sync_project`          | 同步项目索引到 `<workspace>/.moonvy-mcp/catalog.json`                                                              |
| `moonvy_search_designs`        | 按名字/别名/标签搜索引（离线）                                                                                     |
| `moonvy_get_tree_by_name`      | 按名字取样式树；重名返回候选，附文件夹、更新时间和尺寸                                                             |
| `moonvy_record_missing_images` | 把未标切图、没有源文件的图片和图标记录到 `<workspace>/.moonvy-mcp/missing-images.json`                             |
| `moonvy_diff_design`           | 与上次保存的基准对比，列出新增、删除和改动的图层及新旧值                                                           |
| `moonvy_map_code`              | 列出未对应到代码的组件和样式名并给出项目中的候选，确认后写入映射文件                                               |

设置 `MOONVY_DEBUG=1` 后另外提供 `moonvy_parse_url`（拆解链接）、`moonvy_cache_stats`（缓存统计）和 `moonvy_clear_cache`（清空缓存），平时不提供，以免占用模型上下文。

## 内置提示词（3 个）

支持 MCP Prompts 的客户端可以直接选用，例如在 Claude Code 中输入 `/mcp__moonvy__implement_design`：

| 提示词             | 参数                             | 用途                                 |
| ------------------ | -------------------------------- | ------------------------------------ |
| `implement_design` | `url`、`workspaceDir`、`nodeId`? | 分区块还原设计稿，并与设计图对比核对 |
| `review_design`    | `url`、`outputDir`?              | 走查设计稿或目录，生成给 UI 的报告   |
| `update_design`    | `url`、`workspaceDir`            | 设计师改稿后，只修改有变化的部分     |

## 铁律：设计没有的，绝不编造

设计稿缺失、异常或含义不明的内容（图片、图标、异形轮廓、渐变、纹理、描边、字体、文案、数值），一律如实暴露，不得用相似的做法代替：不用 CSS 或手写 SVG 仿画，不用 emoji、图标库、生成图、截图裁剪、近似字体或猜测的数值顶替。未知的数值不填。宁可留下诚实的空缺，也不要以假乱真；只有用户本人可以批准例外。

缺失的图形有三重防护，避免被当成正常设计：

1. 页面上：画成同尺寸的大红色块（`#ff0000`）并写上图层 ID，代码里留 `MOONVY_MISSING <图层 ID>` 注释。留空、黑、白、灰都不允许，它们看起来像正常设计。
2. 文件里：记录到 `.moonvy-mcp/missing-images.json`。
3. 回复里：工具返回 `missingImagesError`（`moonvy_record_missing_images` 为 `error`），要求 AI 在最后逐条列出，并带上「文件夹 / 设计稿」方便在月维中定位，如 `[短剧3.0 / 书架-追更] 图层路径 (图层 ID): 原因`。

轮廓未知、可能不是矩形的图层不直接标红，单独列为“待确认”：`moonvy_get_ui_spec` 的 `unverifiedShapes` 与 json 的 `unverified`。AI 要逐个对照截图，不是矩形的按缺图处理，确认不了的以 CHECK 报给你。

同一张图片或同一个组件多处出现时，`asset` 相同，报错会给出去重后的数量，清单按素材合并并列出全部图层 ID；数据里没有标识的不合并。

上线前在代码中搜索 `MOONVY_MISSING`，确认没有残留。由接口下发的动态图片，经你确认后可以不占位。

这条规则排在服务说明和 `moonvy_get_ui_spec` 的 `implementationNotes` 最前面，随每次使用传给 AI。工具自身也遵守：轮廓未知的路径标为 `irregularShape`，不返回矩形外观，并列入缺图清单。

## 推荐工作流

1. 首次：`moonvy_sync_project`（projectUrl + 前端项目绝对路径 workspaceDir），生成 `.moonvy-mcp/catalog.json`（传目录链接时只更新该目录）；在 `aliases.json` 维护代码文件→设计稿名映射，如 `{"pages/index/index.vue": "首页"}`，也支持一个别名映射到多个设计稿。
2. 开发时：`moonvy_search_designs` / `moonvy_get_tree_by_name` 按名字、ID、URL、别名或标签取稿，不用贴 UUID 链接。
3. 还原，先整体后局部：
   - 先用 `moonvy_get_design` 看图层名大纲和整图，选出要实现的区块；目录链接先用 `moonvy_list_pages` 按名字选稿。
   - 再把区块的图层 ID 作为 `nodeId` 传给 `moonvy_get_ui_spec` 精读，逐块实现；需要放大看时用 `moonvy_get_screenshot`，分不清画面上是哪个图层时用 `moonvy_inspect_region`。
   - 同一页面有多个状态时，先实现一个，再用 `moonvy_compare_designs` 找出其他状态的差异。
   - 以返回的精确值为准，别靠看图猜；容器带 `layout` 时按行列、间距和内边距实现，不要照抄绝对坐标（`source: "design"` 表示来自设计师设置的自动布局，否则由坐标推断）；真实颜色常在子节点 `bg`/`text`/`Path` 上。
4. 切图：`moonvy_list_slices` → `moonvy_export_slices`。倍率相对逻辑尺寸，2x 稿里 28px 的图标在 `scales: [1]` 下为 14px。可分批导出不同倍率，同一图标会沿用原文件名。
5. 缺图跟进：不自制近似图，也不把渲染快照当作源文件。`moonvy_get_ui_spec` 会在 `missingImages` 列出没有源文件的图片和图标，并明确返回 `sourceAvailable`、`sliceAvailable`、`snapshotAvailable`、`implementationAllowed` 与 `visualComparisonAllowed`；传入 `workspaceDir` 时自动更新 `<workspaceDir>/.moonvy-mcp/missing-images.json`；代码中用大红色块占位，快照只用于视觉对照；也可用 `moonvy_record_missing_images` 显式记录；图标按图层名识别，遗漏的用 `nodeIds` 补充；设计师标为切图并重新上传后再次运行，该设计稿的记录会自动移除。
6. 复用组件：给 `moonvy_get_ui_spec` / `moonvy_get_tree` 传 `workspaceDir`，按 `.moonvy-mcp/components.json` 返回 `codeComponents` 和 `codeTokens`，见下文。
   完成后用 `moonvy_compare_screenshot` 对比，按 `contentSimilarity` 和 `worstRegions` 修正；`similarity` 计入留白，空白页面也会很高。
7. 设计稿更新：实现完成后调用 `moonvy_diff_design` 保存基准；设计师重新上传后再次调用，只改有变化的部分，完成后传 `saveBaseline: true` 更新基准。
8. 全量读取：`moonvy_get_folder_layers` 扫描整个文件夹；默认最多返回 2000 个图层，可用 `maxTotalNodes` 调整，并发最多 8。
   返回中的 `loadedFiles`、`skippedFiles`、`truncatedFiles` 和 `budgetExhaustedBy` 可用于判断是否需要提高 `maxChars` 或 `maxTotalNodes`。

`.moonvy-mcp/` 里的 `components.json`、`tokens.json`、`aliases.json` 是团队共用的配置，建议提交；`review/`（走查报告）已自动忽略；`snapshots/` 含设计稿文字和样式，团队共用基准时才提交；设计名敏感则整个目录不提交。删除整个目录会丢失别名、组件映射和改稿基准。catalog 只存白名单字段，不存 token/cookie/原始响应。

## 给 UI 的走查报告

设计稿从 Sketch 上传到月维后，检查整个目录并生成一个 HTML 文件发给 UI。

在 Codex、Claude Code 等已配置本 MCP 的客户端里，直接说“走查这个目录”并贴上月维链接，AI 会调用 `moonvy_review_designs`，给出报告路径和问题摘要。报告默认保存在项目的 `.moonvy-mcp/review/`，也可以指定其他目录。需要确认的图片和形状会先截图交给 AI 逐项判断，再生成最终报告；AI 判为不用处理的仍列在报告里并附理由，图标漏标和切图问题不能被 AI 取消。命令行运行 `review` 时没有这一步。UI 重新上传后说“再走查一次”即可复查，每次都读取最新稿并生成新文件。大目录可能要一两分钟，Codex 请保留上文的 `tool_timeout_sec = 180`。

不用 AI 时，也可以运行命令：

```bash
MOONVY_TOKEN=<your-token> npx -y --allow-git=root "git+https://github.com/tianguzhe/moonvy-mcp.git#v2.2.0" review <月维目录或设计稿链接> 走查.html
```

UI 双击即可打开，不用安装，也不需要 token。所有设计稿铺在一块可拖动、缩放的画布上，点“开始走查”会逐处定位问题，标记“已改好”或“不用改”后自动到下一处，最后可以复制处理结果发给开发（标记只保存在当前浏览器）。同一个图标出现在多处时合为一个问题，只需处理一次；画面不完全一致的仍分开列出。图片和形状按名称和尺寸合并，每一处都会列出，可逐个点开核对。颜色含义：红色必须修改（图标没有标切图、切图被裁掉或无法导出），蓝色需要确认（没标切图的图片、轮廓不明确的形状），并汇总用到的字体。像封面、视频画面或页面底图的图片多由后端下发，单独列为“一般不用处理”，不计入待确认；这是按图层名和尺寸推测的，固定图片请起能看出用途的名字，如“默认头像”。一次最多检查 200 个设计稿。

只能检查已有的图层，漏画的页面、状态和文案仍要人工确认。报告内含设计稿画面，请勿对外公开。

## 响应体积

- 图层类工具默认最多返回 45000 字符（`maxChars`），避免客户端把结果转存为文件。超出时先舍弃深层图层并标注 `truncatedBy: "maxChars"`，用 `nodeId` 继续读取即可。缺图、token 等列表过长时也会缩短，省略的条数见 `omittedItems`；`moonvy_audit_project` 同样受此限制。`implementationNotes` 不会被裁剪，`maxChars` 设得很小时请同时传 `includeNotes: false`。
- `format: "tree"` 每个图层一行，省略自动生成的图层名，完全相同的子树只展开一次（`sameAs`），图层 ID 缩短为前 8 位左右（各工具都能识别），适合模型阅读；默认仍为 `json`，便于程序解析。
- `implementationNotes` 只包含与当前区块有关的说明；读过相似区块后可传 `includeNotes: false`。

## 组件与主题变量映射

可以手动编写，也可以让 AI 调用 `moonvy_map_code`：先列出未映射的组件和样式名，以及项目中名称或颜色值相近的候选，核对后再写入。候选只是推测，写入时保留其他条目并返回被替换的旧值。

在业务项目的 `.moonvy-mcp/components.json` 中，把设计稿组件名（图层的 `component`）对应到代码组件，AI 会直接复用而不是重写：

```json
{
  "video/play": "@/components/PlayIcon",
  "Button/*": {
    "import": "@/components/Button",
    "component": "Button",
    "usage": "<Button type=\"primary\">文字</Button>",
    "notes": "变体用 type 区分"
  }
}
```

精确名称优先，其次是最长的 `前缀/*`。未映射的组件列在 `unmappedComponents` 中。已映射的组件不再展开内部图层，只返回 `variant`（变体属性）和 `texts`（其中的文字）；需要时用 `nodeId` 查看内部。

`.moonvy-mcp/tokens.json` 把设计稿的样式名或变量名对应到代码写法，返回时列在 `codeTokens` 和 `unmappedTokens` 中：

```json
{ "Brand/Primary": "var(--color-primary)" }
```

## Android / iOS

给设计稿工具传 `platform: "android"` 或 `"ios"`（或用 `MOONVY_PLATFORM` 设默认值），返回结构化样式而不是 CSS：

- 位置、尺寸、圆角、阴影、字号等直接换算为 dp / pt，倍率读取设计稿自带的 `designRatio`；缺失时按 1x 处理，可用 `MOONVY_DESIGN_RATIO` 指定。
- 渐变保留 `from` / `to` 控制点，可直接对应 SwiftUI 的 `startPoint` / `endPoint`；设计稿提供时，文字附带 iOS 所需的 `postScriptName`；`tokens.fonts` 汇总全部字体与字重。
- `moonvy_export_slices` 在 Android 下写入 `drawable-xhdpi` 等目录并转换为合法资源名，在 iOS 下输出 `@2x` / `@3x`。

## 环境变量

| 变量                                   | 必选 | 说明                                                                                                              |
| -------------------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------- |
| `MOONVY_TOKEN`                         | 是   | 月维访问令牌（手动填）                                                                                            |
| `MOONVY_CLIENT_ID`                     | 否   | 网页端客户端标识。API 要求 `x-client-id` 时，从 `window.app?.api?.$options?.clientId` 复制                        |
| `MOONVY_ENV_FILE`                      | 否   | 显式指定要加载的 env 文件；默认不加载 cwd `.env`                                                                  |
| `MOONVY_API_BASE`                      | 否   | 默认 `https://api.moonvy.com`；也接受旧版 `global-api.moonvy.com`，自定义域名需同时设 `MOONVY_ALLOW_CUSTOM_API=1` |
| `MOONVY_CSS_UNIT`                      | 否   | `auto`（默认）/ `px` / `rpx`；≤750px 画板自动 rpx                                                                 |
| `MOONVY_RPX_BASE_WIDTH`                | 否   | 默认 750                                                                                                          |
| `MOONVY_RPX_SCALE`                     | 否   | 固定 `1px = N rpx` 系数                                                                                           |
| `MOONVY_PLATFORM`                      | 否   | 默认目标平台：`web`（默认）/ `android` / `ios`                                                                    |
| `MOONVY_DESIGN_RATIO`                  | 否   | 设计稿倍率，如 `2`；默认读取设计稿元数据，仅用于 Android / iOS                                                    |
| `MOONVY_CACHE_TTL_MS`                  | 否   | genome 缓存，默认 300000；设计稿有新版本时会提前重新下载                                                          |
| `MOONVY_MAX_GENOME_BYTES`              | 否   | 下载上限，默认 50MB                                                                                               |
| `MOONVY_MAX_GENOME_UNCOMPRESSED_BYTES` | 否   | 解压后上限，默认 200MB                                                                                            |
| `MOONVY_DEBUG`                         | 否   | `1` 输出调试日志到 stderr，并提供 3 个排查用的工具                                                                |

## 安全边界

- token 只从 env（或显式 `MOONVY_ENV_FILE`）读取；不自动加载 cwd `.env`，防仓库投毒改 API 基址偷 token。
- API 基址锁 https 官方域名；genome/资源下载仅 `https://*.moonvy.com`，拒私网/回环，重定向逐跳校验。
- 解压有上限；下载不覆盖已有文件、扩展名白名单；节点精确匹配，多命中报错不猜。
- 所有输出脱敏（敏感键、Bearer/JWT、URL 查询串）；设计稿文本视为不可信数据。

## 限制

- 只读，不改设计；不支持分享链接（`/share/...`），需账号 token + `/project/...` 链接。
- genome 为逆向格式，字段别名防御式读取；月维改版可能需跟进。

## 鉴权排查

可先用上文的 `doctor` 命令判断是 token、网络还是权限问题。

如果设计工具返回 `401 Unauthorized`，在当前已登录的 Moonvy 页面控制台重新复制令牌：

```js
copy(window.app?.api?.$options?.token);
```

部分新版 API 还会校验网页客户端标识，可一并复制：

```js
copy(window.app?.api?.$options?.clientId);
```

分别设置 `MOONVY_TOKEN` 和 `MOONVY_CLIENT_ID` 后重启 MCP 服务。令牌和客户端标识都不要提交到 Git。

链接只有 `/project/<projectId>/<dirId>` 两段时，它指向目录。先调用 `moonvy_list_pages`，再用返回的具体文件 URL 调用 `moonvy_get_design` 或 `moonvy_get_ui_spec`。

## 致谢与来源

- 骨架与切图/CSS 管线：[louhaojie99/mcp-server-moonvy](https://github.com/louhaojie99/mcp-server-moonvy)（MIT，见 LICENSE）
- CSS 面板还原算法与基线方法论：[Cc-Zzh1/moonvy-ui-mcp](https://github.com/Cc-Zzh1/moonvy-ui-mcp)（MIT）
- 项目索引工作流思想：cinob/moonvy-design-mcp（无 LICENSE，本项目为 clean-room 重写，未复制其代码）

MIT License。
