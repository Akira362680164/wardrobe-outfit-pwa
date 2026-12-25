import { createPrivateKey, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import {
  NormalizedWeatherDaySchema,
  NormalizedWeatherHourSchema,
  NormalizedWeatherNowSchema,
  TimeZoneSchema,
  WeatherLocationCandidateSchema,
  type NormalizedWeatherDay,
  type NormalizedWeatherHour,
  type NormalizedWeatherNow,
  type WeatherLanguage,
  type WeatherLocationRef,
  type WeatherLocationCandidate,
  type WeatherProviderErrorCode,
  type WeatherUnit,
} from "@wardrobe/cloud-contracts";

import { parseAirQuality, type AirQualityKind, type AirQualityPayload } from "./air-quality-contract.js";

/**
 * Legacy weather_cache rows require a non-null provider_updated_at column when
 * payload is present. Weather v1 responses omit model publication timestamps,
 * so this internal sentinel satisfies the DB constraint while
 * providerTimestampUnknown: true guarantees it is NEVER projected to APIs or UI.
 */
export const UNKNOWN_PROVIDER_TIMESTAMP_SENTINEL = "1970-01-01T00:00:00.000Z";

const COORD_CACHE_TTL_MS = 6 * 60 * 60_000;
const COORD_CACHE_MAX_ENTRIES = 256;

type Clock = () => Date;
type Fetch = typeof fetch;
export interface ProviderResult<T> { data: T; updatedAt: string; sources: string[]; license: string[] }
export interface GeoResult { locations: WeatherLocationCandidate[]; sources: string[]; license: string[] }

export interface WeatherDiagnosticEvent {
  scope: "qweather";
  endpoint: string;
  outcome: "ok" | "error";
  httpStatus?: number;
  errorCode?: WeatherProviderErrorCode;
  latencyMs: number;
}

export class QWeatherProviderError extends Error {
  constructor(public readonly code: WeatherProviderErrorCode, public readonly retryAfterSeconds?: number) {
    super(code);
    this.name = "QWeatherProviderError";
  }
}

interface TokenOptions {
  credentialId: string;
  projectId: string;
  privateKeyPem?: string;
  privateKeyFile?: string;
  clock?: Clock;
  ttlSeconds?: number;
  refreshBeforeSeconds?: number;
}

export class QWeatherTokenManager {
  private cached?: { token: string; expiresAtSeconds: number };
  private privateKey?: Promise<ReturnType<typeof createPrivateKey>>;
  private readonly clock: Clock;
  private readonly ttlSeconds: number;
  private readonly refreshBeforeSeconds: number;

  constructor(private readonly options: TokenOptions) {
    this.clock = options.clock ?? (() => new Date());
    this.ttlSeconds = options.ttlSeconds ?? 900;
    this.refreshBeforeSeconds = options.refreshBeforeSeconds ?? 120;
    if (!options.credentialId || !options.projectId || (!options.privateKeyPem && !options.privateKeyFile)) throw new QWeatherProviderError("unconfigured");
    if (this.ttlSeconds <= this.refreshBeforeSeconds || this.ttlSeconds > 86_400) throw new QWeatherProviderError("unconfigured");
  }

  async getToken(): Promise<string> {
    const nowSeconds = Math.floor(this.clock().getTime() / 1000);
    if (this.cached && nowSeconds < this.cached.expiresAtSeconds - this.refreshBeforeSeconds) return this.cached.token;
    const header = encode({ alg: "EdDSA", kid: this.options.credentialId });
    const expiresAtSeconds = nowSeconds + this.ttlSeconds;
    const payload = encode({ sub: this.options.projectId, iat: nowSeconds - 30, exp: expiresAtSeconds });
    const signingInput = `${header}.${payload}`;
    const signature = sign(null, Buffer.from(signingInput), await this.getPrivateKey()).toString("base64url");
    const token = `${signingInput}.${signature}`;
    this.cached = { token, expiresAtSeconds };
    return token;
  }

  private getPrivateKey() {
    this.privateKey ??= (async () => {
      try {
        const pem = this.options.privateKeyPem ?? await readFile(this.options.privateKeyFile!, "utf8");
        return createPrivateKey(pem);
      } catch { throw new QWeatherProviderError("unconfigured"); }
    })();
    return this.privateKey;
  }
}

export interface QWeatherProviderOptions {
  enabled: boolean;
  apiHost: string;
  projectId: string;
  credentialId: string;
  privateKeyPem?: string;
  privateKeyFile?: string;
  timeoutMs?: number;
  fetchImpl?: Fetch;
  clock?: Clock;
  onDiagnostic?: (event: WeatherDiagnosticEvent) => void;
}

export interface QWeatherProviderLike {
  searchLocations(query: string, signal?: AbortSignal): Promise<WeatherLocationCandidate[]>;
  getLocationById(locationId: string, signal?: AbortSignal): Promise<WeatherLocationCandidate>;
  resolveCoordinates(longitude: number, latitude: number, signal?: AbortSignal): Promise<WeatherLocationCandidate[]>;
  getCurrent?(location: WeatherLocationRef, lang: WeatherLanguage, signal?: AbortSignal): Promise<ProviderResult<NormalizedWeatherNow>>;
  getDailyV1?(location: WeatherLocationRef, lang: WeatherLanguage, signal?: AbortSignal): Promise<ProviderResult<NormalizedWeatherDay[]>>;
  getHourlyDetailed?(location: WeatherLocationRef, lang: WeatherLanguage, unit: WeatherUnit, signal?: AbortSignal): Promise<ProviderResult<NormalizedWeatherHour[]>>;
  getAirQuality?(location: WeatherLocationRef, kind: AirQualityKind, signal?: AbortSignal): Promise<AirQualityPayload>;
  getNow(locationId: string, lang: WeatherLanguage, unit: WeatherUnit, signal?: AbortSignal): Promise<ProviderResult<NormalizedWeatherNow>>;
  getHourly(locationId: string, lang: WeatherLanguage, unit: WeatherUnit, signal?: AbortSignal): Promise<ProviderResult<NormalizedWeatherHour[]>>;
  getDaily(locationId: string, lang: WeatherLanguage, unit: WeatherUnit, signal?: AbortSignal): Promise<ProviderResult<NormalizedWeatherDay[]>>;
}

export class UnavailableQWeatherProvider implements QWeatherProviderLike {
  constructor(private readonly unavailableCode: "disabled" | "unconfigured" = "unconfigured") {}
  private fail(): never { throw new QWeatherProviderError(this.unavailableCode); }
  async searchLocations(): Promise<WeatherLocationCandidate[]> { return this.fail(); }
  async getLocationById(): Promise<WeatherLocationCandidate> { return this.fail(); }
  async resolveCoordinates(): Promise<WeatherLocationCandidate[]> { return this.fail(); }
  async getCurrent(): Promise<ProviderResult<NormalizedWeatherNow>> { return this.fail(); }
  async getDailyV1(): Promise<ProviderResult<NormalizedWeatherDay[]>> { return this.fail(); }
  async getHourlyDetailed(): Promise<ProviderResult<NormalizedWeatherHour[]>> { return this.fail(); }
  async getAirQuality(): Promise<AirQualityPayload> { return this.fail(); }
  async getNow(): Promise<ProviderResult<NormalizedWeatherNow>> { return this.fail(); }
  async getHourly(): Promise<ProviderResult<NormalizedWeatherHour[]>> { return this.fail(); }
  async getDaily(): Promise<ProviderResult<NormalizedWeatherDay[]>> { return this.fail(); }
}

interface LocationTarget { lat: number; lon: number; timezone: string }
interface CachedLocationTarget extends LocationTarget { expiresAt: number }

export class QWeatherProvider implements QWeatherProviderLike {
  private readonly host: URL;
  private readonly tokens: QWeatherTokenManager;
  private readonly timeoutMs: number;
  private readonly fetchImpl: Fetch;
  private readonly clock: Clock;
  private readonly onDiagnostic?: (event: WeatherDiagnosticEvent) => void;
  private readonly locationCoords = new Map<string, CachedLocationTarget>();
  private readonly locationInFlight = new Map<string, Promise<LocationTarget>>();

  constructor(options: QWeatherProviderOptions) {
    if (!options.enabled) throw new QWeatherProviderError("disabled");
    this.host = validateDedicatedHost(options.apiHost);
    this.timeoutMs = options.timeoutMs ?? 5_000;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs < 1 || this.timeoutMs > 30_000) throw new QWeatherProviderError("unconfigured");
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.clock = options.clock ?? (() => new Date());
    this.onDiagnostic = options.onDiagnostic;
    this.tokens = new QWeatherTokenManager({ credentialId: options.credentialId, projectId: options.projectId, privateKeyPem: options.privateKeyPem, privateKeyFile: options.privateKeyFile, clock: this.clock });
  }

  async searchLocations(query: string, signal?: AbortSignal) {
    return (await this.geo(query, signal)).locations;
  }
  async getLocationById(locationId: string, signal?: AbortSignal) {
    const matches = (await this.geo(locationId, signal)).locations.filter((item) => item.locationId === locationId);
    if (matches.length !== 1) throw new QWeatherProviderError("invalid_response");
    const match = matches[0]!;
    if (match.centroidLatitude !== undefined && match.centroidLongitude !== undefined) {
      this.storeLocationTarget(locationId, { lat: match.centroidLatitude, lon: match.centroidLongitude, timezone: match.timezone });
    }
    return match;
  }
  async resolveCoordinates(longitude: number, latitude: number, signal?: AbortSignal) {
    const coordinate = `${longitude.toFixed(2)},${latitude.toFixed(2)}`;
    return (await this.geo(coordinate, signal)).locations;
  }

  async getCurrent(location: WeatherLocationRef, lang: WeatherLanguage, signal?: AbortSignal): Promise<ProviderResult<NormalizedWeatherNow>> {
    const target = await this.resolveLocationTarget(location, signal);
    return parseQWeatherCurrentV1(await this.request(`/weather/v1/current/${target.lat.toFixed(2)}/${target.lon.toFixed(2)}`, { localTime: "false", lang }, signal));
  }
  async getDailyV1(location: WeatherLocationRef, lang: WeatherLanguage, signal?: AbortSignal): Promise<ProviderResult<NormalizedWeatherDay[]>> {
    const target = await this.resolveLocationTarget(location, signal);
    return parseQWeatherDailyV1(await this.request(`/weather/v1/daily/${target.lat.toFixed(2)}/${target.lon.toFixed(2)}`, { days: "7", localTime: "false", lang }, signal), target.timezone);
  }
  async getHourlyDetailed(location: WeatherLocationRef, lang: WeatherLanguage, _unit: WeatherUnit, signal?: AbortSignal): Promise<ProviderResult<NormalizedWeatherHour[]>> {
    // 96h covers three business dates even when the destination is on
    // yesterday's local calendar. One shared request per city per hour.
    const target = await this.resolveLocationTarget(location, signal);
    return parseQWeatherHourlyV1(await this.request(`/weather/v1/hourly/${target.lat.toFixed(2)}/${target.lon.toFixed(2)}`, { hours: "96", localTime: "false", lang }, signal));
  }
  async getAirQuality(location: WeatherLocationRef, kind: AirQualityKind, signal?: AbortSignal): Promise<AirQualityPayload> {
    // City coordinates only; no device GPS. Same authenticated dedicated host.
    const target = await this.resolveLocationTarget(location, signal);
    const raw = await this.request(`/airquality/v1/${kind}/${target.lat.toFixed(2)}/${target.lon.toFixed(2)}`, { lang: "zh" }, signal);
    try { return parseAirQuality(raw, kind); } catch (error) { throw normalizeParseError(error); }
  }

  // Compatibility wrappers routed exclusively to Weather v1 (no /v7/weather calls).
  async getNow(locationId: string, lang: WeatherLanguage, _unit: WeatherUnit, signal?: AbortSignal): Promise<ProviderResult<NormalizedWeatherNow>> {
    const target = await this.resolveLocationTarget(locationId, signal);
    return parseQWeatherCurrentV1(await this.request(`/weather/v1/current/${target.lat.toFixed(2)}/${target.lon.toFixed(2)}`, { localTime: "false", lang }, signal));
  }
  async getHourly(locationId: string, lang: WeatherLanguage, _unit: WeatherUnit, signal?: AbortSignal): Promise<ProviderResult<NormalizedWeatherHour[]>> {
    const target = await this.resolveLocationTarget(locationId, signal);
    return parseQWeatherHourlyV1(await this.request(`/weather/v1/hourly/${target.lat.toFixed(2)}/${target.lon.toFixed(2)}`, { hours: "96", localTime: "false", lang }, signal));
  }
  async getDaily(locationId: string, lang: WeatherLanguage, _unit: WeatherUnit, signal?: AbortSignal): Promise<ProviderResult<NormalizedWeatherDay[]>> {
    const target = await this.resolveLocationTarget(locationId, signal);
    return parseQWeatherDailyV1(await this.request(`/weather/v1/daily/${target.lat.toFixed(2)}/${target.lon.toFixed(2)}`, { days: "7", localTime: "false", lang }, signal), target.timezone);
  }

  private storeLocationTarget(locationId: string, target: LocationTarget) {
    if (!Number.isFinite(target.lat) || !Number.isFinite(target.lon)) return;
    if (this.locationCoords.has(locationId)) this.locationCoords.delete(locationId);
    while (this.locationCoords.size >= COORD_CACHE_MAX_ENTRIES) {
      const oldestKey = this.locationCoords.keys().next().value;
      if (oldestKey === undefined) break;
      this.locationCoords.delete(oldestKey);
    }
    this.locationCoords.set(locationId, { ...target, expiresAt: this.clock().getTime() + COORD_CACHE_TTL_MS });
  }

  private async resolveLocationTarget(locationOrId: string | WeatherLocationRef, signal?: AbortSignal): Promise<LocationTarget> {
    if (typeof locationOrId !== "string" && locationOrId.centroidLatitude !== undefined && locationOrId.centroidLongitude !== undefined) {
      const target = { lat: locationOrId.centroidLatitude, lon: locationOrId.centroidLongitude, timezone: locationOrId.timezone };
      if (!Number.isFinite(target.lat) || !Number.isFinite(target.lon)) throw new QWeatherProviderError("invalid_response");
      return target;
    }
    const locationId = typeof locationOrId === "string" ? locationOrId : locationOrId.locationId;
    const explicitTimezone = typeof locationOrId === "string" ? undefined : locationOrId.timezone;
    const cached = this.locationCoords.get(locationId);
    if (cached && cached.expiresAt > this.clock().getTime()) {
      return { lat: cached.lat, lon: cached.lon, timezone: explicitTimezone ?? cached.timezone };
    }
    let pending = this.locationInFlight.get(locationId);
    if (!pending) {
      pending = (async () => {
        const candidate = await this.getLocationById(locationId, signal);
        if (candidate.centroidLatitude === undefined || candidate.centroidLongitude === undefined) {
          throw new QWeatherProviderError("invalid_response");
        }
        const resolved = { lat: candidate.centroidLatitude, lon: candidate.centroidLongitude, timezone: candidate.timezone };
        this.storeLocationTarget(locationId, resolved);
        return resolved;
      })().finally(() => {
        this.locationInFlight.delete(locationId);
      });
      this.locationInFlight.set(locationId, pending);
    }
    const resolved = await pending;
    return { lat: resolved.lat, lon: resolved.lon, timezone: explicitTimezone ?? resolved.timezone };
  }

  private async geo(location: string, signal?: AbortSignal) {
    return parseQWeatherGeo(await this.request("/geo/v2/city/lookup", { location, number: "10", lang: "zh" }, signal));
  }

  private async request(path: string, query: Record<string, string>, callerSignal?: AbortSignal): Promise<unknown> {
    const url = new URL(path, this.host);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const onAbort = () => controller.abort();
    callerSignal?.addEventListener("abort", onAbort, { once: true });
    const started = performance.now();
    const endpoint = sanitizeEndpointLabel(path);
    let httpStatus: number | undefined;
    try {
      const response = await this.fetchImpl(url, {
        method: "GET",
        headers: { authorization: `Bearer ${await this.tokens.getToken()}`, accept: "application/json", "accept-encoding": "gzip" },
        redirect: "error",
        signal: controller.signal,
      });
      httpStatus = response.status;
      if (response.status === 401 || response.status === 403) throw new QWeatherProviderError("auth_failed");
      if (response.status === 429) throw new QWeatherProviderError("rate_limited", parseRetryAfter(response.headers.get("retry-after")));
      if (response.status >= 500) throw new QWeatherProviderError("upstream_unavailable");
      if (!response.ok) throw new QWeatherProviderError("invalid_response");
      let json: unknown;
      try { json = await response.json(); } catch { throw new QWeatherProviderError("invalid_response"); }
      this.emitDiagnostic({ scope: "qweather", endpoint, outcome: "ok", httpStatus, latencyMs: elapsedMs(started) });
      return json;
    } catch (error) {
      const mapped = error instanceof QWeatherProviderError
        ? error
        : (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError"))
          ? new QWeatherProviderError("timeout")
          : new QWeatherProviderError("upstream_unavailable");
      this.emitDiagnostic({
        scope: "qweather",
        endpoint,
        outcome: "error",
        ...(httpStatus === undefined ? {} : { httpStatus }),
        errorCode: mapped.code,
        latencyMs: elapsedMs(started),
      });
      throw mapped;
    } finally {
      clearTimeout(timeout);
      callerSignal?.removeEventListener("abort", onAbort);
    }
  }

  private emitDiagnostic(event: WeatherDiagnosticEvent) {
    if (!this.onDiagnostic) return;
    try { this.onDiagnostic(event); } catch { /* diagnostic hooks never break weather flows */ }
  }
}

const ReferSchema = z.object({ sources: z.array(z.string().trim().min(1).max(160)).max(16).nullable(), license: z.array(z.string().trim().min(1).max(160)).max(16).nullable() }).strict();
const GeoLocationSchema = z.object({ name: z.string().trim().min(1).max(120), id: z.string().trim().min(1).max(80), lat: z.string(), lon: z.string(), adm2: z.string().trim().max(80), adm1: z.string().trim().max(80), country: z.string().trim().max(80), tz: z.string(), utcOffset: z.string(), isDst: z.string(), type: z.string(), rank: z.string(), fxLink: z.string().url() }).strict();
const GeoSchema = z.object({ code: z.string(), location: z.array(GeoLocationSchema).max(20), refer: ReferSchema }).strict();

export function parseQWeatherGeo(input: unknown): GeoResult {
  try {
    const raw = GeoSchema.parse(input); assertSuccessCode(raw.code);
    return { locations: raw.location.map((item) => WeatherLocationCandidateSchema.parse({ locationId: item.id, displayName: item.name, timezone: item.tz, centroidLatitude: numeric(item.lat, -90, 90), centroidLongitude: numeric(item.lon, -180, 180), country: optionalText(item.country), adminArea: optionalText(item.adm1), parentCity: optionalText(item.adm2) })), ...attribution(raw.refer) };
  } catch (error) { throw normalizeParseError(error); }
}

const V1MetadataSchema = z.object({
  attributions: z.array(z.string().trim().min(1).max(160)).max(16),
});
const V1QuantitySchema = z.object({ value: z.number().finite(), unit: z.string() });
const V1ConditionSchema = z.object({ text: z.string().trim().min(1).max(80), code: z.string() });
const V1WindSchema = z.object({
  direction: z.object({
    degree: z.number().finite().nullish(),
    angle: z.number().finite().nullish(),
  }).nullish(),
  speed: V1QuantitySchema.nullish(),
  scale: z.union([z.number().finite(), z.string()]).nullish(),
});
const V1PrecipitationSchema = z.object({
  amount: V1QuantitySchema.nullish(),
  probability: z.number().finite().nullish(),
});

const V1CurrentSchema = z.object({
  metadata: V1MetadataSchema,
  validTime: z.string(),
  condition: V1ConditionSchema,
  temperature: V1QuantitySchema,
  feelsLike: V1QuantitySchema.nullish(),
  humidity: z.number().finite().nullish(),
  wind: V1WindSchema.nullish(),
  windGust: V1QuantitySchema.nullish(),
  precipitation: V1PrecipitationSchema.nullish(),
  pressure: V1QuantitySchema.nullish(),
  visibility: V1QuantitySchema.nullish(),
  cloudCover: z.number().finite().nullish(),
  uvIndex: z.number().finite().nullish(),
});

const V1HourSchema = z.object({
  forecastTime: z.string(),
  condition: V1ConditionSchema,
  temperature: V1QuantitySchema,
  feelsLike: V1QuantitySchema.nullish(),
  humidity: z.number().finite().nullish(),
  wind: V1WindSchema.nullish(),
  windGust: V1QuantitySchema.nullish(),
  precipitation: V1PrecipitationSchema.nullish(),
  cloudCover: z.number().finite().nullish(),
  uvIndex: z.number().finite().nullish(),
});
const V1HourlySchema = z.object({
  metadata: V1MetadataSchema,
  hours: z.array(V1HourSchema).min(1).max(168),
});

const V1DayPeriodSchema = z.object({
  condition: V1ConditionSchema,
});
const V1DaySchema = z.object({
  forecastStartTime: z.string(),
  forecastEndTime: z.string(),
  temperatureMax: V1QuantitySchema,
  temperatureMin: V1QuantitySchema,
  uvIndexMax: z.number().finite().nullish(),
  humidity: z.number().finite().nullish(),
  cloudCover: z.number().finite().nullish(),
  precipitation: V1PrecipitationSchema.nullish(),
  daytime: V1DayPeriodSchema,
  nighttime: V1DayPeriodSchema,
  astro: z.object({
    sunrise: z.string().nullish(),
    sunset: z.string().nullish(),
  }).nullish(),
});
const V1DailySchema = z.object({
  metadata: V1MetadataSchema,
  days: z.array(V1DaySchema).min(1).max(30),
});

export function parseQWeatherCurrentV1(input: unknown): ProviderResult<NormalizedWeatherNow> {
  try {
    const raw = V1CurrentSchema.parse(input);
    assertWeatherCode(raw.condition.code);
    const data = NormalizedWeatherNowSchema.parse({
      observedAt: parseIsoWithOffset(raw.validTime),
      providerTimestampUnknown: true,
      sourceVersion: "v1",
      temperatureC: celsius(raw.temperature, true),
      feelsLikeC: celsius(raw.feelsLike, false),
      weatherCode: raw.condition.code,
      weatherText: raw.condition.text,
      windDirectionDeg: windDirectionDeg(raw.wind),
      windScale: windScale(raw.wind),
      windSpeedKph: speedKph(raw.wind?.speed),
      windGustKph: speedKph(raw.windGust),
      humidity: fractionPercent(raw.humidity),
      precipitationMm: millimeters(raw.precipitation?.amount),
      pressureHpa: hectopascals(raw.pressure),
      visibilityKm: visibilityKm(raw.visibility),
      cloudCover: fractionPercent(raw.cloudCover),
      uvIndex: raw.uvIndex == null ? undefined : raw.uvIndex,
    });
    return { data, updatedAt: UNKNOWN_PROVIDER_TIMESTAMP_SENTINEL, sources: raw.metadata.attributions, license: [] };
  } catch (error) { throw normalizeParseError(error); }
}

export function parseQWeatherHourlyV1(input: unknown): ProviderResult<NormalizedWeatherHour[]> {
  try {
    const raw = V1HourlySchema.parse(input);
    const data = raw.hours.map((h) => {
      assertWeatherCode(h.condition.code);
      return NormalizedWeatherHourSchema.parse({
        time: parseIsoWithOffset(h.forecastTime),
        providerTimestampUnknown: true,
        sourceVersion: "v1",
        temperatureC: celsius(h.temperature, true),
        feelsLikeC: celsius(h.feelsLike, false),
        weatherCode: h.condition.code,
        weatherText: h.condition.text,
        humidity: fractionPercent(h.humidity),
        rainProbability: fractionPercent(h.precipitation?.probability),
        precipitationMm: millimeters(h.precipitation?.amount),
        windSpeedKph: speedKph(h.wind?.speed),
        windGustKph: speedKph(h.windGust),
        windScale: windScale(h.wind),
        windDirectionDeg: windDirectionDeg(h.wind),
        cloudCover: fractionPercent(h.cloudCover),
        uvIndex: h.uvIndex == null ? undefined : h.uvIndex,
      });
    });
    return { data, updatedAt: UNKNOWN_PROVIDER_TIMESTAMP_SENTINEL, sources: raw.metadata.attributions, license: [] };
  } catch (error) { throw normalizeParseError(error); }
}

export function parseQWeatherDailyV1(input: unknown, targetTimezone: string): ProviderResult<NormalizedWeatherDay[]> {
  try {
    const tz = TimeZoneSchema.parse(targetTimezone);
    const raw = V1DailySchema.parse(input);
    const seenDates = new Set<string>();
    const data = raw.days.map((d) => {
      const startIso = parseIsoWithOffset(d.forecastStartTime);
      const endIso = parseIsoWithOffset(d.forecastEndTime);
      const startMs = Date.parse(startIso);
      const endMs = Date.parse(endIso);
      if (endMs <= startMs || endMs - startMs > 26 * 3600_000) throw new QWeatherProviderError("invalid_response");
      const date = localDate(new Date(startMs), tz);
      const endDate = localDate(new Date(endMs - 1), tz);
      if (date !== endDate || seenDates.has(date)) throw new QWeatherProviderError("invalid_response");
      seenDates.add(date);
      assertWeatherCode(d.daytime.condition.code);
      assertWeatherCode(d.nighttime.condition.code);
      // Only map top-level calendar-day precipitation/humidity/cloudCover.
      // Never sum daytime + nighttime because nighttime spans into the next day.
      return NormalizedWeatherDaySchema.parse({
        date,
        providerTimestampUnknown: true,
        sourceVersion: "v1",
        temperatureMinC: celsius(d.temperatureMin, true),
        temperatureMaxC: celsius(d.temperatureMax, true),
        dayWeatherCode: d.daytime.condition.code,
        dayWeatherText: d.daytime.condition.text,
        nightWeatherCode: d.nighttime.condition.code,
        nightWeatherText: d.nighttime.condition.text,
        precipitationMm: millimeters(d.precipitation?.amount),
        humidity: fractionPercent(d.humidity),
        uvIndex: d.uvIndexMax == null ? undefined : d.uvIndexMax,
        cloudCover: fractionPercent(d.cloudCover),
        sunrise: astroClockTime(d.astro?.sunrise, tz, date),
        sunset: astroClockTime(d.astro?.sunset, tz, date),
      });
    });
    return { data, updatedAt: UNKNOWN_PROVIDER_TIMESTAMP_SENTINEL, sources: raw.metadata.attributions, license: [] };
  } catch (error) { throw normalizeParseError(error); }
}

function parseIsoWithOffset(value: string): string {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
    throw new QWeatherProviderError("invalid_response");
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw new QWeatherProviderError("invalid_response");
  return new Date(ms).toISOString();
}
function roundClean(value: number): number {
  const n = Number(value.toFixed(4));
  return Object.is(n, -0) ? 0 : n;
}
function celsius(item: z.infer<typeof V1QuantitySchema> | null | undefined, required: true): number;
function celsius(item: z.infer<typeof V1QuantitySchema> | null | undefined, required: false): number | undefined;
function celsius(item: z.infer<typeof V1QuantitySchema> | null | undefined, required: boolean): number | undefined {
  if (item == null) {
    if (required) throw new QWeatherProviderError("invalid_response");
    return undefined;
  }
  const unit = item.unit.trim().toLowerCase();
  if (unit !== "°c" && unit !== "c") throw new QWeatherProviderError("invalid_response");
  return roundClean(item.value);
}
function speedKph(item: z.infer<typeof V1QuantitySchema> | null | undefined): number | undefined {
  if (item == null) return undefined;
  const unit = item.unit.trim().toLowerCase();
  if (unit === "m/s") return roundClean(item.value * 3.6);
  if (unit === "km/h" || unit === "kph") return roundClean(item.value);
  throw new QWeatherProviderError("invalid_response");
}
function visibilityKm(item: z.infer<typeof V1QuantitySchema> | null | undefined): number | undefined {
  if (item == null) return undefined;
  const unit = item.unit.trim().toLowerCase();
  if (unit === "m") return roundClean(item.value / 1000);
  if (unit === "km") return roundClean(item.value);
  throw new QWeatherProviderError("invalid_response");
}
function millimeters(item: z.infer<typeof V1QuantitySchema> | null | undefined): number | undefined {
  if (item == null) return undefined;
  const unit = item.unit.trim().toLowerCase();
  if (unit !== "mm") throw new QWeatherProviderError("invalid_response");
  return roundClean(item.value);
}
function hectopascals(item: z.infer<typeof V1QuantitySchema> | null | undefined): number | undefined {
  if (item == null) return undefined;
  const unit = item.unit.trim().toLowerCase();
  if (unit === "hpa") return roundClean(item.value);
  if (unit === "pa") return roundClean(item.value / 100);
  throw new QWeatherProviderError("invalid_response");
}
function fractionPercent(value: number | null | undefined): number | undefined {
  if (value == null) return undefined;
  if (value < 0 || value > 1) throw new QWeatherProviderError("invalid_response");
  return roundClean(value * 100);
}
function windDirectionDeg(wind: z.infer<typeof V1WindSchema> | null | undefined): number | undefined {
  const deg = wind?.direction?.degree ?? wind?.direction?.angle;
  if (deg == null || deg < 0 || deg > 360) return undefined;
  return roundClean(deg);
}
function windScale(wind: z.infer<typeof V1WindSchema> | null | undefined): string | undefined {
  const scale = wind?.scale;
  if (scale == null) return undefined;
  if (typeof scale === "number") {
    if (!Number.isFinite(scale) || scale < 0 || scale > 17) throw new QWeatherProviderError("invalid_response");
    return String(scale);
  }
  const trimmed = scale.trim();
  return trimmed ? trimmed : undefined;
}
function astroClockTime(raw: string | null | undefined, tz: string, expectedDate: string): string | undefined {
  if (raw == null || raw.trim() === "") return undefined;
  const iso = parseIsoWithOffset(raw);
  const dt = new Date(iso);
  if (localDate(dt, tz) !== expectedDate) return undefined;
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(dt);
}
function localDate(value: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(value);
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}
function sanitizeEndpointLabel(path: string): string {
  if (path.startsWith("/weather/v1/current/")) return "/weather/v1/current";
  if (path.startsWith("/weather/v1/daily/")) return "/weather/v1/daily";
  if (path.startsWith("/weather/v1/hourly/")) return "/weather/v1/hourly";
  if (path.startsWith("/airquality/v1/")) return "/airquality/v1";
  if (path.startsWith("/geo/v2/city/lookup")) return "/geo/v2/city/lookup";
  return "/other";
}
function elapsedMs(started: number): number {
  return Math.round((performance.now() - started) * 10) / 10;
}

function validateDedicatedHost(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new QWeatherProviderError("unconfigured"); }
  const forbidden = new Set(["devapi.qweather.com", "geoapi.qweather.com"]);
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.pathname !== "/" || url.search || url.hash || !url.hostname.endsWith(".qweatherapi.com") || forbidden.has(url.hostname)) throw new QWeatherProviderError("unconfigured");
  return url;
}
function encode(value: object) { return Buffer.from(JSON.stringify(value)).toString("base64url"); }
function numeric(value: string, min: number, max: number) { if (!/^-?(?:\d+|\d+\.\d+)$/.test(value)) throw new QWeatherProviderError("invalid_response"); const number = Number(value); if (!Number.isFinite(number) || number < min || number > max) throw new QWeatherProviderError("invalid_response"); return number; }
function optionalText(value: string | null | undefined) { const trimmed = value?.trim(); return trimmed ? trimmed : undefined; }
function assertWeatherCode(code: string) { if (!/^\d{3}$/.test(code)) throw new QWeatherProviderError("invalid_response"); }
function assertSuccessCode(code: string) { if (code === "200") return; if (code === "401" || code === "403") throw new QWeatherProviderError("auth_failed"); if (code === "429") throw new QWeatherProviderError("rate_limited"); if (/^5\d\d$/.test(code)) throw new QWeatherProviderError("upstream_unavailable"); throw new QWeatherProviderError("invalid_response"); }
function attribution(refer: z.infer<typeof ReferSchema>) { return { sources: refer.sources ?? [], license: refer.license ?? [] }; }
function normalizeParseError(error: unknown) { return error instanceof QWeatherProviderError ? error : new QWeatherProviderError("invalid_response"); }
function parseRetryAfter(value: string | null) { if (!value) return 60; const seconds = Number(value); if (Number.isFinite(seconds)) return Math.min(300, Math.max(30, Math.ceil(seconds))); const date = Date.parse(value); if (!Number.isFinite(date)) return 60; return Math.min(300, Math.max(30, Math.ceil((date - Date.now()) / 1000))); }

type WeatherEnvironment = Record<string, string | undefined>;

export function qweatherOptionsFromEnv(env: WeatherEnvironment = process.env): QWeatherProviderOptions {
  const enabled = env.QWEATHER_ENABLED === "true";
  if (!enabled) throw new QWeatherProviderError("disabled");
  const apiHost = env.QWEATHER_API_HOST;
  const projectId = env.QWEATHER_PROJECT_ID;
  const credentialId = env.QWEATHER_CREDENTIAL_ID;
  const privateKeyFile = env.QWEATHER_PRIVATE_KEY_FILE;
  if (!apiHost || !projectId || !credentialId || !privateKeyFile) throw new QWeatherProviderError("unconfigured");
  return { enabled, apiHost, projectId, credentialId, privateKeyFile, timeoutMs: Number(env.QWEATHER_TIMEOUT_MS ?? 5000) };
}

export function createQWeatherProviderFromEnv(env: WeatherEnvironment = process.env): QWeatherProviderLike {
  try { return new QWeatherProvider(qweatherOptionsFromEnv(env)); }
  catch (error) { return new UnavailableQWeatherProvider(error instanceof QWeatherProviderError && error.code === "disabled" ? "disabled" : "unconfigured"); }
}
