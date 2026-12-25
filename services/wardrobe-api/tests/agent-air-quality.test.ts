import { describe,it,expect,vi } from "vitest";
import { parseAirQuality } from "../src/weather/air-quality-contract.js";
import { AirQualityService } from "../src/weather/air-quality-service.js";
import { AgentWeatherService } from "../src/agent/ui-weather.js";
import { WeatherOverviewService } from "../src/weather/overview-service.js";
import { resolveRecommendationContextSnapshot } from "../src/recommendations/context-resolver.js";
import { QWeatherProvider, QWeatherProviderError } from "../src/weather/qweather-provider.js";
import { generateKeyPairSync } from "node:crypto";

const sh={locationId:"101020100",displayName:"上海",timezone:"Asia/Shanghai",centroidLatitude:31.23,centroidLongitude:121.47};
const hz={locationId:"101210101",displayName:"杭州",timezone:"Asia/Shanghai",centroidLatitude:30.25,centroidLongitude:120.16};
const london={locationId:"gb-fixture",displayName:"伦敦",timezone:"Europe/London",centroidLatitude:51.51,centroidLongitude:-.13};
const now=new Date("2026-12-25T08:00:00.000Z"), today="2026-12-25",tomorrow="2026-12-26",later="2026-12-27";
const meta={attributions:["https://developer.qweather.com/attribution.html"]};
const idx=(aqi:number,code="cn-mee")=>({code,name:code==="cn-mee"?"AQI (CN)":code,aqi,aqiDisplay:String(aqi),level:"1",category:"优",color:{red:0,green:228,blue:0,alpha:1},primaryPollutant:null,health:{effect:"模拟健康信息",advice:{generalPopulation:"模拟一般建议",sensitivePopulation:"模拟敏感人群建议"}}});
const current=(n:number)=>({metadata:meta,indexes:[idx(n)],pollutants:[],stations:[]});
const daily=(n:number)=>({metadata:meta,days:["2026-12-24","2026-12-25","2026-12-26"].map((d,i)=>({forecastStartTime:d+"T16:00Z",forecastEndTime:["2026-12-25","2026-12-26","2026-12-27"][i]+"T16:00Z",indexes:[idx(n+i)],pollutants:[]}))});
function context(location=sh,date=today){
 return resolveRecommendationContextSnapshot({userId:"synthetic",targetDate:date,contextResolvedAt:now.toISOString(),travelPlans:[],overrides:[],profiles:[{userId:"synthetic",isCurrent:true,supersededAt:null,location}]});
}

describe("QWeather AQI contract",()=>{
 it("normalizes real-documented nullable pollutants, advice, display labels and actual RGBA",()=>{
  const data=parseAirQuality(current(31),"current");
  expect(data.rows[0]?.indexes[0]).toMatchObject({standardCode:"cn-mee",index:31,displayIndex:"31",level:"1",category:"优",color:{red:0,green:228,blue:0,alpha:1},advice:"模拟一般建议"});
  expect(data.rows[0]?.indexes[0]).not.toHaveProperty("primaryPollutant");
  expect(data.attributions).toEqual(meta.attributions);
  expect(parseAirQuality(daily(104),"daily").rows[1]).toMatchObject({forecastStartTime:"2026-12-25T16:00:00.000Z",forecastEndTime:"2026-12-26T16:00:00.000Z"});
  expect(()=>parseAirQuality({metadata:{attributions:[]},indexes:[idx(2)]},"current")).toThrow();
  expect(parseAirQuality({...current(31),indexes:[{...idx(31),aqi:NaN}]},"current").rows[0]!.indexes).toEqual([]);
 });
 it("uses exactly one v1 endpoint per requested kind, existing JWT, no unnecessary Geo lookup",async()=>{
  const {privateKey}=generateKeyPairSync("ed25519");
  const fetchImpl=vi.fn(async()=>new Response(JSON.stringify(current(31))));
  const p=new QWeatherProvider({enabled:true,apiHost:"https://dedicated.qweatherapi.com",projectId:"fixture",credentialId:"fixture",privateKeyPem:privateKey.export({format:"pem",type:"pkcs8"}).toString(),fetchImpl:fetchImpl as typeof fetch});
  await p.getAirQuality(sh,"current");
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  const url=(fetchImpl.mock.calls[0] as unknown[])[0] as URL;
  expect(url.pathname).toBe("/airquality/v1/current/31.23/121.47");
  expect(url.searchParams.get("lang")).toBe("zh");
 });
});

describe("detail-only AQI cache and local date isolation",()=>{
 it("coalesces same city and endpoint, uses current only today and forecasts exact future calendar date",async()=>{
  const getAirQuality=vi.fn(async(loc:any,kind:"current"|"daily")=>parseAirQuality(kind==="current"?current(31):daily(loc.locationId===sh.locationId?104:201),kind));
  const service=new AirQualityService({getAirQuality} as any,()=>now);
  const [a,b]=await Promise.all([service.detail(context(),today,today),service.detail(context(),today,today)]);
  expect(a).toEqual(b);expect(a.airQuality).toMatchObject({kind:"current",index:31,date:today,fetchedAt:now.toISOString(),stale:false});
  expect(a.airQuality).not.toHaveProperty("updatedAt");
  expect(getAirQuality).toHaveBeenCalledTimes(1);
  expect((await service.detail(context(sh,tomorrow),tomorrow,today)).airQuality).toMatchObject({kind:"daily",index:105,date:tomorrow});
  expect((await service.detail(context(sh,later),later,today)).airQuality).toMatchObject({index:106,date:later});
  expect(getAirQuality).toHaveBeenCalledTimes(2);
  expect((await service.detail(context(hz,later),later,today)).airQuality).toMatchObject({index:203,city:"杭州"});
  expect(getAirQuality).toHaveBeenCalledTimes(3);
  expect((await service.detail(context(sh,"2026-12-28"),"2026-12-28",today)).airQualityStatus).toBe("forecast_out_of_range");
  expect(getAirQuality).toHaveBeenCalledTimes(3);
 });
 it("strictly rejects stale cross-date current and wrong daily interval; negative cache limits repeated failure",async()=>{
  let t=new Date("2026-12-25T15:59:30.000Z"),fail=false;
  const getAirQuality=vi.fn(async()=>{if(fail)throw new QWeatherProviderError("rate_limited");return parseAirQuality(current(31),"current");});
  const s=new AirQualityService({getAirQuality} as any,()=>t);
  expect((await s.detail(context(),today,today)).airQualityStatus).toBe("available");
  fail=true;t=new Date("2026-12-25T16:00:00.000Z");
  expect((await s.detail(context(sh,tomorrow),tomorrow,tomorrow)).airQualityStatus).toBe("provider_unavailable");
  expect((await s.detail(context(sh,tomorrow),tomorrow,tomorrow)).airQualityStatus).toBe("provider_unavailable");
  expect(getAirQuality).toHaveBeenCalledTimes(2);
  const bad=new AirQualityService({getAirQuality:async()=>parseAirQuality({...daily(3),days:[{forecastStartTime:"2026-12-26T00:00Z",forecastEndTime:"2026-12-27T00:00Z",indexes:[idx(3)]}]},"daily")} as any,()=>now);
  expect((await bad.detail(context(sh,tomorrow),tomorrow,today)).airQualityStatus).toBe("insufficient_evidence");
 });
 it("has sixty-minute ttl, marks same-day stale fallback, recovers after negative ttl",async()=>{
  let t=now,fail=false;
  const getAirQuality=vi.fn(async()=>{if(fail)throw Error("offline");return parseAirQuality(current(32),"current");});
  const s=new AirQualityService({getAirQuality} as any,()=>t);
  await s.detail(context(),today,today);
  t=new Date(+now+59*60_000);await s.detail(context(),today,today);
  expect(getAirQuality).toHaveBeenCalledTimes(1);
  t=new Date(+now+60*60_000);fail=true;
  expect((await s.detail(context(),today,today)).airQuality).toMatchObject({stale:true,fetchedAt:now.toISOString()});
  await s.detail(context(),today,today);expect(getAirQuality).toHaveBeenCalledTimes(2);
  t=new Date(+now+66*60_000);fail=false;
  expect((await s.detail(context(),today,today)).airQuality).toMatchObject({stale:false});
  expect(getAirQuality).toHaveBeenCalledTimes(3);
 });
 it("prefers real local index over QAQI overseas, preserves nonnumeric display and refuses QAQI as China standard",async()=>{
  const getAirQuality=async()=>parseAirQuality({metadata:meta,indexes:[idx(1,"qaqi"),{...idx(10,"gb-defra"),aqiDisplay:"10+",level:"4",category:"严重"}]},"current");
  // UK local date is the same at this instant.
  const s=new AirQualityService({getAirQuality} as any,()=>now);
  expect((await s.detail(context(london),today,today)).airQuality).toMatchObject({standardCode:"gb-defra",index:10,displayIndex:"10+",category:"严重"});
  const noLocal=new AirQualityService({getAirQuality:async()=>parseAirQuality({metadata:meta,indexes:[idx(1,"qaqi")]},"current")} as any,()=>now);
  expect((await noLocal.detail(context(),today,today)).airQualityStatus).toBe("insufficient_evidence");
 });
 it("does not substitute destination yesterday/current AQI for Shanghai business today and respects DST 23h forecast days",async()=>{
  const clock=()=>new Date("2026-03-28T16:30:00Z"); // Shanghai 29th, London still 28th.
  const businessToday="2026-03-29",future="2026-03-30";
  const getAirQuality=vi.fn(async()=>parseAirQuality({metadata:meta,days:[
   {forecastStartTime:"2026-03-29T00:00Z",forecastEndTime:"2026-03-29T23:00Z",indexes:[idx(3,"gb-defra")]},
   {forecastStartTime:"2026-03-29T23:00Z",forecastEndTime:"2026-03-30T23:00Z",indexes:[idx(4,"gb-defra")]}
  ]},"daily"));
  const s=new AirQualityService({getAirQuality} as any,clock);
  expect((await s.detail(context(london,businessToday),businessToday,businessToday)).airQualityStatus).toBe("insufficient_evidence");
  expect(getAirQuality).not.toHaveBeenCalled();
  expect((await s.detail(context(london,future),future,businessToday)).airQuality).toMatchObject({kind:"daily",index:4,date:future,forecastStartTime:"2026-03-29T23:00:00.000Z"});
  const earlier=new AirQualityService({getAirQuality} as any,()=>new Date("2026-03-28T10:00:00Z"));
  expect((await earlier.detail(context(london,businessToday),businessToday,"2026-03-28")).airQuality).toMatchObject({kind:"daily",index:3,forecastEndTime:"2026-03-29T23:00:00.000Z"});
 });
 it("prefers actual cn-mee when both legitimate local Chinese standards exist",async()=>{
  const s=new AirQualityService({getAirQuality:async()=>parseAirQuality({metadata:meta,indexes:[idx(42,"cn-mee-1h"),idx(31,"cn-mee")]},"current")} as any,()=>now);
  expect((await s.detail(context(),today,today)).airQuality).toMatchObject({standardCode:"cn-mee",index:31});
 });
 it("never fetches AQI for normal getToday; weather and AQI failures are separate",async()=>{
  const getAirQuality=vi.fn(async()=>{throw Error("fixture unavailable");});
  const provider={getAirQuality};
  const resolver={resolve:async(_u:string,date:string)=>context(sh,date)};
  const cache={get:async()=>{throw Error("weather fixture unavailable");}};
  const overview=new WeatherOverviewService({resolver,cache,provider:provider as any,clock:()=>now});
  const locations={getProfile:async()=>({homeCity:sh,revision:0}),getOverride:async()=>({override:null,revision:0})};
  const weather=new AgentWeatherService({provider:provider as any,resolver,overview,getLocations:()=>locations as any,clock:()=>now});
  const home=await weather.today("fixture",today);
  expect(home).not.toHaveProperty("weatherDetail");expect(getAirQuality).not.toHaveBeenCalled();
  const detail=await weather.today("fixture",tomorrow,true);
  expect(detail.weatherDetail).toMatchObject({date:tomorrow,city:"上海",airQualityStatus:"provider_unavailable"});
  expect(getAirQuality).toHaveBeenCalledTimes(1);
 });
 it("refuses QAQI-only fallback for non-Shanghai China timezones such as Asia/Urumqi",async()=>{
  const urumqi={locationId:"101130101",displayName:"乌鲁木齐",timezone:"Asia/Urumqi",centroidLatitude:43.82,centroidLongitude:87.62};
  const noLocal=new AirQualityService({getAirQuality:async()=>parseAirQuality({metadata:meta,indexes:[idx(1,"qaqi")]},"current")} as any,()=>now);
  expect((await noLocal.detail(context(urumqi),today,today)).airQualityStatus).toBe("insufficient_evidence");
 });
});
