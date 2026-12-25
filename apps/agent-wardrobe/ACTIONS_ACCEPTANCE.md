# Wardora × Muse / Dot：页面 Actions 验收与上线交接

**2026-12-24｜独立开发分支。** 本次解决的是旧页面与生产 API 的**协议不相容**，不是重画界面。交付的是后端变更及私有宿主连接件，不是已经发布的 Muse 空间。本次不连接真实 Muse 账户、不部署、不在生产迁移、不写生产数据，也不包含任何真实凭据、衣物或账单。

## 请求现在怎么走

四页仍使用原有 DataSource。Muse 页面发同源 `POST ./actions`（嵌套子目录保留末尾斜杠），Dot 页面发 `POST /api/actions`；宿主通过**服务端已验证的用户和安装身份**查出各自的授权，转发至 `POST /api/agent/ui/actions`。后端投影页面 DTO 并返回 `{data}`，不直接返回领域行。图片通过同源 GET 代理及实体、资源、变体、授权校验返还二进制。数据库、媒体文件、行版本和同步版本各自仍使用原有权威存储，没有再建一份业务库。

原来对话侧的原始 actions 和 `/wardrobe/mcp` 保持兼容：例如对话新建衣物（含图）仍走 `createGarment` / `create_garment`。**没有添加「录入单品」表单或凭空把这 28 项都扩成 MCP 工具。** 原生应用、Agent 和页面共享同一业务数据库；页面按既有逻辑在可见标签页每 5 秒轮询版本，重返前台也会核对。它不是 WebSocket 或后台推送，也不承诺具体刷新秒数。

## 契约覆盖：13 读 + 15 写

| 页面能力 | 已实现的查询 | 已实现的写操作 |
| --- | --- | --- |
| 连接、刷新与收纳 | getConnectionStatus、getSyncVersion、listLocations | — |
| 今日与日历 | getToday、listPlans | adoptRecommendation、swapBackup、markWorn、cancelWorn、removePlan |
| 衣橱与单品图片 | listGarments、getGarment | updateGarment、deleteGarment、setPrimaryImage、deleteGarmentImage |
| 搭配与打包 | listOutfits、getOutfit、listPackingLists、getPackingList | updateOutfit、deleteOutfit、togglePackingItem |
| 种草 | listWishlist、getWishlistItem | updateWishlistItem、setWishlistStatus（含转入衣橱）、deleteWishlistItem |

- 每个业务写动作必须给出 `clientMutationId`；同一 grant、同一编号、同一请求返回原提交的 DTO。换内容复用编号返回 409 validation；要求行版本的动作发生竞争时返回 409 revision_conflict，若资源仍可读则尽可能附安全的当前版本。由一动作引发的多步更改、同步及回执在一个事务中；失败后可重试。
- 读请求在同一可重复读快照内做项目与关联映射；数据归属来自经校验的授权，不信任页面传入的用户 ID。隐藏/已删除/不属于本人的图片不暴露；没有 images:read 不返回可用图片 URL。两用户或两安装的凭据不能混用。
- `saveConnectionToken` **不是业务库的第 29 个 action**；Muse 只有在宿主能独立验证账户绑定、提供真实安全存储与原子 compare-and-set 后才能开放，缺少任何一项即拒绝。Dot 不开放页面录入。推荐管理员在宿主私有服务端配置。不能把授权写进 Vite 环境变量、浏览器 localStorage 或静态包。
- 今日页目前没有可依据并证明已发生的真实天气／已投递推荐回执，缺失显示空态；不把「生成过」冒充「已推送」。冲突的旧历史实穿记录不强删；已有确认穿着的计划须先取消确认才能删。
- 后端 listGarments 接受筛选、limit 和 nextCursor；既有几处页面一次只取首批 200 件，未改 UI。这不是 1,000 件完整目录的性能或前端分页验收。大衣橱全量查询优化、天气和推送回执对接是独立后续项。

## 生产之外怎么复验

仅用一次性的 loopback PostgreSQL 16 和文件目录，迁移到 0029；不要将测试 URL 指向现有业务库。浏览器端到端脚本会直接拒绝非本地、非临时数据库名、默认端口等连接。后端/前端依赖按各自 lockfile 安装。

```sh
# 仓库根
npm ci
npm run api:typecheck
npm run build --workspace @wardrobe/wardrobe-api
npm run test --workspace @wardrobe/wardrobe-api
# 应用是独立的 npm 项目
(cd apps/agent-wardrobe && npm ci && npm run build:muse && npm run build:dot && npm test)
node --test apps/agent-wardrobe/host/wardrobe-host.test.mjs
# 以下先自行启动并迁移一次性本地 PostgreSQL，再设置两个 TEST_DATABASE_URL 到该实例
(cd services/wardrobe-api && ./node_modules/.bin/vitest run --config vitest.postgres.config.ts --maxWorkers=1 --testTimeout=30000 tests/agent-ui-actions.postgres.test.ts)
# 浏览器 E2E 需 Playwright 可运行的 Chromium；可用 WARDROBE_BROWSER_EXECUTABLE 指向既有可执行文件
node --import tsx apps/agent-wardrobe/tests/host-e2e.ts
```

## 已实际验收（合成账号和本地隔离数据库）

| 检查 | 观察到的结果 |
| --- | --- |
| API 冻结稿全量回归 | API TypeScript 类型检查和生产构建通过；API Vitest **41 个文件，357/357**（168.12 秒，云机等待上限 45 秒，不改业务断言）。 |
| 数据库迁移、专项测试 | PostgreSQL 16.14 从空数据库走 0000–0029 **30 个迁移**。9/9 个综合 HTTP/DB 测试通过，包含 13 读／15 写、权限与撤销、真实图片字节、并发和事务回滚；冻结稿实测 20.85 秒。 |
| 既有数据库回归 | 8 套合计 **78/78** 验证通过。78 项首轮中旧图片用例超过默认 5 秒，独立实例以 30 秒时限重跑所在套件 **2/2**，没有改变业务断言。 |
| 浏览器实测 | Chromium 138、390×844、2 个独立合成账号、3 个标签页；真实 Muse 模式静态前端 → 私有 TLS 测试宿主 → 实际 Fastify → PostgreSQL 和文件存储。今日、衣橱、搭配、打包、种草、连接状态均有渲染断言；浏览器测试退出码 0。 |
| 对话侧 → 页面 | 通过对话原本使用的原始后端建档接口新增合成衣物，另一已打开页面 **5.309 秒**自动出现。模拟的是对话使用的真实 API，不是实际登录 Muse 与 AI 对话，也不包含图片识别推理。 |
| 页面 → 对话侧 | 在实际页面点编辑、保存，查询 PostgreSQL 以及对话侧原始 API，名称、ID、版本一致；相同写请求重放未重复执行。 |
| 图片与账号隔离 | 上传的合成 PNG 与经页面代理下载的原图 SHA-256 相同。跨账号查单品、读图、写同一条记录均为 404。对测试中的浏览器请求、发给浏览器的响应和前端存储检查，合成 grant 泄漏为 0；页面 JavaScript 错误 0。 |
| 前端与宿主 | Muse、Dot 两套静态构建通过；前端 Vitest **42/42**，宿主桥 node:test **8/8**。浏览器端到端针对 Muse 构建；没有把 Dot 的构建通过冒充 Dot 真站端到端。 |

注意：真实 PG 测试中现有驱动对同一事务客户端上的部分并行查询发出弃用提示，未造成断言失败。升级 pg 主版本前需将这些读取串行化再回归。

## 上线前的明确边界

1. 审核后在独立预发布环境应用 0029，部署 Wardora API 的新端点。单独替换静态页面不会生效；事务回执依赖 0029，先迁移再放流量。
2. 由真实 Muse 宿主把**已验证的平台用户＋空间安装**传给本项目的适配器，由私密服务端注入该用户的 Wardora grant。不能信任页面自己写的身份普通 HTTP 头，不能用「第一次打开就成为 owner」。若 Muse 空间实际不开放这种服务端能力，应选受认证的自有宿主/Dot 私有 Site，而不是把 bearer 发给前端。具体接口见 host/README.md。
3. 发到私有测试空间后，先用合成图验收同源登录、读回、对话新增后刷新、页面修改后对话查询、撤销即拒绝、账号隔离。真实 Muse 身份/密钥/路由、正式账户、移动端真机及生产性能均**不能由当前云端本地验收代替**。
4. 没有自动部署、没有远程分支推送、不附可直接用的现场凭据。当前包可离线审查，分支恢复步骤见交付包 README。
