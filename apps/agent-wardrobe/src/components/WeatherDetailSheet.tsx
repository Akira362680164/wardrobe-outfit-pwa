import {useEffect,useRef,useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import type {TodayView,WeatherForecast,WeatherHour,WeatherDetail,WeatherAirQuality} from '../contract';
import {dataSource} from '../data';
import {OverlaySheet,ErrorBlock} from './UiPrimitives';
import {weatherScene} from '../utils/weatherScene';
import {WeatherArt,WeatherIcon} from './WeatherArt';
import {isWeatherNumber,weatherRange,forecastFeels,hourLabel,validHours,isCurrentNight,hourIsNight,defaultHourIndexForDay,resolveWeatherHeroState,displayTemperature,formatWind,solarProgress,shiftDateKey,formatDurationMinutes} from '../utils/weatherDetail';
import {collectWeatherAttribution,forecastReason,formatWeatherUpdate,matchingCurrentWeather} from '../utils/weatherForecast';
import {WeatherAttributionDetails} from './WeatherForecastCards';
import {matchedAirQuality,airQualityMeter,uvMeter,isChinaAirQuality,WHO_UV_ATTRIBUTION} from '../utils/weatherAirQuality';

const label=['今天','明天','后天'];
const num=(n:unknown,unit:string)=>isWeatherNumber(n)?n+unit:null;
function WeatherTrend({hours,index,onSelect}:{hours:WeatherHour[];index:number;onSelect:(i:number)=>void}){
 const h=hours[index]??hours[0];if(!h)return null;
 const lo=Math.min(...hours.map(h=>h.tempC))-1,hi=Math.max(...hours.map(h=>h.tempC))+1;
 const precip=hours.some(h=>isWeatherNumber(h.precipitationMm));
 const maxMm=Math.max(0.1,...hours.flatMap(h=>isWeatherNumber(h.precipitationMm)?[h.precipitationMm]:[]));
 const left=27,right=298,top=13,base=112,step=hours.length>1?(right-left)/(hours.length-1):0;
 const x=(i:number)=>hours.length===1?(left+right)/2:left+i*step;
 const y=(t:number)=>top+(hi-t)/(hi-lo)*(base-top-4);
 const path=hours.map((h,i)=>(i?'L':'M')+x(i)+' '+y(h.tempC)).join(' ');
 return <section className="wd-chart" aria-label="温度与降水趋势">
  <div className="wd-chart-legend"><span><i className="wd-linekey"/>气温 °C</span>{precip&&<span><i className="wd-barkey"/>小时降水 mm（独立刻度）</span>}</div>
  <div className="wd-chart-tip tabular" aria-live="polite"><strong>{hourLabel(h)}</strong><span>{displayTemperature(h.tempC)}°</span>{isWeatherNumber(h.feelsLikeC)&&<span>预计体感 {displayTemperature(h.feelsLikeC)}°</span>}{isWeatherNumber(h.precipitationProbability)&&<span>降水概率 {h.precipitationProbability}%</span>}{isWeatherNumber(h.precipitationMm)&&<span>{h.precipitationMm} mm</span>}</div>
  <svg className="wd-chart-picture" viewBox="0 0 322 144" aria-label="点击图表时段同步小时预报">
   {[hi,(hi+lo)/2,lo].map((t,i)=><g key={i}><line className="wd-chart-grid" x1="20" x2="304" y1={top+i*(base-top)/2} y2={top+i*(base-top)/2}/><text x="1" y={top+i*(base-top)/2+3}>{displayTemperature(t)}°</text></g>)}
   {precip&&hours.map((h,i)=>isWeatherNumber(h.precipitationMm)?<rect key={h.time} className="wd-chart-bar" x={x(i)-Math.min(6,Math.max(2,step/3))} y={base-h.precipitationMm/maxMm*50} width={Math.min(12,Math.max(4,step*.7))} height={h.precipitationMm/maxMm*50} rx="2"/>:null)}
   <path className="wd-chart-temp" d={path}/><line className="wd-chart-cursor" x1={x(index)} x2={x(index)} y1="7" y2="117"/><circle className="wd-chart-dot" cx={x(index)} cy={y(h.tempC)} r="4"/>
   {hours.map((h,i)=><g key={h.time}>{(i%(hours.length>12?3:2)===0&&i<hours.length-2||i===hours.length-1)&&<text x={x(i)} textAnchor="middle" y="134">{hourLabel(h)}</text>}
     <rect className="wd-chart-hit" x={hours.length===1?left:x(i)-step/2} width={hours.length===1?right-left:step} y="0" height="141" tabIndex={0} role="button" aria-label={'查看 '+hourLabel(h)} onClick={()=>onSelect(i)} onKeyDown={e=>{if(['Enter',' ','ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();const target=Math.max(0,Math.min(hours.length-1,i+(e.key==='ArrowLeft'?-1:e.key==='ArrowRight'?1:0)));onSelect(target);const list=e.currentTarget.closest('svg')?.querySelectorAll<SVGRectElement>('.wd-chart-hit');list?.[target]?.focus({preventScroll:true});}}}/>
   </g>)}
  </svg>
  {!precip&&<p className="muted-note">暂无逐小时降水量</p>}
 </section>;
}
function MeterBar({meter}:{meter:ReturnType<typeof airQualityMeter>}){
 if(!meter.colors)return meter.color?<div className="wd-meter-color" aria-hidden="true" style={{background:meter.color}}/>:null;
 return <div className="wd-meter-track" aria-hidden="true">
  {meter.colors.map((color,i)=><span key={i} style={{background:color}}/>)}
  <i style={{left:Math.max(2,Math.min(98,meter.position??0))+'%'}}/>
 </div>;
}
function SolarCard({detail,date,futureDay,onDisconnected}:{detail:WeatherDetail|undefined;date:string;futureDay:boolean;onDisconnected?:()=>void}){
 const sunrise=detail?.daily?.sunrise,sunset=detail?.daily?.sunset,timezone=detail?.timezone;
 const [now,setNow]=useState(()=>Date.now());
 useEffect(()=>{const id=setInterval(()=>setNow(Date.now()),30_000);return ()=>clearInterval(id);},[]);
 const preliminary=solarProgress({date,timezone,sunrise,sunset,now,futureDay});
 // At night the far endpoint belongs to the adjacent day: fetch that day's
 // detail for its real solar time, but only trust it for the same city —
 // tomorrow may already be the next travel stop. Otherwise solarProgress
 // falls back to today's clock time, flagged 约/推算.
 const adjKind=preliminary?.phase==='night'?(preliminary.rightApprox?'next':preliminary.leftApprox?'prev':null):null;
 const adjDate=adjKind?shiftDateKey(date,adjKind==='next'?1:-1):null;
 const adj=useQuery({queryKey:['today',adjDate,'weather-detail',detail?.locationId??null,timezone??null],enabled:!!adjDate&&!!detail?.locationId,staleTime:60_000,retry:false,queryFn:async()=>{
  try{
    const dto=await dataSource.getToday({date:adjDate!,includeWeatherDetail:true});
    if(dto.date!==adjDate)throw new Error('天气日期与请求不一致');return dto;
  }catch(err){if(err instanceof Error&&'code' in err&&(err as {code?:string}).code==='not_connected')onDisconnected?.();throw err;}
 }});
 const neighbor=adjDate&&adj.data?.weatherDetail?.date===adjDate?adj.data.weatherDetail:undefined;
 // Do not use another city's adjacent date after a manual override or travel.
 const adjDetail=neighbor&&detail?.locationId&&neighbor.locationId===detail.locationId&&neighbor.city===detail.city&&neighbor.timezone===timezone?neighbor:undefined;
 const solar=solarProgress({date,timezone,sunrise,sunset,now,futureDay,
  nextSunrise:adjKind==='next'?adjDetail?.daily?.sunrise:undefined,
  prevSunset:adjKind==='prev'?adjDetail?.daily?.sunset:undefined});
 if(!solar)return <div className="wd-fact wd-solar"><span>日出 / 日落</span><strong className="tabular">{sunrise??'暂无'} / {sunset??'暂无'}</strong><small>当地时间</small></div>;
 const phaseLabel=solar.phase==='night'?'夜晚':solar.phase==='unknown'?'日出 / 日落':'白天';
 const percent=solar.progress===null?null:Math.round(solar.progress*100);
 const status=solar.phase==='future'?'未开始':solar.phase==='past'?'已结束':percent!==null?'已过 '+percent+'%':null;
 const remaining=solar.remainingMinutes!==null?formatDurationMinutes(solar.remainingMinutes):null;
 const footer=solar.phase==='day'&&remaining?'距日落 '+remaining+' · 当地时间'
  :solar.phase==='night'&&remaining?'距日出 '+(solar.rightApprox?'约 ':'')+remaining
    +(solar.rightApprox?' · 次日日出按今日日出推算':solar.leftApprox?' · 昨日日落按今日日落推算':'')+' · 当地时间'
  :solar.phase==='future'||solar.phase==='past'?'白天共 '+formatDurationMinutes(solar.totalMinutes)+' · 当地时间'
  :'当地时间';
 return <div className="wd-fact wd-solar">
  <div className="wd-solar-head"><span>{phaseLabel}</span>{status&&<span className="tabular">{status}</span>}</div>
  <div className="wd-solar-track" role="progressbar" aria-label={phaseLabel+'进度'} aria-valuemin={0} aria-valuemax={100} {...(percent!==null?{'aria-valuenow':percent}:{})}>
   <i style={{width:(solar.progress??0)*100+'%'}}/>
  </div>
  <div className="wd-solar-ends tabular">
   <div className="wd-solar-end"><small>{solar.leftLabel}</small><strong>{solar.leftApprox?'约 ':''}{solar.leftTime}</strong></div>
   <div className="wd-solar-end wd-solar-end-right"><small>{solar.rightLabel}</small><strong>{solar.rightApprox?'约 ':''}{solar.rightTime}</strong></div>
  </div>
  <small>{footer}</small>
 </div>;
}
function WeatherFacts({detail,date,futureDay,hour,aqi,onDisconnected}:{detail:WeatherDetail|undefined;date:string;futureDay:boolean;hour?:WeatherHour;aqi?:WeatherAirQuality;onDisconnected?:()=>void}){
 const daily=detail?.daily,wind=formatWind(hour),humidity=hour&&num(hour.humidity,'%');
 const air=aqi&&airQualityMeter(aqi),uv=uvMeter(daily?.uvIndex);
 return <section className="wd-facts" aria-label="详细天气">
  <div className="wd-fact wd-metric" data-metric="aqi"><span>空气质量 · AQI</span>
   {air&&aqi?<><strong className="wd-meter-value tabular"><b>{air.display}</b><span title={aqi.category}>{air.category}</span></strong><MeterBar meter={air}/>
   <small>{aqi.kind==='current'?'当前':'当日预报'}{aqi.stale?' · 缓存':''} · {aqi.standardName}</small>
   {air.advice&&<details className="wd-metric-advice"><summary>健康提示</summary><p>{air.advice}</p>{aqi.sensitiveAdvice&&<p>{aqi.sensitiveAdvice}</p>}</details>}</>:<strong>暂无数据</strong>}
  </div>
  <div className="wd-fact wd-metric" data-metric="uv"><span>紫外线指数 · UV</span>
   {uv?<><strong className="wd-meter-value tabular"><b>{uv.display}</b><span>{uv.category}</span></strong><MeterBar meter={uv}/><small>当天预报</small>{uv.advice&&<details className="wd-metric-advice"><summary>防晒提示</summary><p>{uv.advice}</p></details>}</>:<strong>暂无数据</strong>}
  </div>
  <div className="wd-fact"><span>{wind?.label??'预计风速'}</span><strong className="tabular">{wind?.value??'暂无数据'}</strong>{hour&&<small>当地 {hourLabel(hour)} 预报</small>}</div>
  <div className="wd-fact"><span>预计相对湿度</span><strong className="tabular">{humidity??'暂无数据'}</strong>{hour&&<small>当地 {hourLabel(hour)} 预报</small>}</div>
  <SolarCard detail={detail} date={date} futureDay={futureDay} onDisconnected={onDisconnected}/>
 </section>;
}
export function WeatherDetailSheet({today,cards,selected,onSelect,onClose,onDisconnected}:{today:TodayView;cards:WeatherForecast[];selected:number;onSelect:(i:number)=>void;onClose:()=>void;onDisconnected?:()=>void}){
 const base=cards[selected];const date=base.date;
 const settings=today.weatherLocationSettings as {homeRevision?:number;overrideRevision?:number;dateOverrides?:Array<{date?:string;revision?:number}>}|undefined;
 const dateOverrideRev=settings?.dateOverrides?.find(entry=>entry.date===date)?.revision??0;
 const locationRevKey=`${settings?.homeRevision??0}:${settings?.overrideRevision??0}:${dateOverrideRev}`;
 const query=useQuery({queryKey:['today',date,'weather-detail',base.locationId??null,locationRevKey],enabled:!!date,staleTime:60_000,queryFn:async()=>{
  try{
    const dto=await dataSource.getToday({date,includeWeatherDetail:true});
    if(dto.date!==date)throw new Error('天气日期与请求不一致');return dto;
  }catch(err){if(err instanceof Error&&'code' in err&&(err as {code?:string}).code==='not_connected')onDisconnected?.();throw err;}
 }});
 const detail=query.data?.weatherDetail?.date===date?query.data.weatherDetail:undefined;
 const rawExact=query.data?.forecast?.date===date?query.data.forecast:undefined;
 const exact=rawExact&&(!base.locationId||!rawExact.locationId||rawExact.locationId===base.locationId)?rawExact:undefined;
 const selectedForecast=exact??base;
 const sameCity=!!detail&&detail.date===date&&detail.city===selectedForecast.city&&(!selectedForecast.locationId||detail.locationId===selectedForecast.locationId);
 const verifiedDetail=sameCity?detail:undefined;
 const todayDetail=selected===0&&date===today.date;
 const aqi=matchedAirQuality(verifiedDetail,selectedForecast,today.date);
 const air=aqi&&airQualityMeter(aqi);
 const fresh=matchingCurrentWeather(query.data,date,selectedForecast.city,today.date);
 const cached=matchingCurrentWeather(today,date,selectedForecast.city,today.date);
 const safeTemp=selectedForecast.currentTempC??fresh?.tempC??cached?.tempC;
 const observed=todayDetail&&isWeatherNumber(safeTemp);
 const currentTemp=observed?safeTemp:undefined;
 const safeFeels=selectedForecast.currentFeelsLikeC??fresh?.feelsLikeC??cached?.feelsLikeC;
 const currentFeels=observed&&isWeatherNumber(safeFeels)?safeFeels:undefined;
 const condition=observed?selectedForecast.currentCondition??fresh?.condition??cached?.condition:selectedForecast.dayCondition;
 const code=observed?selectedForecast.currentWeatherCode??fresh?.weatherCode??cached?.weatherCode:selectedForecast.dayWeatherCode;
 const range=weatherRange(selectedForecast);
 const activeSunrise=verifiedDetail?.daily?.sunrise??selectedForecast.sunrise;
 const activeSunset=verifiedDetail?.daily?.sunset??selectedForecast.sunset;
 const activeTimezone=verifiedDetail?.timezone??selectedForecast.timezone;
 const currentNight=Boolean(observed&&isCurrentNight({isNight:selectedForecast.currentIsNight??fresh?.isNight??cached?.isNight,timezone:activeTimezone,sunrise:activeSunrise,sunset:activeSunset,observedAt:selectedForecast.currentObservedAt}));
 const futureFeels=!todayDetail?forecastFeels(selectedForecast):null;
 const hours=validHours(verifiedDetail,todayDetail);
 const defaultIdx=defaultHourIndexForDay(hours,todayDetail,activeSunrise,activeSunset);
 const [selectedHourIndex,setSelectedHourIndex]=useState<number|null>(null);
 const rail=useRef<HTMLDivElement|null>(null);
 const scrolledDateRef=useRef<string|null>(null);
 useEffect(()=>{setSelectedHourIndex(null);scrolledDateRef.current=null;},[date]);
 useEffect(()=>{
  if(!hours.length||!rail.current||scrolledDateRef.current===date)return;
  scrolledDateRef.current=date;
  if(todayDetail){rail.current.scrollLeft=0;return;}
  const button=rail.current.children[defaultIdx] as HTMLElement|undefined;
  rail.current.scrollLeft=button?Math.max(0,button.offsetLeft-6):0;
 },[date,hours.length,todayDetail,defaultIdx]);
 const clampedSelected=selectedHourIndex!==null&&selectedHourIndex<hours.length?selectedHourIndex:null;
 const activeHour=clampedSelected!==null?hours[clampedSelected]:null;
 const chartIndex=clampedSelected??defaultIdx;
 const hero=resolveWeatherHeroState({
  date,todayDetail,observed,currentTemp,currentFeels,currentCondition:condition,currentCode:code,currentNight,
  forecast:selectedForecast,range,activeHour,sunrise:activeSunrise,sunset:activeSunset,
 });
 const heroScene=weatherScene(hero.code,hero.night);
 const pickHour=(i:number,opts?:{toggle?:boolean;scroll?:boolean})=>{
  setSelectedHourIndex(prev=>opts?.toggle&&prev===i?null:i);
  if(opts?.scroll){
   const button=rail.current?.children[i] as HTMLElement|undefined;
   if(button&&rail.current){
    const track=rail.current;
    track.scrollTo({left:button.offsetLeft-(track.clientWidth-button.offsetWidth)/2,behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'instant':'smooth'});
   }
  }
 };
 const currentTime=formatWeatherUpdate(selectedForecast.currentUpdatedAt),currentFetched=formatWeatherUpdate(selectedForecast.currentFetchedAt),predTime=formatWeatherUpdate(selectedForecast.updatedAt),predFetched=formatWeatherUpdate(selectedForecast.fetchedAt);
 const hourlyTime=formatWeatherUpdate(verifiedDetail?.hourlyUpdatedAt),hourlyFetched=formatWeatherUpdate(verifiedDetail?.hourlyFetchedAt);
 const metadata=collectWeatherAttribution(query.data??today,aqi?[aqi.attribution]:[]);
 const uvSource=uvMeter(verifiedDetail?.daily?.uvIndex)?[...metadata,WHO_UV_ATTRIBUTION]:metadata;
 return <OverlaySheet open title="天气详情" onClose={onClose}>
  <div className="wd-detail stack">
   <div className="wd-date-tabs" role="tablist" aria-label="天气日期">{cards.map((f,i)=><button type="button" role="tab" aria-selected={selected===i} key={f.date||i} onClick={()=>onSelect(i)}><strong>{label[i]}</strong><span>{f.city??'城市待确认'}</span></button>)}</div>
   <div className="wd-detail-scroll stack">
   <section className="wd-hero" data-scene={heroScene.scene} data-night={heroScene.night?'true':'false'} aria-label={hero.mode==='hour'?'所选时段天气预报':'当天实际天气'}>
    <WeatherArt code={hero.code} night={hero.night}/>
    <div className="wd-hero-info">
     <div className="wd-hero-city">{selectedForecast.city??'城市待确认'} · {label[selected]}</div>
     <div className="wd-hero-time"><span>{hero.timeSubtitle}</span>{hero.resetLabel&&<button type="button" className="wd-hero-reset" onClick={()=>setSelectedHourIndex(null)}>{hero.resetLabel}</button>}</div>
     <div className={'wd-hero-temp '+(hero.isRange?'wd-range':'')}>{hero.tempText}</div>
     {hero.condition&&<div className="wd-hero-condition"><WeatherIcon code={hero.code} night={hero.night} size={17}/><span>{hero.condition}{hero.nightCondition?' / 夜间 '+hero.nightCondition:''}</span></div>}
     <div className="wd-hero-details tabular">
      {hero.mode==='hour'&&<>
       {hero.feelsLikeC!==undefined&&<span>预计体感 {displayTemperature(hero.feelsLikeC)}°</span>}
       {hero.precipitationProbability!==undefined&&<span>降水概率 {hero.precipitationProbability}%</span>}
       {hero.precipitationMm!==undefined&&hero.precipitationMm>0&&<span>{hero.precipitationMm} mm</span>}
       {range&&<span>全天 {range}</span>}
      </>}
      {hero.mode==='observed'&&<>
       {hero.feelsLikeC!==undefined&&<span>体感 {displayTemperature(hero.feelsLikeC)}°</span>}
       {range&&<span>全天 {range}</span>}
      </>}
      {hero.mode==='daily'&&futureFeels&&<span>预计体感 {futureFeels}</span>}
      {air&&aqi&&<span className="wd-hero-air" title={aqi.standardName+" · "+aqi.category}>空气{isChinaAirQuality(aqi)?air.category:(" "+air.category)} {air.display}{!isChinaAirQuality(aqi)&&" · "+aqi.standardName}{aqi.stale?" · 缓存":""}</span>}
     </div>
    </div>
    <div className="wd-hero-source-label">
     {hero.mode==='hour'?(hourlyTime?<span>逐时预报更新 {hourlyTime}</span>:hourlyFetched?<span>逐时预报获取 {hourlyFetched}</span>:null):<>
      {observed&&(currentTime?<span>实况更新 {currentTime}</span>:currentFetched?<span>实况获取 {currentFetched}</span>:null)}
      {predTime?<span>预报更新 {predTime}</span>:predFetched?<span>预报获取 {predFetched}</span>:null}
     </>}
     {(hero.mode==='hour'?verifiedDetail?.hourlyStale:(selectedForecast.stale||selectedForecast.currentStale))&&<span>缓存资料</span>}
    </div>
   </section>
   {query.isLoading&&<p className="muted-note" role="status">正在读取该日逐小时天气…</p>}
   {query.isError&&<ErrorBlock message="天气详情暂无法读取" onRetry={()=>void query.refetch()}/>}
   {!query.isLoading&&!query.isError&&!hours.length&&<p className="muted-note">{verifiedDetail?forecastReason[verifiedDetail.availabilityReason]||'暂无该日本地逐小时预报':'暂无该日详细天气'}</p>}
   {!!hours.length&&<>
     <div className="row-between"><strong className="section-title">逐小时预报</strong><span className="muted-note">点选时段同步顶部动画 · 横滑查看更多</span></div>
     <section className="wd-hour-wrapper" aria-label="逐小时气温和降水">
       <div className="wd-hours" ref={rail} tabIndex={0}>{hours.map((h,i)=>{const hNight=hourIsNight(h,activeSunrise,activeSunset);return <button type="button" key={h.time} className="wd-hour tabular" aria-pressed={clampedSelected===i} aria-label={hourLabel(h)+' '+h.condition+' '+displayTemperature(h.tempC)+'°'} onClick={()=>pickHour(i,{toggle:true})}><span>{hourLabel(h)}</span><WeatherIcon code={h.weatherCode} night={hNight} size={24}/><strong>{displayTemperature(h.tempC)}°</strong>{isWeatherNumber(h.feelsLikeC)&&<span>体感 {displayTemperature(h.feelsLikeC)}°</span>}{isWeatherNumber(h.precipitationProbability)&&<span>{h.precipitationProbability}%</span>}{isWeatherNumber(h.precipitationMm)&&<span>{h.precipitationMm} mm</span>}</button>;})}</div>
       <p className="muted-note wd-hour-note">{hourlyTime?'预报更新 '+hourlyTime:hourlyFetched?'预报获取 '+hourlyFetched:'预报时间未提供'}{verifiedDetail?.hourlyStale?' · 缓存资料':''} · 北京时间</p>
     </section>
     <div className="row-between"><strong className="section-title">温度与降水趋势</strong><span className="muted-note">点击选择时段</span></div>
     <WeatherTrend hours={hours} index={chartIndex} onSelect={i=>pickHour(i,{scroll:true})}/>
   </>}
   {!query.isLoading&&!query.isError&&<WeatherFacts detail={verifiedDetail} date={date} futureDay={!todayDetail} hour={hours[chartIndex]} aqi={aqi} onDisconnected={onDisconnected}/>}
   <WeatherAttributionDetails entries={uvSource}/>
   </div>
  </div>
 </OverlaySheet>;
}
