# 贡献指南 / Contributing

## 开发流程 / Workflow

1. Fork 并克隆仓库，从 `main` 新建分支。 / Fork and clone the repository, then create a branch from `main`.
2. 安装依赖并完成修改。 / Install dependencies and make your changes.
3. 提交前确保检查全部通过。 / Make sure all checks pass before committing.

```bash
bun run lint
bun run check
bun run test
bun run test:e2e
```

4. 发起 Pull Request。 / Open a pull request.

## 代码规范 / Code style

- TypeScript 严格模式，不使用 `any`；外部数据按 `unknown` 读取并收窄。 / Strict TypeScript without `any`; read external data as `unknown` and narrow it.
- 函数优先使用箭头函数，保持单一职责。 / Prefer arrow functions and single-responsibility functions.
- 注释使用中文，简洁明了。 / Write concise comments in Chinese.
- 格式化与检查由 oxfmt 和 oxlint 完成。 / oxfmt formats and oxlint lints.
- 修改 `core` 逻辑时补充对应的单元测试，测试不访问真实网络。 / Add unit tests for changes in `core`; tests must not access the network.

## 发布 / Release

`master` 只放源码；`release` 分支只放构建好的文件，`npx` 和 `bunx` 从它的标签运行。 / `master` holds the source; `release` holds only built files, and `npx` / `bunx` run from its tags.

1. 更新 `package.json` 的版本号、`CHANGELOG.md` 以及 README 和 `examples/` 中的 `#vX.Y.Z`，提交：`chore(release): vX.Y.Z`。 / Update the version, the changelog and the `#vX.Y.Z` references, then commit.
2. 运行 `bun run prepublishOnly`，全部通过后再继续。 / Run `bun run prepublishOnly` and continue only if everything passes.
3. 运行 `npm pack --ignore-scripts`，用包内 `package/` 的内容整体替换 `release` 分支的文件并提交，打上标签 `vX.Y.Z`，推送分支和标签。已发布的标签不要移动。 / Replace the files on `release` with the packed `package/` contents, commit, tag `vX.Y.Z` and push both. Never move a published tag.
