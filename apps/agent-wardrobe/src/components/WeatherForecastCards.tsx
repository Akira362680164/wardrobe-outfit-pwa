import {useState} from 'react';
import {WeatherDetailSheet} from './WeatherDetailSheet';
import {WeatherIcon} from './WeatherArt';
import {weatherRange,forecastFeels,isWeatherNumber,isCurrentNight,shortWeatherCondition,displayTemperature} from '../utils/weatherDetail';
import type {TodayView,WeatherAttribution} from '../contract';
import {weatherCards,collectWeatherAttribution,forecastReason,formatWeatherRefresh,matchingCurrentWeather,validAttributionUrl} from '../utils/weatherForecast';

const DAY_LABEL=['今天','明天','后天'];
function sourceLinkLabel(value:string):string{
 const href=validAttributionUrl(value);
 if(!href)return value;
 const u=new URL(href);
 return /(^|\.)qweather\.com$/i.test(u.hostname)?'QWeather 归因':u.hostname;
}
function isQWeatherSourceUrl(value:string):boolean{
 const href=validAttributionUrl(value);
 if(!href)return false;
 return /(^|\.)qweather\.com$/i.test(new URL(href).hostname);
}
export function WeatherAttributionDetails({entries,compact=false}:{entries:WeatherAttribution[];compact?:boolean}){
 if(!entries.length)return null;
 return <div className={compact?'weather-source-footer':'weather-source-detail'} aria-label="天气来源">
  {entries.map(a=>{
   const provider=/QWeather|和风天气/i.test(a.label);
   const sources=[...new Set(a.sources??[])];
   // Where the provider supplies its actual attribution URL, make the compact QWeather
   // label itself link to that source rather than repeating a long raw URL.
   const official=provider?sources.find(isQWeatherSourceUrl):undefined;
   const href=validAttributionUrl(compact&&official?official:a.url);
   const title=compact&&provider?'QWeather':a.label;
   const additionalSources=sources.filter(v=>!/^\s*(QWeather|和风天气)\s*$/i.test(v)&&(!compact||v!==official));
   const renderSource=(value:string)=>{const link=validAttributionUrl(value);return link?<a href={link} target="_blank" rel="noopener noreferrer" title={value}>{sourceLinkLabel(value)}</a>:<span>{value}</span>};
   const renderList=(values:string[])=>values.map((value,index)=><span key={value}>{index>0?'、':''}{renderSource(value)}</span>);
   return <div key={a.label+'|'+a.url} className="weather-source-entry">{href?<a href={href} target="_blank" rel="noopener noreferrer">{title}</a>:<span>{title}</span>}
    {compact&&!!additionalSources.length&&<span> · {renderList(additionalSources)}</span>}
    {!compact&&!!sources.length&&<span>来源：{renderList(sources)}</span>}
    {!compact&&!!a.license?.length&&<span>许可：{renderList([...new Set(a.license)])}</span>}
   </div>;
  })}
 </div>;
}
export function WeatherForecastCards({today,readAt,onDisconnected}:{today:TodayView;readAt?:number;onDisconnected?:()=>void}){
 const cards=weatherCards(today);
 const [selected,setSelected]=useState<number|null>(null);
 return <section className="forecast-section today-weather-forecast" aria-label="未来三天天气">
  <div className="forecast-scroll" tabIndex={0} role="region" aria-label="三天天气，可横向滑动">
   {cards.map((f,i)=>{
    const matching=matchingCurrentWeather(today,f.date,f.city,today.date);
    const observed=i===0&&isWeatherNumber(f.currentTempC);
    const feelsLike=observed&&isWeatherNumber(f.currentFeelsLikeC)?f.currentFeelsLikeC:observed&&isWeatherNumber(matching?.feelsLikeC)?matching.feelsLikeC:undefined;
    const futureRange=i!==0?forecastFeels(f):null;
    const date=f.date?f.date.slice(5).replace('-','/'):'';
    const range=weatherRange(f),code=observed?f.currentWeatherCode??matching?.weatherCode:f.dayWeatherCode;
    const condition=observed?f.currentCondition??matching?.condition:f.dayCondition;
    const cardNight=observed&&isCurrentNight({isNight:f.currentIsNight??matching?.isNight,timezone:f.timezone,sunrise:f.sunrise,sunset:f.sunset,observedAt:f.currentObservedAt});
    return <button type="button" key={f.date||i} className="forecast-card" aria-label={'查看'+DAY_LABEL[i]+' '+(f.city??'城市待确认')+' 天气详情'} onClick={()=>setSelected(i)}>
      <div className="forecast-card-heading"><strong title={f.city??"城市待确认"}>{f.city??"城市待确认"}</strong><span className="tabular">{DAY_LABEL[i]} {date}</span></div>
      <div className="wd-day-visual" data-long={Boolean(range&&range.length>=7)}>
        <WeatherIcon code={code} night={cardNight}/><strong className="tabular">{range??'暂无温区'}</strong>
        {condition&&<small title={condition}>{shortWeatherCondition(condition)}</small>}
      </div>
      <div className="wd-day-tail">
        <span className="tabular">
          {observed&&<>当前 <span className="today-weather-temp">{displayTemperature(f.currentTempC!)}°</span>{feelsLike!==undefined&&<> · 体感 {displayTemperature(feelsLike)}°</>}</>}
          {futureRange&&<>体感 {futureRange}</>}
          {!observed&&!futureRange&&f.availabilityReason!=='available'&&<span title={forecastReason[f.availabilityReason]}>{f.availabilityReason==='provider_unavailable'?'天气暂不可用':f.availabilityReason==='forecast_out_of_range'?'超出预报范围':f.availabilityReason==='locationless'?'城市待确认':'暂无可靠预报'}</span>}
          {(f.stale||f.currentStale)&&<span className="forecast-stale"> · 缓存</span>}
        </span><span className="wd-chev" aria-hidden="true">›</span>
      </div>
    </button>;
   })}
  </div>
  <div className="forecast-footer"><WeatherAttributionDetails compact entries={collectWeatherAttribution(today)}/>{formatWeatherRefresh(readAt)&&<span>· {formatWeatherRefresh(readAt)} 刷新</span>}</div>
  {selected!==null&&<WeatherDetailSheet today={today} cards={cards} selected={selected} onSelect={setSelected} onClose={()=>setSelected(null)} onDisconnected={onDisconnected}/>}
 </section>;
}
