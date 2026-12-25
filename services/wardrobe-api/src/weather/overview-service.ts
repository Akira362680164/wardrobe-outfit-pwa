import type { Pool } from "pg";
import {
  WeatherOverviewSchema,
  type NormalizedWeatherDay,
  type NormalizedWeatherHour,
  type NormalizedWeatherNow,
  type ResolvedRecommendationContext,
  type WeatherCacheKey,
  type WeatherEndpoint,
  type WeatherOverview,
} from "@wardrobe/cloud-contracts";
import { getPostgresPool } from "../db/client.js";
import { RecommendationContextResolver } from "../recommendations/context-resolver.js";
import { PostgresWeatherCacheRepository } from "./cache-repository.js";
import { WeatherCacheService, type WeatherCacheGetOptions, type WeatherCacheResult } from "./cache-service.js";
import { createQWeatherProviderFromEnv, UNKNOWN_PROVIDER_TIMESTAMP_SENTINEL, type QWeatherProviderLike } from "./qweather-provider.js";

interface ContextResolverLike { resolve(userId: string, targetDate: string): Promise<ResolvedRecommendationContext> }
interface CacheLike { get(key: WeatherCacheKey, targetTimezone: string, loader: () => Promise<any>, options?: WeatherCacheGetOptions): Promise<WeatherCacheResult<any>> }

export interface DailyForecastEvidence {
  availabilityReason: WeatherOverview["availabilityReason"];
  day?: NormalizedWeatherDay;
  providerUpdatedAt?:string;
  fetchedAt?:string;
  stale?:boolean;
  attribution?:WeatherOverview["attribution"];
}
export interface HourlyForecastEvidence {
  availabilityReason: WeatherOverview["availabilityReason"];
  hours?: NormalizedWeatherHour[];
  providerUpdatedAt?: string;
  fetchedAt?: string;
  stale?: boolean;
  attribution?: WeatherOverview["attribution"];
}
export interface ResolvedOverviewWithForecast {
  overview: WeatherOverview;
  dailyForecast: DailyForecastEvidence;
  currentObservation?:{
    now:NormalizedWeatherNow;
    providerUpdatedAt?:string;
    fetchedAt:string;
    stale:boolean;
    attribution?:WeatherOverview["attribution"];
  };
}

export class WeatherOverviewService {
  private readonly resolver: ContextResolverLike;
  private readonly cache: CacheLike;
  private readonly provider: QWeatherProviderLike;
  constructor(options: { pool?: Pool; resolver?: ContextResolverLike; cache?: CacheLike; provider?: QWeatherProviderLike; clock?: () => Date } = {}) {
    this.clock = options.clock ?? (() => new Date());
    const pool = options.pool ?? (!options.resolver || !options.cache ? getPostgresPool() : undefined);
    this.resolver = options.resolver ?? new RecommendationContextResolver(pool!, this.clock);
    this.cache = options.cache ?? new WeatherCacheService(new PostgresWeatherCacheRepository(pool!), this.clock);
    this.provider = options.provider ?? createQWeatherProviderFromEnv();
  }
  private readonly clock: () => Date;

  async get(userId: string, targetDate: string): Promise<WeatherOverview> {
    return this.getResolved(await this.resolver.resolve(userId, targetDate));
  }

  /** Agent and legacy callers share one provider/cache implementation. */
  async getResolved(context: ResolvedRecommendationContext): Promise<WeatherOverview> {
    return (await this.getResolvedWithForecast(context)).overview;
  }

  private loadNow(context: ResolvedRecommendationContext) {
    const location = context.resolvedLocation!;
    const key = { provider: "qweather" as const, locationId: location.locationId, endpoint: "now" as const, lang: "zh" as const, unit: "m" as const };
    if (this.provider.getCurrent) {
      return this.cache.get(key, context.targetTimezone, () => this.provider.getCurrent!(location, "zh"), { expectedSourceVersion: "v1" });
    }
    return this.cache.get(key, context.targetTimezone, () => this.provider.getNow(location.locationId, "zh", "m"));
  }
  private loadDaily(context: ResolvedRecommendationContext) {
    const location = context.resolvedLocation!;
    const key = { provider: "qweather" as const, locationId: location.locationId, endpoint: "daily" as const, lang: "zh" as const, unit: "m" as const };
    if (this.provider.getDailyV1) {
      return this.cache.get(key, context.targetTimezone, () => this.provider.getDailyV1!(location, "zh"), { expectedSourceVersion: "v1" });
    }
    return this.cache.get(key, context.targetTimezone, () => this.provider.getDaily(location.locationId, "zh", "m"));
  }
  private loadHourly(context: ResolvedRecommendationContext) {
    const location = context.resolvedLocation!;
    const key = { provider: "qweather" as const, locationId: location.locationId, endpoint: "hourly" as const, lang: "zh" as const, unit: "m" as const };
    if (this.provider.getHourlyDetailed) {
      return this.cache.get(key, context.targetTimezone, () => this.provider.getHourlyDetailed!(location, "zh", "m"), { expectedSourceVersion: "v1" });
    }
    return this.cache.get(key, context.targetTimezone, () => this.provider.getHourly(location.locationId, "zh", "m"));
  }

  /** Additional home-screen cards use the daily endpoint only. The shared
   * cache/single-flight means multiple dates for the same city reuse its
   * seven-day payload, while distinct cities never share a cache key. */
  async getDailyForecastResolved(context: ResolvedRecommendationContext): Promise<DailyForecastEvidence> {
    if(context.contextMode==="locationless")return {availabilityReason:"locationless"};
    const offset=daysBetween(localDate(this.clock(),context.targetTimezone),context.targetDate);
    if(offset<0||offset>6)return {availabilityReason:"forecast_out_of_range"};
    try{
      const result=await this.loadDaily(context);
      return dailyEvidence(context.targetDate,result);
    }catch{return {availabilityReason:"provider_unavailable"};}
  }
  /** Real date-matched predictions only. A city cache is shared by all
   * requested dates and by the existing recommendation overview. */
  async getHourlyForecastResolved(context:ResolvedRecommendationContext):Promise<HourlyForecastEvidence>{
    if(context.contextMode==="locationless")return {availabilityReason:"locationless"};
    const offset=daysBetween(localDate(this.clock(),context.targetTimezone),context.targetDate);
    if(offset<0||offset>3)return {availabilityReason:"forecast_out_of_range"};
    try {
      const result=await this.loadHourly(context);
      const now=this.clock().getTime();
      const hours=(result.data as NormalizedWeatherHour[]).filter(h=>localDate(new Date(h.time),context.targetTimezone)===context.targetDate&&Date.parse(h.time)>=now)
        .sort((a,b)=>Date.parse(a.time)-Date.parse(b.time));
      return {availabilityReason:hours.length?"available":"insufficient_evidence",hours,
        ...(hasKnownProviderTimestamp(result)?{providerUpdatedAt:result.updatedAt}:{}),
        fetchedAt:result.fetchedAt,stale:result.freshness==="stale",attribution:attributionOf([["hourly",result]])};
    }catch{return {availabilityReason:"provider_unavailable"};}
  }

  /** Keep the legacy overview contract unchanged while exposing the raw,
   * date-matched daily record and its OWN endpoint freshness to getToday. */
  async getResolvedWithForecast(context: ResolvedRecommendationContext, suppressNow=false): Promise<ResolvedOverviewWithForecast> {
    const targetDate = context.targetDate;
    if (context.contextMode === "locationless") return {overview:WeatherOverviewSchema.parse({
      targetDate, contextMode: "locationless", targetTimezone: "Asia/Shanghai", contextResolvedAt: context.contextResolvedAt,
      weatherEvidence: { weatherSource: "layering_default", weatherConfidence: 0, weatherUpdatedAt: context.contextResolvedAt, weatherTimestampSource: "context_resolved", summary: "未设置城市，采用通用分层推荐" },
      endpointFreshness: [], availabilityReason: "locationless",
    }),dailyForecast:{availabilityReason:"locationless"}};
    const today = localDate(this.clock(), context.targetTimezone);
    const offset = daysBetween(today, targetDate);
    if (offset < 0 || offset > 6) return {overview:fallback(context, "forecast_out_of_range"),dailyForecast:{availabilityReason:"forecast_out_of_range"}};
    const endpoints: WeatherEndpoint[] = offset === 0 ? (suppressNow?["hourly","daily"]:["now", "hourly", "daily"]) : offset === 1 ? ["hourly", "daily"] : ["daily"];
    const results = new Map<WeatherEndpoint, WeatherCacheResult<any>>();
    await Promise.all(endpoints.map(async (endpoint) => {
      try {
        const result = endpoint === "now" ? await this.loadNow(context) : endpoint === "hourly" ? await this.loadHourly(context) : await this.loadDaily(context);
        results.set(endpoint, result);
      } catch { /* endpoint unavailability is represented by the aggregate fallback below */ }
    }));
    const dailyForecast=dailyEvidence(targetDate,results.get("daily"));
    const daily=dailyForecast.day;
    const nowInstant = this.clock().getTime();
    const hours = ((results.get("hourly")?.data as NormalizedWeatherHour[] | undefined) ?? []).filter((hour) =>
      localDate(new Date(hour.time), context.targetTimezone) === targetDate && (offset !== 0 || Date.parse(hour.time) >= nowInstant),
    );
    const now = offset === 0 ? results.get("now")?.data as NormalizedWeatherNow | undefined : undefined;
    if (!daily && !(offset === 0 && (now || hours.length))) {
      return {overview:fallback(context, results.size ? "insufficient_evidence" : "provider_unavailable", [...results.entries()]),dailyForecast};
    }
    const rainValues = [
      ...(now?.precipitationMm !== undefined && now.precipitationMm > 0 ? [100] : isRainCode(now?.weatherCode) ? [100] : []),
      ...hours.map((hour) => hour.rainProbability).filter((value): value is number => value !== undefined),
    ];
    const windValues = [windLevel(now?.windScale), ...hours.map((hour) => windLevel(hour.windScale))].filter((value): value is number => value !== undefined);
    const used = [...results.entries()];
    // Weather v1 omits model publication timestamps. Keep real providerUpdatedAt
    // when available; otherwise fall back to fetchedAt with explicit timestamp
    // provenance so valid v1 forecasts remain available for recommendations.
    const knownProviderUpdatedAt = latestKnownProviderUpdatedAt(used);
    const latestFetched = latestFetchedAt(used);
    const weatherUpdatedAt = knownProviderUpdatedAt ?? latestFetched;
    if (!weatherUpdatedAt) return { overview: fallback(context, "insufficient_evidence", used), dailyForecast };
    const weatherTimestampSource = knownProviderUpdatedAt ? "provider_updated" as const : "fetched" as const;
    const effectiveContextResolvedAt = Date.parse(weatherUpdatedAt) > Date.parse(context.contextResolvedAt) ? weatherUpdatedAt : context.contextResolvedAt;
    const participatingEndpoints: WeatherEndpoint[] = [];
    if (daily) participatingEndpoints.push("daily");
    if (now) participatingEndpoints.push("now");
    if (hours.length) participatingEndpoints.push("hourly");
    const attribution = attributionOf(used);
    const overview=WeatherOverviewSchema.parse({
      targetDate, contextMode: "forecast", resolvedLocation: context.resolvedLocation, locationSource: context.locationSource,
      targetTimezone: context.targetTimezone, contextResolvedAt: effectiveContextResolvedAt,
      weatherEvidence: {
        weatherSource: "forecast", weatherConfidence: participatingEndpoints.some((endpoint) => results.get(endpoint)?.freshness === "stale") ? 0.7 : 1,
        weatherUpdatedAt,
        weatherTimestampSource,
        ...(daily ? { temperatureMinC: daily.temperatureMinC, temperatureMaxC: daily.temperatureMaxC } : {}),
        ...(now ? { currentTemperatureC: now.temperatureC } : {}),
        ...(now?.feelsLikeC === undefined ? {} : { feelsLikeMinC: now.feelsLikeC, feelsLikeMaxC: now.feelsLikeC }),
        ...(now?.feelsLikeC === undefined ? {} : { currentFeelsLikeC: now.feelsLikeC }),
        ...(rainValues.length ? { rainProbability: Math.max(...rainValues) } : {}),
        ...(windValues.length ? { windLevel: Math.max(...windValues) } : {}),
        ...(now ? { weatherCode: now.weatherCode } : {}),
        ...(daily ? { dayWeatherCode: daily.dayWeatherCode, nightWeatherCode: daily.nightWeatherCode } : {}),
        summary: weatherSummary(now, hours, daily),
      },
      endpointFreshness: endpointEvidence(used), availabilityReason: "available", ...(attribution ? { attribution } : {}),
    });
    const current=results.get("now");
    return {overview,dailyForecast,...(now&&current?{currentObservation:{now,...(hasKnownProviderTimestamp(current)?{providerUpdatedAt:current.updatedAt}:{}),fetchedAt:current.fetchedAt,
      stale:current.freshness==="stale",attribution:attributionOf([["now",current]])}}:{})};
  }
}

function dailyEvidence(date:string,result?:WeatherCacheResult<NormalizedWeatherDay[]>):DailyForecastEvidence {
  if(!result)return {availabilityReason:"provider_unavailable"};
  const day=result.data.find(value=>value.date===date);
  const attribution=attributionOf([["daily",result]]);
  return {availabilityReason:day?"available":"insufficient_evidence",...(day?{day}:{}),
    ...(hasKnownProviderTimestamp(result)?{providerUpdatedAt:result.updatedAt}:{}),
    fetchedAt:result.fetchedAt,stale:result.freshness==="stale",...(attribution?{attribution}:{})};
}

function fallback(context: ResolvedRecommendationContext, availabilityReason: "forecast_out_of_range" | "provider_unavailable" | "insufficient_evidence", results: Array<[WeatherEndpoint, WeatherCacheResult<any>]> = []): WeatherOverview {
  const attribution = attributionOf(results);
  return WeatherOverviewSchema.parse({
    targetDate: context.targetDate, contextMode: "weather_fallback", resolvedLocation: context.resolvedLocation, locationSource: context.locationSource,
    targetTimezone: context.targetTimezone, contextResolvedAt: context.contextResolvedAt,
    weatherEvidence: { weatherSource: "layering_default", weatherConfidence: 0, weatherUpdatedAt: context.contextResolvedAt, weatherTimestampSource: "context_resolved", summary: "天气暂不可用，采用通用分层推荐" },
    endpointFreshness: endpointEvidence(results), availabilityReason, ...(attribution ? { attribution } : {}),
  });
}
function endpointEvidence(results: Array<[WeatherEndpoint, WeatherCacheResult<any>]>) {
  return results.map(([endpoint, value]) => ({
    endpoint,
    freshness: value.freshness,
    ...(hasKnownProviderTimestamp(value) ? { providerUpdatedAt: value.updatedAt } : {}),
    fetchedAt: value.fetchedAt,
    expiresAt: value.expiresAt,
    staleUntil: value.staleUntil,
  })).sort((a, b) => a.endpoint.localeCompare(b.endpoint));
}
function attributionOf(results: Array<[WeatherEndpoint, WeatherCacheResult<any>]>) {
  const sources = [...new Set(results.flatMap(([, value]) => value.sources))].sort();
  const license = [...new Set(results.flatMap(([, value]) => value.license))].sort();
  return results.length ? { label: "天气服务由 QWeather 提供" as const, url: "https://www.qweather.com" as const, sources, license } : undefined;
}
function hasKnownProviderTimestamp(value: WeatherCacheResult<any>) {
  const ms = Date.parse(value.updatedAt);
  if (!Number.isFinite(ms) || ms <= 0 || value.updatedAt === UNKNOWN_PROVIDER_TIMESTAMP_SENTINEL) return false;
  if (Array.isArray(value.data)) return !value.data.some((item: any) => item?.providerTimestampUnknown === true);
  return (value.data as any)?.providerTimestampUnknown !== true;
}
function latestKnownProviderUpdatedAt(results: Array<[WeatherEndpoint, WeatherCacheResult<any>]>) {
  return results.filter(([, value]) => hasKnownProviderTimestamp(value)).map(([, value]) => value.updatedAt).sort().at(-1);
}
function latestFetchedAt(results: Array<[WeatherEndpoint, WeatherCacheResult<any>]>) {
  return results.map(([, value]) => value.fetchedAt).filter((value) => typeof value === "string" && Number.isFinite(Date.parse(value))).sort().at(-1);
}
function weatherSummary(now: NormalizedWeatherNow | undefined, hours: NormalizedWeatherHour[], daily: NormalizedWeatherDay | undefined) {
  const dailySummary = daily ? daily.dayWeatherText === daily.nightWeatherText ? daily.dayWeatherText : `${daily.dayWeatherText}转${daily.nightWeatherText}` : undefined;
  if (now) return dailySummary ? `${now.weatherText}，${dailySummary}` : now.weatherText;
  return dailySummary ?? hours[0]?.weatherText ?? "实时天气可用";
}
function windLevel(value: string | undefined) { if (!value) return undefined; const match = value.match(/\d+/g)?.map(Number); return match?.length ? Math.min(12, Math.max(...match)) : undefined; }
function isRainCode(value: string | undefined) { return value !== undefined && /^3\d{2}$/.test(value); }
function daysBetween(from: string, to: string) { return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000); }
function localDate(value: Date, timezone: string) { return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(value); }
