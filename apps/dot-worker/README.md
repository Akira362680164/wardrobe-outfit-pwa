# Wardora Dot Worker（公开脱敏模板）

本目录是 ChatGPT Sites / Cloudflare Worker 部署桥接层，直接构建根目录的 [`../agent-wardrobe`](../agent-wardrobe)（`dist/dot`）并读取 [`../../docs/MUSE_WARDROBE_NATIVE_FULL_TOOL_SCHEMAS.json`](../../docs/MUSE_WARDROBE_NATIVE_FULL_TOOL_SCHEMAS.json) 作为唯一工具目录真源。

## 公开仓库脱敏规范

- 仅提交 `.openai/hosting.example.json` 与 `.env.example` 模板。
- 真实 `project_id` 放入本地 `.openai/hosting.json`（已被根 `.gitignore` 忽略）。
- 站点与权威后端地址、个人令牌及用户绑定全部通过运行期 Secrets 注入：
  - `WARDROBE_SITE_ORIGIN`（固定 `https://` origin）
  - `WARDROBE_API_ORIGIN`（固定 `https://` origin）
  - `WARDROBE_GRANT_TOKEN`（`wdr_personal_...`）
  - `EXPECTED_OAI_USER_ID`

## 构建与测试

```bash
cd apps/dot-worker
npm run build:dot
npm test
```

若本机未创建 `.openai/hosting.json`，`scripts/build-worker.mjs` 会读取 `.openai/hosting.example.json` 完成语法与产物验证；真实私有部署前请先填写本地 `.openai/hosting.json` 与宿主 Secrets。
