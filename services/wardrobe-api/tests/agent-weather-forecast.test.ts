import {describe,expect,it} from "vitest";
import {AgentWeatherService} from "../src/agent/ui-weather.js";
import {WeatherOverviewService} from "../src/weather/overview-service.js";
import {resolveRecommendationContextSnapshot} from "../src/recommendations/context-resolver.js";

const clock=()=>new Date("2026-12-24T16:30:00.000Z"); // 25 Dec, Asia/Shanghai
const ts=clock().toISOString(),today="2026-12-25",tomorrow="2026-12-26",after="2026-12-27";
const cities={shanghai:{locationId:"101020100",displayName:"上海",timezone:"Asia/Shanghai"},hangzhou:{locationId:"101210101",displayName:"杭州",timezone:"Asia/Shanghai"},ningbo:{locationId:"101210401",displayName:"宁波",timezone:"Asia/Shanghai"}};
type FixtureCity=keyof typeof cities;
const days=[today,tomorrow,after];
const time=(d: string)=>d+"T00:01:00.000+08:00";
const daily=(date:string,c:number,precip?:number)=>({date,temperatureMinC:c-2,temperatureMaxC:c+2,dayWeatherCode:"101",dayWeatherText:"多云",nightWeatherCode:"150",nightWeatherText:"晴",...(precip===undefined?{}:{precipitationMm:precip})});
function fixture(options:{missingAfter?:boolean;failingTomorrow?:boolean;staleAfter?:boolean;defaultOnly?:boolean;missingFeel?:boolean}={}){
  const calls:Array<{id:string;endpoint:string}>=[],resolveCalls:string[]=[];
  const provider={};
  const resolver={resolve:async(userId:string,date:string)=>{
    resolveCalls.push(date);
    if(options.failingTomorrow&&date===tomorrow)throw Error("fixture resolve unavailable");
    return resolveRecommendationContextSnapshot({userId,targetDate:date,contextResolvedAt:ts,
      travelPlans:options.defaultOnly?[]:[{userId,startDate:tomorrow,endDate:tomorrow,deletedAt:null,updatedAt:clock(),payload:{weatherLocation:cities.hangzhou}}],
      overrides:options.defaultOnly?[]:[{userId,isCurrent:true,supersededAt:null,effectiveFrom:today,effectiveThrough:tomorrow,location:cities.shanghai}],
      profiles:options.defaultOnly?[]:[{userId,isCurrent:true,supersededAt:null,location:cities.ningbo}],
    });
  }};
  const cache={get:async(key:any)=>{
    calls.push({id:key.locationId,endpoint:key.endpoint});
    const city=Object.keys(cities).find(c=>cities[c as FixtureCity].locationId===key.locationId) as FixtureCity;
    const i=city==="shanghai"?0:city==="hangzhou"?10:20;
    const meta={freshness:(options.staleAfter&&city==="ningbo"?"stale":"fresh")as "fresh"|"stale",
      updatedAt:"2026-12-24T16:"+String(11+i)+":00.000Z",fetchedAt:"2026-12-24T16:"+String(12+i)+":00.000Z",
      expiresAt:"2026-12-24T19:00:00.000Z",staleUntil:"2026-12-25T07:00:00.000Z",sources:["QWeather","Fixture "+city],license:["QWeather Developers License"]};
    const data=key.endpoint==="daily"?days.filter(d=>!(options.missingAfter&&city==="ningbo"&&d===after)).map((d,j)=>daily(d,10+i+j,city==="hangzhou"?3.4:undefined)):
      key.endpoint==="now"?{observedAt:time(today),temperatureC:10+i,weatherCode:"104",weatherText:"阴"}:
      days.flatMap(d=>Array.from({length:13},(_,h)=>({time:d+"T"+String(h+7).padStart(2,"0")+":00:00+08:00",temperatureC:10+i,weatherCode:"101",weatherText:"多云",rainProbability:80,precipitationMm:0.2,humidity:72,windGustKph:25,uvIndex:2,providerTimestampUnknown:true,
        ...(options.missingFeel&&city==="ningbo"&&h===3?{}:{feelsLikeC:i+h})})));
    return {...meta,data};
  }};
  const overview=new WeatherOverviewService({resolver,cache,provider:provider as any,clock});
  const locations={getProfile:async()=>({homeCity:options.defaultOnly?null:cities.ningbo,revision:1}),getOverride:async()=>({override:null,revision:0})};
  const weather=new AgentWeatherService({provider:provider as any,resolver,overview,getLocations:()=>locations as any,clock});
  return {weather,calls,resolveCalls};
}
describe("getToday additive date-specific QWeather forecasts",()=>{
  it("independently resolves Shanghai, Hangzhou, Ningbo with original metadata at Asia/Shanghai date boundary",async()=>{
    const {weather,calls,resolveCalls}=fixture({staleAfter:true});
    const result=await weather.today("fixture",today);
    expect(resolveCalls.slice().sort()).toEqual(days);
    expect(result.weather).toMatchObject({city:"上海",tempC:10,locationSource:"temporary_override"});
    expect(result.forecastDays).toMatchObject([
      {date:today,city:"上海",locationSource:"temporary_override",availabilityReason:"available",minC:8,maxC:12,dayCondition:"多云",nightCondition:"晴",currentTempC:10,currentCondition:"阴",currentWeatherCode:"104",updatedAt:"2026-12-24T16:11:00.000Z"},
      {date:tomorrow,city:"杭州",locationSource:"travel",availabilityReason:"available",minC:19,maxC:23,precipitationMm:3.4,updatedAt:"2026-12-24T16:21:00.000Z",fetchedAt:"2026-12-24T16:22:00.000Z",attribution:{label:"天气服务由 QWeather 提供",url:"https://www.qweather.com",sources:["Fixture hangzhou","QWeather"],license:["QWeather Developers License"]}},
      {date:after,city:"宁波",locationSource:"home_city",availabilityReason:"available",minC:30,maxC:34,stale:true},
    ]);
    const forecastDays=result.forecastDays!;
    expect(forecastDays[0]).toEqual(result.forecast);
    expect(forecastDays[0]).not.toHaveProperty("precipitationMm");
    expect(forecastDays[1]).not.toHaveProperty("currentTempC");
    expect(forecastDays[2]).not.toHaveProperty("currentTempC");
    expect(forecastDays[1]).not.toHaveProperty("rainProbability"); // not a whole-day QWeather value
    expect(calls.filter(c=>c.id!==cities.shanghai.locationId).map(c=>c.endpoint).sort()).toEqual(["daily","daily","hourly","hourly"]);
  });
  it("requires all local 13 hourly feelsLike points, includes true detail only on request",async()=>{
    const {weather}=fixture({missingFeel:true});
    const home=await weather.today("fixture",today);
    expect(home).not.toHaveProperty("weatherDetail");
    expect(home.forecastDays![0]).not.toHaveProperty("feelsLikeRange");
    expect(home.forecastDays![1]).toMatchObject({feelsLikeRange:{minC:10,maxC:22,sampleCount:13,fromLocalTime:"07:00",throughLocalTime:"19:00"}});
    expect(home.forecastDays![2]).not.toHaveProperty("feelsLikeRange");
    const result=await weather.today("fixture",tomorrow,true);
    expect(result.weather).toBeNull();
    expect(result.weatherDetail).toMatchObject({date:tomorrow,city:"杭州",timezone:"Asia/Shanghai",availabilityReason:"available",
      hours:[expect.objectContaining({time:tomorrow+"T07:00:00+08:00",localTime:"07:00",feelsLikeC:10,precipitationProbability:80,precipitationMm:0.2,windGustKph:25,humidity:72,uvIndex:2}),
      ...Array.from({length:12},()=>expect.any(Object))]});
    expect(JSON.parse(JSON.stringify(result.weatherDetail))).not.toHaveProperty("hourlyUpdatedAt");
  });
  it("returns selected future forecast without current temp, or previous-city/previous-day reuse",async()=>{
    const {weather,calls}=fixture({missingAfter:true});
    const next=await weather.today("fixture",tomorrow);
    expect(next.weather).toBeNull();
    expect(next.forecast).toMatchObject({date:tomorrow,city:"杭州",minC:19,maxC:23});
    expect(next.forecast).not.toHaveProperty("currentTempC");
    expect(next).not.toHaveProperty("forecastDays");
    expect(calls.every(c=>c.id===cities.hangzhou.locationId&&c.endpoint!=="now")).toBe(true);
    const later=await weather.today("fixture",after);
    expect(later.forecast).toMatchObject({date:after,city:"宁波",availabilityReason:"insufficient_evidence"});
    expect(later.forecast).not.toHaveProperty("minC");
    expect(later.forecast).not.toHaveProperty("currentTempC");
    const distant=await weather.today("fixture","2027-01-01");
    expect(distant.forecast).toMatchObject({availabilityReason:"forecast_out_of_range"});
    expect(distant.forecast).not.toHaveProperty("minC");
  });
  it("keeps the other cards when any one date cannot be resolved; default city is explicitly labelled",async()=>{
    const broken=await fixture({failingTomorrow:true}).weather.today("fixture",today);
    expect(broken.forecastDays).toMatchObject([{city:"上海",availabilityReason:"available"},{date:tomorrow,city:null,availabilityReason:"provider_unavailable"},{city:"宁波",availabilityReason:"available"}]);
    const def=await fixture({defaultOnly:true}).weather.today("fixture",today);
    expect(def.forecastDays?.map(f=>[f.date,f.city,f.locationSource])).toEqual(days.map(d=>[d,"上海","default_city"]));
  });
});

describe("hourly target-city timezone boundaries",()=>{
 it("uses destination local date even one date behind Shanghai, including a daylight-saving change",async()=>{
  const clock=()=>new Date("2026-03-07T16:30:00.000Z"); // Shanghai Mar 8, NYC Mar 7
  const city={locationId:"nyc-fixture",displayName:"纽约",timezone:"America/New_York",centroidLatitude:40.71,centroidLongitude:-74.0};
  const resolver={resolve:async(userId:string,date:string)=>resolveRecommendationContextSnapshot({userId,targetDate:date,contextResolvedAt:clock().toISOString(),travelPlans:[],overrides:[],profiles:[{userId,isCurrent:true,supersededAt:null,location:city}]})};
  const meta={freshness:"fresh" as const,updatedAt:"1970-01-01T00:00:00.000Z",fetchedAt:clock().toISOString(),expiresAt:"2026-03-07T17:30:00.000Z",staleUntil:"2026-03-07T22:30:00.000Z",sources:["https://developer.qweather.com/attribution.html"],license:[]};
  const cache={get:async(key:any)=>{
   const data=key.endpoint==="daily"?["2026-03-08","2026-03-09","2026-03-10"].map(d=>daily(d,10)):
    key.endpoint==="hourly"?Array.from({length:96},(_,i)=>({time:new Date(Date.parse("2026-03-07T17:00:00Z")+i*3600000).toISOString(),providerTimestampUnknown:true,weatherCode:"100",weatherText:"晴",temperatureC:15,feelsLikeC:i})):undefined;
   if(!data)throw Error("future local day must not query now");
   return {...meta,updatedAt:key.endpoint==="daily"?"2026-03-07T16:00:00.000Z":meta.updatedAt,data};
  }};
  const overview=new WeatherOverviewService({resolver,cache,provider:{} as any,clock});
  const weather=new AgentWeatherService({resolver,overview,provider:{} as any,clock,getLocations:()=>({getProfile:async()=>({homeCity:city,revision:1}),getOverride:async()=>({override:null,revision:0})} as any)});
  const result=await weather.today("synthetic","2026-03-08");
  expect(result.forecastDays![2]).toMatchObject({date:"2026-03-10",city:"纽约",feelsLikeRange:{sampleCount:13}});
  const detail=await weather.today("synthetic","2026-03-08",true);
  const rows=detail.weatherDetail!.hours;
  expect(rows).toHaveLength(23); // DST skips 02:00; all timestamps actual UTC.
  expect(rows.some(h=>h.localTime==="02:00")).toBe(false);
  expect(rows.find(h=>h.localTime==="07:00")).toMatchObject({time:"2026-03-08T11:00:00.000Z"});
 });

 it("omits updatedAt/currentUpdatedAt/hourlyUpdatedAt for all-v1 responses while preserving fetchedAt and observedAt without 1970 sentinel",async()=>{
  const resolver={resolve:async(userId:string,date:string)=>resolveRecommendationContextSnapshot({userId,targetDate:date,contextResolvedAt:ts,travelPlans:[],overrides:[],profiles:[{userId,isCurrent:true,supersededAt:null,location:cities.shanghai}]})};
  const fetchedAt="2026-12-24T16:28:00.000Z";
  const cache={get:async(key:any)=>({
   freshness:"fresh" as const,
   updatedAt:"1970-01-01T00:00:00.000Z",
   fetchedAt,
   expiresAt:"2026-12-24T19:00:00.000Z",
   staleUntil:"2026-12-25T07:00:00.000Z",
   sources:["https://developer.qweather.com/attribution.html"],
   license:[],
   data:key.endpoint==="daily"?days.map(d=>({...daily(d,10),providerTimestampUnknown:true,sourceVersion:"v1"})):
    key.endpoint==="now"?{observedAt:"2026-12-24T16:20:00.000Z",providerTimestampUnknown:true,sourceVersion:"v1",temperatureC:10,feelsLikeC:8,weatherCode:"104",weatherText:"阴"}:
    days.flatMap(d=>Array.from({length:13},(_,h)=>({time:d+"T"+String(h+7).padStart(2,"0")+":00:00+08:00",providerTimestampUnknown:true,sourceVersion:"v1",temperatureC:10,feelsLikeC:h+2,weatherCode:"101",weatherText:"多云"}))),
  })};
  const overview=new WeatherOverviewService({resolver,cache,provider:{} as any,clock});
  const weather=new AgentWeatherService({resolver,overview,provider:{} as any,clock,getLocations:()=>({getProfile:async()=>({homeCity:cities.shanghai,revision:1}),getOverride:async()=>({override:null,revision:0})} as any)});
  const result=await weather.today("v1-fixture",today,true);
  const serialized=JSON.stringify(result);
  expect(serialized).not.toContain("1970-01-01");
  expect(result.weather).not.toHaveProperty("updatedAt");
  expect(result.weather).toMatchObject({fetchedAt,observedAt:"2026-12-24T16:20:00.000Z"});
  expect(result.weatherStatus).not.toHaveProperty("updatedAt");
  expect(result.weatherStatus).toMatchObject({availabilityReason:"available",fetchedAt,timestampSource:"fetched"});
  expect(result.forecast).not.toHaveProperty("updatedAt");
  expect(result.forecast).not.toHaveProperty("currentUpdatedAt");
  expect(result.forecast).toMatchObject({fetchedAt,currentFetchedAt:fetchedAt,currentObservedAt:"2026-12-24T16:20:00.000Z"});
  expect(result.weatherDetail).not.toHaveProperty("hourlyUpdatedAt");
  expect(result.weatherDetail?.daily).not.toHaveProperty("updatedAt");
  expect(result.weatherDetail).toMatchObject({hourlyFetchedAt:fetchedAt});
  expect(result.forecastDays![1]).not.toHaveProperty("updatedAt");
  expect(result.forecastDays![1]?.feelsLikeRange).not.toHaveProperty("updatedAt");
  expect(result.forecastDays![1]?.feelsLikeRange).toMatchObject({fetchedAt});
 });

 it("projects authoritative isNight/currentIsNight/sunrise/sunset/timezone after sunset and omits isNight when astro data is missing",async()=>{
  const eveningClock=()=>new Date("2026-12-25T09:30:00.000Z"); // 17:30 Asia/Shanghai
  const evTs=eveningClock().toISOString();
  const resolver={resolve:async(userId:string,date:string)=>resolveRecommendationContextSnapshot({userId,targetDate:date,contextResolvedAt:evTs,travelPlans:[],overrides:[],profiles:[{userId,isCurrent:true,supersededAt:null,location:cities.shanghai}]})};
  const makeCache=(withAstro:boolean)=>({get:async(key:any)=>({
   freshness:"fresh" as const,
   updatedAt:"1970-01-01T00:00:00.000Z",
   fetchedAt:evTs,
   expiresAt:"2026-12-25T12:00:00.000Z",
   staleUntil:"2026-12-25T18:00:00.000Z",
   sources:["https://developer.qweather.com/attribution.html"],
   license:[],
   data:key.endpoint==="daily"?days.map(d=>({...daily(d,10),providerTimestampUnknown:true,sourceVersion:"v1",...(withAstro?{sunrise:"06:53",sunset:"17:05"}:{})})):
    key.endpoint==="now"?{observedAt:"2026-12-25T09:20:00.000Z",providerTimestampUnknown:true,sourceVersion:"v1",temperatureC:7,feelsLikeC:5,weatherCode:"100",weatherText:"晴"}:
    Array.from({length:48},(_,idx)=>{const d=idx<24?today:tomorrow;const h=idx%24;return {time:d+"T"+String(h).padStart(2,"0")+":00:00+08:00",providerTimestampUnknown:true,sourceVersion:"v1",temperatureC:6,feelsLikeC:4,weatherCode:"100",weatherText:"晴"};}),
  })});

  const withAstroWeather=new AgentWeatherService({resolver,overview:new WeatherOverviewService({resolver,cache:makeCache(true),provider:{} as any,clock:eveningClock}),provider:{} as any,clock:eveningClock,getLocations:()=>({getProfile:async()=>({homeCity:cities.shanghai,revision:1}),getOverride:async()=>({override:null,revision:0})} as any)});
  const nightRes=await withAstroWeather.today("night-fixture",today,true);
  expect(nightRes.weather).toMatchObject({isNight:true});
  expect(nightRes.forecast).toMatchObject({timezone:"Asia/Shanghai",sunrise:"06:53",sunset:"17:05",currentIsNight:true});
  expect(nightRes.forecastDays![1]).not.toHaveProperty("currentIsNight");
  const todayHours=new Map(nightRes.weatherDetail!.hours.map((h:any)=>[h.localTime,h.isNight]));
  expect(todayHours.get("18:00")).toBe(true);
  expect(todayHours.get("22:00")).toBe(true);

  const tomorrowRes=await withAstroWeather.today("night-fixture",tomorrow,true);
  const tomorrowHours=new Map(tomorrowRes.weatherDetail!.hours.map((h:any)=>[h.localTime,h.isNight]));
  expect(tomorrowHours.get("05:00")).toBe(true);
  expect(tomorrowHours.get("07:00")).toBe(false);
  expect(tomorrowHours.get("14:00")).toBe(false);
  expect(tomorrowHours.get("18:00")).toBe(true);
  expect(tomorrowHours.get("22:00")).toBe(true);

  const noAstroWeather=new AgentWeatherService({resolver,overview:new WeatherOverviewService({resolver,cache:makeCache(false),provider:{} as any,clock:eveningClock}),provider:{} as any,clock:eveningClock,getLocations:()=>({getProfile:async()=>({homeCity:cities.shanghai,revision:1}),getOverride:async()=>({override:null,revision:0})} as any)});
  const polarRes=await noAstroWeather.today("polar-fixture",today,true);
  expect(polarRes.weather).not.toHaveProperty("isNight");
  expect(polarRes.forecast).not.toHaveProperty("currentIsNight");
  expect(polarRes.weatherDetail!.hours[0]).not.toHaveProperty("isNight");
 });
});
