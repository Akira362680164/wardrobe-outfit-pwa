# Weather detail-only air quality

Base 77f4cdf (existing weather, forecast, hourly detail unchanged).
No new tool, permissions, database migration, scheduler, business write or
credential. Same existing getToday({date?,includeWeatherDetail:true}).

Official sources:
- https://dev.qweather.com/docs/api/air-quality/air-current/
- https://dev.qweather.com/docs/api/air-quality/air-daily-forecast/
- https://dev.qweather.com/docs/api/air-quality/aqi-list/
- https://dev.qweather.com/docs/finance/pricing/

AQI is a separate public weather result for the authoritative target city,
not an AI estimate. On ordinary getToday there is no AQI request/field.
On explicit detail only, real business today AND destination-local same
date calls current; a location ahead/behind with mismatched dates returns
insufficient_evidence instead of a misleading today AQI. Future target days
use daily forecast with actual provider local midnight-to-next-midnight
interval, including DST; no substitution of other-date or current data.

weatherDetail.airQualityStatus always describes AQI independently:
available | provider_unavailable | insufficient_evidence |
forecast_out_of_range | locationless. If available only,
weatherDetail.airQuality:
{
 date, city, locationId, kind: "current" | "daily",
 standardCode, standardName, index: number, displayIndex: string,
 level: string, category: string, color: {red,green,blue,alpha},
 primaryPollutant?: {code,name,fullName?},
 effect?: string, advice?: string, sensitiveAdvice?: string,
 forecastStartTime?: ISO, forecastEndTime?: ISO (daily only),
 fetchedAt: ISO, stale: boolean,
 attribution: {label,url,sources,license}
}
Do not invent provider updatedAt or actual observation time: official v1
current/daily returned metadata tag/attributions but no model issue timestamp.
Display fetchedAt as obtained-time only; preserve provider category, actual
standard and supplied RGBA. Prefer local non-QAQI; when Chinese variants both
exist prefer exact actual cn-mee. Legacy cn-mep only if provider supplies it.
China QAQI not supported. If overseas only QAQI is supplied, identify it as
such; do not convert to Chinese AQI. Display displayIndex (may contain +),
not just numeric calculation field. Health advice is general provider
guidance, not diagnosis. Null primary pollutant/advice omitted, never guessed.
Daily pollutant list may be empty; no concentration fabricated.
Retain all returned attribution links and show beside AQI.

Same-authority API process shares bounded 128-entry LRU AQI cache, endpoint +
language + city grid coordinate, no owner data or GPS. Where authoritative
city lacks centroid, stable provider location ID is cache key and normal
GeoAPI lookup only on miss, not at every detail request; no separate stored
coordinate lookup table. Singleflight up to 32 in-flight keys. User-selected
60min current and daily cache, invalidated at target local midnight;
same-date explicit stale on transient failure up to 3h and 5min negative
retry suppression. Normal homepage polling never calls AQI. No persistent
DB storage/DDL. At worst continuous every-hour detail for current + daily
in same city is about 1440 requests/30-day month plus midnight boundaries
and occasional missing-centroid Geo calls; ordinary lazy use substantially
less. Official weather/base service billing group includes AQI and GeoAPI,
first 50k requests/month free collectively, next 950k at ¥0.0007 each.
Remaining quota not checked; no new subscription.

Actual authorized Shanghai smoke: exactly one current and one daily GET,
each HTTP200, cn-mee both, current 31 优, daily returned 3 local date periods
with 104 轻度污染,54 良,70 良. Each had real health fields/RGBA and one attribution.
Daily pollutant concentration arrays empty in actual response. Isolated
readonly container removed. No additional paid-provider verification needed.
