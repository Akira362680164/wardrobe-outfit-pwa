# Wardora：按日期真实预报与次日穿搭

后端 `getToday` 仍是原来的39工具，不增加工具、后台任务或天气供应商。既有输入 `{date?: "YYYY-MM-DD"}` 保留；未传入日期时，按中国标准时间 Asia/Shanghai 计算今日。旧 `weather` 仍表示该日实际实时气候，只在实际今日有合法实时温度和完整日温区时提供；明日、后天、过去日期为 null，绝不能把日最低/最高温、小时温度或昨天实际温度伪称实时温度。既有 `weatherLocationSettings`、`weatherStatus`（包括真实 endpointFreshness 和 attribution）原样保留。

## 新的可选字段

- `forecast`：指定日期的 QWeather 正式逐日预报卡，异常时也保留日期、已知城市和不可用原因；它不是一份实时观测。
- `forecastDays`：当请求日期为实际今日时，顺序固定今日、明日、后天的三张卡，每张独立解析实际城市。请求明确未来日期只必需返回该日的 `forecast`，避免重复天气请求；首页天气横滑仍使用实际今日的 `forecastDays`，不改变穿搭日期。
- 每张卡有 `date`、`city: string|null`、`locationId: string|null`、`locationSource: date_override|travel|temporary_override|home_city|default_city|null`、`availabilityReason: available|locationless|forecast_out_of_range|provider_unavailable|insufficient_evidence`。
- 只有真实该城市、该日期的逐日预报数据才提供 `dayCondition, nightCondition, dayWeatherCode, nightWeatherCode, minC, maxC, fetchedAt, stale`（有真实上游模型发布时间时才提供 `updatedAt`，Weather v1 无该字段时省略，绝不以抓取时间冒充）；**不借其他日期或城市的数据，也不使用逐时温度拼成“官方日预报”**。若 QWeather 逐日响应顶层提供日历日累计降水量，则返回 `precipitationMm`（毫米），绝不将跨午夜的白天+夜间降水量相加充当日历日总量；没有就省略。当前供应商逐日响应未提供全天降雨概率，不用逐小时概率最大值虚构全天概率。
- 实际今日卡若有最新合法 Weather v1 current 观测，还可提供 `currentTempC, currentCondition, currentWeatherCode, currentFetchedAt, currentObservedAt, currentStale`（有真实上游模型发布时间时才提供 `currentUpdatedAt`），时间均来自对应真实 current 端点；前端可以显示于实际今日，不能在未来日期显示。逐日预报和实况各有独立时间戳与新鲜度。
- `attribution` 保留实际 QWeather 归属 `label/url/sources/license`（当天实况参与时合并两项来源和许可）；任何显示数据的页面都应完整保留且清晰展示 QWeather 归属和实际来源、许可，不把许可隐藏或冒用。天气来源为 locationless/no-data 时不能虚构数据和时间。

## 城市、缓存、失败行为

每个日期独立调用既有服务端位置解析：显式单日覆盖 > 有效旅行城市 > 有效临时城市 > 常住城市 > 已明确标记的默认城市。今上海、明杭州、后宁波时分别取对应城市的合法日期数据。逐日预报共享既有 QWeather 七日接口与按 provider/location/endpoint/language/unit 键的数据库缓存、single-flight、negative-cache 与 stale fallback。额外两张卡只需 daily 缓存（未来卡片的 07–19 逐小时体感区间另由 Weather V3 逐小时缓存提供）；同城的多日期预报用同一条缓存记录。逐日更新时间及抓取时间来自实际对应城市的 daily 缓存，并不是调用工具时刻；每城市可不同。过期的 stale 允许区分，只有超过缓存现有 max-stale 或确实没有匹配日期时标记不可用，不填伪值。此天气刷新不修改衣橱、计划、owner 数据或 syncVersion。

## 次日穿搭与提示词

穿搭显示「今日 / 明日」由独立日期切换，调用 `getToday({date:对应 YYYY-MM-DD})` 并读取实际 `primary/backups/worn`；没有计划就显示没有计划，不在浏览器自行伪造。天气横滑只展示天气，不切换穿搭。若复制请求给 AI 的穿搭提示词，明确目标日期及实际该日城市、日条件/预报温区、新鲜度；天气缺失应诚实说明，允许基于通用分层建议而不是编天气。用户如明确授权 AI 生成明日穿搭，先读取同一 owner 的真实衣橱和该日已保存/已穿计划，再按已有 `setDailyRecommendations` 写入主计划+两套备选；不可擅自覆盖已确认或手工既有计划。此版本不新增任何定时、自动触发或外部服务，未来若用户另行确认由现有 AI 的单一任务负责当地夜间安排，沿用上述工具与授权。
