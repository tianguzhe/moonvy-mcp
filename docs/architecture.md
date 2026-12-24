# 架构文档

[English](./architecture.en.md) | 简体中文

## 设计原则

1. **分层清晰**。`tools` 只负责 MCP 协议层（schema、注解、结果包装），业务逻辑全部在 `core` 中，并且不依赖 MCP SDK。因此 `core` 可以单独测试，也可以通过 `sdk` 入口被其他项目复用。
2. **外部数据不可信**。月维返回的数据没有稳定的类型约定，一律按 `unknown` 接收，通过 `utils/record` 中的收窄函数逐字段读取。代码中不使用 `any`。
3. **依赖可注入**。`fetch` 和时钟通过参数传入，测试不会访问真实网络，文件只写入临时目录。
4. **输出脱敏**。所有返回给模型的数据都经过 `utils/redact`：敏感字段被掩码，URL 的查询串被移除，令牌和 JWT 会被擦除。

## 模块划分

```text
┌─────────────────────────────────────────────────────────────┐
│ index.ts          CLI：解析参数、加载 .env、启动 stdio 服务   │
└───────────────────────────┬─────────────────────────────────┘
                            │
┌───────────────────────────▼─────────────────────────────────┐
│ server.ts         创建 McpServer，注册 tools                 │
│ prompts.ts        还原、走查、改稿更新的提示词               │
├─────────────────────────────────────────────────────────────┤
│ tools/            MCP 协议层                                 │
│   schemas.ts        共享的 zod schema 与取值范围              │
│   project.ts        list_pages、audit_project                │
│   design.ts         get_design、list_layers、get_node_style  │
│                     get_tree、extract_tokens、get_ui_spec    │
│                     compare_designs                          │
│   assets.ts         list_slices、export_slices、             │
│                     download_asset、get_screenshot          │
│                     inspect_region                           │
│   catalog.ts       项目索引、缺图记录、diff_design          │
│   tree.ts          图层树输出：组件映射、格式、字符预算     │
│   budget.ts        按字符预算减少图层                       │
│   codeMap.ts        map_code                                 │
│   missing.ts        各设计工具共用的缺图提示                  │
│   notes.ts          按返回内容挑选实现说明                    │
│   debug.ts          parse_url、cache_stats、clear_cache       │
│                     （仅 MOONVY_DEBUG=1）                     │
│   response.ts       ok / fail 结果包装                       │
├─────────────────────────────────────────────────────────────┤
│ core/             业务逻辑层（不依赖 MCP SDK）                │
│   client.ts         月维 API 客户端：anynode/get、anynode/list │
│                     genome 下载与缓存                        │
│   genome/           设计稿解析                                │
│     reader.ts         入口：findNode、flatten、buildTree、    │
│                       extractTokens、extractDesignMeta       │
│     style.ts          图层样式 → NodeStyle → CSS             │
│     fill.ts           颜色、渐变 → CSS                       │
│     layout.ts         矩形与父子相对坐标                      │
│     units.ts          px / rpx 单位换算                      │
│     flow.ts           行列布局：设计稿数据优先，其次推断     │
│     autoLayout.ts     设计稿自带的自动布局                   │
│     component.ts      组件名与变体                          │
│     variables.ts      设计变量与各模式取值                   │
│     compact.ts       精简图层树、提取重复样式               │
│     native.ts        原生平台（dp / pt）样式                │
│     format.ts        每行一个图层的文本格式                 │
│   slices.ts         切图导出（sharp、pdf-lib、@jsquash/jxl）  │
│   assets.ts         单个资源下载                              │
│   screenshot.ts     截图下载、缩放与长页面分段              │
│   locate.ts         图层在画板中的位置                       │
│   compare.ts        实现截图与设计图对比                    │
│   codeMap.ts        查找代码候选、写入映射                  │
│   components.ts    设计稿组件 → 代码组件                    │
│   diff.ts          设计稿快照与对比                         │
│   designCompare.ts  两个设计稿或图层之间的对比                │
│   inspect.ts        区域裁图与编号标注                       │
│   http.ts           带超时与大小上限的 HTTP 请求              │
│   cache.ts          带 TTL 和容量上限的内存缓存               │
│   url.ts             月维链接解析                             │
└─────────────────────────────────────────────────────────────┘
```

依赖方向自上而下：`index` → `server` → `tools` → `core` → `utils` / `types`。同层模块之间不允许循环依赖，由 `oxlint` 的 `import/no-cycle` 规则保证。

## 一次工具调用的流程

以 `moonvy_get_node_style` 为例：

```text
MCP 客户端
  │ callTool({ name, arguments })
  ▼
tools/design.ts
  │ zod 校验参数
  ▼
core/client.ts        getDesignData(url)
  │ 1. parseMoonvyUrl        解析 projectId / dirId / fileId
  │ 2. POST /anynode/get     取得设计文件元数据
  │ 3. GET genome URL        下载设计数据（版本未变且在缓存有效期内则跳过）
  │ 4. parseGenome           原样 / gzip / deflate 解码为 JSON
  ▼
core/genome/reader.ts
  │ findNode(nodeId)               定位图层及其父图层
  │ extractNodeStyle(node, parent) 计算布局、填充、描边、阴影、排版
  │ styleToCss(style)              生成 CSS 声明
  ▼
tools/response.ts
  │ redact(value)                  脱敏
  │ JSON.stringify                 文本结果
  ▼
MCP 客户端
```

出错时，任何抛出的值都会被转换成 `isError: true` 的结果，服务进程不会退出。错误类型定义在 `errors.ts`，例如 `AUTH_MISSING`、`INVALID_URL`、`NOT_FOUND`、`LIMIT_EXCEEDED`。

## 关键设计

### 图层数据读取

月维的设计数据称为 Genome，结构随版本变化，同一含义的字段可能有多个别名（例如 `rect.w` 与 `frame.width`、`strokes` 与 `borders`）。读取时统一通过 `pickDefined` 按别名顺序取第一个有值的字段，避免在业务代码里散落兼容判断。

`createGenomeReader(genome, unitConfig)` 把解析后的 Genome 与单位配置绑定，对外提供一组纯函数式的读取方法。同一个设计的多次工具调用复用同一个解析结果。

### 相对坐标

画板的子图层使用相对于画板的本地坐标，而其他父图层的子图层使用画布绝对坐标。`layout.ts` 会检测这两种情况：如果原始坐标能放进父图层的范围、而减去父图层原点后放不下，就判定为本地坐标。

### 单位换算

`units.ts` 根据画板宽度决定 CSS 单位。默认策略下，宽度不超过 750px 的画板输出 rpx，其余输出 px。行高百分比和渐变位置是比例值，不参与 px 到 rpx 的换算。

### 切图导出

1. `listSlices` 收集所有标记了切图的图层。
2. `selectSource` 为每个「格式 × 倍率」选择像素足够的最小源文件，尽量不做放大。
3. `render` 用 `sharp` 转码；SVG 源通过提高栅格密度得到目标尺寸；JPEG XL 和 PDF 分别交给 `@jsquash/jxl` 和 `pdf-lib`。
4. 文件以独占方式写入（`wx`），已有文件不会被覆盖；内容相同则沿用，内容不同的重名文件追加 `_1`、`_2`。重名按所有倍率和密度判断，避免不同图标被系统配成一组。

单个文件失败不会中断整批导出，失败原因会逐项写入返回结果。

### 安全边界

| 风险           | 处理方式                                                                                                   |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| 令牌泄露到输出 | `redact` 掩码敏感字段，错误消息中的 Bearer 令牌与 JWT 会被擦除                                             |
| 签名链接泄露   | 返回数据前移除 URL 的查询串                                                                                |
| 超大响应       | `http.ts` 在读取响应体的过程中执行字节上限，而不只是检查响应头                                             |
| 路径逃逸       | `outputDir` 必须是绝对路径；文件名中的路径分隔符会被替换；服务创建的画板子目录若被符号链接重定向则拒绝写入 |
| 覆盖用户文件   | 切图导出与 `moonvy_download_asset` 都使用独占创建，重名文件自动追加序号，不覆盖已有文件                    |

## 测试策略

| 层级       | 位置                | 说明                                                   |
| ---------- | ------------------- | ------------------------------------------------------ |
| 单元测试   | `tests/unit`        | 覆盖 `core` 与 `utils`，HTTP 使用可注入的 `fetch` 替身 |
| 集成测试   | `tests/integration` | 通过 SDK 的内存传输层连接真实的 `McpServer`            |
| 端到端测试 | `tests/e2e`         | 拉起 `dist/index.js`，使用显式 env 文件验证 stdio 链路 |

所有测试都不访问真实的月维服务。
