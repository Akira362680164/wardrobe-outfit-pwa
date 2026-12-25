# Wardora 和风天气接入（Token-only）

## 用户侧行为
- 仍连接 `https://api.zhengfangapps.cloud/wardrobe/mcp`（Bearer 唯一个人 Token），不换 Token、不恢复账号登录。
- 同一个 owner 的 Muse 和 Dot 都从统一服务端获得天气；另一个 owner 的城市设置完全隔离。
- `getToday` 直接使用既有 WeatherOverviewService、QWeather JWT provider 和 PostgreSQL shared cache：实时20分钟、逐小时1小时、7日预报3小时 TTL；正常降级遵循原 stale/negative-cache 策略。
- 无城市设置时默认上海（已验证和风 Location ID 101020100），明确标注 `locationSource:"default_city"`，不保存伪造常住城市、不表示实时 GPS。管理员可通过 `WARDROBE_AGENT_DEFAULT_WEATHER_LOCATION_ID` 更换或以空值禁用默认城市。优先级：有效行程城市 > 今日/明日手工临时城市 > 常住城市 > 默认城市。
- 天气更新与衣橱业务 `syncVersion` 无关。前端的今日页可见时每分钟重取 getToday（不增设任务、不影响5秒衣橱业务同步），后台不可见时暂停；Muse cache 数据同步工作流每次都读 getToday，即使 syncVersion 没变，不必重新拉取全部衣物。
- `weather` 保留旧结构 `city, condition, tempC, minC, maxC`；新增 `locationSource, updatedAt, stale, feelsLikeC?, weatherCode?, attribution`。禁止把 forecast-only、已失效/无当前实测的温度伪装为实时：缺完整实测则 weather=null，参考 weatherStatus.availabilityReason 和 endpointFreshness。weatherStatus 与 weatherLocationSettings 向旧客户端兼容。
- 使用时显示城市及条件、温度范围、默认/缓存标志，并显示和风天气来源（attribution label）。不得在页面输出 JWT、用户 Token 或坐标。

## 两个新增 MCP 工具（原32工具保持）
1. `searchWeatherLocations({q:"上海"})`（只读，wardrobe:read）：返回 data.candidates，包含 locationId/displayName/timezone/adminArea/country/parentCity；不输出坐标。
2. `setWeatherLocation({kind:"home_city"|"temporary_override",locationId:"101020100"|null,expectedRevision:0,clientMutationId:"<uuid>"})`（写；wardrobe:read + wardrobe:write）。用户明确选择 search 返回的 locationId 后执行；null 清除。临时手工城市有效今日/明日（上海日历日期），数据标记 manual_city，非设备定位。重试必须复用相同 UUID 和参数；版本冲突时重新 getToday 读取 revisions，确认后用新 UUID。
   - `getToday.weatherLocationSettings`：homeCity、homeRevision，temporaryOverride（location, effectiveFrom, effectiveThrough, source）、overrideRevision。两种独立 revision；不要混用业务 syncVersion。
   - 返回 data.kind、revision、updatedAt，以及 homeCity 或 temporaryOverride。修改成功后再次 pull getToday 刷新现有首页投影；不必人为递增业务 syncVersion。
   - 两工具也可由现有 POST /api/agent/ui/actions 同样 action/args 调用，使用原 Bearer grant。旧注册/登录端点保持关闭。
   - search 与地理位置写入共享成本限制20次/小时/owner，不需要额外外部服务。天气缓存完全服务端管理。
   - 天气发布时 full 34；本综合升级后 full 39、read-only 16、无 images:read 的 read/write 33。Exact UI/image/weather 36项 inputSchema 见 `MUSE_WARDROBE_NATIVE_TOOL_SCHEMAS.json`，另三个 legacy tool 原封不动。

代理示例：「把我常住城市改到北京」→ searchWeatherLocations → 确认确切城市 → getToday → setWeatherLocation（kind home_city；expectedRevision 取 homeRevision）→ getToday，按 data.city/temperature 实际汇报。另一用户的城市不会跟着变。
