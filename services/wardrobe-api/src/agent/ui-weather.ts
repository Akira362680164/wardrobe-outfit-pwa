import { z } from "zod";
import { type ResolvedRecommendationContext, type WeatherLocationRef, ResolvedRecommendationContextSchema, RealDateSchema, WeatherLocationRefSchema, WeatherLocationSearchQuerySchema } from "@wardrobe/cloud-contracts";
import { getPostgresPool } from "../db/client.js";
import { RecommendationContextResolver } from "../recommendations/context-resolver.js";
import { WeatherOverviewService, type DailyForecastEvidence, type HourlyForecastEvidence, type ResolvedOverviewWithForecast } from "../weather/overview-service.js";
import { WeatherLocationService, type WeatherLocationServiceLike } from "../weather/location-service.js";
import { createQWeatherProviderFromEnv, QWeatherProviderError, type QWeatherProviderLike } from "../weather/qweather-provider.js";
import { AirQualityService } from "../weather/air-quality-service.js";
import { FixedWindowRateLimiter } from "../auth/rate-limit.js";
import type { PersonalAgentGrant } from "./grants.js";

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>RealDateSchema.safeParse(v).success);
export const WEATHER_READ_ARGS = {
  searchWeatherLocations: WeatherLocationSearchQuerySchema,
  listWeatherOverrides: z.object({
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    cursor: isoDateSchema.nullable().optional(),
    limit: z.number().int().min(1).max(100).default(50),
    includeCleared: z.boolean().default(false),
  }).strict().superRefine((v,ctx)=>{
    if(v.startDate>v.endDate)ctx.addIssue({code:z.ZodIssueCode.custom,path:["endDate"],message:"endDate 不能早于 startDate"});
    const spanDays=(Date.parse(v.endDate+"T00:00:00Z")-Date.parse(v.startDate+"T00:00:00Z"))/86_400_000;
    if(spanDays>366)ctx.addIssue({code:z.ZodIssueCode.custom,path:["endDate"],message:"查询日期跨度不能超过 366 天"});
    if(v.cursor&&(v.cursor<v.startDate||v.cursor>v.endDate))ctx.addIssue({code:z.ZodIssueCode.custom,path:["cursor"],message:"cursor 必须在查询日期范围内"});
  }),
} as const;
export const WEATHER_WRITE_ARGS = { setWeatherLocation: z.object({
  kind:z.enum(["home_city","temporary_override","date_override"]),
  date:isoDateSchema.optional(),
  locationId:z.string().trim().min(1).max(80).nullable(),
  expectedRevision:z.number().int().nonnegative(),
  clientMutationId:z.string().uuid(),
}).strict().superRefine((v,ctx)=>{
  if((v.kind==="date_override")!==Boolean(v.date))ctx.addIssue({code:z.ZodIssueCode.custom,path:["date"],message:"仅指定日期覆盖必须提供明确 YYYY-MM-DD 日期"});
}) } as const;
type WeatherMutation = z.infer<typeof WEATHER_WRITE_ARGS.setWeatherLocation>;
type WeatherOverrideListQuery = z.infer<typeof WEATHER_READ_ARGS.listWeatherOverrides>;
type Resolver = Pick<RecommendationContextResolver,"resolve">&Partial<Pick<RecommendationContextResolver,"resolveWithDateOverride">>;
type Overview = Pick<WeatherOverviewService,"getResolvedWithForecast"|"getDailyForecastResolved"|"getHourlyForecastResolved">;
export interface AgentWeatherServiceLike {
  today(userId:string,date:string,includeWeatherDetail?:boolean):Promise<Record<string,unknown>>;
  search(userId:string,query:string):Promise<unknown>;
  listOverrides(userId:string,input:WeatherOverrideListQuery):Promise<unknown>;
  set(grant:PersonalAgentGrant,input:WeatherMutation):Promise<unknown>;
}

const SHANGHAI:WeatherLocationRef={locationId:"101020100",displayName:"上海",timezone:"Asia/Shanghai",centroidLatitude:31.23,centroidLongitude:121.47};
function publicLocation(location:WeatherLocationRef|null|undefined) {
  // City coordinates are not needed by any UI/connector. Do not return them.
  return location?{locationId:location.locationId,displayName:location.displayName,timezone:location.timezone}:null;
}
const citySource=(context:ResolvedRecommendationContext,isDefault:boolean,exact=false):"travel"|"temporary_override"|"date_override"|"home_city"|"default_city"|null=>isDefault?"default_city":exact?"date_override":context.locationSource??null;

export class AgentWeatherService implements AgentWeatherServiceLike {
  private readonly provider:QWeatherProviderLike;
  private readonly airQuality:AirQualityService;
  private readonly resolver:Resolver;
  private readonly overview:Overview;
  private readonly getLocations:(grantId?:string)=>WeatherLocationServiceLike;
  private readonly limiter=new FixedWindowRateLimiter({maxAttempts:20,windowMs:60*60_000});
  private readonly defaultId:string;
  private defaultRef?: WeatherLocationRef;
  private defaultLookup?:Promise<WeatherLocationRef>;
  private readonly clock:()=>Date;
  constructor(options:{
    provider?:QWeatherProviderLike;resolver?:Resolver;overview?:Overview;
    getLocations?:(grantId?:string)=>WeatherLocationServiceLike;defaultId?:string;clock?:()=>Date;approvedOwnersOnly?:boolean;
  }={}) {
    this.clock=options.clock??(()=>new Date());
    this.provider=options.provider??createQWeatherProviderFromEnv();
    this.airQuality=new AirQualityService(this.provider,this.clock);
    this.resolver=options.resolver??new RecommendationContextResolver(getPostgresPool(),this.clock);
    this.overview=options.overview??new WeatherOverviewService({provider:this.provider,clock:this.clock});
    const approvedOwnersOnly=options.approvedOwnersOnly??true;
    this.getLocations=options.getLocations??(grantId=>new WeatherLocationService(undefined,this.provider,undefined,grantId,{approvedOwnersOnly}));
    this.defaultId=options.defaultId??process.env.WARDROBE_AGENT_DEFAULT_WEATHER_LOCATION_ID??SHANGHAI.locationId;
  }
  private async getDefault() {
    if(!this.defaultId)return null; // administrator may explicitly disable fallback
    if(this.defaultId===SHANGHAI.locationId)return SHANGHAI;
    if(this.defaultRef)return this.defaultRef;
    // Concurrent forecast cards may all need the same configured fallback.
    if(!this.defaultLookup)this.defaultLookup=this.provider.getLocationById(this.defaultId).then(candidate=>{
      this.defaultRef=WeatherLocationRefSchema.parse({locationId:candidate.locationId,displayName:candidate.displayName,timezone:candidate.timezone,centroidLatitude:candidate.centroidLatitude,centroidLongitude:candidate.centroidLongitude});
      return this.defaultRef;
    }).finally(()=>{this.defaultLookup=undefined;});
    return this.defaultLookup;
  }
  private async resolveDate(userId:string,date:string){
    // Independently resolve each date: confirmed travel > date-scoped
    // override > home; default only when the authoritative resolver is locationless.
    const resolved=this.resolver.resolveWithDateOverride?await this.resolver.resolveWithDateOverride(userId,date):{context:await this.resolver.resolve(userId,date),dateOverride:false};
    let context=resolved.context,isDefault=false;
    if(context.contextMode==="locationless"){
      const fallback=await this.getDefault();
      if(fallback){
        // The UI labels fallback explicitly; never persist a fake home/GPS.
        context=ResolvedRecommendationContextSchema.parse({...context,contextMode:"forecast",resolvedLocation:fallback,locationSource:"home_city",targetTimezone:fallback.timezone});
        isDefault=true;
      }
    }
    return {context,source:citySource(context,isDefault,resolved.dateOverride)};
  }
  private async additionalForecast(userId:string,date:string){
    let context:ResolvedRecommendationContext|undefined,source:ReturnType<typeof citySource>=null;
    try{
      ({context,source}=await this.resolveDate(userId,date));
      const [result,hourly]=await Promise.all([this.overview.getDailyForecastResolved(context),this.overview.getHourlyForecastResolved(context)]);
      return projectForecast(date,context,source,result,undefined,hourly);
    }catch{return projectForecast(date,context,source,{availabilityReason:"provider_unavailable"});}
  }
  async today(userId:string,date:string,includeWeatherDetail=false) {
    // Snapshot the wardrobe business day once per request: a different
    // location timezone must not make a future UI card an actual-now reading.
    const actualToday=shanghaiDate(this.clock());
    const service=this.getLocations();
    const dates=[...new Set([actualToday,plusCalendarDays(actualToday,1),plusCalendarDays(actualToday,2),date])];
    const [home,override,dateOverrides]=await Promise.all([service.getProfile(userId),service.getOverride(userId),
      service.getDateOverrides?service.getDateOverrides(userId,dates):Promise.resolve(dates.map(date=>({date,location:null,revision:0,updatedAt:null})))]);

    const weatherLocationSettings={
      homeCity:publicLocation(home.homeCity),homeRevision:home.revision,
      temporaryOverride:override.override?{location:publicLocation(override.override.location),effectiveFrom:override.override.effectiveFrom,effectiveThrough:override.override.effectiveThrough,source:override.override.source}:null,
      overrideRevision:override.revision,
      dateOverrides:dateOverrides.map(row=>({...row,location:publicLocation(row.location)})),
    };
    const extras=date===actualToday?Promise.all([1,2].map(offset=>this.additionalForecast(userId,plusCalendarDays(actualToday,offset)))):undefined;
    let context:ResolvedRecommendationContext|undefined,source:ReturnType<typeof citySource>=null;
    try{
      ({context,source}=await this.resolveDate(userId,date));
      const selected=await this.overview.getResolvedWithForecast(context,date!==actualToday);
      const hourly=date!==actualToday||includeWeatherDetail?await this.overview.getHourlyForecastResolved(context):undefined;
      const overview=selected.overview;
      const evidence=overview.weatherEvidence,location=overview.resolvedLocation;
      const freshness=overview.endpointFreshness;
      const hasKnownOverviewProviderTime=evidence.weatherTimestampSource==="provider_updated"
        ||(evidence.weatherTimestampSource===undefined&&freshness.some(x=>Boolean(x.providerUpdatedAt)));
      const knownOverviewUpdatedAt=hasKnownOverviewProviderTime?evidence.weatherUpdatedAt:undefined;
      const latestOverviewFetchedAt=freshness.map(x=>x.fetchedAt).sort().at(-1);
      const weatherStatus={
        availabilityReason:overview.availabilityReason,
        locationSource:source,
        city:location?.displayName??null,
        ...(knownOverviewUpdatedAt?{updatedAt:knownOverviewUpdatedAt}:{}),
        ...(latestOverviewFetchedAt?{fetchedAt:latestOverviewFetchedAt}:{}),
        ...(evidence.weatherTimestampSource?{timestampSource:evidence.weatherTimestampSource}:{}),
        endpointFreshness:freshness,
        attribution:overview.attribution??null,
      };
      // Existing real-time summary stays numeric and unchanged for actual today.
      // Never put now temperatures into a selected future wardrobe date.
      const current=date===actualToday&&selected.currentObservation?selected.currentObservation:undefined;
      const nowIso=this.clock().toISOString();
      const todayDay=selected.dailyForecast.day?.date===date?selected.dailyForecast.day:undefined;
      const currentIsNight=current&&context?.targetTimezone?isLocalClockNight(localTime(nowIso,context.targetTimezone),todayDay?.sunrise,todayDay?.sunset):undefined;
      const whole=evidence.currentTemperatureC!==undefined&&evidence.temperatureMinC!==undefined&&evidence.temperatureMaxC!==undefined;
      const weather=date===actualToday&&overview.availabilityReason==="available"&&location&&whole?{
        city:location.displayName,condition:evidence.summary,tempC:evidence.currentTemperatureC,minC:evidence.temperatureMinC,maxC:evidence.temperatureMaxC,
        locationSource:source,
        ...(knownOverviewUpdatedAt?{updatedAt:knownOverviewUpdatedAt}:{}),
        ...(latestOverviewFetchedAt?{fetchedAt:latestOverviewFetchedAt}:{}),
        ...(current?.now.observedAt?{observedAt:current.now.observedAt}:{}),
        ...(currentIsNight===undefined?{}:{isNight:currentIsNight}),
        stale:freshness.some(x=>x.freshness==="stale"),
        ...(evidence.currentFeelsLikeC===undefined?{}:{feelsLikeC:evidence.currentFeelsLikeC}),
        ...(evidence.weatherCode===undefined?{}:{weatherCode:evidence.weatherCode}),attribution:overview.attribution??null,
      }:null;
      const forecast=projectForecast(date,context,source,selected.dailyForecast,current,date===actualToday?undefined:hourly,currentIsNight);
      return {weather,weatherLocationSettings,weatherStatus,forecast,...(includeWeatherDetail?{weatherDetail:{...projectDetail(date,context,selected.dailyForecast,hourly!),...await this.airQuality.detail(context,date,actualToday)}}:{}),...(extras?{forecastDays:[forecast,...await extras]}:{})};
    }catch{
      // A malformed legacy aggregate must not discard an independently valid daily
      // record (the daily-only retry is a shared cache read, not another provider).
      const daily=context?await this.overview.getDailyForecastResolved(context).catch(()=>({availabilityReason:"provider_unavailable" as const})):{availabilityReason:"provider_unavailable" as const};
      const hourly=context&&(date!==actualToday||includeWeatherDetail)?await this.overview.getHourlyForecastResolved(context).catch(()=>({availabilityReason:"provider_unavailable" as const})):{availabilityReason:"provider_unavailable" as const};
      const forecast=projectForecast(date,context,source,daily,undefined,date===actualToday?undefined:hourly);
      return {weather:null,weatherLocationSettings,weatherStatus:{availabilityReason:"provider_unavailable",locationSource:source,city:context?.resolvedLocation?.displayName??null},
        forecast,...(includeWeatherDetail?{weatherDetail:{...projectDetail(date,context,daily,hourly),...await this.airQuality.detail(context,date,actualToday)}}:{}),...(extras?{forecastDays:[forecast,...await extras]}:{})};
    }
  }
  private takeCost(userId:string){
    const result=this.limiter.take(`weather-agent-location:${userId}`);
    if(!result.allowed)throw new QWeatherProviderError("rate_limited",result.retryAfterSeconds);
  }
  async search(userId:string,query:string) {
    this.takeCost(userId);
    const result=await this.getLocations().search(userId,query);
    return {candidates:result.candidates.map(c=>({...publicLocation(c),country:c.country,adminArea:c.adminArea,parentCity:c.parentCity}))};
  }
  async listOverrides(userId:string,input:WeatherOverrideListQuery) {
    const locations=this.getLocations();
    if(!locations.listDateOverrides)throw new QWeatherProviderError("unconfigured");
    const result=await locations.listDateOverrides(userId,{
      startDate:input.startDate,
      endDate:input.endDate,
      cursor:input.cursor??null,
      limit:input.limit,
      includeCleared:input.includeCleared,
    });
    return {
      items:result.items.map(row=>({...row,location:publicLocation(row.location)})),
      nextCursor:result.nextCursor,
      startDate:input.startDate,
      endDate:input.endDate,
      includeCleared:input.includeCleared,
    };
  }
  async set(grant:PersonalAgentGrant,input:WeatherMutation) {
    // Existing location service updates the same user-scoped authority; it
    // locks/checks this grant in its transaction, and enforces revision/replay.
    if(input.locationId!==null)this.takeCost(grant.userId);
    const locations=this.getLocations(grant.id);
    const base={clientMutationId:input.clientMutationId,expectedRevision:input.expectedRevision};
    if(input.kind==="date_override"){
      if(!input.date||!locations.setDateOverride)throw new QWeatherProviderError("unconfigured");
      const output=await locations.setDateOverride(grant.userId,{...base,date:input.date,locationId:input.locationId});
      return {kind:input.kind,...output,location:publicLocation(output.location)};
    }
    const output=input.kind==="home_city"?
      input.locationId===null?await locations.deleteProfile(grant.userId,base):await locations.putProfile(grant.userId,{...base,locationId:input.locationId}):
      input.locationId===null?await locations.deleteOverride(grant.userId,base):await locations.putOverride(grant.userId,{...base,locationId:input.locationId});
    if("homeCity" in output)return {kind:input.kind,homeCity:publicLocation(output.homeCity),revision:output.revision,updatedAt:output.updatedAt};
    return {kind:input.kind,temporaryOverride:output.override?{location:publicLocation(output.override.location),effectiveFrom:output.override.effectiveFrom,effectiveThrough:output.override.effectiveThrough,source:output.override.source}:null,revision:output.revision,updatedAt:output.updatedAt};
  }
}

function shanghaiDate(now:Date){return new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit"}).format(now);}
function plusCalendarDays(date:string,offset:number){
  return new Date(Date.parse(date+"T12:00:00Z")+offset*86400000).toISOString().slice(0,10);
}

function projectForecast(date:string,context:ResolvedRecommendationContext|undefined,source:ReturnType<typeof citySource>,daily:DailyForecastEvidence,current?:ResolvedOverviewWithForecast["currentObservation"],hourly?:HourlyForecastEvidence,currentIsNight?:boolean){
  const location=context?.resolvedLocation;
  const day=daily.day?.date===date?daily.day:undefined;
  // The daily fields and their cache timestamp are not derived from current
  // conditions or hourly rain maxima; absent dates remain explicitly unknown.
  const dayAttribution=daily.attribution,currentAttribution=current?.attribution;
  const attribution=dayAttribution&&currentAttribution?{
    ...dayAttribution,sources:[...new Set([...dayAttribution.sources,...currentAttribution.sources])],license:[...new Set([...dayAttribution.license,...currentAttribution.license])],
  }:dayAttribution??currentAttribution??null;
  const feelsLikeRange=!current&&context&&hourly?projectFeelsLikeRange(context,hourly):undefined;
  return {date,city:location?.displayName??null,locationId:location?.locationId??null,locationSource:source,availabilityReason:day?"available":daily.availabilityReason==="available"?"insufficient_evidence":daily.availabilityReason,
    ...(context?.targetTimezone?{timezone:context.targetTimezone}:{}),
    ...(day?{dayCondition:day.dayWeatherText,nightCondition:day.nightWeatherText,dayWeatherCode:day.dayWeatherCode,nightWeatherCode:day.nightWeatherCode,minC:day.temperatureMinC,maxC:day.temperatureMaxC,
      ...(day.sunrise?{sunrise:day.sunrise}:{}),...(day.sunset?{sunset:day.sunset}:{}),
      ...(day.precipitationMm===undefined?{}:{precipitationMm:day.precipitationMm}),...(daily.providerUpdatedAt?{updatedAt:daily.providerUpdatedAt}:{}),fetchedAt:daily.fetchedAt,stale:daily.stale}:{}),
    ...(current?{currentTempC:current.now.temperatureC,...(current.now.feelsLikeC===undefined?{}:{currentFeelsLikeC:current.now.feelsLikeC}),currentCondition:current.now.weatherText,currentWeatherCode:current.now.weatherCode,
      ...(current.providerUpdatedAt?{currentUpdatedAt:current.providerUpdatedAt}:{}),currentFetchedAt:current.fetchedAt,currentObservedAt:current.now.observedAt,...(currentIsNight===undefined?{}:{currentIsNight}),currentStale:current.stale}:{}),
    ...(feelsLikeRange?{feelsLikeRange}:{}),attribution:feelsLikeRange?combineAttribution(attribution??undefined,feelsLikeRange.attribution):attribution};
}

function isLocalClockNight(clockHHMM:string|undefined,sunrise:string|undefined,sunset:string|undefined):boolean|undefined{
  if(!clockHHMM||!sunrise||!sunset||!/^\d{2}:\d{2}$/.test(clockHHMM)||!/^\d{2}:\d{2}$/.test(sunrise)||!/^\d{2}:\d{2}$/.test(sunset)||sunrise>=sunset)return undefined;
  return clockHHMM<sunrise||clockHHMM>=sunset;
}
function localTime(time:string,timezone:string){
  return new Intl.DateTimeFormat("en-GB",{timeZone:timezone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(new Date(time));
}
function projectFeelsLikeRange(context:ResolvedRecommendationContext,hourly:HourlyForecastEvidence){
  if(!hourly.hours||!hourly.fetchedAt||!hourly.attribution)return undefined;
  const required=Array.from({length:13},(_,i)=>String(i+7).padStart(2,"0")+":00");
  const samples=required.map(t=>hourly.hours!.filter(h=>localTime(h.time,context.targetTimezone)===t&&new Date(h.time).getUTCSeconds()===0&&new Date(h.time).getUTCMilliseconds()===0));
  if(samples.some(matches=>matches.length!==1||matches[0]!.feelsLikeC===undefined))return undefined;
  const values=samples.map(matches=>matches[0]!.feelsLikeC!);
  return {minC:Math.min(...values),maxC:Math.max(...values),fromLocalTime:"07:00",throughLocalTime:"19:00",sampleCount:13,
    ...(hourly.providerUpdatedAt?{updatedAt:hourly.providerUpdatedAt}:{}),fetchedAt:hourly.fetchedAt,stale:hourly.stale??false,attribution:hourly.attribution};
}
function combineAttribution(a:DailyForecastEvidence["attribution"],b:HourlyForecastEvidence["attribution"]){
  return a&&b?{...a,sources:[...new Set([...a.sources,...b.sources])],license:[...new Set([...a.license,...b.license])]}:a??b??null;
}
function projectDetail(date:string,context:ResolvedRecommendationContext|undefined,daily:DailyForecastEvidence,hourly:HourlyForecastEvidence){
  const day=daily.day?.date===date?daily.day:undefined, timezone=context?.targetTimezone;
  const hours=timezone?(hourly.hours??[]).map(h=>{
    const hhmm=localTime(h.time,timezone);
    const hourNight=isLocalClockNight(hhmm,day?.sunrise,day?.sunset);
    return {time:h.time,localTime:hhmm,tempC:h.temperatureC,feelsLikeC:h.feelsLikeC,
      condition:h.weatherText,weatherCode:h.weatherCode,...(hourNight===undefined?{}:{isNight:hourNight}),precipitationProbability:h.rainProbability,precipitationMm:h.precipitationMm,
      windSpeedKph:h.windSpeedKph,windGustKph:h.windGustKph,windDirectionDeg:h.windDirectionDeg,windScale:h.windScale,humidity:h.humidity,uvIndex:h.uvIndex};
  }):[];
  return {date,city:context?.resolvedLocation?.displayName??null,locationId:context?.resolvedLocation?.locationId??null,timezone:timezone??null,
    availabilityReason:hourly.availabilityReason,hours,
    ...(day?{daily:{sunrise:day.sunrise,sunset:day.sunset,uvIndex:day.uvIndex,precipitationMm:day.precipitationMm,
      minC:day.temperatureMinC,maxC:day.temperatureMaxC,dayCondition:day.dayWeatherText,nightCondition:day.nightWeatherText,
      ...(daily.providerUpdatedAt?{updatedAt:daily.providerUpdatedAt}:{}),fetchedAt:daily.fetchedAt,stale:daily.stale,attribution:daily.attribution}}:{}),
    ...(hourly.providerUpdatedAt?{hourlyUpdatedAt:hourly.providerUpdatedAt}:{}),hourlyFetchedAt:hourly.fetchedAt,hourlyStale:hourly.stale,
    attribution:combineAttribution(daily.attribution,hourly.attribution)};
}

/** If the whole service fails before location settings can be read, do not
 * leave stale old cards or invent a city. The API still returns business data. */
export function unavailableAgentForecasts(date:string,clock:()=>Date=()=>new Date(),includeWeatherDetail=false){
  const day=(d:string)=>projectForecast(d,undefined,null,{availabilityReason:"provider_unavailable"});
  const forecast=day(date);
  return {forecast,...(includeWeatherDetail?{weatherDetail:{...projectDetail(date,undefined,{availabilityReason:"provider_unavailable"},{availabilityReason:"provider_unavailable"}),airQualityStatus:"provider_unavailable"}}:{}),...(date===shanghaiDate(clock())?{forecastDays:[forecast,day(plusCalendarDays(date,1)),day(plusCalendarDays(date,2))]}:{})};
}
