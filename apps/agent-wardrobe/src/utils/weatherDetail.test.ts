import {it,expect} from 'vitest';
import {WEATHER_CONDITIONS,weatherScene} from './weatherScene';
import {forecastFeels,weatherRange,validHours,hourLabel,displayTemperature,formatWind,solarProgress,shiftDateKey,formatDurationMinutes,isCurrentNight,hourIsNight,defaultHourIndexForDay,resolveWeatherHeroState} from './weatherDetail';
import type {WeatherForecast,WeatherDetail,WeatherHour} from '../contract';
it('maps all 54 and eight night variants, separates partly from overcast, fallback static',()=>{
 expect(WEATHER_CONDITIONS.length).toBe(62);expect(new Set(WEATHER_CONDITIONS.map(c=>c[0])).size).toBe(62);
 expect(weatherScene('305').scene).toBe('rain');expect(weatherScene('302').scene).toBe('thunder');expect(weatherScene('150')).toMatchObject({scene:'night',night:true});expect(weatherScene('unrecognized')).toMatchObject({scene:'unknown',night:false});
 expect(weatherScene('102')).toMatchObject({scene:'partly',density:'light',night:false});
 expect(weatherScene('103')).toMatchObject({scene:'partly',density:'medium',night:false});
 expect(weatherScene('104')).toMatchObject({scene:'cloud',density:'high',night:false});
 expect(weatherScene('456')).toMatchObject({scene:'mix',night:true});
 expect(weatherScene('457')).toMatchObject({scene:'snow',night:true});
 expect(weatherScene('100',true)).toMatchObject({scene:'night',night:true});
 expect(weatherScene('101',true)).toMatchObject({scene:'cloud',night:true});
 expect(weatherScene('400',true)).toMatchObject({scene:'snow',night:true});
});

it('resolves current and hourly day/night from live local clock, explicit flag, or omits on polar missing astro',()=>{
 expect(isCurrentNight({timezone:'Asia/Shanghai',sunrise:'06:53',sunset:'17:05',now:Date.parse('2026-12-25T17:30:00+08:00')})).toBe(true);
 expect(isCurrentNight({timezone:'Asia/Shanghai',sunrise:'06:53',sunset:'17:05',now:Date.parse('2026-12-25T12:00:00+08:00')})).toBe(false);
 expect(isCurrentNight({isNight:true})).toBe(true);
 expect(isCurrentNight({timezone:'Asia/Shanghai'})).toBe(false);
 expect(hourIsNight({time:'2026-12-25T22:00:00+08:00',localTime:'22:00',tempC:5,condition:'晴',weatherCode:'100',isNight:true},'06:53','17:05')).toBe(true);
 expect(hourIsNight({time:'2026-12-25T22:00:00+08:00',localTime:'22:00',tempC:5,condition:'晴',weatherCode:'100'},'06:53','17:05')).toBe(true);
 expect(hourIsNight({time:'2026-12-25T14:00:00+08:00',localTime:'14:00',tempC:10,condition:'晴',weatherCode:'100'},'06:53','17:05')).toBe(false);
});
it('shows only complete 13 sample local feels range and real forecast temp',()=>{
 const f={minC:-15,maxC:-2,feelsLikeRange:{minC:-18,maxC:-4,sampleCount:13,fromLocalTime:'07:00',throughLocalTime:'19:00'}} as WeatherForecast;
 expect(weatherRange(f)).toBe('-15～-2°');expect(forecastFeels(f)).toBe('-18～-4°');expect(forecastFeels({...f,feelsLikeRange:{...f.feelsLikeRange!,sampleCount:12 as 13}})).toBeNull();
});
it('does not show past today hours or fabricated values',()=>{
 const a={time:'2026-12-26T07:00:00+08:00',localTime:'2026-12-26T07:00:00',tempC:5,condition:'晴',weatherCode:'100'} as WeatherHour;
 const b={...a,time:'2026-12-26T08:00:00+08:00',localTime:'2026-12-26T08:00:00'};
 const d={date:'2026-12-26',hours:[a,b]} as WeatherDetail;
 expect(validHours(d,true,Date.parse('2026-12-26T08:00:00+08:00'))).toEqual([b]);
 expect(validHours(d,false)).toEqual([a,b]);expect(hourLabel(b)).toBe('08:00');
});

it('rounds only display temperatures to nearest whole degree and normalizes negative zero',()=>{
 expect(displayTemperature(-4.02)).toBe('-4');
 expect(displayTemperature(-1.71)).toBe('-2');
 expect(displayTemperature(2.84)).toBe('3');
 expect(displayTemperature(-0.78)).toBe('-1');
 expect(displayTemperature(-0.1)).toBe('0');
 expect(displayTemperature(-0)).toBe('0');
 const f={minC:-4.02,maxC:-1.71,feelsLikeRange:{minC:-3.87,maxC:2.84,sampleCount:13,fromLocalTime:'07:00',throughLocalTime:'19:00'}} as WeatherForecast;
 expect(weatherRange(f)).toBe('-4～-2°');
 expect(forecastFeels(f)).toBe('-4～3°');
 expect(f.minC).toBe(-4.02);
});

it('shows reported wind direction and scale, rounded speed fallback without guessing a scale or rendering gust',()=>{
 const sample={windSpeedKph:9.972,windGustKph:26.352,windScale:'2',windDirectionDeg:270} as WeatherHour;
 expect(formatWind(sample)).toEqual({label:'预计风速',value:'西风2级'});
 expect(formatWind({...sample,windScale:undefined,windDirectionDeg:undefined})).toEqual({label:'预计风速',value:'10 km/h'});
 expect(formatWind({...sample,windScale:'1-2'})).toMatchObject({value:'西风1～2级'});
 expect(formatWind({windGustKph:26.352} as WeatherHour)).toBeNull();
 expect(formatWind({windDirectionDeg:315} as WeatherHour)).toEqual({label:'预计风向',value:'西北风'});
 expect(formatWind({...sample,windDirectionDeg:315,windScale:3})).toMatchObject({value:'西北风3级'});
 expect(formatWind({windScale:'invalid',windDirectionDeg:-1} as WeatherHour)).toBeNull();
 expect(sample.windSpeedKph).toBe(9.972);
});

it('solar span: daytime sunrise→sunset, night sunset→next sunrise, future never uses the current clock',()=>{
 const base={date:'2026-12-25',timezone:'Asia/Shanghai',sunrise:'06:53',sunset:'17:05'};
 const day=solarProgress({...base,now:Date.parse('2026-12-25T13:46:00+08:00')})!;
 expect(day.phase).toBe('day');expect(day.leftLabel).toBe('日出');expect(day.rightLabel).toBe('日落');
 expect(day.progress).toBeCloseTo((13*60+46-(6*60+53))/(17*60+5-(6*60+53)),5);
 expect(day.remainingMinutes).toBe(199);
 const nightExact=solarProgress({...base,nextSunrise:'06:54',now:Date.parse('2026-12-25T20:00:00+08:00')})!;
 expect(nightExact.phase).toBe('night');expect(nightExact.leftLabel).toBe('日落');
 expect(nightExact.rightLabel).toBe('次日日出');expect(nightExact.rightTime).toBe('06:54');expect(nightExact.rightApprox).toBe(false);
 expect(nightExact.progress).toBeCloseTo(175/(175+654),5);
 const nightApprox=solarProgress({...base,now:Date.parse('2026-12-25T20:00:00+08:00')})!;
 expect(nightApprox.rightTime).toBe('06:53');expect(nightApprox.rightApprox).toBe(true);
 const predawn=solarProgress({...base,now:Date.parse('2026-12-25T03:00:00+08:00')})!;
 expect(predawn.phase).toBe('night');expect(predawn.leftLabel).toBe('昨日日落');expect(predawn.leftApprox).toBe(true);
 expect(predawn.rightLabel).toBe('日出');expect(predawn.remainingMinutes).toBe(233);
 const future=solarProgress({...base,date:'2026-12-26',now:Date.parse('2026-12-25T13:46:00+08:00')})!;
 expect(future.phase).toBe('future');expect(future.progress).toBe(0);expect(future.leftLabel).toBe('日出');
 const unknown=solarProgress({date:'2026-12-25',sunrise:'06:53',sunset:'17:05'})!;
 expect(unknown.phase).toBe('unknown');expect(unknown.progress).toBeNull();
 expect(solarProgress({date:'2026-12-25',timezone:'Asia/Shanghai',sunrise:'17:05',sunset:'06:53'})).toBeNull();
 expect(shiftDateKey('2026-12-31',1)).toBe('2027-01-01');expect(shiftDateKey('2027-01-01',-1)).toBe('2026-12-31');
 expect(formatDurationMinutes(199)).toBe('3小时19分');expect(formatDurationMinutes(45)).toBe('45分');expect(formatDurationMinutes(120)).toBe('2小时');
});


it('solar exact local dates, endpoints, and explicit future card across timezones',()=>{
 const base={date:'2026-12-25',timezone:'Asia/Shanghai',sunrise:'06:53',sunset:'17:05'};
 const atRise=solarProgress({...base,now:Date.parse('2026-12-25T06:53:00+08:00')})!;
 expect(atRise.phase).toBe('day');expect(atRise.progress).toBe(0);
 const atSet=solarProgress({...base,now:Date.parse('2026-12-25T17:05:00+08:00')})!;
 expect(atSet.phase).toBe('night');expect(atSet.progress).toBe(0);
 const exactPrev=solarProgress({...base,prevSunset:'17:04',now:Date.parse('2026-12-25T03:00:00+08:00')})!;
 expect(exactPrev.leftApprox).toBe(false);expect(exactPrev.leftTime).toBe('17:04');
 const ahead=solarProgress({...base,date:'2026-12-26',timezone:'Asia/Tokyo',futureDay:true,now:Date.parse('2026-12-25T23:30:00+08:00')})!;
 expect(ahead.phase).toBe('future');expect(ahead.progress).toBe(0);
 expect(solarProgress({...base,timezone:'invalid',now:Date.parse('2026-12-25T13:46:00+08:00')})?.progress).toBeNull();
 expect(shiftDateKey('2026-02-29',1)).toBeNull();expect(shiftDateKey('2028-02-29',1)).toBe('2028-03-01');
 expect(solarProgress({...base,date:'2026-02-30'})).toBeNull();
});

it('defaultHourIndexForDay picks first daytime hour for future days and 0 for today',()=>{
 const hours:WeatherHour[]=[
  {time:'2026-12-26T00:00:00+08:00',localTime:'00:00',tempC:3.26,feelsLikeC:-0.35,condition:'少云',weatherCode:'102',isNight:true},
  {time:'2026-12-26T06:00:00+08:00',localTime:'06:00',tempC:1.08,feelsLikeC:-2.42,condition:'晴',weatherCode:'100',isNight:true},
  {time:'2026-12-26T08:00:00+08:00',localTime:'08:00',tempC:0.6,feelsLikeC:-2.82,condition:'晴',weatherCode:'100',isNight:false},
  {time:'2026-12-26T10:00:00+08:00',localTime:'10:00',tempC:1.47,feelsLikeC:-2.27,condition:'晴',weatherCode:'100',isNight:false},
  {time:'2026-12-26T22:00:00+08:00',localTime:'22:00',tempC:-1.45,feelsLikeC:-4.92,condition:'晴',weatherCode:'100',isNight:true},
 ];
 expect(defaultHourIndexForDay(hours,true,'06:46','17:00')).toBe(0);
 expect(defaultHourIndexForDay(hours,false,'06:46','17:00')).toBe(2);
 expect(defaultHourIndexForDay([],false,'06:46','17:00')).toBe(0);
});

it('resolveWeatherHeroState switches Hero temp, icon code, and day/night state with clicked hour',()=>{
 const forecast={date:'2026-12-26',city:'宁波',locationId:'101210401',locationSource:'date_override',availabilityReason:'available',dayCondition:'晴',nightCondition:'晴',dayWeatherCode:'100',nightWeatherCode:'100',minC:-2,maxC:4,attribution:null} as WeatherForecast;
 const baseArgs={date:'2026-12-26',todayDetail:false,observed:false,currentTemp:undefined,currentFeels:undefined,currentCondition:'晴',currentCode:'100',currentNight:false,forecast,range:'-2～4°',sunrise:'06:46',sunset:'17:00'};

 const daily=resolveWeatherHeroState({...baseArgs,activeHour:null});
 expect(daily).toMatchObject({mode:'daily',night:false,tempText:'-2～4°',isRange:true,condition:'晴',nightCondition:'晴',resetLabel:undefined});

 const h00=resolveWeatherHeroState({...baseArgs,activeHour:{time:'2026-12-26T00:00:00+08:00',localTime:'00:00',tempC:3.26,condition:'少云',weatherCode:'102',isNight:true}});
 expect(h00).toMatchObject({mode:'hour',code:'102',night:true,tempText:'3°',condition:'少云',resetLabel:'返回全天'});
 expect(weatherScene(h00.code,h00.night)).toMatchObject({scene:'partly',night:true});

 const h08=resolveWeatherHeroState({...baseArgs,activeHour:{time:'2026-12-26T08:00:00+08:00',localTime:'08:00',tempC:0.6,condition:'晴',weatherCode:'100',isNight:false}});
 expect(h08).toMatchObject({mode:'hour',code:'100',night:false,tempText:'1°',isRange:false,resetLabel:'返回全天'});
 expect(weatherScene(h08.code,h08.night)).toMatchObject({scene:'sun',night:false});

 const h10=resolveWeatherHeroState({...baseArgs,activeHour:{time:'2026-12-26T10:00:00+08:00',localTime:'10:00',tempC:1.47,condition:'晴',weatherCode:'100',isNight:false}});
 expect(h10).toMatchObject({mode:'hour',code:'100',night:false,tempText:'1°'});
 expect(weatherScene(h10.code,h10.night)).toMatchObject({scene:'sun',night:false});

 const h22=resolveWeatherHeroState({...baseArgs,activeHour:{time:'2026-12-26T22:00:00+08:00',localTime:'22:00',tempC:-1.45,condition:'晴',weatherCode:'100',isNight:true}});
 expect(h22).toMatchObject({mode:'hour',code:'100',night:true,tempText:'-1°',resetLabel:'返回全天'});
 expect(weatherScene(h22.code,h22.night)).toMatchObject({scene:'night',night:true});

 const todayObs=resolveWeatherHeroState({...baseArgs,date:'2026-12-25',todayDetail:true,observed:true,currentTemp:6,currentFeels:3,currentNight:true,activeHour:null});
 expect(todayObs).toMatchObject({mode:'observed',night:true,tempText:'6°',resetLabel:undefined});
 const todayPick=resolveWeatherHeroState({...baseArgs,date:'2026-12-25',todayDetail:true,observed:true,currentTemp:6,currentFeels:3,currentNight:true,activeHour:{time:'2026-12-25T10:00:00+08:00',localTime:'10:00',tempC:9,condition:'晴',weatherCode:'100',isNight:false}});
 expect(todayPick).toMatchObject({mode:'hour',night:false,tempText:'9°',resetLabel:'返回实况'});
});
