# Muse 衣橱服务端连接

衣橱 API 使用个人授权令牌决定用户归属。Muse 空间每个用户建立一份独立授权。服务端仅保存 SHA-256 摘要，创建响应只交付一次令牌。令牌不写进浏览器、本地存储、日志、URL 或代码仓库。

## 创建和撤销授权

先由用户本人通过既有 Wardora 登录取得短时访问令牌。用该访问令牌调用：

```http
POST https://api.zhengfangapps.cloud/api/agent/grants
Authorization: Bearer <用户访问令牌>
Content-Type: application/json

{"client":"muse","label":"Muse 衣橱","scopes":["wardrobe:read","wardrobe:write","images:read"]}
```

响应为 `201`，包含授权 ID、权限范围和只出现本次的 `accessToken`。将令牌直接写入 Muse 空间的服务端密钥存储。Muse 页面的所有请求由空间服务器代发。

用户可以用 `GET /api/agent/grants` 查看自己的授权。使用 `DELETE /api/agent/grants/{id}` 撤销单项授权。路由需要用户本人有效的 Wardora 访问令牌，且只允许修改自己的授权。

每份授权都必须包含 `wardrobe:read`。建议权限范围：

- `wardrobe:read` 读取衣物、套装和同步版本。
- `wardrobe:write` 允许通过 MCP 工具建立衣物。
- `images:read` 允许读取已归属该用户衣物的原图或缩略图。

## Muse 空间代理

空间服务端将本地 `POST /actions` 映射至衣橱 API 的 `POST /api/agent/actions`，请求体为 `{"action":"listGarments","args":{"limit":50}}`，并附加 `Authorization: Bearer <服务端授权令牌>`。目前支持：

- `getConnectionStatus`、`getSyncVersion`、`getToday`（当天计划和实穿记录）
- `listGarments`、`getGarment`
- `listOutfits`、`getOutfit`
- `createGarment`，可选一张 JPEG、PNG 或 WebP 原图

图片写入以 Base64 放在 `image` 字段，最多 8 MiB。服务端计算 SHA-256，用 Sharp 生成最长边不超过 640 像素的 WebP 缩略图，将原图和缩略图写入同一临时资产会话，再绑定为该单品主图并提交衣物事务。衣物事务按 `clientMutationId` 重试时返回同一实体，不重复建档。客户端不要把用户 ID 作为参数传给服务端。

图片读取走 `GET /api/agent/assets/{assetId}/{variant}/content`。请求仅在授权拥有 `images:read`、图片绑定到该用户当前未删除的衣物时返回内容。衣物删除或图片不属于衣物时均返回 `404`。

`createGarment` 的 `clientMutationId` 在当前 Muse 授权和衣物创建操作范围内保持幂等；相同 ID 搭配不同内容返回 `409`。衣物提交前会再次核验授权状态，避免撤销中的请求继续写入。

## 远程 MCP

远程端点为 `https://api.zhengfangapps.cloud/wardrobe/mcp`。使用 Streamable HTTP JSON-RPC。支持初始化、ping、tools/list、tools/call 与已完成通知。只读授权显示 `list_garments`、`get_garment`；带 `wardrobe:write` 的授权也会显示 `create_garment`。图片可以随 create_garment 调用传入 Base64，最大 8 MiB。get_garment 会在含 images:read 权限时返回衣物图片内容。MCP 客户端在用户自己的安全凭据库中保存授权令牌。

## 联调验收

1. 用真实账号分别创建 Muse 只读授权和可写授权，且每份授权包含 `wardrobe:read`。
2. 有效授权请求 `GET /api/sync-version` 返回 200，失效或撤销授权返回 401。
3. 两个用户分别查询衣物，只能得到各自账号数据。
4. MCP tools/list 按授权 scope 返回明确列出的衣橱工具；缺少权限的调用返回 `403`。
5. 使用合成衣物和 PNG 样本通过 create_garment 建档，核对服务器读回图片数量、SHA-256 与衣物归属。
6. 撤销一个授权后，该授权立刻返回 401。同一账号的另一份授权和另一位用户的授权继续有效。

生产 API 迁移、重建、部署及带真实账号的验证由主 Session 按 `deploy/docs/production-deploy.md` 单独执行。
