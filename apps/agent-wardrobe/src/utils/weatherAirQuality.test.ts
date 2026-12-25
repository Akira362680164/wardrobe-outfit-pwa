import {it,expect} from 'vitest';
import {airQualityMeter,matchedAirQuality,uvMeter} from './weatherAirQuality';
import type {WeatherAirQuality,WeatherDetail,WeatherForecast} from '../contract';
const forecast={date:'2026-12-26',city:'上海',locationId:'sh'} as WeatherForecast;
const aqi={date:forecast.date,city:forecast.city,locationId:forecast.locationId,kind:'current',standardCode:'cn-mee',standardName:'中国 AQI',displayIndex:'39',index:39,level:'1',category:'优',color:{red:0,green:255,blue:0,alpha:1},advice:'已提供建议',attribution:{label:'合成',url:'https://example.invalid'},fetchedAt:'2026-12-26T00:00:00Z',stale:false} as WeatherAirQuality;
const detail={date:forecast.date,city:forecast.city,locationId:forecast.locationId,airQuality:aqi,airQualityStatus:'available'} as WeatherDetail;
it('matches exact date/city/location and current/daily only, rejects missing and invalid facts',()=>{
 expect(matchedAirQuality(detail,forecast,forecast.date)).toBe(aqi);
 expect(matchedAirQuality(detail,forecast,'2026-12-25')).toBeUndefined();
 expect(matchedAirQuality({...detail,airQuality:{...aqi,kind:'daily'}},forecast,'2026-12-25')).toBeDefined();
 for(const bad of [{date:'2026-12-25'},{city:'杭州'},{locationId:'hz'},{index:-1},{displayIndex:''}])expect(matchedAirQuality({...detail,airQuality:{...aqi,...bad}},forecast,forecast.date)).toBeUndefined();
 expect(matchedAirQuality({...detail,airQualityStatus:'provider_unavailable'},forecast,forecast.date)).toBeUndefined();
 expect(matchedAirQuality({...detail,airQuality:undefined},forecast,forecast.date)).toBeUndefined();
});
it('Chinese known index thresholds only, low advice hidden and high advice actual',()=>{
 const expected=[[39,'优'],[50,'优'],[51,'良'],[100,'良'],[101,'轻度污染'],[151,'中度污染'],[201,'重度污染'],[301,'严重污染'],[500,'严重污染']] as const;
 for(const [index,category] of expected){
  const meter=airQualityMeter({...aqi,index,displayIndex:String(index),category,level:String(['优','良','轻度污染','中度污染','重度污染','严重污染'].indexOf(category)+1)});
  expect(meter.category).toBe(category);expect(meter.colors).toHaveLength(6);expect(meter.position).toBeGreaterThanOrEqual(0);expect(meter.position).toBeLessThanOrEqual(100);
 }
 expect(airQualityMeter(aqi).advice).toBeUndefined();
 expect(airQualityMeter({...aqi,index:201,level:'5',category:'重度污染'}).advice).toBe(aqi.advice);
 for(const standardCode of ['cn-mee-1h','cn-mep'])expect(airQualityMeter({...aqi,standardCode}).category).toBe('优');
});
it('other standards show actual provider category/color, never China pointer',()=>{
 const meter=airQualityMeter({...aqi,standardCode:'gb-daqi',standardName:'英国 DAQI',displayIndex:'10',index:10,category:'Very high',level:'10'});
 expect(meter).toEqual({display:'10',category:'Very high',color:'rgb(0,255,0)'});
 expect(airQualityMeter({...aqi,standardCode:'gb-defra',category:'Very high',index:10,displayIndex:'10',level:'4'})).toMatchObject({display:'10',category:'很高',position:87.5});
 expect(airQualityMeter({...aqi,index:201,level:'1',category:'优'})).toEqual({display:'39',category:'优',color:'rgb(0,255,0)',advice:undefined});
});
it('UV actual WHO thresholds, 0 valid, missing data absent and advice only >=3',()=>{
 for(const [index,category] of [[0,'低'],[2,'低'],[3,'中'],[5,'中'],[6,'高'],[7,'高'],[8,'很高'],[10,'很高'],[11,'极高'],[22,'极高']] as const)expect(uvMeter(index)?.category).toBe(category);
 expect(uvMeter(0)?.advice).toBeUndefined();expect(uvMeter(3)?.advice).toContain('防晒');expect(uvMeter(8)?.advice).toContain('正午');expect(uvMeter(-1)).toBeUndefined();expect(uvMeter(undefined)).toBeUndefined();
});
