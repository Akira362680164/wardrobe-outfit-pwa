# 词表属性、颜色体系与待核对闭环

> 适用场景：录入/复核分类、细类、三层颜色、季节风格温度估算，以及结构化 `reviewIssues` v2 候选决策卡的创建、查询与 `updateGarment` 处理闭环。精确枚举见 [../references/catalog-enums.md](../references/catalog-enums.md)。

## 一、分类与颜色三层目录

- **分类（`category` / `subcategory`）**：沿用九大类与历史细类 ID，按功能/版型/材质选最准确细类，证据不足用通用细类不猜。
- **颜色三层**：
  1. 父色系（`colorFamily`，10 组，用于 `listGarments.filter.colorFamily` 筛选，主/辅/多色任一匹配）；
  2. 具体色调（`colors`，含历史 26 色与扩展色）：`single` / `main_with_accent`（主色 + 1–8 辅色）/ `multicolor`（2–8 主色），按真实可见面积与重点装饰判定，注意区分雾蓝/钢铁蓝/藏青/牛仔蓝；
  3. 可选官方色名/色号（`productColorName` ≤ 120 字 / `productColorCode` ≤ 80 字）：仅商品页、订单或吊牌确证时填写，不用官方名替代标准色；`patch` 省略保留、`null` 清除。

## 二、季节、风格与适穿温度估算

- **`seasons`**：`spring` / `summer` / `autumn` / `winter` / `all`；按厚薄、充绒、内层与透气防风选 1 至多个，仅真正全年通用标 `all` 且不与具体季节重复。
- **`styles`**：`casual` / `sweet` / `elegant` / `commute` / `outdoor` / `dinner` / `vacation`；按设计/版型/场景挑 1–3 个，不按价格或品牌定风格。
- **`temperatureRange: { minC?, maxC? }`**：环境气温参考区间（非单件性能保证），按常见内搭/外搭、活动强度与风体感取整数区间，不填虚假小数；硬壳防风不等同羽绒保暖。AI 估算值须追加写入 `notes`（保留旧备注，注明估算依据）。包、首饰、非保暖配饰合法留空；用户已确认值优先于 AI 推断。

## 三、何时标待核对（高置信直接入库） & `wearProfile` 懒填充

- **高置信直接入库**：`create_garment` 不加 `needsReview` / `reviewIssues`；禁止因 AI 还原图片、近似来源或入库时间批量标待核对。图片质量/同步问题单独记录，不伪造属性核对项。
- **`wearProfile` 懒填充（含十轴 `styleAffinity`）**：新衣物高置信入库时顺带填写有把握的 `layerSuitability` / `sceneSuitability` / `functionalFeatures`（来源标 `ai_inferred` 或 `verified_source`），以及 `styleAffinity` 中最确定的 2–4 个轴（离散档位 `0`–`3`），其余字段直接留空不猜；**不做存量旧衣批量 AI 猜测回填，也不因未填 `wearProfile` 标 `needsReview`**。
- **仅真实影响搭配的关键不确定项标 `pending`**：字段限 `category` / `subcategory` / `colors` / `seasons` / `styles` / `temperatureRange` / `material` / `name`（每字段最多 1 项）。
- **不因此标待核对**：未知官方色号、SKU/货号、尺码、成衣实寸、价格、存放位置、不适用温区。
- **旧版 `legacy` 标记**：历史 `needsReview: true` 但无结构化原因的记录只展示「旧版待核对标记，原始原因未记录」，严禁编造具体原因或批量清除。

## 四、候选决策卡（`reviewIssues` v2）规则

每条待核对项支持：
- `field`、`reason`（完整保留真实原因，不截断、不伪造）、`status`（`pending` / `confirmed` / `corrected` / `skipped`）
- `aiJudgment`（暂定判断）
- `prompt`（≤ 120 字自然简短提问，仅在真实候选支持时写）
- `candidates`（历史兼容字符串数组）与 `candidateDetails: [{ value, reason, confidence? }]`
  - **2–3 个真实可区分候选**，不为凑数编选项；
  - `value` 必须使用真实目录 ID / 正式中文色值（如 `jacket` / `softshell`），不用自然语言或自造 ID；
  - `reason` 须区分「尚未查到资料」「证据冲突」与「已确认特征」（例如软壳不能仅凭有无薄绒作为唯一判据）；
  - `confidence` / `aiConfidence` 是 0–1 的主观估计（非测量概率），有真实依据才填，无可靠数值直接省略，严禁照抄文档示例数值；主观高置信不能代替本人确认；可由明确证据核实的客观字段按第五节更正。
- `ownerNote`（≤ 500 字）：仅记录用户本人真实补充说明；省略保留、空串明确清空；写说明本身**保留 `pending`**，不修改属性也不解除待核对标记。

## 五、核对写入闭环（`updateGarment`）

1. 查询待核对列表：`listGarments({ filter: { needsReview: true }, limit: 200, cursor? })` 分页至 `nextCursor === null`（确保前后 `syncVersion` 一致）。
2. 逐件 `getGarment` 读取完整 `reviewIssues` 与最新 `revision`。
3. 状态语义：
   - `confirmed`：本人确认或本轮有确凿证据证明当前客观值正确（不得冒充本人确认）；颜色「未标注」禁止冒充 `confirmed`。
   - `corrected`：本人决定或明确事实证据支持时，在 `patch` 提交真实规范新值；保留证据在真实字段/notes，主观选择仍待本人。
   - `pending`：暂无法判断或仅有用户补充说明 `ownerNote`。旧版 legacy 原因未知，须逐件完整核实并取得本人决定，不批量清空。
   - `skipped`：**仅限可选字段** `subcategory` / `seasons` / `styles` / `temperatureRange` / `material`，表示明确接受未知并由服务端清空为 `null` / `[]`；核心字段 `category` / `colors` / `name` / `legacy` 不可 `skipped`。
4. 完整提交：
   - 普通属性编辑省略 `needsReview` / `reviewIssues`，**不会自动清待核对**。
   - 核对提交必须携带**完整现有 `reviewIssues`**（含已完成历史项，保留原有 `reason`/`aiJudgment`/`candidates`/`candidateDetails`/`aiConfidence`）；仍有 `pending` 则 `needsReview: true`，全部处理完毕才 `needsReview: false`。
   - **禁止只传 `needsReview: false` 或 `reviewIssues: []` 绕过核对。**
5. 权威回读校验新 `revision` 与剩余 `pending` 项；有冲突先回读最新 DTO。

## 六、衣橱统计口径

- 口径为**全量未归档**有效衣橱：`全部`（非 `archived`）、`本季适穿`（`active` 且含当季或 `all`，未知季节不计入）、`待核对`（非 `archived` 且 `needsReview: true`）。不受当前搜索/筛选影响，当前筛选结果数另示。
