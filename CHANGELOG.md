# Changelog

## Unreleased

- 读取设计稿时先确认版本（5 秒内不重复确认），重新上传后无需清缓存即可读到新稿，未变化时不再下载；`moonvy_diff_design` 只刷新所对比的设计稿，不再清空全部缓存
- 索引新增 `folder` 与 `updatedAt`；`moonvy_get_tree_by_name` 的候选附带这两项，同名设计稿另附画板数、尺寸与方向（需重新运行 `moonvy_sync_project`）
- 修复目录列表最后一页超出 `limit` 时未标 `truncated`，导致 `moonvy_sync_project` 误删未列出的设计稿及其 tags、aliases
- **行为变更**：`moonvy_sync_project` 传目录链接时只更新该目录，保留同一项目其他目录的条目
- 修复 `moonvy_compare_screenshot` 拒绝 100 字符以内的文件路径、无法识别 JPEG base64、拉伸变形后仍得高分、透明区域按黑色比较；**返回结构变更**：`similarity` 改为相同像素占比，新增 `sameAspectRatio` 与 `worstRegions`，移除 `meanAbsoluteError`
- `moonvy_get_ui_spec` 的长列表与 `moonvy_audit_project` 纳入 `maxChars`，省略的条数见 `omittedItems`
- `moonvy_audit_project` 修复嵌套图层越界漏报、文本溢出误报与漏报、隐藏子图层计为可见，文件或图层未扫全时标 `truncated`；**返回结构变更**：`files` 移到顶层，画板只在 `frames` 中返回
- 修复清空缓存时仍在进行的加载把旧数据写回缓存
- **行为变更**：`moonvy_get_tree_by_name` 只有部分匹配时返回 `ambiguous` 候选，不再直接取稿
- `moonvy_export_slices` 与 `moonvy_audit_project` 改为并发处理（最多 6 个），结果顺序不变
- 接口报错附带截断后的响应片段，不再因响应过长而丢失原因
- 修复 `moonvy_download_asset` 把「icon v1.5」中的 `.5` 当作扩展名删掉
- `aliases.json` 格式错误时报错；`MOONVY_ENV_FILE` 指向的文件不存在时在 stderr 提示
- `moonvy_get_folder_layers` 的 `succeeded` 不再计入因额度用完而跳过的文件
- 修复文件较多时 `moonvy_get_folder_layers` 的响应略超 `maxChars`
- 资源下载、截图和切图导出共享按 URL/hash 的内存缓存与并发去重，`moonvy_cache_stats` 增加资源缓存统计；`moonvy_clear_cache` 会清空全部运行时缓存
- 新增 `moonvy_audit_project`，统一返回文件、画板方向、单位、同名图层、越界、文本溢出风险、缺图状态和切片清单
- 新增 `moonvy_compare_screenshot`，对实现截图与 Moonvy 预览做整体像素相似度初筛；明确声明不替代逐元素视觉验收
- Moonvy URL 缓存键统一去掉尾部斜杠，减少同一设计不同链接写法造成的重复读取
- 缺图响应增加 `sourceAvailable`、`snapshotAvailable`、`snapshotSourceNodeId` 和 `snapshotScope`，明确区分原始资源缺失与可用于视觉对照的渲染快照；快照不会被当作源资源
- `moonvy_get_screenshot` 增加 `renderedScope`，明确返回图层本身、祖先裁剪、完整祖先或文件预览；`moonvy_get_design` 增加 `previewAsset` 下载提示
- `moonvy_get_ui_spec` 传入 `workspaceDir` 时默认自动更新 `.moonvy-mcp/missing-images.json`，可用 `recordMissingImages: false` 关闭
- 目录列表增加 30 秒短 TTL 缓存和并发请求去重，连续读取文件夹时减少重复 BFS API 请求；`moonvy_clear_cache` 会同时清除目录缓存
- 新增 `moonvy_cache_stats`，可直接验证设计缓存和目录缓存的命中率与并发请求去重
- `moonvy_get_folder_layers` 返回 `loadedFiles`、`skippedFiles`、`truncatedFiles` 和 `budgetExhaustedBy`，明确说明文件夹结果被字符或图层预算截断的原因
- 大纲与 `format: "tree"` 中的 UUID 图层 ID 缩短为本稿内唯一的最短前缀（通常 8 位），所有工具都可直接使用；`json` 格式与落盘记录仍为完整 ID
- Sketch 来源的下划线常与画面不符，不再写入样式，改为 `unverifiedDecoration` 提示对照截图
- 字族末尾的字重拆到 `fontWeight`，如 `Alegreya Sans Light` 改为 `Alegreya Sans` + 300
- 修复带内侧描边的容器使子图层偏移，改用 `outline`
- 间距 token 忽略超过画板宽度四分之一的留白和不足 1px 的误差；精简树不再展开系统状态栏
- **行为变更**：`moonvy_get_design` 默认附带图层名大纲和整图，配合 `nodeId` 先整体后局部地读取；首个文本块仍是元数据 JSON，`overview: false` 只返回元数据
- 新增 `moonvy_diff_design`，与上次保存的基准对比，列出新增、删除和改动的图层（共 19 工具）
- 新增组件映射：传 `workspaceDir` 时按 `.moonvy-mcp/components.json` 返回 `codeComponents` 与 `unmappedComponents`
- **行为变更**：图层类工具默认最多返回 45000 字符，超出时标注 `truncatedBy: "maxChars"`；可用 `maxChars` 调整，最大 500000
- 新增 `format: "tree"`：每个图层一行，相同子树只展开一次；`moonvy_get_ui_spec` 新增 `includeNotes`
- **返回结构变更**：`moonvy_get_ui_spec` 的 tokens 不再包含 `colorCounts` / `fontSizeCounts` / `spacingCounts`，改由 `moonvy_extract_tokens` 提供
- **CSS 变更**：居中和外侧描边改用 `outline`（渐变用 `borderImageOutset`），修复图层偏移；多层实线描边全部保留，用 `box-shadow` 表示
- 文字图层的描边和阴影改为沿字形绘制（`WebkitTextStroke`、`textShadow`），不再画成方框；渐变文字的描边通过 `textStroke` 提示
- 修复 1px 分割线被描边加粗，改为纯色填充
- 识别设计变量：节点 `styleNames.variable` 与 tokens `namedStyles`，仅在颜色与变量一致时返回
- 使用说明补充：设计工具中的大写转换不会导出，需对照截图
- 修复 Web 输出丢失裁剪（`overflow: hidden`）；新增混合模式；角度渐变改为 `conic-gradient`
- 修复最上层文字填充隐藏时丢失颜色、`rgb(1, 1, 1)` 等近黑色被识别为白色
- 修复间距 token 把不相邻图层的距离计入、漏掉真实间距
- 画板或图层不存在时，报错附带可用画板列表
- **返回结构变更**：`moonvy_get_tree` / `moonvy_get_ui_spec` / `moonvy_get_tree_by_name` 默认返回精简树，重复样式提取到 `sharedStyles`；传 `detail: "full"` 恢复原结构
- 缺图不再建议使用占位图或相似图标：`moonvy_get_ui_spec` 新增 `missingImages`，`moonvy_record_missing_images` 同时记录未标切图的图标，并支持用 `nodeIds` 补充遗漏
- `moonvy_get_screenshot` 查看没有快照的图层时，从祖先快照中裁剪出该图层（`cropped`），不再返回整页；超出画板或无法定位时 `exact` 为 `false`
- 旋转换算为 CSS `transform` 与 `transformOrigin: 0 0`，修复角标等旋转图层错位；不再输出无效的零圆角
- 使用说明补充：Sketch 稿的删除线会被记为下划线、未标切图的路径没有形状数据
- 精简树新增 `layout`：从坐标推断行列、间距、对齐和内边距，可嵌套；底色上的单个内容（按钮、标签）给出内边距和居中方式；图层重叠、旋转或排列不明确时不返回
- **返回结构变更**：精简树不再展开切图内部的图形，只返回 `childCount`；含文字或嵌套切图的除外，用 `nodeId` 或 `detail: "full"` 可查看
- 图层树超出 `maxNodes` 时改为优先保留浅层，并在不完整的图层上标注 `childCount`，不再丢失页面后半部分；`childCount` 不再计入隐藏图层
- 修复渐变描边生成无效 CSS，改用 `borderImage`；图片描边不再输出 `border`
- 修复 `moonvy_sync_project` 把别名复制给同名设计稿、列表截断时丢失未扫描到的设计稿、覆盖损坏的 `catalog.json`
- `moonvy_get_folder_layers` 的 `maxTotalNodes` 默认值从 100000 降至 2000，额度用完后不再下载剩余文件
- 新增 `moonvy_get_screenshot`，直接返回图片（共 18 工具）
- 支持 Android / iOS：`platform` 参数与 `MOONVY_PLATFORM` 返回 dp / pt 结构化样式，切图按 `drawable-*` 目录或 `@2x` / `@3x` 导出
- 识别未标切图的 Sketch 位图图层；单行文字输出 `white-space: nowrap`；精简输出不再逐个返回 `position`
- 下载 10 秒没有数据时自动换连接重试一次
- 新增 `moonvy_record_missing_images`，把未标切图的图片记录到使用方项目的 `.moonvy-mcp/missing-images.json`
- 图层树、图层列表、tokens 支持用 `nodeId` 限定到任意子树；`moonvy_get_ui_spec` 的 tokens 跟随范围
- 保留设计样式名：节点 `styleNames` 与 tokens `namedStyles`
- 429 / 502 / 503 / 504 最多重试 2 次；API 响应增加大小上限
- 修复 `moonvy_download_asset` 遇到同名文件报错，改为追加序号
- 修复多层填充叠放顺序相反，以及多层填充、渐变文字生成无效 CSS
- 适配 Sketch 来源的设计稿：UUID 图层 ID 的截图与下载、`inset` 内阴影、背景与图层模糊、字重推断、下划线、富文本分段文字、`blend.visible`、更新时间
- 图层树标注切图（`hasSlice`）、组件名（`component`）、旋转翻转（`transform`）；未标切图、因此没有源文件的图片标为 `image:unknown`
- 修复 `moonvy_list_layers` / `moonvy_get_folder_layers` 返回隐藏图层的子图层
- 修复请求超时未提示 `timed out`，并覆盖读取响应体阶段
- 工具返回的 JSON 不再缩进，减少上下文占用
- TypeScript 降至 6.x：tsup 依赖的 compiler API 在 7 中已移除，会导致构建失败；CI 改为监听 `master`

## 1.0.0 - 2026-12-23

最终版：取长补短自 louhaojie99/mcp-server-moonvy（骨架，MIT）、Cc-Zzh1/moonvy-ui-mcp（CSS 还原，MIT）、cinob/moonvy-design-mcp（索引工作流思想，clean-room 重写）。

- 新增项目索引工具：`moonvy_sync_project` / `moonvy_search_designs` / `moonvy_get_tree_by_name`（共 15 工具）
- token 手动填 `MOONVY_TOKEN`；不自动加载 cwd `.env`（显式 `MOONVY_ENV_FILE` 才加载）
- 安全：API 基址锁 https 官方域名（自定义需 `MOONVY_ALLOW_CUSTOM_API=1`）；下载 URL 白名单 `*.moonvy.com` + 重定向逐跳校验；解压上限；download 不覆盖 + 扩展名白名单；节点精确匹配多命中报错；脱敏补全
- 样式：多段文本全量、多 fill 多层 background、内阴影 inset、tokens 过滤隐藏 + 频次
- 修复 truncated 误报、initialScope 死代码、URL 编码
