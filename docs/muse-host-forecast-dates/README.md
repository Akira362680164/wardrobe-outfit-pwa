# 已有 Muse Space 日期快照兼容参考
实际 Muse Space 不能同步直调个人连接器，须保留已部署的异步 owner/space 鉴权、pending outbox 和 cache projection。参考模块是最小可测试的纯函数示意，不冒称平台原码、SDK或新可直接部署路由。只有适配真实当前宿主、保留已有 cache 和原图片绑定约束才使用。

1. Agent 权威默认 getToday 返回实际 Asia/Shanghai date 及三日 forecastDays；按该实际 date 算下一日，用 getToday({date:下一日}) 读取**真正该日的**主/备计划、天气等。如果某一天没有计划，但有权威 snapshot，则显示无计划和该日的真实 forecast；如果快照尚未同步则显示待同步/重试，不能拿另一天的 plan 或温度假装已有。
2. 使用现有 authenticated owner/space projection，增加按日期的独立快照键（具体物理表或 JSON字段遵循当前宿主实际实现）。保存两份 date 各自的完整真实 DTO，保留 forecast/forecastDays、城市、time/source metadata。既有旧 today snapshot 只有其 date 与请求日期完全匹配才允许复用。默认 getToday 必须按权威当天 date，不由天气卡滚动或浏览器猜测另一日。对 getToday(date) 读取时按真实日期精确匹配，禁止返回其他日期。
3. 业务 syncVersion 不变时真实天气可能变化：仍保持已部署的独立天气刷新（由当前 Agent/宿主实际能力触发），允许同一日期同一业务版本的实际新 forecast；不重复拉全库、不造额外自动任务、不伪造跨城市预报。权威旧版尚无 forecastDays 时明确未来预报不可用；不能回填当前气温。页面始终保留实际 QWeather 及其他必要归因，设置全来源详情。每个城市更新时刻不相同则使用其自己的更新时间，独立首页 footer 只把整体实际刷新标“刷新”。
4. 若用户实际另授权每天晚间生成明日穿搭，由该授权的同一现有任务完成后先按真实 date 查权威 1+2 和 forecast ，再走已存在的 setDailyRecommendations 事务、expectedPlans 及用户确认规则，不覆盖已穿/用户确认计划，成功回读后更新两个 date 投影。此升级本身绝不建立额外任务或改任何真实记录。
5. 不可绕过现有 owner 验证或读取另一账号，不将缓存当权威；失效/冲突保留原内容及错误原因、重新读取。参考 tests 验证默认、明日、缺快照、错误日期、同版本天气刷新、旧快照拒绝。真实宿主需使用自身 API 验收。
