# Agent 衣橱前端设计文档（Muse 空间 / Dot Site）

本文定义面向 Muse 空间与 Dot Site 的共享衣橱前端架构、页面信息架构、编辑字段、Action 契约、同步与图片策略、视觉动效及实测验收清单。文档描述目标设计契约，后端 API、Muse 空间后端 actions、Dot Worker 与 MCP 工具实现另行按本契约落地。

## 1. 定位与分工

本前端是「个人 Agent + 薄壳页面」架构下的衣橱操作界面，采用手机竖屏优先（`390×844` 基准），桌面端（`≥768px`）自适应扩展为居中容器。Muse 空间与 Dot Site 共用同一套前端源码，通过构建时环境变量切换数据适配器，两端提供完整且一致的查看、筛选、编辑、删除、采用推荐、穿着记录、打包勾选和种草状态流转能力。

分工原则：**需要识图、理解、评估或生成图像的任务留在 AI 对话里完成；需要眼睛扫视和手指点选的浏览、校对、编辑和勾选留在页面完成。** 页面上不提供任何录入表单、裁切器或推荐算法。

| 能力 | AI 对话（Agent + MCP） | 前端页面（Muse / Dot） |
| --- | --- | --- |
| 录入单品、套装、种草 | 接收照片、订单截图或商品链接，识别属性并写入服务器 | 无录入入口；「衣橱」顶部提供「最近入库」横条用于复核 |
| 裁切、抠图、旋转 | 在 Agent 运行环境自动处理；失败时保留原图 | 仅展示与切换主图、删除单张图 |
| 修改属性 | 支持按自然语言批量或单件修改 | 详情页完整编辑模式：名称、分类/细分、颜色、季节、风格、温度区间、位置、状态、材质、价格、备注 |
| 删除单品 / 套装 / 种草 | 支持按描述定位并在多候选时确认 | 详情页底部提供红色删除文字按钮，确认后提交 |
| 穿搭推荐与早间推送 | 结合天气、日程、行程与衣橱生成方案及拼图/效果图 | 「今日」与「计划」展示方案，支持采用推荐、换备选 |
| 试穿与效果图生成 | 由 Agent 生图或拼图后入库（受平台生图额度约束） | 只读展示 AI 生成图与实拍图（分区标识） |
| 计划与穿着记录 | 支持对话安排周/月穿搭计划 | 月历浏览当日主计划与备选；一键标记已穿 / 取消已穿 / 换备选 / 移除 |
| 行程打包清单 | 结合 `packing:read` 行程上下文生成清单 | 分组查看并逐项打勾、实时刷新进度 |
| 种草与买前评估 | 接收链接或截图，入库并输出结论、理由、搭配与撞款分析 | 列表按结论筛选、查看分析与关联单品、一键「已买 / 不要了 / 归档 / 删除」、可编辑属性 |
| 浏览、筛选与统计 | 回答分析型问题 | 3:4 瀑布流、关键词搜索、多维筛选、基础数量统计 |
| 位置管理与账号鉴权 | 由 Agent 维护或后端授权签发 | 位置仅作筛选与编辑选项；设置仅展示连接状态与 Muse Token 一次性录入 |

## 2. 总体架构

两端页面均通过同源 `actions` 接口与各自服务端薄代理通信，浏览器永不直连衣橱后端且不持久化业务数据。所有写入均由服务端校验归属与授权范围（`user_id` 仅由 Grant Token 在服务端解析，请求参数不携带身份字段），提交事务并读回成功后才返回最新实体与新 `syncVersion`。

```mermaid
flowchart LR
  subgraph User["用户端"]
    MP["Muse 空间前端<br/>(VITE_DATA_MODE=muse)"]
    DP["Dot Site 前端<br/>(VITE_DATA_MODE=dot)"]
    Chat["Muse / Dot 对话<br/>(录入 · 评估 · 推荐 · 生图)"]
  end

  subgraph Edge["平台服务端薄层"]
    MA["Muse 空间后端<br/>POST ./actions<br/>(空间数据库只写不读 Token)"]
    DW["Dot Site Worker<br/>POST /api/actions<br/>(校验 oai-authenticated-user-id<br/>注入 WARDROBE_GRANT_TOKEN)"]
  end

  subgraph Core["自有服务器 &lt;WARDROBE_API_BASE&gt;"]
    API["衣橱 REST API + Grant 鉴权"]
    MCP["衣橱 MCP 端点"]
    DB["PostgreSQL + 图片对象存储<br/>(按 user_id 隔离)"]
  end

  MP -- "action/args/actionCallId" --> MA
  DP -- "action/args/actionCallId" --> DW
  MA -- "Bearer Token" --> API
  DW -- "Bearer Token" --> API
  Chat -- "Streamable HTTP MCP" --> MCP
  API --> DB
  MCP --> DB
```

- **数据模式**：
  - `mock`：纯内存模拟适配器，提供完整样本、延迟、幂等、`409` 与故障注入，用于本地预览与自动化测试。
  - `muse`：调用相对路径 `POST ./actions`；在「设置」中提供一次性 Token 保存动作（`saveConnectionToken`），提交后前端清空输入框且永不回读。
  - `dot`：调用同源 `POST /api/actions`；Worker 校验登录身份后注入平台 Secret 转发至 `<WARDROBE_API_BASE>`。
- **单向真相**：业务数据与图片仅存于服务器。前端禁止使用 `localStorage`、`IndexedDB`、Cache Storage 或持久文件存储业务数据。

## 3. 信息架构

App Shell 采用顶部毛玻璃标题区 + 内容区 + 底部悬浮毛玻璃 4 Tab 导航（居中悬浮，无中央 `+` 录入按钮，无底部「设置」Tab）。右上角统一放置齿轮按钮，打开「设置」Sheet。

| 入口 | 路由状态 | 核心职能 |
| --- | --- | --- |
| Tab 1：`今日` | `today` | 日期与天气（缺省自动隐藏）、当日主计划、备选方案、下一趟行程打包进度卡、最近一次 AI 推送卡 |
| Tab 2：`衣橱` | `wardrobe` | 搜索、多维筛选 Sheet、基础统计、最近入库（`needsReview`）、3:4 瀑布流、全屏单品详情与编辑模式 |
| Tab 3：`搭配` | `outfits` | 分段控件切换 `收藏 / 计划 / 打包`；收藏详情、月历当日计划 Sheet、行程打包清单勾选 |
| Tab 4：`种草` | `wishlist` | 状态分段 `种草中 / 已买 / 不要了 / 归档`、结论筛选chips、AI 评估列表与详情编辑/转入衣橱 |
| 右上角齿轮 | `settings`（Sheet） | 连接状态、数据版本与最近同步时间；Muse 模式一次性 Token 录入；常用对话指令一键复制 |

浮层层级遵守栈管理：每次打开详情、筛选、设置或确认框时写入 `history` 状态，支持浏览器/系统返回键与 `Esc` 逐层关闭最上层浮层。

## 4. 页面结构与状态

### 4.1 今日

- **整体风格（Muse 空间优先）**：今日直接比较多套，采用穿搭手账感与暖白纸面单品拼贴，轻盈有生活感；不新增录入、设置或教程入口。今日 Tab 隐藏顶部设置齿轮（仅 `App.tsx` 今日入口条件渲染），其他 Tab 保持显示。
- **顶部**：日期、星期与天气胶囊优先同一行；当 360px / 大字号等场景放不下时天气整体换到下一行并允许胶囊内部折行，不再用省略裁切导致只显示半个中文字；若 `weather === null` 整体隐藏天气胶囊，不展示占位温度或兜底文案。
- **主推荐卡**：暖白纸面卡片，不重复显示「今日主推 / 主推荐」眉题或徽标（仅已穿显示状态徽标）；展示标题、场景与具体理由（理由优先级：`primary.notes` → 与当前主推同套的 `latestPush.text`；无具体理由或换件后旧推送不再匹配时只展示场景，不生成天气兜底虚词）。主拼贴复用 `OutfitCollage`：整块 `#F6F0E4` 米白暖纸底（无点阵、无胶带、无逐件底色），16:10（约 1.6）画布；透明 PNG 以正常混合直接叠放，`images` 中 `isPrimary` 首图或首图，`object-fit: contain` 全物显示并保留衣物轮廓 `drop-shadow`；标准 mock 单品 SVG 同步改为仅含 `garmentShape` 的透明图形（去除不透明底 rect、圆形背板与色点，按鞋/上装/裤/小配饰收紧 `viewBox`，非主图保留角度角标）。4 件采用目标三角构图（外套 4/3/46/91 z1 -5°、裤子 55/6/39/68 z2 约 5°、短袖 28/26/40/65 z3 压住外套与裤子、鞋 53/66/43/31 z4 最前压裤脚与内搭下角）；3 件带鞋模板为上衣 7/3/51/91、裤 42/12/43/70 压在衣侧、鞋 38/62/53/34 压在前方，无鞋 3 件保持中前层次；2 件采用 6/4/52/90 与 32/38/52/54 使上衣/裤装与鞋实质交叠；5+、8+ 延续高低差、真实重叠与主次层级，不退回等大矩阵；按 `subcategory` 优先让外套在左，同角色/同类别替换保持槽位稳定；移除图片 `clip-path` 裁切，让透明图自行决定轮廓。主推整块板通过 `onClickCapture` 接管指针/触控点击（`detail > 0` 时阻止子按钮二次触发）：按实际 `z-index` 降序对每个单品图做逆向 `DOMMatrix`（含旋转、悬浮缩放）与 `contain` 映射，用临时 1×1 canvas 读取源像素 alpha，透明处继续向后层寻找，命中即选中该件；跨域或像素读取异常时 catch 并在有效图像范围内回退命中（不发起额外请求）；缺图文字按标签绑定直接命中对应单品；所有像素未命中才回退到每件中央 44px 热区。原生键盘与读屏（`detail === 0`）继续走按钮 `onClick`，保留 `aria-label`；备选仍整卡点击。缺图或加载失败时以高对比姓名标签行浮于拼贴图像之上（限制宽度防溢出、按排列自动换行避免互压，缺图 ≥4 件切换紧凑标签行；主推标签可点击命中对应单品）；2/3/4/5/8+ 件完整不裁切；主拼贴移动端高度约 190–220px，桌面端最大宽度 480px 并居中，备选拼贴保持同一 16:10 比例。主按钮为「记录今天穿了这套」（已穿时为「取消已穿」）；取消主推卡内重复的「换备选」按钮，由备选卡片直接切换。
- **单品替换 Sheet（仅内存草稿）**：点击主推拼贴中的任意单品，打开基于现有 `OverlaySheet` 的替换 Sheet，可查看当前单品摘要与「查看完整详情」（进入现有单品详情 Sheet），或从衣橱挑选同类别 `active` 单品；候选自动排除当前草稿套内已有单品，替换保持原单品位次稳定。选中替换品或一键还原时立即关闭替换 Sheet，直接看到新拼贴并可继续点其他单品换件；点击「查看完整详情」时保持原替换 Sheet 挂载并调用 `onOpenGarment`（不再同时 `setSheet(null)`，避免 cleanup 的 `history.back()` 误关新详情），借助已有 `overlayStack` 层叠，关闭详情后回到原换件面板继续操作。`OverlaySheet` 的 `handlePop` 保留栈顶判断并补充：当 `window.history.state?.awOverlay === id`（正在返回本父面板）时直接 return 保持其打开，避免子层 cleanup 的 `history.back()` 误关父层；浏览器返回、返回按钮与 Esc 均按层关闭，父面板再次返回才关闭。草稿只保存在 React 内存，只保留一处精简提示「已换 N 件，尚未采用」与还原/采用操作，不展开已换下的单品名称，不重复显示草稿徽标或说明；草稿有变时隐藏/禁用直接穿着、换备选等依赖旧 `planId` 的操作（采用前不写入穿着记录、不切换备选，也不传递原 `outfitId`/`planId`）；若当天已标记已穿，阻止所有备选切换、推送采用与单品替换，须先取消已穿记录。显式采用调用现有 `dataSource.adoptRecommendation({ date, title, scene, itemIds, clientMutationId })` 且不传原 `outfitId`；写入后必须等待 `GET getToday` 读回确认新主推 `id` 与 `itemIds` 一致，才清空草稿、更新缓存并提示成功；读回成功后抑制草稿过期警告；刷新、日期变化或主推快照（`id`/`revision`/`title`/`scene`/`itemIds`）变化时丢弃旧草稿，避免错绑。采用失败不再同时弹错误 Toast，只保留当前页面一条可重试的行内提醒：写入失败显示「写入失败：<实际报错>。草稿已保留，请重试。」，写入后读回/确认失败固定显示「已提交，暂时无法确认结果。请重试。」；两种失败均保留草稿与同一 `clientMutationId` 供重试，草稿变化后才生成新 ID。
- **备选方案与桌面布局**：两列卡片使用同一 16:10 `OutfitCollage` 紧凑版展示完整备选拼贴，保留标题与紧凑场景，整张卡片为单一按钮点击触发 `swapBackup`（避免嵌套按钮），不展示逐卡「设为主选」提示，保留 `aria-label`；草稿未采用或今日已穿时禁用并提示先采用/还原草稿或先取消已穿。390×844 首屏可看到两套备选标题。桌面端（≥768px）主推荐位于左列，备选卡位于右列顶部并保持两列，行程卡与早间推送位于右列底部（无行程或推送时右列仍由备选卡撑起，不被底栏遮挡）；手机端顺序保持主推 → 备选 → 行程 → 推送不变。
- **后续事项**：保留下一趟行程卡（展示行程标题、日期与打包进度 `checked / total`，点击切至「搭配 → 打包」）与最近一次 AI 推送卡（展示推荐文案、时间与 `collageImage`；仅当无主计划、无已穿记录且无草稿时提供「采用为今日主计划」按钮）。
- **空态 / 加载 / 错误**：无当日计划且无推送时展示引导卡片与一键复制指令 `今天穿什么`；加载时使用结构化骨架屏（主拼贴与备选占位保持 16:10 比例）；今日查询失败且无缓存数据时展示 `ErrorBlock` 与重试；已有 today 数据时后台刷新失败保留当前卡片、草稿与操作，仅显示行内刷新失败提示与重试，不全屏遮蔽；衣橱单品索引失败时拼贴回退为名称提示并提供重试。

### 4.2 衣橱

- **搜索与筛选**：关键词输入框 + 「筛选」按钮（右上角显示激活条件数）。筛选 Sheet 支持分类（单选/chips）、颜色（swatch 点选）、季节、状态、位置多选/单选，以及一键清空。
- **统计行**：单行摘要 `共 N 件 · 待洗 n`（使用 `tabular-nums`）。
- **最近入库横条**：横向滚动展示带 `needsReview: true` 的新入库单品（缩略图、名称、待确认标签），方便快速核对 AI 识别结果，点击直达详情页。
- **3:4 瀑布流**：手机端 2 列，桌面端 `repeat(auto-fill, minmax(160px, 1fr))`。每张卡片展示 3:4 图片、名称、辅助属性（分类 · 颜色/温度）；非 `active` 状态（待洗/修补/归档）在图片角标展示对应状态标签。
- **单品详情（全屏 Sheet）**：
  - 图片轮播（支持多图切换、主图标记），底部提供 `设为主图` 与 `删除图片`（二次确认）。
  - 核心属性展示（分类/细分、颜色色块与模式、季节、风格、温度区间、位置、材质、价格、备注）。
  - 穿着记录（累计次数、最近一次日期、最近若干次日期列表）。
  - AI 风格建议（总结、适用场景、搭配建议、避坑提示；无数据时不占大块空白）。
  - 快捷复制指令：`用这件衣服搭一套`。
  - **编辑模式**：点击右上角 `编辑` 切换，见第 5 节字段。保存仅提交相对初始快照发生变化的字段。
  - **删除入口**：详情内容最底部放置红色无边框文字按钮 `删除这件单品`（点击热区 ≥44px），弹出确认框后提交。

### 4.3 搭配

顶部使用三段滑动控件切换：`收藏 / 计划 / 打包`。

- **收藏**：按 `全部 / AI 生成 / 实拍` 筛选，网格展示 3:4 封面、名称、场景与来源标签。详情 Sheet 展示封面、单品缩略图列表（点击可打开对应单品详情），支持就地修改 `名称` 与 `场景`，底部支持二次确认删除。
- **计划**：当月月历视图，按日期绘制圆点（主计划用 `denim`，已穿用 `moss`，仅备选用 `clay`）。点击任意日期打开当日计划 Sheet，展示主计划、备选列表，支持 `标记已穿 / 取消已穿`、`换备选`、`移除计划`。无计划日期提示在对话里安排，并提供指令复制。
- **打包**：行程列表卡片展示名称、日期与 `checked / total` 进度。进入清单后按「天数」或「分类」分组，每项展示复选框、名称（关联单品时附缩略图并可跳转详情），勾选直接调用 `togglePackingItem` 并等待服务端读回更新进度。

### 4.4 种草

- **状态分段**：`种草中 / 已买 / 不要了 / 归档`。
- **结论筛选**：`全部 / 建议买 / 再想想 / 不建议`（仅在「种草中」视图突出显示，其余状态也可按需筛选）。
- **列表卡片**：3:4 商品图、名称、价格（无价格不占位）、来源域名、结论色标（`worth_buying` → `moss`、`consider` → `clay`、`not_recommended` → `berry`/`danger`）、一句话摘要、评估日期。
- **详情 Sheet**：
  - 结论头部、评估日期、原商品链接（外链打开，若存在 `productUrl`）。
  - AI 分析：总结、匹配理由、冲突理由、相似的已有单品缩略图（可点进对应单品详情）、推荐搭配方案。
  - 编辑模式：复用单品基础属性表单（不含位置与穿着状态）。
  - 状态操作区：`已买`（弹出确认框，提交后由服务器转入衣橱并返回新单品 ID）、`不要了`、`归档`；底部红色文字按钮 `删除`。

### 4.5 设置 Sheet

- **连接状态**：显示当前模式（`Muse 空间` / `Dot Site` / `本地模拟`）、连接状态、衣橱别名、已授予权限列表、`syncVersion` 与最近同步时间。
- **Muse 连接服务器**：仅 `muse` 模式渲染。提供 `type="password"` 的 Token 输入框与 `保存并测试连接` 按钮；提交后立即清空输入值，界面永远只显示「已连接 / 未连接」而绝不回显 Token。
- **常用对话指令**：集中列出 5 条常用指令，点击一键复制（含剪贴板失败时的可选中降级）。

## 5. 编辑表单字段（单品 / 种草）

所有字典选项均由 `scripts/generate-agent-wardrobe-catalog.mjs` 从 `packages/domain-catalog` 唯一来源生成至 `apps/agent-wardrobe/src/generated/catalog.ts`，禁止在组件中硬编码枚举或中文标签。

| 字段 | 控件 | 取值来源 / 约束 | 提交规则 |
| --- | --- | --- | --- |
| 名称 `name` | 单行文本 | 必填，1–60 字 | `patch.name` |
| 分类 `category` | chips 单选 | `GARMENT_CATEGORY_CATALOG` | 变更分类时校验并重置不匹配的 `subcategory` |
| 细分 `subcategory` | chips 单选 | 当前分类下的 `subcategories` | 允许清空 |
| 颜色 `colors` | 模式分段 + swatch 点选 | `single`（1 色）/ `main_with_accent`（1 主色 + 最多 2 辅色）/ `multicolor`（2–3 主色），取值自 `COLOR_CATALOG` + `COLOR_SWATCHES`，总数上限 3 | `ColorInfo` 联合对象 |
| 季节 `seasons` | chips 多选 | `SEASON_CATALOG` | `Season[]` |
| 风格 `styles` | chips 多选 | `STYLE_CATALOG` | `GarmentStyle[]` |
| 适穿温度 `temperatureRange` | `minC` / `maxC` 步进器 | `-20°C` 至 `40°C`，支持置空；`minC ≤ maxC` | `{ minC?, maxC? }` |
| 位置 `locationId` | chips / 下拉单选（仅单品） | `listLocations` 返回值 | `patch.locationId` |
| 状态 `status` | 分段控件（仅单品） | `GARMENT_STATUS_LABELS`（可穿 / 待洗 / 修补 / 归档） | `patch.status` |
| 材质 `material` | 单行文本 | 可选，≤40 字 | `patch.material` |
| 价格 `price` | 数字输入 | 可选，`≥0` | `patch.price` |
| 备注 `notes` | 多行文本 | 可选，≤200 字 | `patch.notes` |

保存逻辑使用统一的 `buildPatch(initial, draft)` 函数做浅/深比较，**仅提交实际变更的字段**；无变更时直接提示或禁用保存按钮。

## 6. Action 契约

### 6.1 传输信封

- 请求：`POST <endpoint>`（`muse`: `./actions`，`dot`: `/api/actions`），Header 含 `content-type: application/json`、`x-request-id: <actionCallId>`。
- 请求体：`{ "action": string, "args": object, "actionCallId": string }`。
- 成功响应：`{ "data": <payload> }`。
- 失败响应：`{ "error": { "code": ErrorCode, "message": string, "current"?: unknown } }`。
- **错误码映射**：

| 错误码 | 对应 HTTP | 前端处理 |
| --- | --- | --- |
| `not_connected` | `401` | 渲染全页未连接引导（Muse 引导去设置录入 Token，Dot 引导配置 Site Secret） |
| `not_found` | `404` | 提示记录已不存在，关闭失效详情并刷新列表 |
| `revision_conflict` | `409` | 提示「内容已在别处更新，已刷新」，用 `current` 或重新查询覆盖展示 |
| `validation` | `422` | 保留表单草稿，显示具体字段提示 |
| `server` | `5xx` | 保留表单草稿，提供重试（复用原 `clientMutationId`） |
| `network` | 网络异常 | 保留表单草稿，提示网络异常并允许重试 |

### 6.2 读 Actions

| Action | 参数 | 返回 |
| --- | --- | --- |
| `getSyncVersion` | `{}` | `{ syncVersion: number, updatedAt: string }` |
| `getToday` | `{ date?: string }` | `TodayView`（`weather \| null`, `primary \| null`, `backups`, `worn`, `nextTrip \| null`, `latestPush \| null`, `syncVersion`） |
| `listGarments` | `{ filter?: GarmentFilter, cursor?: string, limit?: number }` | `{ items: Garment[], nextCursor: string \| null, total: number, stats: { total, laundry, repair, archived }, syncVersion }` |
| `getGarment` | `{ id: string }` | `Garment` |
| `listLocations` | `{}` | `{ items: ClosetLocation[], syncVersion }` |
| `listOutfits` | `{ source?: "all" \| "ai_generated" \| "real_photo" }` | `{ items: SavedOutfit[], syncVersion }` |
| `getOutfit` | `{ id: string }` | `SavedOutfit` |
| `listPlans` | `{ month: string }`（`YYYY-MM`） | `{ month: string, items: PlanEntry[], syncVersion }` |
| `listPackingLists` | `{}` | `{ items: PackingList[], syncVersion }` |
| `getPackingList` | `{ tripSlug: string }` | `PackingList` |
| `listWishlist` | `{ filter?: WishlistFilter }` | `{ items: WishlistItem[], total: number, syncVersion }` |
| `getWishlistItem` | `{ id: string }` | `WishlistItem` |
| `getConnectionStatus` | `{}` | `ConnectionStatus` |

### 6.3 写 Actions

所有写操作必须携带 `clientMutationId`（草稿未变重试时复用同一 ID，变更后生成新 ID）；对已有实体的修改/删除必须携带 `expectedRevision`。所有写操作返回值统一包含读回后的最新实体（删除除外）与新 `syncVersion`。

| Action | 关键参数 | 返回 |
| --- | --- | --- |
| `updateGarment` | `{ id, expectedRevision, clientMutationId, patch }` | `{ item: Garment, syncVersion }` |
| `deleteGarment` | `{ id, expectedRevision, clientMutationId }` | `{ deletedId: string, syncVersion }` |
| `setPrimaryImage` | `{ garmentId, assetId, expectedRevision, clientMutationId }` | `{ item: Garment, syncVersion }` |
| `deleteGarmentImage` | `{ garmentId, assetId, expectedRevision, clientMutationId }` | `{ item: Garment, syncVersion }` |
| `adoptRecommendation` | `{ date, planId?, title?, itemIds, outfitId?, clientMutationId }` | `{ plan: PlanEntry, syncVersion }` |
| `markWorn` | `{ date, planId?, garmentIds?, outfitId?, expectedRevision?, clientMutationId }` | `{ plan: PlanEntry, syncVersion }` |
| `cancelWorn` | `{ date, planId, expectedRevision, clientMutationId }` | `{ plan: PlanEntry, syncVersion }` |
| `swapBackup` | `{ date, backupPlanId, expectedRevision?, clientMutationId }` | `{ primary: PlanEntry, backups: PlanEntry[], syncVersion }` |
| `removePlan` | `{ planId, expectedRevision, clientMutationId }` | `{ deletedId: string, syncVersion }` |
| `togglePackingItem` | `{ tripSlug, itemId, checked, expectedRevision, clientMutationId }` | `{ list: PackingList, syncVersion }` |
| `updateOutfit` | `{ id, expectedRevision, clientMutationId, patch: { name?, scene? } }` | `{ item: SavedOutfit, syncVersion }` |
| `deleteOutfit` | `{ id, expectedRevision, clientMutationId }` | `{ deletedId: string, syncVersion }` |
| `updateWishlistItem` | `{ id, expectedRevision, clientMutationId, patch }` | `{ item: WishlistItem, syncVersion }` |
| `setWishlistStatus` | `{ id, status, expectedRevision, clientMutationId }` | `{ item: WishlistItem, createdGarment?: Garment, syncVersion }` |
| `deleteWishlistItem` | `{ id, expectedRevision, clientMutationId }` | `{ deletedId: string, syncVersion }` |
| `saveConnectionToken` | `{ token: string, clientMutationId }`（仅 `muse` 模式） | `{ status: ConnectionStatus }` |

## 7. 同步与图片签名策略

- **前台轮询**：页面处于 `document.visibilityState === "visible"` 时每 `5s` 调用一次 `getSyncVersion`；切回前台时立即检查一次。检测到 `syncVersion` 变化时使相关 React Query 缓存失效并重拉。后台标签页或息屏期间暂停轮询。
- **不作乐观更新**：写操作期间按钮禁用并显示加载状态，等待服务端读回返回后再更新缓存与展示成功 Toast。
- **图片签名过期自愈**：`ImageRef` 含 `thumbUrl`、`originalUrl`、`expiresAt` 与 `isPrimary`。当 `<img>` 触发 `onError` 时，先切换占位状态，并针对对应单品/套装/种草自动重新调用一次 `getXxx` 刷新签名 URL；**每张图仅自动重试 1 次**，若再次失败则保持占位与手动重试提示，避免死循环请求。

## 8. 视觉与动效

视觉基准严格对齐 [wardrobe-ui-spec.md](file:///Users/fangzheng/Documents/衣柜识别+根据要去的地方和活动自动搭配穿搭的APP/docs/designs/wardrobe-ui-spec.md) 第 2 节与现有真实截图基线（仅浅色模式）：

- **色彩**：底层采用 `appAmbient`（暖灰纸白渐变叠加左上淡 `clay`、右下淡 `moss`）；主文字 `#1d2228`（`ink`）、底色 `#fbfbf8`（`paper`）、次底 `#f4f5f3`（`mist`）、卡片面 `rgba(255,255,252,0.86)`（`surface`）、边框 `rgba(29,34,40,0.10)`（`line`）、辅助文字 `rgba(29,34,40,0.56)`（`muted`）；功能色 `denim` `#355c7d`（主操作/选中）、`moss` `#5f7058`（成功/建议买/已穿）、`clay` `#b97155`（AI/再想想/最近入库）、`berry` `#8c4a62`（种草）、`danger` `#dc2626`（删除/不建议）。
- **圆角与同心关系**：一级卡片 `28px`（内部图片与外框同心 `28px - padding`）、二级块 `18–20px`、普通控件 `12–16px`、居中确认框 `28px`（内部按钮 `16px`）、底部导航外框 `26px`（内边距 `6px`、激活项 `20px`，禁止圆形激活态）。
- **图片与图标**：所有服饰、套装、种草图片统一 `aspect-ratio: 3 / 4`；图标统一使用 `lucide-react`（线性风格），设置固定使用 `Settings` 齿轮图标。
- **响应式与安全区**：`390×844` 单手操作优先；`≥768px` 内容区居中 `max-width: 1120px`，衣橱/搭配/种草网格扩展为 `repeat(auto-fill, minmax(160px, 1fr))`，底栏保持底部居中悬浮。全站处理 `env(safe-area-inset-top/bottom/left/right)`。
- **动效**：时长采用 `120ms`（按压/徽标）、`220ms`（状态切换/Toast）、`320ms`（面板/Sheet），缓动 `cubic-bezier(0.2, 0.8, 0.2, 1)`，参考 `src/lib/motion-tokens.ts` 数值。所有动画可中断，在 `prefers-reduced-motion: reduce` 下关闭位移/缩放动画，仅保留极短淡入淡出。

## 9. 状态矩阵

| 状态 | 表现与恢复动作 |
| --- | --- |
| Loading | 列表与详情展示结构化骨架屏（避免居中大转圈），保持布局稳定 |
| Empty | 明确说明为空原因及下一步动作（今日/衣橱/种草附带可复制对话指令；筛选为空提供「清除筛选」） |
| Error | 展示错误说明与 `重试` 按钮，不影响其他已加载 Tab |
| 未连接 (`not_connected`) | 全页居中引导卡：Muse 引导点击打开设置录入连接 Token；Dot 提示联系部署侧配置 `WARDROBE_GRANT_TOKEN` |
| 版本冲突 (`409`) | 顶部 Toast 提示「内容已在别处更新，已刷新」，并立即更新页面数据为最新版本 |
| 图片失效 | 单图占位 + 自动重试 1 次 `getXxx` 换签名；仍失败时显示图片占位图标 |
| 写入失败 | 保留编辑表单草稿或原状态不回滚，弹窗/Toast 显示原因与重试入口，未改动草稿重试复用同一 `clientMutationId` |

## 10. 常用对话指令清单

| 场景 | 指令模板 |
| --- | --- |
| 录入新衣服 | `帮我识别这张照片里的衣服并录入衣橱，如果有多个单品请分开入库。` |
| 种草与买前评估 | `帮我评估这件想买的衣服（附上链接或截图），看看和我的衣橱搭不搭、有没有撞款，并记入种草列表。` |
| 今日穿搭推荐 | `结合今天天气和日程，帮我推荐今天的一套主计划和两套备选方案。` |
| 重新评估种草 | `我的衣橱最近有更新，请重新评估一下种草列表里的所有单品并更新结论。` |
| 指定单品搭配 | `用「<单品名称>」（ID: <id>）帮我搭 2 套适合最近天气的穿搭。` |

## 11. 实测验证项（部署前必测）

1. **Muse 空间后端直连与鉴权闭环（最高优先级）**：在 Muse 空间后端 action 中读取保存在空间数据库里的 Grant Token，请求 `<WARDROBE_API_BASE>/api/sync-version` 必须返回 `200`；移除 Token 或使用无效 Token 请求必须返回 `401`。同时确认前端无法通过任何 action 或接口读回已保存的 Token 明文。
2. **Dot 页面向对话回发消息能力**：实测 Dot Site 页面是否支持通过平台能力将预填指令直接发回当前 Dot 对话；不支持时保持「一键复制指令」行为。
3. **手机端大图与 HEIC 传输**：通过 Muse / Dot 对话实测手机原图、HEIC、多图批次上传后，服务端压缩/转码、缩略图生成和 3:4 展示清晰度与方向一致性。
4. **签名过期自愈**：手动将测试图片签名 TTL 调短至过期后打开详情，验证前端仅发 1 次刷新请求并恢复正常显示。
5. **跨平台写同步**：在页面执行编辑/标记已穿/打包勾选后，另一端（Agent MCP 或另一平台页面）立即读到更新后的 `syncVersion` 与字段值。
