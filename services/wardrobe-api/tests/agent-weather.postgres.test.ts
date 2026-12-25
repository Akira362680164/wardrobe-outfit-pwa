import { randomUUID } from "node:crypto";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll,beforeAll,describe,expect,it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import Fastify from "fastify";
import * as schema from "../src/db/schema.js";
import { AgentOwnerAdmin } from "../src/agent/owner-admin.js";
import { PersonalAgentGrantService } from "../src/agent/grants.js";
import { AgentWeatherService, WEATHER_READ_ARGS } from "../src/agent/ui-weather.js";
import { registerPersonalAgentRoutes } from "../src/agent/routes.js";
import { WorkspaceQueryService } from "../src/workspace/query-service.js";
import { WorkspaceCommandService } from "../src/workspace/command-service.js";
import { AssetService } from "../src/assets/service.js";
import { LocalFileStorageProvider } from "../src/storage/local-file-storage.js";
import { RecommendationContextResolver } from "../src/recommendations/context-resolver.js";
import { WeatherOverviewService } from "../src/weather/overview-service.js";
import { WeatherLocationService } from "../src/weather/location-service.js";
import { WeatherCacheService } from "../src/weather/cache-service.js";
import { PostgresWeatherCacheRepository } from "../src/weather/cache-repository.js";
import type { QWeatherProviderLike } from "../src/weather/qweather-provider.js";

const url = new URL(process.env.WARDROBE_AGENT_TEST_DATABASE_URL??"");
if(!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||url.pathname!=="/wardrobe_agent_test")throw Error("isolated weather test database required");
const pool=new Pool({connectionString:url.toString(),max:12}),db=drizzle(pool,{schema});
const app=Fastify(),owners=new AgentOwnerAdmin(db),grants=new PersonalAgentGrantService(db,{approvedOwnersOnly:true});
const tmp=mkdtempSync(join(tmpdir(),"wardora-weather-test-"));
const scopes=["wardrobe:read","wardrobe:write","images:read"] as const;
let ownerA:Awaited<ReturnType<typeof owners.approve>>,ownerB:typeof ownerA,readOnly:typeof ownerA;
const testDate="2026-12-24",clock=()=>new Date("2026-12-24T09:00:00.000Z");
const locations={
  "101020100":{locationId:"101020100",displayName:"上海",timezone:"Asia/Shanghai",country:"中国",centroidLatitude:31.23,centroidLongitude:121.47},
  "101010100":{locationId:"101010100",displayName:"北京",timezone:"Asia/Shanghai",country:"中国"},
  "101280601":{locationId:"101280601",displayName:"深圳",timezone:"Asia/Shanghai",country:"中国"},
  "101210101":{locationId:"101210101",displayName:"杭州",timezone:"Asia/Shanghai",country:"中国"},
  "101210401":{locationId:"101210401",displayName:"宁波",timezone:"Asia/Shanghai",country:"中国"},
};
type Key=keyof typeof locations;
let providerCalls=0,aqiCalls=0;
const values=(id:string)=>id==="101010100"?-1:id==="101280601"?22:id==="101210101"?11:id==="101210401"?15:8;
const meta={updatedAt:"2026-12-24T08:50:00.000Z",sources:["QWeather"],license:["QWeather Developers License"]};
const provider:QWeatherProviderLike={
  getLocationById:async id=>{const location=locations[id as Key];if(!location)throw Error("unknown fixture location");return location;},
  searchLocations:async q=>Object.values(locations).filter(l=>l.displayName.includes(q)),
  resolveCoordinates:async()=>[],
  getAirQuality:async (loc,kind)=>{
   aqiCalls++;
   const index=(n:number)=>({standardCode:"cn-mee",standardName:"AQI (CN)",index:n,displayIndex:String(n),level:"1",category:"优",color:{red:0,green:228,blue:0,alpha:1},advice:"合成建议"});
   const rows=kind==="current"?[{indexes:[index(values(loc.locationId)+20)]}]:["2026-12-23","2026-12-24","2026-12-25"].map((d,i)=>({forecastStartTime:d+"T16:00:00Z",forecastEndTime:["2026-12-24","2026-12-25","2026-12-26"][i]+"T16:00:00Z",indexes:[index(values(loc.locationId)+30+i)]}));
   return {rows,attributions:["https://developer.qweather.com/attribution.html"]};
  },
  getNow:async id=>{providerCalls++;return {...meta,data:{observedAt:meta.updatedAt,temperatureC:values(id),feelsLikeC:values(id)-1,weatherCode:"101",weatherText:"多云"}};},
  getDaily:async id=>{providerCalls++;return {...meta,data:[testDate,"2026-12-25","2026-12-26"].map((date,offset)=>({date,temperatureMinC:values(id)-2+offset,temperatureMaxC:values(id)+1+offset,dayWeatherCode:"101",dayWeatherText:"多云",nightWeatherCode:"151",nightWeatherText:"多云"}))};},
  getHourly:async ()=>{throw Error("v7 hourly should not be called where v1 is supported")},
  getHourlyDetailed:async loc=>{providerCalls++;const id=loc.locationId;return {...meta,updatedAt:"1970-01-01T00:00:00.000Z",sources:["https://developer.qweather.com/attribution.html"],license:[],data:[testDate,"2026-12-25","2026-12-26"].flatMap(d=>Array.from({length:24},(_,h)=>({time:new Date(d+"T"+String(h).padStart(2,"0")+":00:00+08:00").toISOString(),temperatureC:values(id),feelsLikeC:values(id)+h-12,weatherCode:"101",weatherText:"多云",providerTimestampUnknown:true as const,sourceVersion:"v1" as const,rainProbability:35,precipitationMm:0.3,windGustKph:36,uvIndex:2,humidity:71})))};},
};
const resolver=new RecommendationContextResolver(pool,clock);
const overview=new WeatherOverviewService({pool,resolver,provider,cache:new WeatherCacheService(new PostgresWeatherCacheRepository(pool),clock),clock});
const weather=new AgentWeatherService({provider,resolver,overview,clock,getLocations:grantId=>new WeatherLocationService(pool,provider,clock,grantId)});
const makeKey=()=>`weather-test-${randomUUID()}`;
beforeAll(async()=>{
 // Clear only deterministic fixture cities in the explicitly isolated local test DB.
 await pool.query("delete from weather_cache where location_id=any($1::text[])",[Object.keys(locations)]);
 ownerA=await owners.approve({ownerKey:makeKey(),scopes:[...scopes]});
 ownerB=await owners.approve({ownerKey:makeKey(),scopes:[...scopes]});
 readOnly=await owners.approve({ownerKey:makeKey(),scopes:["wardrobe:read"]});
 registerPersonalAgentRoutes(app,grants,null,new WorkspaceQueryService(db),new WorkspaceCommandService(db),
  new AssetService(new LocalFileStorageProvider(tmp,16*1024*1024),db),{manageBySession:false,weather});
});
afterAll(async()=>{
 await app.close();for(const owner of [ownerA,ownerB,readOnly])if(owner)await pool.query("delete from users where id=$1",[owner.owner.id]);
 await pool.end();rmSync(tmp,{recursive:true,force:true});
});
const header=(owner:typeof ownerA)=>({authorization:"Bearer "+owner.accessToken});
async function call(owner:typeof ownerA,action:string,args:Record<string,unknown>={},mode:"dot"|"muse"="dot"){
 return app.inject({method:"POST",url:"/api/agent/ui/actions",headers:{...header(owner),"x-wardrobe-ui-mode":mode},payload:{action,args}});
}
async function native(owner:typeof ownerA,name:string,args:Record<string,unknown>={}){
 return app.inject({method:"POST",url:"/wardrobe/mcp",headers:header(owner),payload:{jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}}});
}
const dateArgs={date:testDate};
describe("real token-only HTTP and MCP owner-scoped weather",()=>{
 it("returns default Shanghai without saving a location, caches shared weather, and never changes business version",async()=>{
  const before=providerCalls;
  const a=(await call(ownerA,"getToday",dateArgs)).json().data;
  const b=(await native(ownerB,"getToday",dateArgs)).json().result.structuredContent.data;
  expect(a.weather).toMatchObject({city:"上海",locationSource:"default_city",tempC:8,minC:6,maxC:9});
  expect(a.weather.attribution.label).toContain("QWeather");
  expect(a.forecastDays).toMatchObject([
    {date:testDate,city:"上海",minC:6,maxC:9,currentTempC:8,locationSource:"default_city"},
    {date:"2026-12-25",city:"上海",minC:7,maxC:10,locationSource:"default_city"},
    {date:"2026-12-26",city:"上海",minC:8,maxC:11,locationSource:"default_city"},
  ]);
  expect(a.forecastDays[1]).not.toHaveProperty("currentTempC");
  expect(b.forecastDays).toEqual(a.forecastDays);
  expect(b.weather).toEqual(a.weather);
  expect(a.weatherLocationSettings).toMatchObject({homeCity:null,homeRevision:0,temporaryOverride:null,overrideRevision:0});
  expect(providerCalls-before).toBe(3);
  expect(aqiCalls).toBe(0); // normal page/list polling never touches AQI.
  const aDetail=(await call(ownerA,"getToday",{...dateArgs,includeWeatherDetail:true})).json().data;
  const bDetail=(await native(ownerB,"getToday",{...dateArgs,includeWeatherDetail:true})).json().result.structuredContent.data;
  expect(aDetail.weatherDetail).toMatchObject({airQualityStatus:"available",airQuality:{kind:"current",index:28,standardCode:"cn-mee",city:"上海",date:testDate}});
  expect(bDetail.weatherDetail.airQuality).toEqual(aDetail.weatherDetail.airQuality);
  expect(aqiCalls).toBe(1); // both owners share same public-city result, not owner data.
  expect(a.syncVersion).toBe(0);expect(b.syncVersion).toBe(0);
  expect((await pool.query("select count(*)::int n from user_location_profiles where user_id in ($1,$2)",[ownerA.owner.id,ownerB.owner.id])).rows[0].n).toBe(0);
 });
 it("lets one owner choose a city through native tools, rejects stale revisions and isolates the other owner",async()=>{
  const search=(await native(ownerA,"searchWeatherLocations",{q:"深圳"})).json().result.structuredContent.data;
  expect(search.candidates).toMatchObject([{locationId:"101280601",displayName:"深圳"}]);
  const change={kind:"home_city",locationId:"101280601",expectedRevision:0,clientMutationId:randomUUID()};
  const receipt=(await native(ownerA,"setWeatherLocation",change)).json().result.structuredContent.data;
  expect(receipt).toMatchObject({homeCity:{displayName:"深圳"},revision:1});
  expect((await call(ownerA,"setWeatherLocation",change)).json().data).toEqual(receipt);
  expect((await call(ownerA,"setWeatherLocation",{...change,clientMutationId:randomUUID()})).statusCode).toBe(409);
  const a=(await call(ownerA,"getToday",dateArgs)).json().data;
  const b=(await call(ownerB,"getToday",dateArgs)).json().data;
  expect(a.weather).toMatchObject({city:"深圳",tempC:22,locationSource:"home_city"});
  expect(b.weather).toMatchObject({city:"上海",tempC:8,locationSource:"default_city"});
  expect(a.syncVersion).toBe(0);expect(b.syncVersion).toBe(0);
 });
 it("temporary manual override wins over home; clear restores home; foreign override and read-only writes rejected",async()=>{
  const input={kind:"temporary_override",locationId:"101010100",expectedRevision:0,clientMutationId:randomUUID()};
  const response=await call(ownerA,"setWeatherLocation",input);
  expect(response.statusCode,response.body).toBe(200);
  const result=response.json().data;
  expect(result.temporaryOverride).toMatchObject({source:"manual_city",effectiveFrom:testDate,effectiveThrough:"2026-12-25",location:{displayName:"北京"}});
  expect((await call(ownerA,"getToday",dateArgs)).json().data.weather).toMatchObject({city:"北京",tempC:-1,locationSource:"temporary_override"});
  expect((await call(ownerB,"getToday",dateArgs)).json().data.weather).toMatchObject({city:"上海"});
  const forecast=(await call(ownerA,"getToday",dateArgs)).json().data.forecastDays;
  expect(forecast.map((x:any)=>[x.date,x.city,x.locationSource])).toEqual([[testDate,"北京","temporary_override"],["2026-12-25","北京","temporary_override"],["2026-12-26","深圳","home_city"]]);
  const tomorrow=(await native(ownerA,"getToday",{date:"2026-12-25"})).json().result.structuredContent.data;
  expect(tomorrow.weather).toBeNull();
  expect(tomorrow.forecast).toMatchObject({date:"2026-12-25",city:"北京",minC:-2,maxC:1});
  expect(tomorrow.forecast).not.toHaveProperty("currentTempC");
  expect((await native(readOnly,"setWeatherLocation",input)).json().result.structuredContent.error.code).toBe("not_connected");
  expect((await call(ownerB,"setWeatherLocation",{...input,expectedRevision:1})).statusCode).toBe(409);
  expect((await call(ownerA,"setWeatherLocation",{...input,locationId:null,expectedRevision:1,clientMutationId:randomUUID()})).statusCode).toBe(200);
  expect((await call(ownerA,"getToday",dateArgs)).json().data.weather).toMatchObject({city:"深圳"});
  const bad=await app.inject({method:"POST",url:"/api/agent/ui/actions",payload:{action:"getToday",args:dateArgs}});
  expect(bad.statusCode).toBe(401);
  const readCatalog=(await app.inject({method:"POST",url:"/wardrobe/mcp",headers:header(readOnly),payload:{jsonrpc:"2.0",id:1,method:"tools/list"}})).json().result.tools;
  expect(readCatalog).toHaveLength(17);expect(readCatalog.some((t:any)=>t.name==="setWeatherLocation")).toBe(false);
 });
 it("resolves three distinct cities per date in the real PostgreSQL token-only path with shared hourly cache and no future now requests",async()=>{
  const owner=await owners.approve({ownerKey:makeKey(),scopes:[...scopes]});
  try{
   const uid=owner.owner.id;
   expect((await call(owner,"setWeatherLocation",{kind:"home_city",locationId:"101210401",expectedRevision:0,clientMutationId:randomUUID()})).statusCode).toBe(200);
   expect((await call(owner,"setWeatherLocation",{kind:"temporary_override",locationId:"101020100",expectedRevision:0,clientMutationId:randomUUID()})).statusCode).toBe(200);
   // Confirmed travel fixture for tomorrow only, taking priority over the override.
   const loc=locations["101210101"];
   await pool.query("insert into trip_plans (user_id,origin_device_id,start_date,end_date,payload) values ($1,'synthetic-fixture',$2,$2,$3::jsonb)",
     [uid,"2026-12-25",JSON.stringify({weatherLocation:{locationId:loc.locationId,displayName:loc.displayName,timezone:loc.timezone}})]);
   const before=providerCalls;
   const snapshot=(await call(owner,"getToday",dateArgs)).json().data;
   expect(snapshot.forecastDays).toMatchObject([
    {date:testDate,city:"上海",locationSource:"temporary_override",minC:6,maxC:9,currentTempC:8},
    {date:"2026-12-25",city:"杭州",locationSource:"travel",minC:10,maxC:13},
    {date:"2026-12-26",city:"宁波",locationSource:"home_city",minC:15,maxC:18},
   ]);
   expect(snapshot.forecastDays[1]).not.toHaveProperty("currentTempC");
   expect(snapshot.forecastDays[2]).not.toHaveProperty("currentTempC");
   expect(providerCalls-before).toBe(4); // 2 new cities: one daily and one hourly each.
   const next=(await native(owner,"getToday",dateArgs)).json().result.structuredContent.data;
   expect(next.forecastDays).toEqual(snapshot.forecastDays);
   expect(providerCalls-before).toBe(4); // periodic refresh hits the shared cache.
   expect(snapshot.forecastDays[1].feelsLikeRange).toMatchObject({minC:6,maxC:18,sampleCount:13});
   expect(snapshot.forecastDays[2].feelsLikeRange).toMatchObject({minC:10,maxC:22});
   const detail=(await native(owner,"getToday",{date:"2026-12-25",includeWeatherDetail:true})).json().result.structuredContent.data;
   expect(detail.weather).toBeNull();
   expect(detail.weatherDetail).toMatchObject({city:"杭州",date:"2026-12-25",timezone:"Asia/Shanghai",attribution:{sources:expect.arrayContaining(["https://developer.qweather.com/attribution.html"])}});
   expect(detail.weatherDetail.hours).toHaveLength(24);
   expect(detail.weatherDetail.hours[7]).toMatchObject({localTime:"07:00",feelsLikeC:6,precipitationProbability:35,precipitationMm:0.3,windGustKph:36,uvIndex:2});
   expect(detail.weatherDetail).not.toHaveProperty("hourlyUpdatedAt");
   expect(detail.weatherDetail).toMatchObject({airQualityStatus:"available",airQuality:{date:"2026-12-25",city:"杭州",kind:"daily",index:42}});
   const aqiBefore=aqiCalls;
   expect((await call(owner,"getToday",{date:"2026-12-25",includeWeatherDetail:true})).json().data.weatherDetail.airQuality).toEqual(detail.weatherDetail.airQuality);
   expect(aqiCalls).toBe(aqiBefore);
   expect(providerCalls-before).toBe(4); // explicit detail reuses shared hourly/daily cache.
   const todayDetail=(await call(owner,"getToday",{date:testDate,includeWeatherDetail:true})).json().data;
   expect(todayDetail.weatherDetail.hours.map((h:any)=>h.localTime)).toEqual(["17:00","18:00","19:00","20:00","21:00","22:00","23:00"]);
   expect(todayDetail.forecast).not.toHaveProperty("feelsLikeRange");
   expect(todayDetail.weatherDetail.airQuality).toMatchObject({kind:"current",city:"上海",index:28,date:testDate});
   expect((await native(ownerB,"getToday",{date:"2026-12-25",includeWeatherDetail:true})).json().result.structuredContent.data.weatherDetail.airQuality).toMatchObject({kind:"daily",city:"上海",index:39});
   expect(aqiCalls).toBe(aqiBefore+1);
   expect((await call(ownerB,"getToday",dateArgs)).json().data.forecastDays.map((x:any)=>x.city)).toEqual(["上海","上海","上海"]);
  }finally{await pool.query("delete from users where id=$1",[owner.owner.id]);}
 });

 it("isolates exact-date revisions and mutations, prioritizes explicit dates over trips, and clears only one day",async()=>{
  const owner=await owners.approve({ownerKey:makeKey(),scopes:[...scopes]});
  try{
   const uid=owner.owner.id, tomorrow="2026-12-25",after="2026-12-26";
   const machine=(date:string,locationId:string|null,expectedRevision=0,clientMutationId=randomUUID())=>({kind:"date_override",date,locationId,expectedRevision,clientMutationId});
   const get=async(d=testDate)=>(await call(owner,"getToday",{date:d})).json().data;
   const initial=await get();
   expect(initial.weatherLocationSettings.dateOverrides).toMatchObject([testDate,tomorrow,after].map(date=>({date,location:null,revision:0})));
   expect(initial.syncVersion).toBe(0);
   const legacy={kind:"temporary_override",locationId:"101280601",expectedRevision:0,clientMutationId:randomUUID()};
   expect((await call(owner,"setWeatherLocation",legacy)).statusCode).toBe(200);
   await pool.query("insert into trip_plans (user_id,origin_device_id,start_date,end_date,payload) values ($1,'synthetic-date-fixture',$2,$2,$3::jsonb)",[uid,tomorrow,JSON.stringify({weatherLocation:{locationId:"101010100",displayName:"北京",timezone:"Asia/Shanghai"}})]);
   const a=machine(testDate,"101020100"),b=machine(tomorrow,"101210101"),c=machine(after,"101210401");
   const responses=await Promise.all([call(owner,"setWeatherLocation",a),call(owner,"setWeatherLocation",b),call(owner,"setWeatherLocation",c)]);
   expect(responses.every(r=>r.statusCode===200)).toBe(true);
   expect(responses.map(r=>r.json().data)).toMatchObject([{date:testDate,revision:1,location:{displayName:"上海"}},{date:tomorrow,revision:1,location:{displayName:"杭州"}},{date:after,revision:1,location:{displayName:"宁波"}}]);
   const saved=await get();
   expect(saved.forecastDays.map((d:any)=>[d.date,d.city,d.locationSource])).toEqual([[testDate,"上海","date_override"],[tomorrow,"杭州","date_override"],[after,"宁波","date_override"]]);
   expect(saved.weatherLocationSettings.dateOverrides.map((d:any)=>[d.date,d.revision,d.location.displayName])).toEqual([[testDate,1,"上海"],[tomorrow,1,"杭州"],[after,1,"宁波"]]);
   expect(saved.weatherLocationSettings.temporaryOverride.location.displayName).toBe("深圳");
   expect((await native(owner,"setWeatherLocation",b)).json().result.structuredContent.data).toEqual(responses[1]!.json().data);
   const reused=await call(owner,"setWeatherLocation",{...b,date:after});
   expect(reused.statusCode).toBe(409);
   const stale=await call(owner,"setWeatherLocation",machine(tomorrow,"101280601"));
   expect(stale.statusCode).toBe(409);
   expect(stale.json().error.current).toMatchObject({date:tomorrow,revision:1});
   const wrongRevision=await call(owner,"setWeatherLocation",machine(after,"101280601",2));
   expect(wrongRevision.statusCode).toBe(409);
   const clear=machine(tomorrow,null,1);
   expect((await native(owner,"setWeatherLocation",clear)).json().result.structuredContent.data).toMatchObject({kind:"date_override",date:tomorrow,revision:2,location:null});
   const cleared=await get();
   expect(cleared.forecastDays.map((d:any)=>[d.city,d.locationSource])).toEqual([["上海","date_override"],["北京","travel"],["宁波","date_override"]]);
   expect(cleared.weatherLocationSettings.dateOverrides).toMatchObject([{date:testDate,revision:1},{date:tomorrow,revision:2,location:null},{date:after,revision:1}]);
   // Old idempotent receipt must not resurrect a cleared date.
   expect((await call(owner,"setWeatherLocation",b)).json().data).toEqual(responses[1]!.json().data);
   expect((await get()).forecastDays[1].city).toBe("北京");
   expect((await call(owner,"setWeatherLocation",machine(testDate,null,1))).json().data).toMatchObject({date:testDate,revision:2,location:null});
   expect((await get()).forecastDays[0]).toMatchObject({city:"深圳",locationSource:"temporary_override"});
   const distant="2028-02-29";
   const d=machine(distant,"101210101");
   const same=await Promise.all([call(owner,"setWeatherLocation",d),call(owner,"setWeatherLocation",d)]);
   expect(same.map(r=>r.statusCode)).toEqual([200,200]);expect(same[0]!.json().data).toEqual(same[1]!.json().data);
   const contenders=await Promise.all([call(owner,"setWeatherLocation",machine(distant,"101210101",1)),call(owner,"setWeatherLocation",machine(distant,"101210101",1))]);
   expect(contenders.map(r=>r.statusCode).sort()).toEqual([200,409]);
   expect((await get(distant)).weatherLocationSettings.dateOverrides).toContainEqual(expect.objectContaining({date:distant,revision:2,location:expect.objectContaining({displayName:"杭州"})}));
   for(const invalid of [{...machine("2027-02-29","101020100")},{...a,date:undefined},{...legacy,date:tomorrow},{...a,date:"tomorrow"}]){
     expect((await call(owner,"setWeatherLocation",invalid)).statusCode).toBe(400);
   }
   const other=(await call(ownerB,"getToday",dateArgs)).json().data;
   expect(other.weatherLocationSettings.dateOverrides.every((d:any)=>d.revision===0&&d.location===null)).toBe(true);
   expect(other.forecastDays.map((f:any)=>f.city)).toEqual(["上海","上海","上海"]);
   expect((await native(readOnly,"setWeatherLocation",machine(after,"101210401"))).json().result.structuredContent.error.code).toBe("not_connected");
   // The underlying resolver's legacy contract remains compatible with
   // old recommendation snapshots and rollback. The exact setting is read
   // by the current core resolver and only Agent UI labels date_override.
   const core=await resolver.resolve(uid,after);
   expect(core).toMatchObject({resolvedLocation:{displayName:"宁波"},locationSource:"temporary_override"});
   expect((await get()).syncVersion).toBe(0);
   expect((await pool.query("select count(*)::int n from location_date_overrides where user_id=$1 and is_current=true",[uid])).rows[0].n).toBe(1);
   expect((await pool.query("select count(*)::int n from weather_exact_date_overrides where user_id=$1 and is_current=true",[uid])).rows[0].n).toBe(4);
  }finally{await pool.query("delete from users where id=$1",[owner.owner.id]);}
 });

 it("skips QWeather lookup on exact-date replay/conflict and honors approvedOwnersOnly mode boundary", async () => {
  let geoLookups = 0;
  const countingProvider: QWeatherProviderLike = {
   ...provider,
   getLocationById: async id => {
    geoLookups++;
    return provider.getLocationById(id);
   },
  };
  const owner = await owners.approve({ ownerKey: makeKey(), scopes: [...scopes] });
  const museUid = randomUUID();
  let museGrantId = "";
  try {
   await pool.query("insert into users (id, display_name) values ($1, 'Synthetic Accounts User')", [museUid]);
   const museGrant = await grants.create({ userId: museUid, client: "muse", label: "Accounts Muse", scopes: ["wardrobe:read", "wardrobe:write"] });
   museGrantId = museGrant.grant.id;

   const prodLoc = new WeatherLocationService(pool, countingProvider, clock, owner.grant.id, { approvedOwnersOnly: true });
   const mutId = randomUUID();
   const cmd = { date: "2026-12-28", locationId: "101210101", expectedRevision: 0, clientMutationId: mutId };
   const first = await prodLoc.setDateOverride(owner.owner.id, cmd);
   expect(first.revision).toBe(1);
   expect(geoLookups).toBe(1);

   // Replay and revision conflict must return BEFORE calling external QWeather
   const replay = await prodLoc.setDateOverride(owner.owner.id, cmd);
   expect(replay).toEqual(first);
   await expect(prodLoc.setDateOverride(owner.owner.id, { ...cmd, clientMutationId: randomUUID() })).rejects.toMatchObject({ code: "revision_conflict" });
   await expect(prodLoc.setDateOverride(owner.owner.id, { ...cmd, date: "2026-12-29" })).rejects.toMatchObject({ code: "mutation_conflict" });
   expect(geoLookups).toBe(1);

   // token-only (approvedOwnersOnly: true) rejects non-personal accounts grant
   const prodMuseLoc = new WeatherLocationService(pool, countingProvider, clock, museGrantId, { approvedOwnersOnly: true });
   await expect(prodMuseLoc.setDateOverride(museUid, { date: "2026-12-28", locationId: "101210101", expectedRevision: 0, clientMutationId: randomUUID() })).rejects.toMatchObject({ statusCode: 403 });
   expect(geoLookups).toBe(1);

   // accounts mode (approvedOwnersOnly: false) allows active muse grant
   const accountsMuseLoc = new WeatherLocationService(pool, countingProvider, clock, museGrantId, { approvedOwnersOnly: false });
   const accountsSaved = await accountsMuseLoc.setDateOverride(museUid, { date: "2026-12-28", locationId: "101210101", expectedRevision: 0, clientMutationId: randomUUID() });
   expect(accountsSaved).toMatchObject({ date: "2026-12-28", revision: 1, location: { displayName: "杭州" } });
   expect(geoLookups).toBe(2);
  } finally {
   await pool.query("delete from users where id = any($1::uuid[])", [[owner.owner.id, museUid]]);
  }
 });

 it("lists exact-date weather overrides via DB-only pagination with owner isolation and includeCleared (G3)", async () => {
  let geoLookups = 0;
  const countingProvider: QWeatherProviderLike = {
   ...provider,
   getLocationById: async id => {
    geoLookups++;
    return provider.getLocationById(id);
   },
  };
  const ownerA = await owners.approve({ ownerKey: makeKey(), scopes: [...scopes] });
  const ownerB = await owners.approve({ ownerKey: makeKey(), scopes: [...scopes] });
  try {
   const weatherA = new AgentWeatherService({ provider: countingProvider, resolver, overview: {} as any, clock, getLocations: g => new WeatherLocationService(pool, countingProvider, clock, g) });
   const grantA = { ...ownerA.grant, userId: ownerA.owner.id };
   await weatherA.set(grantA, { kind: "date_override", date: "2027-01-05", locationId: "101210101", expectedRevision: 0, clientMutationId: randomUUID() });
   await weatherA.set(grantA, { kind: "date_override", date: "2027-01-10", locationId: "101210401", expectedRevision: 0, clientMutationId: randomUUID() });
   await weatherA.set(grantA, { kind: "date_override", date: "2027-01-15", locationId: "101020100", expectedRevision: 0, clientMutationId: randomUUID() });
   await weatherA.set(grantA, { kind: "date_override", date: "2027-01-15", locationId: null, expectedRevision: 1, clientMutationId: randomUUID() });
   const lookupsAfterSeed = geoLookups;

   const page1 = await weatherA.listOverrides(ownerA.owner.id, { startDate: "2027-01-01", endDate: "2027-01-31", limit: 1, includeCleared: false }) as any;
   expect(page1.items).toHaveLength(1);
   expect(page1.items[0]).toMatchObject({ date: "2027-01-05", revision: 1, location: { locationId: "101210101", displayName: "杭州", timezone: "Asia/Shanghai" } });
   expect(page1.items[0].location).not.toHaveProperty("centroidLatitude");
   expect(page1.items[0].location).not.toHaveProperty("centroidLongitude");
   expect(page1.nextCursor).toBe("2027-01-05");

   const page2 = await weatherA.listOverrides(ownerA.owner.id, { startDate: "2027-01-01", endDate: "2027-01-31", cursor: page1.nextCursor, limit: 10, includeCleared: false }) as any;
   expect(page2.items.map((x: any) => x.date)).toEqual(["2027-01-10"]);
   expect(page2.nextCursor).toBeNull();

   const withCleared = await weatherA.listOverrides(ownerA.owner.id, { startDate: "2027-01-01", endDate: "2027-01-31", limit: 10, includeCleared: true }) as any;
   expect(withCleared.items.map((x: any) => x.date)).toEqual(["2027-01-05", "2027-01-10", "2027-01-15"]);
   expect(withCleared.items[2]).toMatchObject({ date: "2027-01-15", revision: 2, location: null });

   const other = await weatherA.listOverrides(ownerB.owner.id, { startDate: "2027-01-01", endDate: "2027-01-31", limit: 10, includeCleared: true }) as any;
   expect(other.items).toEqual([]);

   // Pure DB read: zero QWeather calls
   expect(geoLookups).toBe(lookupsAfterSeed);
   expect(WEATHER_READ_ARGS.listWeatherOverrides.safeParse({ startDate: "2027-01-01", endDate: "2028-02-01" }).success).toBe(false);
  } finally {
   await pool.query("delete from users where id = any($1::uuid[])", [[ownerA.owner.id, ownerB.owner.id]]);
  }
 });

 it("serves listWeatherOverrides end-to-end through /wardrobe/mcp and /api/agent/ui/actions with isolation, read-only access, and zero provider calls", async () => {
  const beforeCalls = providerCalls;
  const beforeAqiCalls = aqiCalls;
  const seedDates = [
   { date: "2027-02-05", locationId: "101210101" },
   { date: "2027-02-10", locationId: "101210401" },
   { date: "2027-02-15", locationId: "101020100" },
  ];
  for (const s of seedDates) {
   const setRes = await native(ownerA, "setWeatherLocation", { kind: "date_override", date: s.date, locationId: s.locationId, expectedRevision: 0, clientMutationId: randomUUID() });
   expect(setRes.statusCode).toBe(200);
   expect(setRes.json().result.isError).toBe(false);
  }
  const clearRes = await native(ownerA, "setWeatherLocation", { kind: "date_override", date: "2027-02-15", locationId: null, expectedRevision: 1, clientMutationId: randomUUID() });
  expect(clearRes.statusCode).toBe(200);
  expect(clearRes.json().result.isError).toBe(false);
  const callsAfterSeed = providerCalls;
  const aqiAfterSeed = aqiCalls;

  const mcpPage1Res = await native(ownerA, "listWeatherOverrides", { startDate: "2027-02-01", endDate: "2027-02-28", limit: 1 });
  expect(mcpPage1Res.statusCode).toBe(200);
  const mcpPage1 = mcpPage1Res.json().result;
  expect(mcpPage1.isError).toBe(false);
  expect(mcpPage1.structuredContent.data.items).toHaveLength(1);
  expect(mcpPage1.structuredContent.data.items[0]).toMatchObject({ date: "2027-02-05", revision: 1, location: { locationId: "101210101", displayName: "杭州", timezone: "Asia/Shanghai" } });
  expect(mcpPage1.structuredContent.data.items[0].location).not.toHaveProperty("centroidLatitude");
  expect(mcpPage1.structuredContent.data.items[0].location).not.toHaveProperty("centroidLongitude");
  expect(mcpPage1.structuredContent.data.nextCursor).toBe("2027-02-05");

  const httpPage2Res = await call(ownerA, "listWeatherOverrides", { startDate: "2027-02-01", endDate: "2027-02-28", cursor: mcpPage1.structuredContent.data.nextCursor, limit: 10, includeCleared: true });
  expect(httpPage2Res.statusCode).toBe(200);
  expect(httpPage2Res.json().data.items.map((x: any) => x.date)).toEqual(["2027-02-10", "2027-02-15"]);
  expect(httpPage2Res.json().data.items[1]).toMatchObject({ date: "2027-02-15", revision: 2, location: null });
  expect(httpPage2Res.json().data.nextCursor).toBeNull();

  const otherMcp = await native(ownerB, "listWeatherOverrides", { startDate: "2027-02-01", endDate: "2027-02-28", limit: 50, includeCleared: true });
  expect(otherMcp.statusCode).toBe(200);
  expect(otherMcp.json().result.isError).toBe(false);
  expect(otherMcp.json().result.structuredContent.data.items).toEqual([]);

  const readOnlyMcp = await native(readOnly, "listWeatherOverrides", { startDate: "2027-02-01", endDate: "2027-02-28", limit: 50 });
  expect(readOnlyMcp.statusCode).toBe(200);
  expect(readOnlyMcp.json().result.isError).toBe(false);
  expect(readOnlyMcp.json().result.structuredContent.data.items).toEqual([]);

  const readOnlyHttp = await call(readOnly, "listWeatherOverrides", { startDate: "2027-02-01", endDate: "2027-02-28", limit: 50 });
  expect(readOnlyHttp.statusCode).toBe(200);
  expect(readOnlyHttp.json().data.items).toEqual([]);

  const invalidMcp = await native(ownerA, "listWeatherOverrides", { startDate: "2027-01-01", endDate: "2028-02-01" });
  expect(invalidMcp.json().result.isError).toBe(true);
  expect(invalidMcp.json().result.structuredContent.error.code).toBe("validation");

  const invalidHttp = await call(ownerA, "listWeatherOverrides", { startDate: "2027-01-01", endDate: "2028-02-01" });
  expect(invalidHttp.statusCode).toBe(400);
  expect(invalidHttp.json().error.code).toBe("validation");

  expect(providerCalls).toBe(callsAfterSeed);
  expect(aqiCalls).toBe(aqiAfterSeed);
  expect(beforeCalls).toBeLessThanOrEqual(callsAfterSeed);
  expect(beforeAqiCalls).toBeLessThanOrEqual(aqiAfterSeed);
 });

 it("serves all-v1 current/daily/hourly through PostgreSQL cache, refreshes legacy v7 rows single-flight, and never leaks 1970 sentinel", async () => {
  const v1Calls = { current: 0, daily: 0, hourly: 0 };
  const v1Provider: QWeatherProviderLike = {
   ...provider,
   getCurrent: async loc => {
    v1Calls.current += 1;
    return { updatedAt: "1970-01-01T00:00:00.000Z", sources: ["https://developer.qweather.com/attribution.html"], license: [], data: { observedAt: "2026-12-24T08:55:00.000Z", providerTimestampUnknown: true, sourceVersion: "v1", temperatureC: values(loc.locationId), feelsLikeC: values(loc.locationId) - 1, weatherCode: "101", weatherText: "多云" } };
   },
   getDailyV1: async loc => {
    v1Calls.daily += 1;
    return { updatedAt: "1970-01-01T00:00:00.000Z", sources: ["https://developer.qweather.com/attribution.html"], license: [], data: [testDate, "2026-12-25", "2026-12-26"].map((date, offset) => ({ date, providerTimestampUnknown: true, sourceVersion: "v1", temperatureMinC: values(loc.locationId) - 2 + offset, temperatureMaxC: values(loc.locationId) + 1 + offset, dayWeatherCode: "101", dayWeatherText: "多云", nightWeatherCode: "151", nightWeatherText: "多云", sunrise: "06:48", sunset: "16:59", uvIndex: 4 })) };
   },
   getHourlyDetailed: async loc => {
    v1Calls.hourly += 1;
    const id = loc.locationId;
    return { updatedAt: "1970-01-01T00:00:00.000Z", sources: ["https://developer.qweather.com/attribution.html"], license: [], data: [testDate, "2026-12-25", "2026-12-26"].flatMap(d => Array.from({ length: 24 }, (_, h) => ({ time: new Date(d + "T" + String(h).padStart(2, "0") + ":00:00+08:00").toISOString(), temperatureC: values(id), feelsLikeC: values(id) + h - 12, weatherCode: "101", weatherText: "多云", providerTimestampUnknown: true as const, sourceVersion: "v1" as const, rainProbability: 20, precipitationMm: 0, windGustKph: 18, uvIndex: 1, humidity: 55 }))) };
   },
  };
  const v1Overview = new WeatherOverviewService({ pool, resolver, provider: v1Provider, cache: new WeatherCacheService(new PostgresWeatherCacheRepository(pool), clock), clock });
  const v1Weather = new AgentWeatherService({ provider: v1Provider, resolver, overview: v1Overview, clock, getLocations: g => new WeatherLocationService(pool, v1Provider, clock, g) });
  const owner = await owners.approve({ ownerKey: makeKey(), scopes: [...scopes] });
  const v1City = "101020100";
  try {
   // Seed a legacy v7 row (without sourceVersion: "v1") with a future expires_at.
   await pool.query("delete from weather_cache where location_id = $1", [v1City]);
   await pool.query(
    `insert into weather_cache (provider,location_id,endpoint,lang,unit,payload,provider_updated_at,fetched_at,expires_at,stale_until,sources,license,target_local_date,status)
     values ('qweather',$1,'now','zh','m',$2::jsonb,'2026-12-24T08:50:00.000Z','2026-12-24T08:50:00.000Z','2026-12-24T09:15:00.000Z','2026-12-24T11:00:00.000Z','["QWeather"]'::jsonb,'[]'::jsonb,'2026-12-24','positive')`,
    [v1City, JSON.stringify({ observedAt: "2026-12-24T08:45:00.000Z", temperatureC: 99, weatherCode: "100", weatherText: "旧v7" })],
   );
   const data = await v1Weather.today(owner.owner.id, testDate, true);
   expect(v1Calls).toEqual({ current: 1, daily: 1, hourly: 1 });
   const json = JSON.stringify(data);
   expect(json).not.toContain("1970-01-01");
   expect(json).not.toContain("旧v7");
   expect(data.weather).toMatchObject({ city: "上海", tempC: 8, observedAt: "2026-12-24T08:55:00.000Z", isNight: true });
   expect(data.forecast).toMatchObject({ timezone: "Asia/Shanghai", sunrise: "06:48", sunset: "16:59", currentIsNight: true });
   expect(data.weather).not.toHaveProperty("updatedAt");
   expect(data.forecast).not.toHaveProperty("updatedAt");
   expect(data.forecast).not.toHaveProperty("currentUpdatedAt");
   expect(data.weatherDetail).not.toHaveProperty("hourlyUpdatedAt");
   expect(data.weatherDetail).toMatchObject({ daily: { sunrise: "06:48", sunset: "16:59", uvIndex: 4 } });
   const hrMap = new Map((data.weatherDetail as any).hours.map((h: any) => [h.localTime, h.isNight]));
   expect(hrMap.get("17:00")).toBe(true);
   expect(hrMap.get("22:00")).toBe(true);
   const tomorrowData = await v1Weather.today(owner.owner.id, "2026-12-25", true);
   const tMap = new Map((tomorrowData.weatherDetail as any).hours.map((h: any) => [h.localTime, h.isNight]));
   expect(tMap.get("06:00")).toBe(true);
   expect(tMap.get("12:00")).toBe(false);
   expect(tMap.get("17:00")).toBe(true);
   expect((data.weatherStatus as any).timestampSource).toBe("fetched");
   // Second call hits fresh v1 cache rows with zero extra upstream calls.
   await v1Weather.today(owner.owner.id, testDate, true);
   expect(v1Calls).toEqual({ current: 1, daily: 1, hourly: 1 });
  } finally {
   await pool.query("delete from weather_cache where location_id = $1", [v1City]);
   await pool.query("delete from users where id = $1", [owner.owner.id]);
  }
 });

});
