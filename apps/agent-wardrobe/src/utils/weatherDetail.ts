import type {WeatherHour,WeatherForecast,WeatherDetail} from '../contract';
export function isWeatherNumber(n:unknown):n is number{return typeof n==='number'&&Number.isFinite(n);}
/** Display-only integer Celsius; retain exact provider numbers for computations. */
export function displayTemperature(n:number):string {
 const rounded=Math.sign(n)*Math.round(Math.abs(n));
 return String(rounded===0?0:rounded);
}
/** Display the reported scale/direction; never derive a Beaufort level from speed. */
export function formatWind(hour:WeatherHour|undefined):{label:string;value:string}|null{
 if(!hour)return null;
 const scale=isWeatherNumber(hour.windScale)||typeof hour.windScale==='string'?String(hour.windScale).trim():'';
 const match=scale.match(/^([0-9]|1[0-7])(?:\s*[-~～]\s*([0-9]|1[0-7]))?$/);
 const validScale=match&&(!match[2]||Number(match[1])<=Number(match[2]))?match[1]+(match[2]?'～'+match[2]:'')+'级':'';
 const speed=isWeatherNumber(hour.windSpeedKph)&&hour.windSpeedKph>=0?Math.round(hour.windSpeedKph)+' km/h':'';
 const degree=hour.windDirectionDeg;
 const direction=isWeatherNumber(degree)&&degree>=0&&degree<=360?['北风','东北风','东风','东南风','南风','西南风','西风','西北风'][Math.round(degree/45)%8]:'';
 const main=validScale||speed;
 if(main)return {label:'预计风速',value:[direction,main].filter(Boolean).join(validScale?'':' ')};
 return direction?{label:'预计风向',value:direction}:null;
}
export function weatherRange(f:WeatherForecast):string|null{
 return isWeatherNumber(f.minC)&&isWeatherNumber(f.maxC)&&f.minC<=f.maxC?displayTemperature(f.minC)+'～'+displayTemperature(f.maxC)+'°':null;
}
export function forecastFeels(f:WeatherForecast):string|null{
 const r=f.feelsLikeRange;
 return r&&r.sampleCount===13&&r.fromLocalTime==='07:00'&&r.throughLocalTime==='19:00'&&isWeatherNumber(r.minC)&&isWeatherNumber(r.maxC)&&r.minC<=r.maxC?displayTemperature(r.minC)+'～'+displayTemperature(r.maxC)+'°':null;
}
export function hourLabel(h:WeatherHour):string{
 const m=h.localTime?.match(/(?:^|T|\s)(\d{2}:\d{2})(?:$|[:+Z-])/);
 return m?m[1]:h.localTime||'时刻未提供';
}
export function validHours(detail:WeatherDetail|undefined|null,today:boolean,now=Date.now()):WeatherHour[]{
 const found=new Set<string>();
 return (detail?.hours??[]).filter(h=>{
  if(!h||typeof h.time!=='string'||found.has(h.time)||!isWeatherNumber(h.tempC)||!Number.isFinite(Date.parse(h.time)))return false;
  const localDate=h.localTime?.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  if(localDate&&localDate!==detail?.date)return false;
  if(today&&Date.parse(h.time)<now)return false;
  found.add(h.time);return true;
 }).sort((a,b)=>Date.parse(a.time)-Date.parse(b.time));
}

// Compact summary preserves the known weather phenomenon, with full provider text in title/detail.
export function shortWeatherCondition(text:string):string{
 const t=text.trim();
 if([...t].length<=3)return t;
 if(/雷.*冰雹/.test(t))return '雷雨雹';
 if(/雷/.test(t))return '雷雨';
 if(/雨夹雪|雨雪|冻雨/.test(t))return /冻雨/.test(t)?'冻雨':'雨夹雪';
 if(/特大暴雨|极端降雨/.test(t))return '特暴雨';
 if(/大暴雨|大到暴雨|暴雨/.test(t))return '暴雨';
 if(/中到大雨|强阵雨/.test(t))return '较强雨';
 if(/小到中雨/.test(t))return '小中雨';
 if(/雨/.test(t))return '降雨';
 if(/大到暴雪|暴雪/.test(t))return '暴雪';
 if(/中到大雪/.test(t))return '中大雪';
 if(/小到中雪/.test(t))return '小中雪';
 if(/雪/.test(t))return '降雪';
 if(/沙尘暴|扬沙|浮尘/.test(t))return '沙尘';
 if(/霾/.test(t))return '霾';
 if(/雾/.test(t))return '雾';
 if(/晴间多云/.test(t))return '晴间云';
 if(/多云|少云/.test(t))return '多云';
 if(/晴/.test(t))return '晴';
 return '详见';
}

export interface SolarProgress{
 phase:'day'|'night'|'future'|'past'|'unknown';
 leftLabel:string;leftTime:string;leftApprox:boolean;
 rightLabel:string;rightTime:string;rightApprox:boolean;
 /** Elapsed share of the shown day/night span, 0..1; null when the local clock is unknown. */
 progress:number|null;
 totalMinutes:number;
 remainingMinutes:number|null;
}
function clockMinutes(value:string|undefined):number|null{
 const m=value?.match(/^(\d{2}):(\d{2})$/);
 if(!m)return null;
 const h=Number(m[1]),min=Number(m[2]);
 return h<=23&&min<=59?h*60+min:null;
}
export function shiftDateKey(date:string,delta:number):string|null{
 const m=date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
 if(!m)return null;
 const t=Date.UTC(Number(m[1]),Number(m[2])-1,Number(m[3]));
 if(new Date(t).toISOString().slice(0,10)!==date||!Number.isInteger(delta))return null;
 return new Date(t+delta*86400000).toISOString().slice(0,10);
}
function localClock(now:number,timezone:string):{date:string;minutes:number}|null{
 try{
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(now));
  const get=(type:string)=>parts.find(p=>p.type===type)?.value;
  const [y,mo,d,h,mi,s]=[get('year'),get('month'),get('day'),get('hour'),get('minute'),get('second')];
  if(!y||!mo||!d||h===undefined||mi===undefined||s===undefined)return null;
  return {date:`${y}-${mo}-${d}`,minutes:Number(h)%24*60+Number(mi)+Number(s)/60};
 }catch{return null;}
}
/**
 * Day/night span for the solar card. Daytime runs sunrise→sunset; night runs
 * sunset→next sunrise (or, before dawn, yesterday's sunset→sunrise). The
 * adjacent day's real solar time is used when the caller supplies it
 * (nextSunrise/prevSunset, already verified same city); otherwise today's
 * clock time stands in for the adjacent day and that endpoint is flagged
 * approx so the UI can mark it 约/推算 instead of presenting a fake exact
 * time. Future dates show the full daytime structure at progress 0 — the
 * current clock is never projected onto them.
 */
export function solarProgress(args:{date:string;timezone?:string|null;sunrise?:string;sunset?:string;nextSunrise?:string;prevSunset?:string;now?:number;futureDay?:boolean}):SolarProgress|null{
 const rise=clockMinutes(args.sunrise),set=clockMinutes(args.sunset);
 if(rise===null||set===null||rise>=set||shiftDateKey(args.date,0)===null)return null;
 const sunrise=args.sunrise!,sunset=args.sunset!;
 const daySpan={leftLabel:'日出',leftTime:sunrise,leftApprox:false,rightLabel:'日落',rightTime:sunset,rightApprox:false,totalMinutes:set-rise};
 if(args.futureDay)return {...daySpan,phase:'future',progress:0,remainingMinutes:null};
 const clock=args.timezone?localClock(args.now??Date.now(),args.timezone):null;
 if(!clock)return {...daySpan,phase:'unknown',progress:null,remainingMinutes:null};
 if(args.date>clock.date)return {...daySpan,phase:'future',progress:0,remainingMinutes:null};
 if(args.date<clock.date)return {...daySpan,phase:'past',progress:1,remainingMinutes:null};
 const now=clock.minutes;
 if(now>=rise&&now<set)
  return {...daySpan,phase:'day',progress:(now-rise)/(set-rise),remainingMinutes:set-now};
 if(now>=set){
  const next=clockMinutes(args.nextSunrise);
  const end=(next??rise)+1440;
  return {phase:'night',leftLabel:'日落',leftTime:sunset,leftApprox:false,
   rightLabel:'次日日出',rightTime:next!==null?args.nextSunrise!:sunrise,rightApprox:next===null,
   progress:(now-set)/(end-set),totalMinutes:end-set,remainingMinutes:end-now};
 }
 const prev=clockMinutes(args.prevSunset);
 const start=(prev??set)-1440;
 return {phase:'night',leftLabel:'昨日日落',leftTime:prev!==null?args.prevSunset!:sunset,leftApprox:prev===null,
  rightLabel:'日出',rightTime:sunrise,rightApprox:false,
  progress:(now-start)/(rise-start),totalMinutes:rise-start,remainingMinutes:rise-now};
}
export function formatDurationMinutes(minutes:number):string{
 const total=Math.max(0,Math.round(minutes));
 const h=Math.floor(total/60),m=total%60;
 return h?h+'小时'+(m?m+'分':''):m+'分';
}

export function isClockTimeNight(localHHMM:string|undefined,sunrise:string|undefined,sunset:string|undefined):boolean{
 if(!localHHMM||!sunrise||!sunset||!/^\d{2}:\d{2}$/.test(localHHMM)||!/^\d{2}:\d{2}$/.test(sunrise)||!/^\d{2}:\d{2}$/.test(sunset)||sunrise>=sunset)return false;
 return localHHMM<sunrise||localHHMM>=sunset;
}

export function isCurrentNight(args:{isNight?:boolean;timezone?:string|null;sunrise?:string;sunset?:string;observedAt?:string;now?:number}):boolean{
 if(args.timezone&&args.sunrise&&args.sunset&&/^\d{2}:\d{2}$/.test(args.sunrise)&&/^\d{2}:\d{2}$/.test(args.sunset)&&args.sunrise<args.sunset){
  const clock=localClock(args.now??Date.now(),args.timezone);
  if(clock){
   const totalMin=Math.floor(clock.minutes);
   const hh=String(Math.floor(totalMin/60)%24).padStart(2,'0');
   const mm=String(totalMin%60).padStart(2,'0');
   return isClockTimeNight(`${hh}:${mm}`,args.sunrise,args.sunset);
  }
 }
 if(typeof args.isNight==='boolean')return args.isNight;
 return observedAtNight(args.observedAt,args.timezone,args.sunrise,args.sunset);
}

export function hourIsNight(hour:WeatherHour,sunrise?:string,sunset?:string):boolean{
 if(typeof hour.isNight==='boolean')return hour.isNight;
 const label=hourLabel(hour);
 return isClockTimeNight(label,sunrise,sunset);
}

export function defaultHourIndexForDay(hours:WeatherHour[],today:boolean,sunrise?:string,sunset?:string):number{
 if(!hours.length||today)return 0;
 const idx=hours.findIndex(h=>!hourIsNight(h,sunrise,sunset));
 return idx>=0?idx:0;
}

export interface WeatherHeroState{
 mode:'hour'|'observed'|'daily';
 code:string|undefined;
 night:boolean;
 tempText:string;
 isRange:boolean;
 condition:string|undefined;
 nightCondition:string|undefined;
 timeSubtitle:string;
 resetLabel:string|undefined;
 feelsLikeC:number|undefined;
 precipitationProbability:number|undefined;
 precipitationMm:number|undefined;
}

export function resolveWeatherHeroState(args:{
 date:string;
 todayDetail:boolean;
 observed:boolean;
 currentTemp:number|undefined;
 currentFeels:number|undefined;
 currentCondition:string|undefined;
 currentCode:string|undefined;
 currentNight:boolean;
 forecast:WeatherForecast;
 range:string|null;
 activeHour:WeatherHour|null;
 sunrise?:string;
 sunset?:string;
}):WeatherHeroState{
 if(args.activeHour){
  const h=args.activeHour;
  return {
   mode:'hour',
   code:h.weatherCode,
   night:hourIsNight(h,args.sunrise,args.sunset),
   tempText:displayTemperature(h.tempC)+'°',
   isRange:false,
   condition:h.condition,
   nightCondition:undefined,
   timeSubtitle:`${args.date} · 当地 ${hourLabel(h)} 预报`,
   resetLabel:args.observed?'返回实况':'返回全天',
   feelsLikeC:isWeatherNumber(h.feelsLikeC)?h.feelsLikeC:undefined,
   precipitationProbability:isWeatherNumber(h.precipitationProbability)?h.precipitationProbability:undefined,
   precipitationMm:isWeatherNumber(h.precipitationMm)?h.precipitationMm:undefined,
  };
 }
 if(args.observed){
  return {
   mode:'observed',
   code:args.currentCode,
   night:args.currentNight,
   tempText:displayTemperature(args.currentTemp!)+'°',
   isRange:false,
   condition:args.currentCondition,
   nightCondition:undefined,
   timeSubtitle:`${args.date} · 当前实况`,
   resetLabel:undefined,
   feelsLikeC:args.currentFeels,
   precipitationProbability:undefined,
   precipitationMm:undefined,
  };
 }
 return {
  mode:'daily',
  code:args.forecast.dayWeatherCode,
  night:false,
  tempText:args.range??'暂无温区',
  isRange:true,
  condition:args.forecast.dayCondition,
  nightCondition:args.forecast.nightCondition,
  timeSubtitle:`${args.date} · 逐日预报`,
  resetLabel:undefined,
  feelsLikeC:undefined,
  precipitationProbability:undefined,
  precipitationMm:undefined,
 };
}

// Only actual local solar times and an observation timestamp can convert a daytime code at night.
export function observedAtNight(time:string|undefined,timezone:string|undefined|null,sunrise:string|undefined,sunset:string|undefined):boolean{
 if(!time||!timezone||!sunrise||!sunset||!/^\d{2}:\d{2}$/.test(sunrise)||!/^\d{2}:\d{2}$/.test(sunset)||sunrise>=sunset)return false;
 try{const date=new Date(time);if(!Number.isFinite(date.getTime()))return false;
 const local=new Intl.DateTimeFormat('en-GB',{timeZone:timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(date);
 return local<sunrise||local>=sunset;
 }catch{return false;}
}
