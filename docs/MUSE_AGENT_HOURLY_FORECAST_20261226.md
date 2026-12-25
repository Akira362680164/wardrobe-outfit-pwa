# Wardora real hourly forecast candidate (2026-12-26)

No deployment, credential changes, data migration, new jobs or user writes.
The existing 39 tools remain. Only getToday gains optional includeWeatherDetail:boolean.
All timestamps and model values are actual provider evidence or explicitly unknown.

## Provider / cost
Official current hourly documentation:
- https://dev.qweather.com/docs/api/weather/weather-hourly-forecast/
- https://dev.qweather.com/docs/deprecated/
- https://dev.qweather.com/docs/best-practices/cache/

QWeather documented v1 hourly offers explicit feelsLike, windGust, precipitation
amount/probability, humidity and UV; legacy city v7 hourly does not guarantee
these. Existing JWT/dedicated host is unchanged. Request one 96-hour UTC v1
forecast from a resolved city centroid; 96h covers the three Shanghai-calendar
dates even if the destination is locally one day behind. Geo lookup only if
the resolved saved city lacks coordinates; default Shanghai uses approximate
city center (not GPS). Now/daily still use existing v7 endpoints and independent
20min/3h caches; hourly uses the *same existing* location/endpoint key, one
hour TTL, DB singleflight and stale fallback, including across both users and
detail calls. Existing v7 cache converts on ordinary TTL expiration; no forced
invalidation. An hourly API auth/schema failure is temporarily negatively
cached; no automatic v7 fallback call or second paid provider. Provider account
availability of v1 must be confirmed by one authorized controlled live request
before deployment; current tests only use synthetic documented payloads.

The v1 metadata exposes attribution and tag, but not published model timestamp.
Existing cache DB compatibility uses an internal 1970 sentinel plus
providerTimestampUnknown:true on normalized hours; never expose this sentinel
as a weather timestamp. Legacy aggregate timestamp uses actual now/daily/v7
update times, not receipt time; if none exist it marks legacy aggregate
unavailable. Legacy endpointFreshness omits v1 hourly entry rather than weakening
old persisted recommendation contracts; new detail/feels range exposes genuine
hourlyFetchedAt/hourlyStale and its attribution, but no invented hourlyUpdatedAt.
Every layer must display the actual supplied attribution statements/links
(`sources` contains v1 metadata.attributions) alongside weather values.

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
