# Wardora｜真正的待核对闭环（39 工具保持不变）
这次修复了原「最近入库」永久无法清除的实际缺陷。必须先确认后端新版本及真实 connector schema，保留同一用户、Space、Token、图片、记录及历史。AI 不得把入库状态当需要确认的理由。

## AI 录入与重新核实
- 高置信度的衣物直接用 create_garment 入库，不建议追加 needsReview 标记；确实有影响搭配的具体不确定项才传 payload.reviewIssues，状态 pending；不要根据年龄/入库时间批量标记。不确定字段：category/subcategory/colors/seasons/styles/temperatureRange/material/name。字段 reason 写实际为什么不确定，aiJudgment 可记录实际暂定判断，candidates 可列真实可能选项，不捏造结果；每个字段最多一项。不知道官方颜色号、SKU、尺码、成衣实寸、价格、位置不因此标审核，不适用季节、温区（如鞋包首饰的部分属性）留空。分类和颜色等关键项无法可靠认定要留 pending。
- 后端对实际非法分类/颜色/季节/风格会记录明确检测原因，旧 needsReview=true 而没有有效原因的记录只显示 legacy「旧版待核对标记，原始原因未记录」。旧标记来源不可靠，不凭空编哪一项、不按批量默认清除。原有单品只在真实查看本人的图/可靠资料或本人明确确认后以当前 revision 做局部修正，同一 ID、原主图、原照、实寸、价格和历史全保留。
- 真实已经复核确定的项目可明确 confirmed（当前值正确）/corrected（同步提交实际新字段值）；仍有不确定留 pending。可选字段 subcategory/seasons/styles/temperatureRange/material 允许明确 skipped，不再重复要求，意味着该不确定值确实留空：服务器自动清该字段为 null/[]，不是留假事实。category/colors/name/legacy 不可 skip；颜色未标注不能冒充已确认。未知的可选品牌色号、尺寸无须补。需要人工判断时由本人的轻量核对卡处理。

## 业务工具（原39名称和原参数继续可用）
- listGarments({filter:{needsReview:true},limit:200,cursor?}) 真实权威待核对分组，分页 nextCursor 直到 null；syncVersion 前后稳定才发布快照。getGarment 读每项真实 issue 和最新 revision；仅旧布尔时返回上述明确 legacy，不自行添加理由。
- 现有 updateGarment 的 patch 新增可选 needsReview:boolean 和 reviewIssues 数组。普通编辑省略这两字段，**不会自动清审核**。核对动作提交完整现有 reviewIssues（含已完成项），保留 reason/aiJudgment/candidates；不可省略旧项、编造/覆盖原原因。status=pending/confirmed/corrected/skipped。新 issue 仅 pending，已有完成项不随意更改；若出现新的确实待核对问题，必须写新的实际原因才可重新打开已处理同字段，不能凭空反复要求。
- 所有核对写入用真实 id、当前 expectedRevision、唯一稳定 clientMutationId。部分决定后有 pending，needsReview:true；所有旧项真实处理完成才 needsReview:false。不可只提交 flag=false 或 reviewIssues:[] 来清除既有标记。confirmed 无须改其它字段；corrected 需要同时提交对应真实字段，legacy 实际纠错可提交相关字段。skipped 清掉明确未知的可选字段。冲突必须回读最新实际 DTO，不复用过期 revision；重试同一幂等 ID 且 payload 不变。权威返回仍 pending 时继续处理，不假称完成。
- 原 private host async outbox 机制保留：将新 reviewIssues 和 needsReview 完整保留到缓存 DTO，listGarments 投影必须真实按 needsReview filter、分页/total；写入等待真实权威响应，新 revision、issue 状态和 version 对齐才能确认。页面可能先提示排队，但不能因本地乐观状态或 HTTP 200 就减少待核对数。后台已完成并发布后卡片自然减少/移除，普通图源、天气、其它业务照旧。不得让 Space 直接调用不支持的个人 connector 或修改认证接口。

## UI 与验收
待核对区不是最近入库时间轴，直接打开轻量核对卡（完整主图、具体原因、当前/AI值、可选候选、确认/修改/允许跳过），普通详情仍可访问。核实完成显示真实回读并允许继续下一项；部分处理沿实际 pending 状况保留。旧标记无原因只显示 legacy，不推测13件是什么。个人 Muse 已经实际重新审图/验属性可以在真实证据完成后局部更新 review，而非全部自动清标记；必须报告实际剩余和原因。在本人获授权范围内进行，不为验证制造真实生产测试记录，不读取另一账号。

顶部留白独立：项目自身 header 58px、app main 首部16px、safe-area env。宿主 native chrome 或外层 iframe 的额外空间需要在真正 Muse Android 宿主实测；禁止全局负 margin/把栏目抬到手机状态栏或破坏 ChatGPT Site 已正常的 safe-area。

## 2026-12-25 候选决策卡 v2
见 MUSE_GARMENT_REVIEW_CHOICES_20261225.md。原39工具不变，reviewIssues 可选 candidateDetails/aiConfidence/ownerNote，旧候选字符串兼容；真实无置信数字不编，选候选保存实际 canonical 字段，其他说明保留 pending。
