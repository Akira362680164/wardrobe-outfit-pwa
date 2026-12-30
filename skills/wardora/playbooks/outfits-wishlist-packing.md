# 套装、每日穿搭、种草评估、打包清单与穿搭生图

> 适用场景：每日 1+2 推荐与穿着记录、收藏套装管理、种草评估与转入衣橱、行程打包清单增量维护、执行页面复制的「穿搭生图指令」。

## 一、收藏套装（`createOutfit` / `updateOutfit` / `deleteOutfit`）

- 区分场景：“喜欢这种搭法”仅从本人衣橱找相似可用单品（图中商品只作灵感）；“这些都是我的，搭成一套”逐件匹配本人真实 UUID（缺失件按授权先入库），自动命名（如“浅蓝外套和白鞋”）。
- `createOutfit`：必填 `name`、`source`（`ai_generated` / `real_photo`）、`itemIds`（去重非空本人真实 UUID）、`clientMutationId`；可选 `scene`、`layoutMembers`（`[{ garmentId, layerRole?, layerOrder?, bodyZone? }]`，**存在两件及以上上装或叠穿时必须显式传入 `layerRole` + `layerOrder`**）、`coverImage`（AI 封面 `provenance.kind` 必为 `ai_generated_outfit`，实拍必为 `owner_photo`）。纯文字创建无需 `images:read`；带图另需 `images:read`。
- `updateOutfit`：支持修改 `name` / `scene` / `itemIds` / `layoutMembers`（传 `null` 清空）/ `favorite` / `coverImage`（传新图保留旧封面至 `images[]`，传 `null` 移除封面绑定；仅带或清 `coverImage` 时需 `images:read`）。修改 `itemIds` 或 `layoutMembers` 自动在已穿计划上固化 `actualGarmentIds` / `actualLayoutMembers` 历史快照，不影响已穿记录。
- 收藏套装不自动写日历、不标已穿；排期走 `adoptRecommendation` 或 `setDailyRecommendations`。

## 二、每日穿搭计划、个人偏好与实穿记录

- **推荐前必读（动态感知）**：
  1. `getToday({ date })` 核对目标日（`YYYY-MM-DD`，默认上海时区）天气及真实 `primary` / `backups` / `worn` 与 `revision`；
  2. `getWardrobeProfile()` 读取本人的长期偏好（`workdayDefaultScene` / `restDayDefaultScene` / `thermalBias` / `avoidNotes` 等；**当天明确活动优先于工作日/休息日默认**）；
  3. `listGarments({ filter: { status: "active" } })` 读取有效衣物、可选 `wearProfile`（含 `styleAffinity`）与 `observationHighlights`（对重点候选单品可再调 `getGarment` 看完整 `observations`）。
  4. 叠穿须检查**室内外脱穿体面度**（脱掉最外层防风/保暖外壳后的室内形态）。
- **原子保存 1 主 + 2 备（`setDailyRecommendations`）**：
  - 传入 `date`、`primary`、`backups`（正好 2 套，三套不得重复）、`expectedPlans`（空日传 `[]`，非空传现有计划 `{ planId, expectedRevision }`）、`clientMutationId`。
  - **两件及以上上装或叠穿必传 `layoutMembers`**（`layerRole`: `shell | outer | mid | base`，`layerOrder`: 从外到内 `0, 1, 2...`），并把层搭与推荐理由写入 `notes`（`scene` 保持简短场景名，如“通勤会议”“山野徒步”）。
  - 已有未确认计划时仅在用户明确同意后传 `replaceExisting: true`（尤其避免覆盖用户手动采纳或微调过的计划）；**已确认穿着 / 实穿历史永不覆盖**。
- **单条调整与状态流转**：
  - `adoptRecommendation`：采用为某日主推（同步传入 `layoutMembers` / `notes`；已穿日不可覆写，报 `precondition_failed`）。
  - `swapBackup`：将备选提升为主推（传最新 `expectedRevision`）。
  - `markWorn` / `cancelWorn`：标记或取消实际穿着（联动更新单品 `wornDates`，并冻结/清理 `actualLayoutMembers`）。
  - `removePlan`：已穿计划必须先 `cancelWorn` 再删除。
- **动态穿搭档案维护（`updateGarment.patch.wearProfile`）**：按子区块安全合并（省略保留，子键/子区块传 `null` 清除单项，顶层传 `null` 清空全部）。
- **个人偏好档案维护（`updateWardrobeProfile`）**：仅按用户明确表达更新（首次创建传 `expectedRevision: 0`，修改传当前正整数 `revision`，单项 `null` 清除）。
- **衣物穿着观察与状态记录（`recordGarmentObservation` / `updateGarmentObservation`）**：
  - 听到用户反馈舒适度、磨脚、起球、版型或层搭体验时，立即调用 `recordGarmentObservation`（`source: "owner"`、带真实情境 `context.scene` / `date` / `layerRole`、**忠实保留原话，不做平均分坍缩**，绝不因“显旧/起球”自动归档衣物）。
  - 护理修复/问题解决后，调 `updateGarmentObservation({ ..., resolved: true, resolvedNote })`；**禁止未经用户明确指令篡改或删除 `source: "owner"` 的原始记录**。
- **Muse 图片预同步硬门禁（v2.3.3+）**：有 Muse Space 时，发布投影前确保全部页面可见图的缩略图与原图均已同步并校验 SHA-256（无点击触发 Agent 的通道）。

## 三、种草评估与转入（`createWishlistItem` / `updateWishlistItem` / `setWishlistStatus`）

- 用户说“看看值不值得买”时先分析对比，仅明确要求收藏种草时调用 `createWishlistItem`（纯文字创建无需 `images:read`，带图另需 `images:read`）。
- **种草原位补图/换图/清图**：已有种草件补挂或更换商品图时，直接调用 `updateWishlistItem({ id, expectedRevision, clientMutationId, patch: { image: { mimeType, base64, provenance } } })`（传 `image: null` 清图，省略则保留原图；仅携带 `patch.image` 时需 `images:read`，纯文字更新不需 `images:read`），严禁为补图删除重建种草件。
- **`assessment`**（`score` 0–100、`verdict`、`summary`、`matchReasons`、`conflictReasons`、`similarOwnedItemIds`、`suggestedOutfits`）必须基于本人真实现有衣物与证据；资料不足标 `unknown`，不伪造匹配。后续重评用 `updateWishlistItem.patch.assessment` + `expectedRevision`。
- **结合统一档案评估（Phase 2 增强）**：比对衣橱的 `wearProfile`（层搭缺口，例如“已有保暖中层但缺防风外壳”）、稀疏 `styleAffinity` 审美重合度及 `observations`（如同类鞋楦磨脚、某材质易起球避坑），并在 `suggestedOutfits[].layoutMembers` 中填入准确的叠穿层序，让买前试搭生图指令也携带层次。
- **界面主状态**：常规展示 `interested`（想买）/ `purchased`（已买）/ `rejected`（不考虑）；历史 `archived` 兼容保留不删除、不迁移，常规流程不引导新归档。
- **买到转入**：确认前先查衣橱防重复；若已有同一实物，不重复转换或删除任一实体，报告关联冲突。仅无重复时调用 `setWishlistStatus({ id, status: "purchased", expectedRevision, clientMutationId })` 仅转换一次，自动保留图片绑定、来源与属性。种草推荐尺码不当购入尺寸，到手确认实尺码后再记成衣实寸。

## 四、行程打包清单（`upsertPackingList` / `deletePackingList` / `togglePackingItem`）

- **新建**：不传 `tripSlug` / `expectedRevision`，提供 `title`、`startDate`、`endDate`（ISO 日期）、可选 `locationSummary`、`weatherLocation` 与 `items`。不编造旅行日期、不建重复清单，且不修改外部旅行档案/预订。
- **增量更新**：传入 `listPackingLists` 返回的真实 `tripSlug` 与 `getPackingList` 最新 `revision`。
  - `weatherLocation`：省略保留原值，`null` 清除，传入已核准和风地点对象则设置该行程天气城市。
  - `items` 为增量 upsert（新增省略 `id`、更新传真实 `id`、`garmentId` 须本人 UUID、`null` 解除关联、省略保留、`checked` 省略保留原勾选状态）。
  - 删除清单项**仅用 `removeItemIds`**；未在 `items` 中出现的旧项不会被隐式删除。
- **停用清单（`deletePackingList`）**：按 `tripSlug` + `expectedRevision` 墓碑停用（`packingEnabled: false`），**保留底层行程与 `weatherLocation`**；后续可用 `upsertPackingList` 重新启用。
- **结合天气与统一档案优化（Phase 2 增强）**：多日打包优先选 `layerSuitability` 跨层灵活、`sceneSuitability` 跨场景通用的单品以提高复穿率；长步行行程主动避开有“磨脚”`observations` 记录的鞋或给出风险提示；基于已有 `material` + `observations` 提示易皱/娇贵衣物护理。
- **勾选同步**：单项勾选继续使用 `togglePackingItem`。

## 五、执行「复制穿搭生图指令」

页面上的复制按钮仅输出剪贴板提示词，不是新增生图工具。收到后按以下顺序执行：

1. **取真实记录**：
   - 已收藏套装：`getOutfit({ id })` 确认真实 `itemIds`；
   - 今日/明日计划：`getToday({ date })` 确认已保存主/备计划 ID（未采用草稿禁止冒充旧计划）；
   - 未购种草推荐搭：`getWishlistItem({ id })` 确认 `assessment.suggestedOutfits` 与真实拥有单品 IDs。
2. **逐件取原图**：按每件 `getGarment`（种草候选本体按 `resource: "wishlist"`）的真实主图 `assetId`，调用 `getWardrobeImage` 分块拉取并按 SHA-256 校验；禁止用拼贴图、猜图或相似款替代。若主图是「近似商品图」或缺少可靠源图证据，先如实提示用户确认能否作参考。
3. **生成与边界**：使用当前宿主订阅内参考生图能力生成虚构成年模特全身穿搭（仅用户明确要求并授权时才用本人照片），严格保留配色、图案、logo、版型、廓形、材质与层搭，不增删替换配件；无参考生图能力时诚实说明，不擅自调用外部付费服务。
4. **交付标注**：结果仅在当前对话展示并标注「AI 穿搭示意，非尺码依据」；未购候选保持“未拥有”；收藏、保存、排期或入库均需用户另外明确同意。
