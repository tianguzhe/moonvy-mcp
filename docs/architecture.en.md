# Architecture

English | [简体中文](./architecture.md)

## Design principles

1. **Clear layering.** `tools` only deals with the MCP protocol (schemas, annotations, result wrapping). All business logic lives in `core` and does not depend on the MCP SDK, so it can be tested on its own and reused through the `sdk` entry.
2. **External data is untrusted.** Moonvy payloads come without a stable type contract. They are received as `unknown` and read field by field through the narrowing helpers in `utils/record`. The code base does not use `any`.
3. **Injectable dependencies.** `fetch` and the clock are passed in as arguments. Tests never touch the network and only write to temporary directories.
4. **Redacted output.** Everything returned to the model passes through `utils/redact`: sensitive fields are masked, URL query strings are removed, and bearer tokens and JWTs are scrubbed.

## Modules

```text
┌─────────────────────────────────────────────────────────────┐
│ index.ts          CLI: parse arguments, load .env, start stdio │
└───────────────────────────┬─────────────────────────────────┘
                            │
┌───────────────────────────▼─────────────────────────────────┐
│ server.ts         Creates the McpServer and registers tools  │
│ prompts.ts        implement / review / update prompts        │
├─────────────────────────────────────────────────────────────┤
│ tools/            MCP protocol layer                         │
│   schemas.ts        Shared zod schemas and value ranges      │
│   project.ts        list_pages, audit_project                │
│   design.ts         get_design, list_layers, get_node_style  │
│                     get_tree, extract_tokens, get_ui_spec    │
│                     compare_designs                          │
│   assets.ts         list_slices, export_slices,              │
│                     download_asset, get_screenshot          │
│                     inspect_region                           │
│   catalog.ts       project index, missing images, diff_design │
│   tree.ts          tree output: components, format, budget  │
│   budget.ts        fits layers into a character budget      │
│   codeMap.ts        map_code                                 │
│   missing.ts        missing-artwork report of design tools   │
│   notes.ts          picks the notes relevant to a result     │
│   debug.ts          parse_url, cache_stats, clear_cache      │
│                     (MOONVY_DEBUG=1 only)                    │
│   response.ts       ok / fail result wrappers                │
├─────────────────────────────────────────────────────────────┤
│ core/             Business logic (no MCP SDK dependency)     │
│   client.ts         Moonvy API client: anynode/get,          │
│                     anynode/list, genome download and cache  │
│   genome/           Design parsing                           │
│     reader.ts         Entry point: findNode, flatten,        │
│                       buildTree, extractTokens,              │
│                       extractDesignMeta                      │
│     style.ts          Layer style → NodeStyle → CSS          │
│     fill.ts           Colors and gradients → CSS             │
│     layout.ts         Rectangles and parent-relative offsets │
│     units.ts          px / rpx conversion                    │
│     flow.ts           rows and columns, given or inferred   │
│     autoLayout.ts     auto layout set by the designer       │
│     component.ts      component names and variants          │
│     variables.ts      design variables and their modes      │
│     compact.ts       compact tree, shared styles            │
│     native.ts        dp / pt styles for Android and iOS     │
│     format.ts        one line per layer text format         │
│   slices.ts         Slice export (sharp, pdf-lib, @jsquash/jxl) │
│   assets.ts         Single asset download                    │
│   screenshot.ts     snapshot download, resizing, segments   │
│   locate.ts         where layers are on the artboard         │
│   compare.ts        implementation vs. design comparison    │
│   codeMap.ts        code candidates and saved mappings      │
│   components.ts    design component → code component        │
│   diff.ts          design snapshots and comparison          │
│   designCompare.ts  differences between two designs          │
│   inspect.ts        region crops with numbered layers        │
│   http.ts           HTTP requests with timeouts and size caps │
│   cache.ts          In-memory cache with TTL and size bound  │
│   url.ts             Moonvy URL parsing                      │
└─────────────────────────────────────────────────────────────┘
```

Dependencies point downwards: `index` → `server` → `tools` → `core` → `utils` / `types`. Cyclic imports are rejected by the `import/no-cycle` rule of `oxlint`.

## Life of a tool call

Example: `moonvy_get_node_style`.

```text
MCP client
  │ callTool({ name, arguments })
  ▼
tools/design.ts
  │ zod validates the arguments
  ▼
core/client.ts        getDesignData(url)
  │ 1. parseMoonvyUrl        Extract projectId / dirId / fileId
  │ 2. POST /anynode/get     Fetch design file metadata
  │ 3. GET genome URL        Download the design (skipped if cached and unchanged)
  │ 4. parseGenome           Decode plain / gzip / deflate JSON
  ▼
core/genome/reader.ts
  │ findNode(nodeId)               Locate the layer and its parent
  │ extractNodeStyle(node, parent) Layout, fills, strokes, effects, typography
  │ styleToCss(style)              Produce CSS declarations
  ▼
tools/response.ts
  │ redact(value)                  Remove secrets
  │ JSON.stringify                 Text result
  ▼
MCP client
```

Any thrown value is turned into an `isError: true` result, so the server process stays alive. Error codes are defined in `errors.ts`, for example `AUTH_MISSING`, `INVALID_URL`, `NOT_FOUND` and `LIMIT_EXCEEDED`.

## Key decisions

### Reading layer data

Moonvy calls its design data a Genome. Its structure changes between versions and the same field may have several aliases (for example `rect.w` vs. `frame.width`, or `strokes` vs. `borders`). `pickDefined` returns the first defined alias in order, which keeps compatibility handling out of the business code.

`createGenomeReader(genome, unitConfig)` binds a parsed genome to the unit preferences and exposes a set of purely functional readers. Repeated tool calls on one design reuse the same parsed result.

### Relative coordinates

Children of an artboard use coordinates local to the artboard, while children of other layers use absolute canvas coordinates. `layout.ts` detects both: when the raw coordinates fit inside the parent's bounds but the parent-relative difference does not, the raw coordinates are treated as local.

### Unit conversion

`units.ts` picks the CSS unit from the artboard width. By default, artboards up to 750px wide are emitted in rpx and all others in px. Line-height percentages and gradient positions are ratios and are not converted from px to rpx.

### Slice export

1. `listSlices` collects every layer marked as a slice.
2. `selectSource` picks, for each format × scale pair, the smallest source that has enough pixels, so sources are not upscaled unnecessarily.
3. `render` transcodes with `sharp`. SVG sources are rasterized at a higher density to reach the target size; JPEG XL and PDF are delegated to `@jsquash/jxl` and `pdf-lib`.
4. Files are written exclusively (`wx`), so existing files are never overwritten; identical content is reused, and names taken by different content get a `_1`, `_2` suffix. Names are checked across every scale and density, so two different icons never pair up as one resource.

A failure of one file does not abort the batch. The reason is reported per file.

### Security boundaries

| Risk                    | Mitigation                                                                                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Token leaks into output | `redact` masks sensitive fields; bearer tokens and JWTs are scrubbed from error messages                                                                   |
| Signed URL leaks        | URL query strings are removed before data is returned                                                                                                      |
| Oversized responses     | `http.ts` enforces the byte limit while streaming the body, not only from headers                                                                          |
| Path traversal          | `outputDir` must be absolute; path separators in filenames are replaced; frame directories created by the server are rejected when redirected by a symlink |
| Overwriting user files  | Slice export and `moonvy_download_asset` create files exclusively; collisions get a numeric suffix and existing files are preserved                        |

## Test strategy

| Level       | Location            | Description                                                                  |
| ----------- | ------------------- | ---------------------------------------------------------------------------- |
| Unit        | `tests/unit`        | Covers `core` and `utils`; HTTP goes through an injectable `fetch` stand-in  |
| Integration | `tests/integration` | Connects a real `McpServer` through the SDK's in-memory transport            |
| End-to-end  | `tests/e2e`         | Spawns `dist/index.js` and verifies the stdio path with an explicit env file |

No test contacts the real Moonvy service.
