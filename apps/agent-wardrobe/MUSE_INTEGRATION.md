# Muse 衣橱服务端连接

> **当前生产链路**：`Muse Agent（自定义连接器 MCP / Token）↔ 权威后端（services/wardrobe-api，token-only）↔ 投影缓存 / outbox ↔ Muse Space 页面`。仓库内 `host/wardrobe-host.mjs` 定位为同源参考桥接层；生产升级须保全既有投影缓存与 `outbox` 中的 `pending` / `conflict` / `failed` 记录。

衣橱 API 使用个人授权令牌决定用户归属。服务端仅保存 SHA-256 摘要，令牌不写进浏览器、本地存储、日志、URL 或代码仓库。

## 创建与撤销授权

生产环境运行在 `token-only` 模式，公开注册与 HTTP `/api/agent/grants` 管理端点默认关闭；由管理员通过服务器 SSH CLI 按 `docs/PRIVATE_AGENT_OWNER_ADMIN.md` 为已批准 owner 签发个人 Token（格式 `wdr_personal_...`），同一人 Muse / Dot 可共用同一 Token 与权威数据。

每份授权都必须包含 `wardrobe:read`，按需授予：
- `wardrobe:read`：读取衣物、套装、天气与同步版本（只读授权可见工具见 `skills/wardora/references/tool-cheatsheet.md`）。
- `wardrobe:write`：允许写入业务记录，包括**纯文字**创建套装/种草与天气位置设置。
- `images:read`：允许读取图片字节、上传/追加图片、设主图、删图及读写受保护图像来源字段。

## React 页面 actions（现代入口）

- 客户端使用 `createRemoteSource("muse", "./actions")`；同源参考适配器见 [host/wardrobe-host.mjs](host/wardrobe-host.mjs) 与 [host/README.md](host/README.md)，转发至 `POST /api/agent/ui/actions`，图片走 `wardrobe-assets/{resource}/{entityId}/{assetId}/{variant}`。
- 现代 HTTP 入口支持 **42 个 UI + 天气 actions**（16 只读 + 26 写入，另有 MCP 专属图片分块工具 `getWardrobeImage` 与 3 个兼容 `snake_case` 工具，合计 **46 个 MCP 工具**）；完整签名与权限矩阵见 [tool-cheatsheet.md](../../skills/wardora/references/tool-cheatsheet.md) 与 `docs/MUSE_WARDROBE_NATIVE_FULL_TOOL_SCHEMAS.json`。
- 成功均为 `{data}`，失败为 `{error:{code,message,current?}}`，区分 `revision_conflict`、`mutation_conflict`、`mutation_in_progress`、`precondition_failed`、`rate_limited`（429 + 安全 `Retry-After`）。
- `create_garment` 已原地加固：保留 `snake_case` 与历史回执命名空间 `muse:createGarment:v1:...`，统一走严格 `prepareUiImage`、事务内授权校验并动态校验 `images:read`。
- 历史迁移已至 `0032_weather_exact_date_overrides.sql`（单日天气城市独立覆盖）。

## 旧版 Agent 原始接口（兼容保留，非页面接口）

旧版集成仍可使用衣橱 API 的 `POST /api/agent/actions`，请求体为 `{"action":"listGarments","args":{"limit":50}}`，并附加 `Authorization: Bearer <服务端授权令牌>`。目前支持：

- `getConnectionStatus`、`getSyncVersion`、`getToday`（当天计划和实穿记录）
- `listGarments`、`getGarment`
- `listOutfits`、`getOutfit`
- `createGarment`，可选一张 JPEG、PNG 或 WebP 原图

图片写入以 Base64 放在 `image` 字段，最多 8 MiB。服务端计算 SHA-256，用 Sharp 生成最长边不超过 640 像素的 WebP 缩略图，将原图和缩略图写入同一临时资产会话，再绑定为该单品主图并提交衣物事务。衣物事务按 `clientMutationId` 重试时返回同一实体，不重复建档。客户端不要把用户 ID 作为参数传给服务端。

图片读取走 `GET /api/agent/assets/{assetId}/{variant}/content`。请求仅在授权拥有 `images:read`、图片绑定到该用户当前未删除的衣物时返回内容。衣物删除或图片不属于衣物时均返回 `404`。

`createGarment` 的 `clientMutationId` 在当前 Muse 授权和衣物创建操作范围内保持幂等；相同 ID 搭配不同内容返回 `409`。衣物提交前会再次核验授权状态，避免撤销中的请求继续写入。

## 远程 MCP

远程端点为 `https://api.zhengfangapps.cloud/wardrobe/mcp`，使用 Streamable HTTP JSON-RPC 2.0。支持 `initialize`、`ping`、`tools/list`、`tools/call`。当前共 **46 个工具**（3 个兼容 `snake_case` + 42 个现代 UI/天气工具 + MCP 专属 `getWardrobeImage`）；动态权限下纯文字创建/编辑套装与种草无需 `images:read`，涉及图像读取/上传/主图/来源字段需额外 `images:read`。精确列表见 [tool-cheatsheet.md](../../skills/wardora/references/tool-cheatsheet.md)。

## 联调验收

1. 用真实账号分别创建 Muse 只读授权和可写授权，且每份授权包含 `wardrobe:read`。
2. 有效授权请求 `GET /api/sync-version` 返回 200，失效或撤销授权返回 401。
3. 两个用户分别查询衣物，只能得到各自账号数据。
4. MCP tools/list 按授权 scope 返回明确列出的衣橱工具；缺少权限的调用返回 `403`。
5. 使用合成衣物和 PNG 样本通过 create_garment 建档，核对服务器读回图片数量、SHA-256 与衣物归属。
6. 撤销一个授权后，该授权立刻返回 401。同一账号的另一份授权和另一位用户的授权继续有效。

生产 API 迁移、重建、部署及带真实账号的验证由主 Session 按 `deploy/docs/production-deploy.md` 单独执行。
