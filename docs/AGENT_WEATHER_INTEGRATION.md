# Wardora 和风天气接入（Token-only）

## 用户侧行为
- 仍连接 `https://api.zhengfangapps.cloud/wardrobe/mcp`（Bearer 唯一个人 Token），不换 Token、不恢复账号登录。
- 同一个 owner 的 Muse 和 Dot 都从统一服务端获得天气；另一个 owner 的城市设置完全隔离。
- `getToday` 直接使用既有 WeatherOverviewService、QWeather Weather v1（`/weather/v1/current/{lat}/{lon}`、`/weather/v1/daily/{lat}/{lon}`、`days=7`、`/weather/v1/hourly/{lat}/{lon}`、`hours=96`；GeoAPI 保留 `/geo/v2/city/lookup`，AirQuality 保留 `/airquality/v1/{kind}/{lat}/{lon}`；统一专属 `*.qweatherapi.com` Host + Ed25519 JWT，不传旧 `unit=m`）和 PostgreSQL shared cache：实时 20 分钟、逐小时 1 小时、7 日预报 3 小时 TTL；缓存条目以 `sourceVersion: "v1"` 隔离旧 v7 缓存，旧缓存自然过期/单飞刷新并遵循原 stale/negative-cache 策略。
- 天气时间戳语义：v1 上游不保证返回模型发布时间 `updateTime`，内部 DB NOT-NULL 哨兵 `1970-01-01T00:00:00.000Z` 与 `providerTimestampUnknown: true` 绝不透出 API/UI；有真实发布时间才输出 `updatedAt`/`currentUpdatedAt`/`hourlyUpdatedAt`/`endpointFreshness[].providerUpdatedAt`，否则省略并诚实提供 `observedAt`、`fetchedAt`/`currentFetchedAt`/`hourlyFetchedAt` 以及 `weatherTimestampSource: "fetched"`。
- 无城市设置时默认上海（已验证和风 Location ID 101020100），明确标注 `locationSource:"default_city"`，不保存伪造常住城市、不表示实时 GPS。管理员可通过 `WARDROBE_AGENT_DEFAULT_WEATHER_LOCATION_ID` 更换或以空值禁用默认城市。优先级：`date_override`（指定单日覆盖） > `travel`（有效行程城市） > `temporary_override`（今明两天临时城市） > `home_city`（常住城市） > `default_city`（默认城市）。
- 天气更新与衣橱业务 `syncVersion` 无关。前端的今日页可见时每分钟重取 getToday（不增设任务、不影响5秒衣橱业务同步），后台不可见时暂停；Muse cache 数据同步工作流每次都读 getToday，即使 syncVersion 没变，不必重新拉取全部衣物。
- `weather` 保留旧结构 `city, condition, tempC, minC, maxC`；新增 `locationSource, updatedAt, stale, feelsLikeC?, weatherCode?, attribution`。禁止把 forecast-only、已失效/无当前实测的温度伪装为实时：缺完整实测则 weather=null，参考 weatherStatus.availabilityReason 和 endpointFreshness。weatherStatus 与 weatherLocationSettings 向旧客户端兼容。
- 使用时显示城市及条件、温度范围、默认/缓存标志，并显示和风天气来源（attribution label）。不得在页面输出 JWT、用户 Token 或坐标。

## 两个新增 MCP 工具（原32工具保持）
1. `searchWeatherLocations({q:"上海"})`（只读，wardrobe:read）：返回 data.candidates，包含 locationId/displayName/timezone/adminArea/country/parentCity；不输出坐标。
2. `setWeatherLocation({kind:"date_override"|"home_city"|"temporary_override",date?:"YYYY-MM-DD",locationId:"101020100"|null,expectedRevision:0,clientMutationId:"<uuid>"})`（写；wardrobe:read + wardrobe:write）。用户明确选择 search 返回的 locationId 后执行；null 清除。单日修改用 `kind:"date_override"` + `date` + `weatherLocationSettings.dateOverrides` 该日独立 revision；仅明确今明两天共同修改用 `temporary_override`；常住城市用 `home_city`。`setDateOverride` 在事务外完成和风位置查询，仅在短事务内持锁校验与落库，同时兼容 `accounts` 与 `token-only` 模式。重试必须复用相同 UUID 和参数；版本冲突时重新 getToday 读取 revisions，确认后用新 UUID。
   - `getToday.weatherLocationSettings`：homeCity、homeRevision，temporaryOverride（location, effectiveFrom, effectiveThrough, source）、overrideRevision。两种独立 revision；不要混用业务 syncVersion。
   - 返回 data.kind、revision、updatedAt，以及 homeCity 或 temporaryOverride。修改成功后再次 pull getToday 刷新现有首页投影；不必人为递增业务 syncVersion。
   - 两工具也可由现有 POST /api/agent/ui/actions 同样 action/args 调用，使用原 Bearer grant。旧注册/登录端点保持关闭。
   - search 与地理位置写入共享成本限制20次/小时/owner，不需要额外外部服务。天气缓存完全服务端管理。
   - 当前全量 **42** 个工具（只读 **17**、无 `images:read` 的 `wardrobe:read + wardrobe:write` 动态门控为 **37**、全量 **42**）。新增纯数据库只读分页工具 `listWeatherOverrides`（跨度 ≤366 天、每页 ≤100、零和风请求、不返回坐标）。精确列表见 `skills/wardora/references/tool-cheatsheet.md` 与 `docs/MUSE_WARDROBE_NATIVE_FULL_TOOL_SCHEMAS.json`。

代理示例：「把我常住城市改到北京」→ searchWeatherLocations → 确认确切城市 → getToday → setWeatherLocation（kind home_city；expectedRevision 取 homeRevision）→ getToday，按 data.city/temperature 实际汇报。另一用户的城市不会跟着变。
