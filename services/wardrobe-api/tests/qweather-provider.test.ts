import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createQWeatherProviderFromEnv,
  parseQWeatherCurrentV1,
  parseQWeatherDailyV1,
  parseQWeatherGeo,
  parseQWeatherHourlyV1,
  QWeatherProvider,
  QWeatherProviderError,
  QWeatherTokenManager,
  UnavailableQWeatherProvider,
  UNKNOWN_PROVIDER_TIMESTAMP_SENTINEL,
  type WeatherDiagnosticEvent,
} from "../src/weather/qweather-provider.js";
import { CURRENT_V1_SUCCESS, DAILY_V1_SUCCESS, GEO_SUCCESS, HOURLY_V1_SUCCESS, SHANGHAI_LOCATION } from "./fixtures/weather/qweather.js";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const privateKeyPem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();

describe("QWeather Ed25519 JWT", () => {
  it("uses only alg/kid and sub/iat/exp and verifies Ed25519", async () => {
    const clock = () => new Date("2026-07-14T12:00:30.000Z");
    const tokens = new QWeatherTokenManager({ credentialId: "credential-1", projectId: "project-1", privateKeyPem, clock, ttlSeconds: 900, refreshBeforeSeconds: 120 });
    const token = await tokens.getToken();
    const [header, payload, signature] = token.split(".");
    expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({ alg: "EdDSA", kid: "credential-1" });
    expect(JSON.parse(Buffer.from(payload!, "base64url").toString())).toEqual({ sub: "project-1", iat: 1784030400, exp: 1784031330 });
    expect(verify(null, Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature!, "base64url"))).toBe(true);
  });

  it("caches before the boundary and rotates early", async () => {
    let now = new Date("2026-07-14T12:00:00.000Z");
    const tokens = new QWeatherTokenManager({ credentialId: "credential-1", projectId: "project-1", privateKeyPem, clock: () => now, ttlSeconds: 900, refreshBeforeSeconds: 120 });
    const first = await tokens.getToken();
    now = new Date("2026-07-14T12:12:59.000Z"); expect(await tokens.getToken()).toBe(first);
    now = new Date("2026-07-14T12:13:00.000Z"); expect(await tokens.getToken()).not.toBe(first);
  });
});

describe("QWeather GeoAPI and Weather v1 strict decoders", () => {
  it("parses fuzzy GeoAPI and authoritative LocationID data", () => {
    expect(parseQWeatherGeo(GEO_SUCCESS).locations[0]).toMatchObject({ locationId: "101020100", displayName: "上海", timezone: "Asia/Shanghai" });
  });

  it("decodes current v1 units, zero values, negative temps, visibility m->km and 3-digit codes", () => {
    const parsed = parseQWeatherCurrentV1(CURRENT_V1_SUCCESS);
    expect(parsed.updatedAt).toBe(UNKNOWN_PROVIDER_TIMESTAMP_SENTINEL);
    expect(parsed.sources).toEqual(["https://developer.qweather.com/attribution.html"]);
    expect(parsed.data).toMatchObject({
      observedAt: "2026-07-14T11:54:00.000Z",
      providerTimestampUnknown: true,
      sourceVersion: "v1",
      temperatureC: 31.2,
      feelsLikeC: 34.8,
      weatherCode: "101",
      weatherText: "多云",
      windDirectionDeg: 135,
      windScale: "2",
      windSpeedKph: 9,
      windGustKph: 18,
      humidity: 68,
      precipitationMm: 0,
      pressureHpa: 1004.5,
      visibilityKm: 29.02,
      cloudCover: 74,
      uvIndex: 3,
    });

    const edge = parseQWeatherCurrentV1({
      ...CURRENT_V1_SUCCESS,
      temperature: { value: 0, unit: "c" },
      feelsLike: { value: -5.4, unit: "°C" },
      humidity: 0,
      cloudCover: 0,
      wind: { direction: { degree: 0 }, speed: { value: 12, unit: "km/h" }, scale: 0 },
      visibility: { value: 10, unit: "km" },
      condition: { text: "未知", code: "999" },
      uvIndex: 0,
    });
    expect(edge.data).toMatchObject({
      temperatureC: 0,
      feelsLikeC: -5.4,
      humidity: 0,
      cloudCover: 0,
      windDirectionDeg: 0,
      windSpeedKph: 12,
      windScale: "0",
      visibilityKm: 10,
      weatherCode: "999",
      uvIndex: 0,
    });

    expect(parseQWeatherCurrentV1({ ...CURRENT_V1_SUCCESS, condition: { text: "新现象", code: "916" } }).data.weatherCode).toBe("916");
    expect(() => parseQWeatherCurrentV1({ ...CURRENT_V1_SUCCESS, temperature: { value: 70, unit: "°F" } })).toThrow(QWeatherProviderError);
    expect(() => parseQWeatherCurrentV1({ ...CURRENT_V1_SUCCESS, wind: { speed: { value: 10, unit: "mph" } } })).toThrow(QWeatherProviderError);
    expect(() => parseQWeatherCurrentV1({ ...CURRENT_V1_SUCCESS, validTime: "2026-07-14T11:54" })).toThrow(QWeatherProviderError);
    expect(() => parseQWeatherCurrentV1({ ...CURRENT_V1_SUCCESS, condition: { text: "坏码", code: "abc" } })).toThrow(QWeatherProviderError);
  });

  it("decodes hourly v1 with sourceVersion, zero preservation and unit checks", () => {
    const result = parseQWeatherHourlyV1(HOURLY_V1_SUCCESS);
    expect(result.updatedAt).toBe(UNKNOWN_PROVIDER_TIMESTAMP_SENTINEL);
    expect(result.sources).toEqual(["https://developer.qweather.com/attribution.html"]);
    expect(result.data[0]).toMatchObject({
      time: "2026-12-25T01:00:00.000Z",
      temperatureC: 8.4,
      feelsLikeC: 2.9,
      humidity: 42,
      windSpeedKph: 14.4,
      windDirectionDeg: 123,
      windGustKph: 28.8,
      precipitationMm: 0.12,
      rainProbability: 31,
      uvIndex: 2,
      providerTimestampUnknown: true,
      sourceVersion: "v1",
    });
    expect(result.data[1]).toMatchObject({
      temperatureC: 0,
      feelsLikeC: -2.5,
      humidity: 0,
      windDirectionDeg: 0,
      windSpeedKph: 0,
      windScale: "0",
      precipitationMm: 0,
      rainProbability: 0,
      cloudCover: 0,
      uvIndex: 0,
      sourceVersion: "v1",
    });
    expect(parseQWeatherHourlyV1({ ...HOURLY_V1_SUCCESS, hours: [{ ...HOURLY_V1_SUCCESS.hours[0], feelsLike: null }] }).data[0]!.feelsLikeC).toBeUndefined();
    expect(() => parseQWeatherHourlyV1({ ...HOURLY_V1_SUCCESS, hours: [{ ...HOURLY_V1_SUCCESS.hours[0], forecastTime: "2026-12-25T01:00" }] })).toThrow(QWeatherProviderError);
    expect(() => parseQWeatherHourlyV1({ ...HOURLY_V1_SUCCESS, hours: [{ ...HOURLY_V1_SUCCESS.hours[0], temperature: { value: 50, unit: "°F" } }] })).toThrow(QWeatherProviderError);
  });

  it("decodes daily v1 in destination timezone, handles polar null astro, DST 23h/25h, and never sums day+night precip", () => {
    const shanghai = parseQWeatherDailyV1(DAILY_V1_SUCCESS, "Asia/Shanghai");
    expect(shanghai.updatedAt).toBe(UNKNOWN_PROVIDER_TIMESTAMP_SENTINEL);
    expect(shanghai.data).toHaveLength(2);
    expect(shanghai.data[0]).toMatchObject({
      date: "2026-07-14",
      providerTimestampUnknown: true,
      sourceVersion: "v1",
      temperatureMinC: 27,
      temperatureMaxC: 34,
      dayWeatherCode: "101",
      dayWeatherText: "多云",
      nightWeatherCode: "305",
      nightWeatherText: "小雨",
      precipitationMm: 1.2,
      humidity: 72,
      cloudCover: 60,
      uvIndex: 8,
      sunrise: "05:00",
      sunset: "18:59",
    });
    expect(shanghai.data[1]).toMatchObject({
      date: "2026-07-15",
      sunrise: undefined,
      sunset: undefined,
      precipitationMm: undefined,
      humidity: undefined,
      cloudCover: undefined,
    });

    // NYC spring-forward (23h) and fall-back (25h) calendar days in UTC.
    const nyc = parseQWeatherDailyV1({
      metadata: { attributions: ["https://developer.qweather.com/attribution.html"] },
      days: [
        {
          forecastStartTime: "2026-03-08T05:00Z",
          forecastEndTime: "2026-03-09T04:00Z",
          temperatureMin: { value: 2, unit: "°C" },
          temperatureMax: { value: 11, unit: "°C" },
          daytime: { condition: { code: "100", text: "晴" } },
          nighttime: { condition: { code: "150", text: "晴" } },
          astro: { sunrise: "2026-03-08T11:18Z", sunset: "2026-03-08T22:55Z" },
        },
        {
          forecastStartTime: "2026-11-01T04:00Z",
          forecastEndTime: "2026-11-02T05:00Z",
          temperatureMin: { value: 5, unit: "°C" },
          temperatureMax: { value: 14, unit: "°C" },
          daytime: { condition: { code: "101", text: "多云" } },
          nighttime: { condition: { code: "151", text: "多云" } },
          astro: { sunrise: "2026-11-01T11:26Z", sunset: "2026-11-01T21:53Z" },
        },
      ],
    }, "America/New_York");
    expect(nyc.data[0]).toMatchObject({ date: "2026-03-08", sunrise: "07:18", sunset: "18:55" });
    expect(nyc.data[1]).toMatchObject({ date: "2026-11-01", sunrise: "06:26", sunset: "16:53" });

    expect(() => parseQWeatherDailyV1(DAILY_V1_SUCCESS, "America/New_York")).toThrow(QWeatherProviderError);
    expect(() => parseQWeatherDailyV1({
      ...DAILY_V1_SUCCESS,
      days: [{ ...DAILY_V1_SUCCESS.days[0], temperatureMin: { value: 35, unit: "°C" }, temperatureMax: { value: 30, unit: "°C" } }],
    }, "Asia/Shanghai")).toThrow(QWeatherProviderError);
    expect(() => parseQWeatherDailyV1({
      ...DAILY_V1_SUCCESS,
      days: [DAILY_V1_SUCCESS.days[0], DAILY_V1_SUCCESS.days[0]],
    }, "Asia/Shanghai")).toThrow(QWeatherProviderError);
  });
});

describe("QWeather Weather v1 routing, coalescing and controlled errors", () => {
  it("routes current, daily, hourly and legacy compatibility methods exclusively to /weather/v1 without unit=m", async () => {
    const calls: URL[] = [];
    const diagnostics: WeatherDiagnosticEvent[] = [];
    const f = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      calls.push(url);
      if (url.pathname.startsWith("/weather/v1/current/")) return new Response(JSON.stringify(CURRENT_V1_SUCCESS));
      if (url.pathname.startsWith("/weather/v1/daily/")) return new Response(JSON.stringify(DAILY_V1_SUCCESS));
      if (url.pathname.startsWith("/weather/v1/hourly/")) return new Response(JSON.stringify(HOURLY_V1_SUCCESS));
      if (url.pathname === "/geo/v2/city/lookup") return new Response(JSON.stringify(GEO_SUCCESS));
      return new Response("{}", { status: 404 });
    });
    const p = new QWeatherProvider({
      enabled: true,
      apiHost: "https://dedicated.qweatherapi.com",
      projectId: "secret-project",
      credentialId: "secret-cred",
      privateKeyPem,
      fetchImpl: f as typeof fetch,
      onDiagnostic: (event) => diagnostics.push(event),
    });

    await p.getCurrent(SHANGHAI_LOCATION, "zh");
    await p.getDailyV1(SHANGHAI_LOCATION, "zh");
    await p.getHourlyDetailed(SHANGHAI_LOCATION, "zh", "m");
    await p.getNow("101020100", "zh", "m");
    await p.getDaily("101020100", "zh", "m");
    await p.getHourly("101020100", "zh", "m");

    const weatherUrls = calls.filter((u) => u.pathname.startsWith("/weather/"));
    expect(weatherUrls.map((u) => u.pathname)).toEqual([
      "/weather/v1/current/31.23/121.47",
      "/weather/v1/daily/31.23/121.47",
      "/weather/v1/hourly/31.23/121.47",
      "/weather/v1/current/31.23/121.47",
      "/weather/v1/daily/31.23/121.47",
      "/weather/v1/hourly/31.23/121.47",
    ]);
    for (const u of weatherUrls) {
      expect(u.pathname.startsWith("/v7/weather")).toBe(false);
      expect(u.searchParams.has("unit")).toBe(false);
      expect(u.searchParams.get("localTime")).toBe("false");
    }
    expect(weatherUrls[1]!.searchParams.get("days")).toBe("7");
    expect(weatherUrls[2]!.searchParams.get("hours")).toBe("96");

    const serialized = JSON.stringify(diagnostics);
    expect(serialized).not.toContain("secret-project");
    expect(serialized).not.toContain("secret-cred");
    expect(serialized).not.toContain("31.23");
    expect(serialized).not.toContain("BEGIN PRIVATE KEY");
    expect(diagnostics.every((d) => d.scope === "qweather" && d.outcome === "ok")).toBe(true);
  });

  it("coalesces concurrent Geo lookup to one request when coordinates are absent", async () => {
    let geoCalls = 0;
    const f = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      if (url.pathname === "/geo/v2/city/lookup") {
        geoCalls += 1;
        await new Promise((r) => setTimeout(r, 10));
        return new Response(JSON.stringify(GEO_SUCCESS));
      }
      if (url.pathname.startsWith("/weather/v1/current/")) return new Response(JSON.stringify(CURRENT_V1_SUCCESS));
      if (url.pathname.startsWith("/weather/v1/daily/")) return new Response(JSON.stringify(DAILY_V1_SUCCESS));
      if (url.pathname.startsWith("/weather/v1/hourly/")) return new Response(JSON.stringify(HOURLY_V1_SUCCESS));
      return new Response("{}", { status: 404 });
    });
    const p = new QWeatherProvider({ enabled: true, apiHost: "https://dedicated.qweatherapi.com", projectId: "p", credentialId: "c", privateKeyPem, fetchImpl: f as typeof fetch });
    const coordless = { locationId: "101020100", displayName: "上海", timezone: "Asia/Shanghai" };
    await Promise.all([
      p.getCurrent(coordless, "zh"),
      p.getDailyV1(coordless, "zh"),
      p.getHourlyDetailed(coordless, "zh", "m"),
    ]);
    expect(geoCalls).toBe(1);
    // Subsequent call reuses cached coords in memory.
    await p.getCurrent(coordless, "zh");
    expect(geoCalls).toBe(1);
  });

  it("fails closed without production config and never falls back to a fixture", async () => {
    const disabled = createQWeatherProviderFromEnv({ QWEATHER_ENABLED: "false" });
    const unconfigured = createQWeatherProviderFromEnv({ QWEATHER_ENABLED: "true" });
    expect(disabled).toBeInstanceOf(UnavailableQWeatherProvider);
    expect(unconfigured).toBeInstanceOf(UnavailableQWeatherProvider);
    await expect(disabled.searchLocations("上海")).rejects.toMatchObject({ code: "disabled" });
    await expect(unconfigured.searchLocations("上海")).rejects.toMatchObject({ code: "unconfigured" });
    await expect(disabled.getCurrent?.(SHANGHAI_LOCATION, "zh")).rejects.toMatchObject({ code: "disabled" });
    const missingFile = new QWeatherProvider({ enabled: true, apiHost: "https://dedicated.qweatherapi.com", projectId: "p", credentialId: "c", privateKeyFile: "/definitely/missing/qweather.pem", fetchImpl: vi.fn() });
    await expect(missingFile.searchLocations("上海")).rejects.toMatchObject({ code: "unconfigured" });
  });

  it.each([[401, "auth_failed"], [403, "auth_failed"], [429, "rate_limited"], [500, "upstream_unavailable"]] as const)("maps HTTP %s", async (status, code) => {
    const provider = new QWeatherProvider({
      enabled: true,
      apiHost: "https://dedicated.qweatherapi.com",
      projectId: "p",
      credentialId: "c",
      privateKeyPem,
      fetchImpl: vi.fn(async () => new Response("{}", { status, headers: status === 429 ? { "retry-after": "90" } : {} })),
    });
    const expected = status === 429 ? { code, retryAfterSeconds: 90 } : { code };
    await expect(provider.getCurrent(SHANGHAI_LOCATION, "zh")).rejects.toMatchObject(expected);
  });

  it("maps timeout and malformed JSON without leaking secrets", async () => {
    const diagnostics: WeatherDiagnosticEvent[] = [];
    const timeoutFetch: typeof fetch = vi.fn(async (_url, init) => new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))) as typeof fetch;
    const timeout = new QWeatherProvider({ enabled: true, apiHost: "https://dedicated.qweatherapi.com", projectId: "p", credentialId: "c", privateKeyPem, timeoutMs: 1, fetchImpl: timeoutFetch, onDiagnostic: (e) => diagnostics.push(e) });
    await expect(timeout.getCurrent(SHANGHAI_LOCATION, "zh")).rejects.toMatchObject({ code: "timeout" });
    const malformed = new QWeatherProvider({ enabled: true, apiHost: "https://dedicated.qweatherapi.com", projectId: "p", credentialId: "c", privateKeyPem, fetchImpl: vi.fn(async () => new Response("not-json", { status: 200 })), onDiagnostic: (e) => diagnostics.push(e) });
    await expect(malformed.getCurrent(SHANGHAI_LOCATION, "zh")).rejects.toMatchObject({ code: "invalid_response" });
    await expect(malformed.getCurrent(SHANGHAI_LOCATION, "zh")).rejects.not.toThrow(privateKeyPem);
    expect(diagnostics.map((d) => d.errorCode)).toEqual(["timeout", "invalid_response", "invalid_response"]);
  });

  it.each(["http://dedicated.qweatherapi.com", "https://devapi.qweather.com", "https://geoapi.qweather.com", "https://dedicated.qweatherapi.com/path"])("rejects unsafe host %s", (apiHost) => {
    expect(() => new QWeatherProvider({ enabled: true, apiHost, projectId: "p", credentialId: "c", privateKeyPem })).toThrow();
  });
});
