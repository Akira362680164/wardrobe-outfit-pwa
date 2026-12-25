# 按日期天气预报、详情 AQI/UV 与城市覆盖

> 适用场景：查询今日/明日/后天预报、逐小时详情、空气质量（AQI）与紫外线（UV）、检索城市、设置/清除单日城市覆盖、临时城市或常住城市。天气更新独立于衣橱业务 `syncVersion`。

## 一、位置解析优先级

由高到低（服务端逐日独立解析，多日跨城不会互相覆盖）：

`date_override`（指定单日覆盖） > `travel`（有效行程城市） > `temporary_override`（今明两天临时城市） > `home_city`（常住城市） > `default_city`（已标注默认城市，非 GPS 定位）

## 二、读取预报与详情（`getToday`）

- 入参：`{ date?: "YYYY-MM-DD", includeWeatherDetail?: boolean }`（默认按 `Asia/Shanghai` 计算今日）。
- **首页轻量请求（默认不传 `includeWeatherDetail`）**：
  - `weather`：仅在请求日为实际今日且存在合法实时观测与完整日温区时返回；明日/后天/过去日期必为 `null`，**禁止把日高低温或逐时温度伪称实况**。
  - `forecastDays`：请求实际今日时固定返回今日、明日、后天三张卡；未来卡片 `feelsLikeRange` 仅当目标当地 `07:00–19:00` 共 **13 个整点小时**全齐且含真实 `feelsLikeC` 时返回，缺 1 小时或遇 DST 异常则省略。
  - `forecast`：请求指定日期的正式逐日预报卡（含 `availabilityReason`：`available` / `locationless` / `forecast_out_of_range` / `provider_unavailable` / `insufficient_evidence`）。`precipitationMm` 为日累计降水量（非降雨概率），缺失省略，不用逐时最大概率充当日概率。
  - 普通首页请求**不**批量预取三日完整详情，也**不**返回 AQI。
- **详情按需读取（`includeWeatherDetail: true`）**：
  - 点击哪一天才读哪一天，返回目标当地时区的 `hours[]`、`daily`、`airQualityStatus` 与 `airQuality`（按 `date` + `city` + `locationId` + `kind` 精确匹配）。
  - 逐小时缺失字段（体感/概率/mm/风/UV）一律省略，仅上游明确返回 `0` 才写 `0`；服务端全部天气端点均已迁移至和风 Weather v1（`/weather/v1/{current,daily,hourly}/{lat}/{lon}`，GeoAPI 保留 `/geo/v2/city/lookup`，AirQuality 保留 `/airquality/v1/{current,daily}/{lat}/{lon}`）。无上游模型发布时间时不伪造 `updatedAt`，`observedAt` 表示实况观测时间，`fetchedAt` 标注为“获取”。
  - 日历日 `precipitationMm` 仅取日预报顶层同口径值，绝不将跨午夜的白天+夜间降水量相加；极昼极夜无日出日落时不假造时间。
  - 始终完整保留 `attribution`（`label`、`url`、`sources`、`license`）；遇 `stale: true` 明确标识缓存。

## 三、AQI 与紫外线口径

- **端点与时间隔离**：今日（业务今日且目的地当地同日）为 `kind: "current"`；未来 3 日内为 `kind: "daily"`。跨时区导致目的地当地日期不一致时返回 `insufficient_evidence`，绝不用旧日/别城数据代替。
- **标准口径**：
  - 中国大陆（含 `Asia/Shanghai` / `Asia/Urumqi` / `Asia/Chongqing` / `Asia/Harbin` / `Asia/Kashgar`）：使用现行官方 `cn-mee`（优于 `cn-mee-1h`），**禁止使用 QAQI 作为中国标准**。
  - 海外：优先当地非 QAQI 标准；仅 QAQI 可用时如实注明标准名；未知标准不套用中国等级阈值或换算。
  - 展示使用 `displayIndex`（可含 `+`）、provider 的 `category`、`level` 与 RGBA 色阶；`primaryPollutant`、`advice`、`sensitiveAdvice` 缺失省略，不作医疗诊断。
- **紫外线（UV）**：采用 `daily.uvIndex` 按 WHO 分级（0–2 低、3–5 中、6–7 高、8–10 很高、11+ 极高；≥3 提示遮阳防晒、≥8 建议避开正午）。若逐小时 `uvIndex` 与当日最大值不一致，如实分别报告。

## 四、城市覆盖列表与修改（`listWeatherOverrides` / `searchWeatherLocations` / `setWeatherLocation`）

1. **查全量覆盖（`listWeatherOverrides`）**：需排查超过 2 天后已设过的单日覆盖时，调用纯数据库只读工具 `listWeatherOverrides({ startDate, endDate, cursor?, limit?, includeCleared? })`（跨度 ≤366 天、每页 ≤100、零和风请求、不返回坐标）。
2. **先搜后改**：未经核实的城市必须先调用 `searchWeatherLocations({ q })` 获取真实 `locationId`（勿猜 ID 或 GPS）。搜索与写入共享每 owner 每小时限流（429 时尊重 `Retry-After`）。
3. **精确选择 `kind`**：
   - 用户只说某一天在哪（今天/明天/后天/指定日期）：**必须用 `kind: "date_override"`** + `date: "YYYY-MM-DD"`。先调 `getToday({ date })` 读取 `weatherLocationSettings.dateOverrides` 中**该日独立 `revision`**（未设为 0），**禁止沿用旧 `overrideRevision`** 或顺手改其他日。清除该日覆盖传 `locationId: null` + 该日最新 `revision`。
   - 仅当用户明确今明两天共同修改时才用 `kind: "temporary_override"`（传 `overrideRevision`）。
   - 仅当用户明确修改常住城市时才用 `kind: "home_city"`（传 `homeRevision`）。
4. **写后必回读**：修改后再次调用 `getToday({ date })` 与默认 `getToday()`，核对目标日及三日 `forecastDays` 的 `date` / `city` / `locationId` 与非目标日未被误改；刷新投影时须剔除该日城市不匹配的旧详情缓存。天气修正不推进 `syncVersion`，不得因 `syncVersion` 未变而丢弃天气投影。

## 五、可选运营规则（默认不创建任务）

仅在用户明确批准并启用已有授权任务时，按授权时间与范围准备次日穿搭；先查看已授权日程/行程，活动明确则不重复询问；确实未知且影响穿搭时仅简短询问一次，未回复按常规通勤/休闲建议处理。**未经明确授权绝不新建/启用定时任务、跨用户读资料或覆盖已确认计划。**
