import type { ResolvedRecommendationContext, WeatherLocationRef } from "@wardrobe/cloud-contracts";
import type { AirQualityKind, AirQualityPayload, AirQualityIndex, AirQualityRow } from "./air-quality-contract.js";
import type { QWeatherProviderLike } from "./qweather-provider.js";

const TTL=60*60_000, STALE=3*60*60_000, NEGATIVE_TTL=5*60_000, MAX_ENTRIES=128,MAX_INFLIGHT=32;
const CHINA_TIMEZONES=new Set(["Asia/Shanghai","Asia/Urumqi","Asia/Chongqing","Asia/Harbin","Asia/Kashgar"]);
export type AirQualityStatus="available"|"provider_unavailable"|"insufficient_evidence"|"forecast_out_of_range"|"locationless";
type CacheEntry={value?:AirQualityPayload;fetchedAt?:number;localDate?:string;retryAt?:number};
const day=(d:Date,tz:string)=>new Intl.DateTimeFormat("en-CA",{timeZone:tz,year:"numeric",month:"2-digit",day:"2-digit"}).format(d);
const time=(d:Date,tz:string)=>new Intl.DateTimeFormat("en-GB",{timeZone:tz,hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(d);
const add=(d:string,n:number)=>new Date(Date.parse(d+"T12:00:00Z")+n*86400000).toISOString().slice(0,10);
function cacheKey(location:WeatherLocationRef,kind:AirQualityKind){
 // When the authoritative record lacks centroid coordinates, use only its
 // stable provider ID. The loader resolves once on a miss; never persist a
 // duplicate geolocation lookup table or attach owner data.
 const locationKey=location.centroidLatitude!==undefined&&location.centroidLongitude!==undefined
  ?`grid:${location.centroidLatitude.toFixed(2)},${location.centroidLongitude.toFixed(2)}`:`city:${location.locationId}`;
 return `${kind}:zh:${locationKey}`;
}
function chooseIndex(indexes:AirQualityIndex[],timezone:string):AirQualityIndex|undefined{
 const local=indexes.filter(x=>x.standardCode!=="qaqi");
 // Provider contract returns at most one local index plus QAQI; never guess
 // across multiple ambiguous standards. China current may be cn-mee or
 // cn-mee-1h, legacy cn-mep remains actual provider label if returned.
 if(local.length===1)return local[0];
 if(local.length>1){
   // If QWeather returns both Chinese current/day standards, preserve
   // the preferred actual cn-mee index; never synthesize one from another.
   const cn=local.every(x=>["cn-mee","cn-mee-1h","cn-mep","cn-mep-1h"].includes(x.standardCode));
   if(cn){for(const code of ["cn-mee","cn-mee-1h","cn-mep","cn-mep-1h"]){const matches=local.filter(x=>x.standardCode===code);if(matches.length)return matches.length===1?matches[0]:undefined;}}
   return undefined;
 }

 return indexes.length===1&&!CHINA_TIMEZONES.has(timezone)?indexes[0]:undefined;
}
function exactDaily(rows:AirQualityRow[],date:string,tz:string){
 const matching=rows.filter(r=>{
  if(!r.forecastStartTime||!r.forecastEndTime)return false;
  const start=new Date(r.forecastStartTime),end=new Date(r.forecastEndTime);
  return day(start,tz)===date&&time(start,tz)==="00:00"&&day(end,tz)===add(date,1)&&time(end,tz)==="00:00";
 });
 return matching.length===1?matching[0]:undefined;
}

export class AirQualityService{
 private readonly entries=new Map<string,CacheEntry>();
 private readonly inflight=new Map<string,Promise<CacheEntry>>();
 constructor(private readonly provider:QWeatherProviderLike,private readonly clock:()=>Date=()=>new Date()){}
 private remember(key:string,entry:CacheEntry){
  this.entries.delete(key);this.entries.set(key,entry);
  while(this.entries.size>MAX_ENTRIES)this.entries.delete(this.entries.keys().next().value!);
  return entry;
 }
 private async load(location:WeatherLocationRef,kind:AirQualityKind,localToday:string){
  const key=cacheKey(location,kind),now=+this.clock(),cached=this.entries.get(key);
  if(cached)this.remember(key,cached);
  // Date-bound cache: never label yesterday's current/daily dataset as today.
  const valid=!!cached?.value&&cached.fetchedAt!==undefined&&cached.localDate===localToday;
  if(valid&&now-cached!.fetchedAt!<TTL)return cached!;
  if(cached?.retryAt!==undefined&&cached.retryAt>now)return valid&&now-cached.fetchedAt!<STALE?cached:{};
  const pending=this.inflight.get(key);
  if(pending)return await pending;
  if(this.inflight.size>=MAX_INFLIGHT||!this.provider.getAirQuality)return {};
  const request=(async()=>{
    try{
      const value=await this.provider.getAirQuality!(location,kind);
      const fetchedAt=+this.clock();
      const fetchedLocalDay=day(new Date(fetchedAt),location.timezone);
      // A request straddling destination midnight is ambiguous (no current
      // observation timestamp); omit rather than mislabel current.
      if(fetchedLocalDay!==localToday)return {};
      return this.remember(key,{value,fetchedAt,localDate:localToday});
    }catch{
      const failed=this.remember(key,{...(valid?cached:{}),retryAt:+this.clock()+NEGATIVE_TTL});
      return valid&&now-cached!.fetchedAt!<STALE?failed:{};
    }
  })();
  this.inflight.set(key,request);
  try{return await request;}finally{this.inflight.delete(key);}
 }
 async detail(context:ResolvedRecommendationContext|undefined,date:string,businessToday:string):Promise<{airQualityStatus:AirQualityStatus;airQuality?:Record<string,unknown>}>{
  const location=context?.resolvedLocation;
  if(!context)return {airQualityStatus:"provider_unavailable"};
  if(!location||context.contextMode==="locationless")return {airQualityStatus:"locationless"};
  try{
    const localToday=day(this.clock(),context!.targetTimezone);
    if(date===businessToday&&date!==localToday)return {airQualityStatus:"insufficient_evidence"};
    if(date<localToday||date<businessToday||date>add(localToday,2))return {airQualityStatus:"forecast_out_of_range"};
    const kind:AirQualityKind=date===businessToday&&date===localToday?"current":"daily";
    const result=await this.load(location,kind,localToday);
    if(!result.value||result.fetchedAt===undefined)return {airQualityStatus:"provider_unavailable"};
    // Revalidate after async I/O / another caller's in-flight request.
    if(result.localDate!==localToday||day(this.clock(),context!.targetTimezone)!==localToday)return {airQualityStatus:"insufficient_evidence"};
    const row=kind==="current"?result.value.rows.length===1?result.value.rows[0]:undefined:exactDaily(result.value.rows,date,context!.targetTimezone);
    const index=row&&chooseIndex(row.indexes,context!.targetTimezone);
    if(!row||!index)return {airQualityStatus:"insufficient_evidence"};
    return {airQualityStatus:"available",airQuality:{date,city:location.displayName,locationId:location.locationId,kind,...index,
      ...(kind==="daily"?{forecastStartTime:row.forecastStartTime,forecastEndTime:row.forecastEndTime}:{}),
      fetchedAt:new Date(result.fetchedAt).toISOString(),stale:+this.clock()-result.fetchedAt>=TTL,
      attribution:{label:"空气质量由 QWeather 提供",url:"https://www.qweather.com",sources:result.value.attributions,license:[]}}};
  }catch{return {airQualityStatus:"provider_unavailable"};}
 }
}
