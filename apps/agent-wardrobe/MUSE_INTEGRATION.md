# Muse 空间集成说明（Agent 衣橱前端）

前端构建产物：`dist/muse`（由 `npm run build:muse` 生成）。前端所有请求均发往相对路径 `POST ./actions`，不在浏览器端存放任何 Token 或业务数据。

## 一、Action 信封与鉴权规则

- 请求体：`{ "action": string, "args": object, "actionCallId": string }`
- 响应体：成功 `{ "data": <payload> }`，失败 `{ "error": { "code": ErrorCode, "message": string, "current"?: unknown } }`
- `ErrorCode`：`not_connected` (401) / `not_found` (404) / `revision_conflict` (409) / `validation` (422) / `server` (5xx) / `network`
- **Token 存储原则**：由 Muse 空间「设置」页调用 `saveConnectionToken` 将专用 Grant Token 写入空间后端数据库（或空间服务端环境变量，如平台支持），**只写不读**。任何 action 与页面响应都不得回显 Token 明文。
- **身份隔离**：空间后端转发到 `<WARDROBE_API_BASE>` 时只使用 `Authorization: Bearer <TOKEN>`，禁止把 `user_id` 暴露给前端或工具参数。

## 二、需实现的 Actions 清单

- 读：`getSyncVersion`、`getToday`、`listGarments`、`getGarment`、`listLocations`、`listOutfits`、`getOutfit`、`listPlans`、`listPackingLists`、`getPackingList`、`listWishlist`、`getWishlistItem`、`getConnectionStatus`
- 写（带 `clientMutationId`，修改/删除带 `expectedRevision`）：`updateGarment`、`deleteGarment`、`setPrimaryImage`、`deleteGarmentImage`、`adoptRecommendation`、`markWorn`、`cancelWorn`、`swapBackup`、`removePlan`、`togglePackingItem`、`updateOutfit`、`deleteOutfit`、`updateWishlistItem`、`setWishlistStatus`、`deleteWishlistItem`
- 连接配置：`saveConnectionToken({ token, clientMutationId })` → `{ status: ConnectionStatus }`

详细参数与返回值定义见 `src/contract.ts` 与 `docs/designs/agent-wardrobe-frontend.md`。

## 三、部署前第一条实测（200 / 401）

在空间后端 action 内分别执行两次请求：
1. 携带保存在空间数据库中的有效 Token 请求 `GET <WARDROBE_API_BASE>/api/sync-version` → 必须返回 **`200`**。
2. 不携带 Token（或使用失效 Token）请求同一接口 → 必须返回 **`401`**。

通过后再切换完整业务 actions 转发。

## 四、给 Muse 的部署提示词

```text
请基于上传的前端产物（`dist/muse`）创建一个「衣橱穿搭助手」空间，后端 `./actions` 作为 `<WARDROBE_API_BASE>` 的实时薄代理：

1. 第一步先做 200 / 401 鉴权实测：
   - 新增服务端表或环境变量安全保存 `WARDROBE_GRANT_TOKEN`（只写不读，任何 action 均不得返回 Token 明文）。
   - 在 `saveConnectionToken` 写入 Token 后，从空间后端携带 `Authorization: Bearer <TOKEN>` 请求 `GET <WARDROBE_API_BASE>/api/sync-version`，确认返回 200；不带 Token 请求同一地址确认返回 401。
   - 若尚未配置 Token，业务 action 统一返回 HTTP 401 与 `{ "error": { "code": "not_connected", "message": "请先在设置中连接衣橱服务器" } }`。
2. 完整实现 `MUSE_INTEGRATION.md` 列出的全部读/写 actions，转发请求到 `<WARDROBE_API_BASE>`，透传 `clientMutationId`、`expectedRevision`，并将 HTTP 401/404/409/422/5xx 精确映射为 `not_connected`/`not_found`/`revision_conflict`（带 `current`）/`validation`/`server`。
3. 静态托管 `dist/muse`，所有写操作均等待服务器提交并读回成功后才返回 `{ data }`，不在空间侧建持久业务缓存表。
4. 完成后汇报 200/401 实测结果、空间地址以及尚未实现的后端接口清单（不要打印任何 Token）。
```
