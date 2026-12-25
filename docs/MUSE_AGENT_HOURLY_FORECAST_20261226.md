# Wardora QWeather Weather v1 reference (current / daily / hourly)

> **Status note**: Active Weather v1 contract (`getToday({date?, includeWeatherDetail?: boolean})`). All three weather endpoints (`current`, `daily`, `hourly`) run exclusively on QWeather Weather v1 (`/weather/v1/{current,daily,hourly}/{lat}/{lon}`) with zero `/v7/weather/*` production dependency. GeoAPI remains `/geo/v2/city/lookup` and AirQuality remains `/airquality/v1/{current,daily}/{lat}/{lon}`. Business rules live in `skills/wardora/playbooks/weather-location.md`.
All timestamps and model values are actual provider evidence or explicitly unknown.

## Provider / cost
Official Weather v1 documentation:
- https://dev.qweather.com/docs/api/weather/weather-current/
- https://dev.qweather.com/docs/api/weather/weather-daily-forecast/
- https://dev.qweather.com/docs/api/weather/weather-hourly-forecast/
- https://dev.qweather.com/docs/deprecated/
- https://dev.qweather.com/docs/best-practices/cache/

All weather endpoints (`current`, `daily` `days=7`, `hourly` `hours=96`) use
`localTime=false`, `lang`, no legacy `unit=m`, dedicated `*.qweatherapi.com`
host, and existing Ed25519 JWT. Missing city coordinates trigger at most one
coalesced `/geo/v2/city/lookup` call cached in memory (TTL 6h, max 256 entries);
no device GPS. Normalized DTOs are tagged with `sourceVersion: "v1"` so legacy
v7 rows in `weather_cache` are ignored for freshness and refreshed single-flight
without any DB schema migration. Existing cache TTLs remain 20m (`now`), 1h
(`hourly`), 3h (`daily`), with negative-cache backoff for transient and
auth/schema/config errors across all three endpoints. No permanent `/v7/weather`
fallback.

Weather v1 metadata exposes `attributions` and `tag`, without a model
publication timestamp. Cache DB compatibility uses the internal
`1970-01-01T00:00:00.000Z` sentinel plus `providerTimestampUnknown: true` on
normalized DTOs; that sentinel is NEVER exposed to APIs, recommendations, or UI.
`overview-service` keeps valid v1 responses `availabilityReason: "available"`
with `weatherTimestampSource: "fetched"` and `weatherUpdatedAt = fetchedAt`,
while `endpointFreshness[].providerUpdatedAt`, `forecast.updatedAt`,
`forecast.currentUpdatedAt`, `weather.updatedAt`, and
`weatherDetail.hourlyUpdatedAt` are omitted unless a genuine upstream model
timestamp exists. Real `observedAt` (`validTime`), `fetchedAt`,
`currentFetchedAt`, `currentObservedAt`, and `hourlyFetchedAt` are always
preserved. Every layer must display the actual supplied attribution statements
and links (`sources` contains v1 `metadata.attributions`) alongside weather
values.

## getToday
`getToday({date?,includeWeatherDetail?:boolean})` (date is existing
Asia/Shanghai wardrobe date). Existing plans, syncVersion and weather response
remain. Today's three cards independently resolve travel > temporary > home >
default. No current temp for other business dates. Actual destination timezone
is used for matching weather timestamps. Future cards may add:

```ts
feelsLikeRange?: {
 minC:number;maxC:number;
 fromLocalTime:"07:00";throughLocalTime:"19:00";sampleCount:13;
 updatedAt?:string;fetchedAt:string;stale:boolean;
 attribution:{label:string;url:string;sources:string[];license:string[]}
}
```

Only if all 13 distinct local whole-hour points 07 through 19 inclusive have
actual feelsLikeC. No estimated range from daily temperature, observation,
missing-hour interpolation, or past predictions. Card attribution includes
the hourly attribution whenever the range is shown. No range on actual business
today; actual observed feelsLikeC is separately available in weather and
forecast.currentFeelsLikeC where supplied.

Opt-in `weatherDetail` only:
```ts
{
 date:string;city:string|null;locationId:string|null;timezone:string|null;
 availabilityReason:"available"|"locationless"|"forecast_out_of_range"|"provider_unavailable"|"insufficient_evidence";
 hours:Array<{time:string;localTime:string;tempC:number;feelsLikeC?:number;
 condition:string;weatherCode:string;precipitationProbability?:number;
 precipitationMm?:number;windSpeedKph?:number;windGustKph?:number;
 windDirectionDeg?:number;windScale?:string;humidity?:number;uvIndex?:number}>;
 daily?:{sunrise?:string;sunset?:string;uvIndex?:number;precipitationMm?:number;
 minC:number;maxC:number;dayCondition:string;nightCondition:string;
 updatedAt?:string;fetchedAt?:string;stale?:boolean;attribution?:Attribution};
 hourlyUpdatedAt?:string;hourlyFetchedAt?:string;hourlyStale?:boolean;
 attribution:Attribution|null;
}
```

time ISO in provider UTC; localTime is destination-local HH:mm, date is selected
date. Only future/equal timestamps for selected city/date are returned (today
only remaining predictions, not historical observations). Local DST hour gaps
or repeats are not manufactured; no range if one target slot ambiguous.
PrecipitationProbability is percent; precipitationMm hourly accumulated mm;
daily mm is its distinct daily accumulation. Wind km/h; humidity percent.
UI must preserve missing values rather than 0, show stale/cache fetched time
honestly and preserve full visible attribution. Future `weather` stays null;
daily forecast and hourly detail are separate actual evidence. v1 unit mismatches
do not become guessed Celsius, wind, precipitation or other figures.
