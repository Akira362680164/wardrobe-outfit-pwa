# Dot 私有 Site 页面接入

前端 `npm run build:dot` 产出 `dist/dot`。静态页发同源 `POST /api/actions` 和 `GET /wardrobe-assets/{resource}/{entityId}/{assetId}/{variant}`，**不读取也不保存 Wardora grant**。业务数据和图片均在现有权威 Wardora 服务，页面不需要另一套 D1/R2。

## 生产架构与接线

- **实际生产链路**：`Dot Site 页面 ↔ Cloudflare Worker（/mcp + /api/actions + ASSETS，脱敏模板见 [apps/dot-worker/](../dot-worker/)）↔ 权威云端 services/wardrobe-api（token-only）`。
- 仓库内 [host/wardrobe-host.mjs](host/wardrobe-host.mjs) 为同源参考适配器（用法见 [host/README.md](host/README.md)），已对齐 38 个 UI+天气 actions（含 `searchWeatherLocations` / `listWeatherOverrides` / `setWeatherLocation` / `deletePackingList` / `updateImageProvenance`）、`CALL_ID`（1–160 位 `[A-Za-z0-9._:-]`）、409/429 语义错误码及防 Token 泄露兜底。不要将 host 模块放进静态目录。
- 站点与静态资源设为 private；真实 `project_id`、账号、域名与 Token 仅存于 gitignored 本地配置和宿主 Secrets，**不进入公开仓库**。
- 后端依赖迁移至 `0032_weather_exact_date_overrides.sql`（含单日天气城市覆盖）。

## 联调验收要点

- 未配置 grant 时正常展示未连接；未认证或其他身份访问业务数据与图片均被拒绝。
- 手机/桌面四页完整渲染，写入后回读权威记录且图片以二进制返回（无泄露外链）。
- 撤销 grant 后读写与图片立刻被拒；`saveConnectionToken` 在 Dot 模式默认禁用。
