# Wardora × Muse 自定义连接器：原生 MCP 接入与异步衣橱投影

> 权威后端位于用户自己的服务器。Muse Space 的浏览器/action 不能直接同步调用个人连接器，因此此方案不假设该能力。Muse Agent 调自定义连接器，Space 只展示缓存和 pending outbox，绝不复制一套可独立改写的权威业务数据库。

## 1. 安全连接

- MCP endpoint: `https://api.zhengfangapps.cloud/wardrobe/mcp`，HTTPS Streamable HTTP POST，JSON-RPC 2.0，协议版本目前 `2025-03-26`。以服务端实际 `initialize` 和 `tools/list` 为准。
- 管理员明确批准某个 owner 后，经服务器 SSH CLI 一次签发 **唯一通用个人 token**，格式 `wdr_personal_…`。同一人 Muse/Dot 使用同一 token 与同一份权威数据。个人 token 是 Bearer credential，不是登录账号。
- 只通过 Muse 自定义连接器的 Secure Vault 配置 `Authorization: Bearer <唯一 token>`；不要将明文放进 Space 静态前端、客户端 localStorage、业务缓存、自动化 outbox、提示词、模型日志或用户可分享 URL。
- 请求中不传 owner/userId。后端由 token hash 查出 owner、scopes 并验证记录及图片归属。邮箱/微信/手机号/公开注册、HTTP grant 管理均关闭，Agent 不能签发或提升授权。失密时管理员轮换，所有旧客户端立即不能发起新授权请求，更新两侧 Secure Vault 即可。
- 私有授权权限为 `wardrobe:read`（必需）、`wardrobe:write`、`images:read`。无 scope 时对应工具不展示；直接猜工具名调用也会被拒绝。

## 2. 工具与精确输入

`MUSE_WARDROBE_NATIVE_TOOL_SCHEMAS.json` 是由代码生成的 **39** 个 UI、天气与图片工具 JSON Schema（加 3 个兼容 `snake_case` 工具共 **42** 个，完整工具见 `MUSE_WARDROBE_NATIVE_FULL_TOOL_SCHEMAS.json`）。动态权限下：只读 **17**、读写无图 **37**（纯文字创建/编辑套装与种草无需 `images:read`）、全量 **42**。以下表用于实现导航，完整权限与必填参数见 [tool-cheatsheet.md](../skills/wardora/references/tool-cheatsheet.md)。

### 15 个只读 UI actions（含天气城市搜索与覆盖列表）

| 工具名 | arguments |
|---|---|
| `getConnectionStatus` | `{}` |
| `getSyncVersion` | `{}` |
| `getToday` | `{date?}`；YYYY-MM-DD，不传即北京时间今天；现有和风天气与位置状态 |
| `searchWeatherLocations` | 以真实 tools/list 城市搜索 schema 为准 |
| `listWeatherOverrides` | `{startDate,endDate,cursor?,limit?,includeCleared?}`；纯数据库只读分页（跨度 ≤366 天，limit ≤100，零和风调用，不返回坐标） |
| `listGarments` | `{filter?,cursor?,limit?}`；filter 可有 query/category/subcategory/colorFamily/color/season/status；locationId 仅旧兼容，不再询问或呈现；cursor 服务端返回，limit 1–1000，默认100 |
| `getGarment` | `{id}` |
| `listLocations` | `{}` |
| `listOutfits` | `{source?}`；all/real_photo/ai_generated |
| `getOutfit` | `{id}` |
| `listPlans` | `{month}`，YYYY-MM |
| `listPackingLists` | `{}` |
| `getPackingList` | `{tripSlug}`，业务 UUID |
| `listWishlist` | `{filter?}`，可含 status/verdict |
| `getWishlistItem` | `{id}` |

### 23 个写入 UI actions（含天气位置与图片来源）

所有写入均必须由调用方稳定生成唯一 `clientMutationId`（1–160 个 ASCII 字母数字及 ._: -，不能含空格），每次真正修改一个新 ID，因网络/同步失败重试必须完全保留原 id 和参数。多数实体写入必需最新 `expectedRevision` 正整数。更新 payload 不允许传 ownership 或整行原始数据。

| 工具名 | arguments（每项另含 clientMutationId） |
|---|---|
| `updateGarment` | `{id,expectedRevision,patch}`；patch: name/category/subcategory/colors/seasons/styles/temperatureRange/material/price/notes/productColorName/productColorCode/productUrl/formality/warmth/fitNotes/aiStyleAdvice/status/**measurements**（locationId 仅旧兼容） 均可选；measurements 省略保留，null 清除，来源/字段见 [成衣实寸](GARMENT_MEASUREMENTS.md) |
| `setWeatherLocation` | 支持 `date_override`（必传 `date` 与该日独立 revision）、`temporary_override`、`home_city`；以真实 `tools/list` schema 为准 |
| `deleteGarment` | `{id,expectedRevision}` |
| `setPrimaryImage` | `{garmentId,assetId,expectedRevision}`；额外要求 images:read |
| `deleteGarmentImage` | 同上，只删除衣物下的该绑定；保留其他实体仍关联的资产 |
| `adoptRecommendation` | `{date,planId?,title,scene?,itemIds,outfitId?}`；itemIds 为去重非空衣物 UUID 数组 |
| `markWorn` | `{date,planId?,garmentIds?,outfitId?,expectedRevision?}`；若已有 planId 则传当前 revision；若新建实穿则提供 garmentIds/outfitId 并省略 revision |
| `cancelWorn` | `{date,planId,expectedRevision}` |
| `swapBackup` | `{date,backupPlanId,expectedRevision?}`；推荐总是传最新 revision |
| `removePlan` | `{planId,expectedRevision}`；先取消实穿再删除 |
| `togglePackingItem` | `{tripSlug,itemId,checked,expectedRevision}` |
| `updateOutfit` | `{id,expectedRevision,patch:{name?,scene?,itemIds?,favorite?,coverImage?}}`；修改 `itemIds` 自动保留已穿计划快照；仅传/清 `coverImage` 时需 `images:read` |
| `updateImageProvenance` | `{resource,entityId,assetId,expectedRevision,provenance}`；按 `(resource, entityId, assetId)` 原地更新或清空来源元数据，需 `images:read` |
| `deleteOutfit` | `{id,expectedRevision}` |
| `updateWishlistItem` | `{id,expectedRevision,patch}`；与衣物通用属性同一契约，不含 locationId/status，另可传 assessment 参与重新评估 |
| `setWishlistStatus` | `{id,expectedRevision,status}`；interested/rejected/archived/purchased；购买会从权威后端转入衣物 |
| `deleteWishlistItem` | `{id,expectedRevision}` |
| appendGarmentImage | {garmentId,expectedRevision,makePrimary?,image}；保留旧主图；首次无图追加自动设为主图；image 可选结构化 provenance |
| createOutfit | {name,scene?,source,itemIds,coverImage?}；source ai_generated/real_photo；真实唯一 owner UUID；可选效果图原图 |
| createWishlistItem | {name,category,colors,subcategory?,seasons?,styles?,temperatureRange?,material?,price?,notes?,productColorName?,productColorCode?,productUrl?,assessment?,image?}；初始 interested，真实商品/原图来源 |
| upsertPackingList | {tripSlug?,expectedRevision?,title?,startDate?,endDate?,locationSummary?,weatherLocation?,items?,removeItemIds?}；新建必填标题起止日期，编辑必须现有 tripSlug/revision；weatherLocation 省略保留、null 清除；items 增量编辑，removeItemIds 才显式删除；可重新启用已停用清单 |
| deletePackingList | `{tripSlug,expectedRevision}`；墓碑停用打包清单（`packingEnabled: false`），保留底层行程与 `weatherLocation` |
| setDailyRecommendations | {date,primary,backups:[choice,choice],expectedPlans:[{planId,expectedRevision}],replaceExisting?}；choice 包含 title、scene?、itemIds、outfitId?；原子保存主计划与两套不同备选；有未穿计划才需明确替换，已穿不可覆写 |


### 保留原 MCP 工具（已原地加固）

`list_garments`、`get_garment`、`create_garment`。无 `images:read` 时读接口自动裁剪 `assetRefs` 与受保护图片/来源字段；`create_garment` 保留 `snake_case` 与历史 `muse:createGarment:v1:...` 回执命名空间，先验历史回执重放再执行严格 `prepareUiImage`（JPEG/PNG/WebP 解码 ≤8MiB），拒绝 `payload` 内嵌受保护键与嵌套 `data:` URI，事务内阻塞锁避免并发竞态。可选 `payload.measurements` 见 [成衣实寸](GARMENT_MEASUREMENTS.md)。另有 MCP 专属图片分块读取工具 `getWardrobeImage`（须 `wardrobe:read + images:read`）。

## 3. JSON-RPC 2.0 返回

例（连接器自动携带已配置 Bearer credential）：

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"listGarments","arguments":{"limit":50}}}
```

成功：新工具 MCP result 同时包含 structuredContent 与纯 JSON text；业务内容是同一份，不是两次执行。

```json
{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{\"data\":{\"items\":[],\"nextCursor\":null,\"total\":0,\"stats\":{\"total\":0,\"laundry\":0,\"repair\":0,\"archived\":0},\"syncVersion\":0}}"}],"structuredContent":{"data":{"items":[],"nextCursor":null,"total":0,"stats":{"total":0,"laundry":0,"repair":0,"archived":0},"syncVersion":0}},"isError":false}}
```

业务错误通过 MCP HTTP 200 + `result.isError: true` 返回（遵循 tool invocation error），读取 `result.structuredContent.error`；如 SDK 只提供文本，则解析 `result.content[0].text`。例如旧 revision 被拒绝：

```json
{"error":{"code":"revision_conflict","message":"内容已在别处更新，请刷新","current":{"id":"00000000-0000-4000-8000-000000000001","revision":3,"name":"当前权威数据"}}}
```

`current` 是脱敏的真实 UI DTO（上面仅示意字段）；拿当前 revision 刷新再决定是否重提修改，不可悄悄把未成功操作标为已完成。跨用户或不存在返回 not_found；权限 not_connected；参数或冲突复用 mutation ID 返回 validation；内部服务错误返回 server；超出响应安全上限返回 response_too_large（若写入已提交，error.committed 为 true，应读取确认，不能更换 mutation ID 重发）。未授权 bearer 直接 HTTP 401，与此前 MCP 相同。路由/JSON-RPC 协议异常仍走协议错误。所有回复 no-store。

## 4. 私有图片读取（只读）

每次使用真实 DTO `images[]` 中的 assetId，并绑定 resource/entityId，而非把任何猜到的资产 URL 当公开地址。

```json
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"getWardrobeImage","arguments":{"resource":"garments","entityId":"<业务 UUID>","assetId":"<图像 UUID>","variant":"thumbnail","limitBytes":1048576}}}
```

- resource: garments / outfits / wishlist；variant 默认 thumbnail；读取原图须显式传 original；offset 默认0；limitBytes 1–1,048,576，默认为该上限。
- `structuredContent.data` 包含 resource/entityId/assetId/variant/mimeType/totalBytes/offset/length/sha256/chunkSha256/nextOffset/base64。sha256 是完整真实内容的 hash；chunkSha256 是本块 bytes 的 hash。服务器读完受限文件并验证完整哈希才返回该块。完成且整图只需一块时额外返回 MCP 原生 image content；分块数据绝不能当独立 JPEG/PNG 来解码展示。
- 如 nextOffset 非 null，保持其余参数不变，传 `offset:nextOffset`、`expectedSha256:首块 sha256` 继续，直到 null。每块验证 base64 decode 后 bytes 长度/hash，按 offset 顺序拼接并校验总长度/完整 hash；如果 hash 变化或图片解绑，放弃之前的半份并重新获取。
- 每次最大 1 MiB 解码块，完整图片安全支持16MiB 内文件，覆盖现有8MiB录入和15MiB存储上限。实际测试3.3MiB PNG跨4块组装；连同 JSON text/structuredContent/可选原生 image 后，整个新 MCP tool result 预算9MiB，低于10MiB上限。不是通过暴露公网带token URL来传图。
- **Muse Space 预同步必需两种变体**：页面点击没有唤醒 Agent 调连接器的能力。首次/手动/增量刷新时，发布当前 owner 可访问的投影前预缓存全部衣物轮播图片、种草图、套装封面与已绑定的推荐图（thumbnail + original），逐项补缺，复用已校验且版本匹配的缓存。不得等详情点击、仅缓存缩略图或把缩略图 bytes 冒充原图。
- 私有缓存使用 owner/Space 内的 resource+entityId+assetId+variant 和 SHA256；逐块取回、校验并按现有宿主容量分批写入，禁止将大量 base64 随 DTO 一次发布。删衣物或解绑时清理失效投影。无授权/资源失败时记录缺失项，图片状态为待同步（或无合格主图时待补），可保留明确降级预览但不标全部成功；不得扩散至公共存储。

## 5. Muse Space 异步缓存/Outbox

- 以 `getSyncVersion` 开始并结束一次刷新。读取现有所有授权 DTO（包含可选 measurements 原样投影），至少按 listGarments.nextCursor 拉完全部页，月份计划按需读取；详情图与父实体保持绑定。所有记录 revision 与返回 syncVersion 原样保存，不伪造服务端版本。前后两次 syncVersion 不同则本次读取不是一致快照，重新读取/重建 staging projection，预同步所需两个图片变体并验证可读后原子发布；清楚区分资料版本和图片就绪率，缺图不报完全同步。
- Space 页面只允许记录待确认操作（pending），包括原 action name、参数、clientMutationId、expectedRevision、发起时间、状态。不要预写权威数据或标记“已成功”。Muse Agent 拉取 pending，调用对应 MCP tool；收到成功的权威 DTO 后回写投影并标为已提交，暂时不可用/版本冲突保留待重试/冲突提示。
- 不主动开启公网账户注册，不增设私有后端第二份业务库、缓存服务或队列。用户暂未要求定时任务。真实 Muse Space → connector 不能同步调用是用户实际核验的限制；本服务只提供经授权的直接 MCP 业务入口。

## 6. 验收摘要

真实 fresh PostgreSQL + 临时 private 文件存储测试中，分别以 HTTP 与 MCP transport 运行旧动作和五项新增业务闭环相同的领域行为测试，包括分页/实体投影/图片/幂等重放、HTTP 与 MCP 共用同一 mutation receipt、revision_conflict.current、并发更新、穿搭采用/取消、清单与种草转入、记录删除；错误不能越权访问其他 owner。实际 PNG 经原图分块读回、全文件与块 hash 校验，模拟存储篡改被拒。原3 MCP工具的契约回归保留。Token-only CLI 双宿主使用同一 token 的实际 E2E 继续通过。真实账号、真实衣物和凭据均未用于测试。Muse平台真实连接器调用需实际安装和管理员签发后由用户复核。

## Wardora 真正待核对闭环
保持39工具。读取新可选 reviewIssues，filter.needsReview 进行独立准确分页；旧 unknown flag 明确 legacy。本轮新增 updateGarment.patch.reviewIssues/needsReview 为可选，普通修改保留状态；确认必须完整逐项结果，原始原因不覆盖，最终真实 pending=false 才消除。详见 MUSE_GARMENT_REVIEW_WORKFLOW.md。

## 2026-12-25 候选决策卡 v2
见 MUSE_GARMENT_REVIEW_CHOICES_20261225.md。原39工具不变，reviewIssues 可选 candidateDetails/aiConfidence/ownerNote，旧候选字符串兼容；真实无置信数字不编，选候选保存实际 canonical 字段，其他说明保留 pending。
