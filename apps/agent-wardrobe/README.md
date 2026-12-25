# Agent 衣橱前端（Muse 空间 / Dot Site）

面向 Muse 空间与 Dot Site 的共享衣橱前端，手机竖屏（`390×844`）优先，桌面端（`≥768px`）自适应居中布局。两端共用同一份代码，通过构建模式切换同源 `actions` 入口，页面不含录入表单、裁切器或推荐算法。

## 本地运行与构建

```bash
npm ci
npm run dev          # 启动本地模拟模式（mock），默认 http://127.0.0.1:5176
npm run typecheck    # TypeScript 严格检查
npm test             # Vitest 单元测试（mockSource + diff 构建）
npm run build:mock   # 产物：dist/mock
npm run build:muse   # 产物：dist/muse（调用 POST ./actions）
npm run build:dot    # 产物：dist/dot（调用 POST /api/actions）
```

## 模拟模式调试参数

- `?scenario=empty`：模拟空衣橱 / 无计划 / 无种草状态。
- `?scenario=disconnected`：模拟 `not_connected`（401）未连接引导状态。
- `?fail=<action>`：让指定动作（如 `updateGarment`）返回 `server` 错误，用于验证草稿保留与同 `clientMutationId` 重试。

## 领域字典生成

`src/generated/catalog.ts` 由仓库根目录统一从 `packages/domain-catalog` 生成，禁止手改：

```bash
npm run catalog:agent-wardrobe:generate
npm run catalog:agent-wardrobe:check
```

## 平台集成文档

- Muse 空间部署与实测清单：[MUSE_INTEGRATION.md](./MUSE_INTEGRATION.md)
- Dot Site Worker 与部署提示词：[DOT_INTEGRATION.md](./DOT_INTEGRATION.md)
- 完整架构与字段设计：[../../docs/designs/agent-wardrobe-frontend.md](../../docs/designs/agent-wardrobe-frontend.md)

- 页面 Actions 实现、实测证据与尚需上线验证的边界：[ACTIONS_ACCEPTANCE.md](./ACTIONS_ACCEPTANCE.md)
