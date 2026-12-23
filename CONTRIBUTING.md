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

1. 更新 `CHANGELOG.md` 并提交：`chore(release): vX.Y.Z`。 / Update `CHANGELOG.md` and commit.
2. 运行 `bun publish`，发布前会自动执行类型检查、lint 和测试。 / Run `bun publish`; checks and tests run automatically first.
