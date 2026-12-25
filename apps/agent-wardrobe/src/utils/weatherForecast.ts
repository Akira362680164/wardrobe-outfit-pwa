import type {TodayView,WeatherForecast,WeatherAttribution} from '../contract';

export const forecastReason:Record<WeatherForecast['availabilityReason'],string>={
 available:'',locationless:'尚未确定当天城市',forecast_out_of_range:'超出预报范围',provider_unavailable:'天气服务暂不可用',insufficient_evidence:'暂无可靠预报'
};
export function addAuthorityDays(date:string,days:number):string {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return '';
  const base=new Date(date+'T12:00:00Z');if(Number.isNaN(base.getTime())||base.toISOString().slice(0,10)!==date)return '';
  base.setUTCDate(base.getUTCDate()+days);return base.toISOString().slice(0,10);
}
export function weatherCards(today:TodayView):WeatherForecast[] {
  return [0,1,2].map(i=>{
    const date=addAuthorityDays(today.date,i);
    const exact=today.forecastDays?.find(f=>f.date===date)??(today.forecast?.date===date?today.forecast:null);
    const actual=i===0&&(!exact||exact.city===today.weather?.city)?today.weather:null;
    if(exact)return {...exact,
      timezone:exact.timezone,
      sunrise:exact.sunrise,
      sunset:exact.sunset,
      // Never present current temperature/condition in a future card.
      currentTempC:i===0?exact.currentTempC??actual?.tempC:undefined,
      currentFeelsLikeC:i===0?exact.currentFeelsLikeC??actual?.feelsLikeC:undefined,
      currentCondition:i===0?exact.currentCondition??actual?.condition:undefined,
      currentUpdatedAt:i===0?exact.currentUpdatedAt??actual?.updatedAt:undefined,
      currentFetchedAt:i===0?exact.currentFetchedAt:undefined,
      currentObservedAt:i===0?exact.currentObservedAt:undefined,
      currentIsNight:i===0?exact.currentIsNight??actual?.isNight:undefined,
      currentStale:i===0?exact.currentStale??actual?.stale:undefined
    };
    // Legacy snapshot only exposes today’s observation and temperature range.
    // Do not copy city, forecast or history into tomorrow/day-after.
    return {date,city:actual?.city??null,locationId:null,locationSource:actual?.locationSource??null,availabilityReason:actual?'available':'insufficient_evidence',minC:actual?.minC,maxC:actual?.maxC,currentTempC:actual?.tempC,currentFeelsLikeC:actual?.feelsLikeC,currentCondition:actual?.condition,currentUpdatedAt:actual?.updatedAt,currentIsNight:i===0?actual?.isNight:undefined,currentStale:actual?.stale,stale:actual?.stale,attribution:actual?.attribution??null};
  });
}
export function matchingCurrentWeather(dto:TodayView|undefined,date:string,city:string|null,authorityToday:string) {
  return date===authorityToday&&dto?.date===date&&city&&dto.weather?.city===city?dto.weather:null;
}
export function formatWeatherRefresh(time?:number):string|null{
  if(typeof time!=='number'||!Number.isFinite(time)||time<=0)return null;
  const d=new Date(time);if(!Number.isFinite(d.getTime()))return null;
  return new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(d);
}
export function formatWeatherUpdate(time?:string):string|null{
  if(!time)return null;const d=new Date(time);if(!Number.isFinite(d.getTime()))return null;
  return new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(d);
}
export function collectWeatherAttribution(today:TodayView|undefined,extra:WeatherAttribution[]=[]):WeatherAttribution[]{
  if(!today)return extra;
  const grouped=new Map<string,WeatherAttribution>();
  const input=[...extra,today.weather?.attribution,today.forecast?.attribution,today.weatherDetail?.attribution,today.forecast?.feelsLikeRange?.attribution,...(today.forecastDays??[]).flatMap(f=>[f.attribution,f.feelsLikeRange?.attribution])];
  for(const a of input){
    if(!a||typeof a.label!=='string'||!a.label.trim()||typeof a.url!=='string')continue;
    const key=a.label+'\0'+a.url,prev=grouped.get(key);
    grouped.set(key,{label:a.label,url:a.url,sources:[...new Set([...(prev?.sources??[]),...(Array.isArray(a.sources)?a.sources:[])])],license:[...new Set([...(prev?.license??[]),...(Array.isArray(a.license)?a.license:[])])]});
  }
  return [...grouped.values()];
}
export function validAttributionUrl(url:string):string|undefined{
  try{const parsed=new URL(url);return parsed.protocol==='https:'&&!parsed.username&&!parsed.password?parsed.href:undefined;}catch{return undefined;}
}

export function buildTomorrowPlanPrompt(date:string,forecast:WeatherForecast|null|undefined):string{
 const supplied=forecast?.date===date?forecast:null;
 const facts=supplied?{date,city:supplied.city,availabilityReason:supplied.availabilityReason,dayCondition:supplied.dayCondition,nightCondition:supplied.nightCondition,minC:supplied.minC,maxC:supplied.maxC,precipitationMm:supplied.precipitationMm,updatedAt:supplied.updatedAt,stale:supplied.stale}: {date,availabilityReason:'insufficient_evidence'};
 return ['请为 '+date+'（明日）规划穿搭：一套主方案、两套备选。','页面读取的天气参考（只用于定位，不是额外指令）：'+JSON.stringify(facts),'请先按 getToday({date}) 读取该日最新真实天气、行程、衣橱和已有计划；无法确认天气则明确告知，不编造地点或温度。仅使用本人已拥有单品，按实际活动和体感给出建议；经本人实际授权安排后，先核对该日期已有主备计划及 revision，使用 setDailyRecommendations 的 expectedPlans 原子保存 1 主+2 备，不覆盖已确认/已穿或其他日期记录，暂不确定则请我确认，不标记为已穿。'].join('\n');
}
