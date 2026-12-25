import {describe,expect,it} from 'vitest';
import {addAuthorityDays,weatherCards,collectWeatherAttribution,formatWeatherUpdate,formatWeatherRefresh,matchingCurrentWeather,buildTomorrowPlanPrompt} from './weatherForecast';
import type {TodayView,WeatherForecast} from '../contract';
const create=(date:string,city:string,reason:WeatherForecast['availabilityReason']='available'):WeatherForecast=>({date,city,locationId:city,locationSource:'travel',availabilityReason:reason,attribution:{label:'QWeather',url:'https://www.qweather.com',sources:[city],license:['actual fixture license']}});
const today:TodayView={date:'2026-12-31',weather:{city:'A',condition:'雾',tempC:8,minC:5,maxC:9,updatedAt:'2026-12-31T00:12:00Z'},primary:null,backups:[],worn:null,nextTrip:null,latestPush:null,syncVersion:1,forecastDays:[
 {...create('2026-12-31','A'),dayCondition:'阴',nightCondition:'小雨',minC:5,maxC:10},
 {...create('2027-01-01','B'),dayCondition:'晴',nightCondition:'多云',currentTempC:99,precipitationMm:0,updatedAt:'2026-12-31T01:00:00Z'},
 create('2027-01-02','C','provider_unavailable')
]};
describe('authority forecast projection',()=>{
 it('keeps actual dates cities distinct, never copies current conditions into futures',()=>{
   expect(addAuthorityDays(today.date,1)).toBe('2027-01-01');expect(addAuthorityDays('2026-02-31',1)).toBe('');
   const cards=weatherCards(today);expect(cards.map(c=>c.city)).toEqual(['A','B','C']);
   expect(cards[0].currentTempC).toBe(8);expect(cards[1].currentTempC).toBeUndefined();expect(cards[1].precipitationMm).toBe(0);expect(cards[2].minC).toBeUndefined();
   expect(weatherCards({...today,forecastDays:undefined})[1].city).toBeNull();
   expect(formatWeatherUpdate('2026-12-31T00:12:00Z')).toContain('08:12');
 });
 it('collects only actual unique provider metadata and includes the exact requested date in the prompt',()=>{
   expect(collectWeatherAttribution(today)[0].sources).toEqual(['A','B','C']);
   const text=buildTomorrowPlanPrompt('2027-01-01',today.forecastDays![1]);
   expect(text).toContain('"city":"B"');expect(text).not.toContain('99');expect(text).toContain('2027-01-01');
   expect(buildTomorrowPlanPrompt('2027-01-01',today.forecastDays![0])).not.toContain('"city":"A"');
 });
});

it('formats real UI refresh as clock only and refuses cross-date or city observations',()=>{
 expect(formatWeatherRefresh(Date.parse('2026-12-31T00:12:00Z'))).toBe('08:12');
 expect(formatWeatherRefresh(undefined)).toBeNull();
 expect(matchingCurrentWeather(today,today.date,'A',today.date)?.tempC).toBe(8);
 expect(matchingCurrentWeather(today,today.date,'B',today.date)).toBeNull();
 expect(matchingCurrentWeather({...today,date:'2027-01-01'},'2027-01-01','A',today.date)).toBeNull();
});

it('preserves omitted updatedAt/currentUpdatedAt for all-v1 TodayView while keeping fetchedAt and observedAt',()=>{
 const v1Today:TodayView={
  date:'2026-12-31',
  weather:{city:'上海',condition:'多云',tempC:9,minC:5,maxC:11},
  primary:null,backups:[],worn:null,nextTrip:null,latestPush:null,syncVersion:1,
  forecastDays:[
   {...create('2026-12-31','上海'),locationId:'101020100',dayCondition:'多云',nightCondition:'晴',minC:5,maxC:11,fetchedAt:'2026-12-31T01:00:00Z',currentTempC:9,currentFetchedAt:'2026-12-31T01:00:00Z',currentObservedAt:'2026-12-31T00:55:00Z'},
   {...create('2027-01-01','杭州'),locationId:'101210101',dayCondition:'晴',nightCondition:'多云',minC:4,maxC:12,fetchedAt:'2026-12-31T01:00:00Z'},
   {...create('2027-01-02','宁波'),locationId:'101210401',dayCondition:'阴',nightCondition:'小雨',minC:6,maxC:13,fetchedAt:'2026-12-31T01:00:00Z'},
  ],
 };
 const cards=weatherCards(v1Today);
 expect(cards[0].updatedAt).toBeUndefined();
 expect(cards[0].currentUpdatedAt).toBeUndefined();
 expect(cards[0].currentFetchedAt).toBe('2026-12-31T01:00:00Z');
 expect(cards[0].currentObservedAt).toBe('2026-12-31T00:55:00Z');
 expect(cards[1].updatedAt).toBeUndefined();
 expect(cards[1].fetchedAt).toBe('2026-12-31T01:00:00Z');
 expect(JSON.stringify(cards)).not.toContain('1970-01-01');
});

it('propagates timezone/sunrise/sunset from forecastDays and isolates currentIsNight to today card only',()=>{
 const nightToday:TodayView={
  date:'2026-12-25',
  weather:{city:'杭州',condition:'晴',tempC:6,minC:3,maxC:9,isNight:true},
  primary:null,backups:[],worn:null,nextTrip:null,latestPush:null,syncVersion:1,
  forecastDays:[
   {...create('2026-12-25','杭州'),locationId:'101210101',timezone:'Asia/Shanghai',sunrise:'06:53',sunset:'17:05',currentTempC:6,currentCondition:'晴',currentWeatherCode:'100',currentIsNight:true},
   {...create('2026-12-26','宁波'),locationId:'101210401',timezone:'Asia/Shanghai',sunrise:'06:46',sunset:'17:00',dayCondition:'晴',dayWeatherCode:'100',currentIsNight:true},
   {...create('2026-12-27','上海'),locationId:'101020100',timezone:'Asia/Shanghai',sunrise:'06:50',sunset:'16:57',dayCondition:'多云',dayWeatherCode:'101'},
  ],
 };
 const cards=weatherCards(nightToday);
 expect(cards[0]).toMatchObject({timezone:'Asia/Shanghai',sunrise:'06:53',sunset:'17:05',currentIsNight:true});
 expect(cards[1]).toMatchObject({timezone:'Asia/Shanghai',sunrise:'06:46',sunset:'17:00'});
 expect(cards[1].currentIsNight).toBeUndefined();
 expect(cards[2].currentIsNight).toBeUndefined();
});
