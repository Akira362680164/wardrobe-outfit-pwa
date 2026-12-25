import type {WeatherAirQuality,WeatherDetail,WeatherForecast} from '../contract';
import {isWeatherNumber} from './weatherDetail';
const CN_CODES=new Set(['cn-mee','cn-mee-1h','cn-mep','cn-mep-1h']);
const CN_LIMITS=[50,100,150,200,300,500];
const CN_LABELS=['优','良','轻度污染','中度污染','重度污染','严重污染'];
const CN_COLORS=['#29ad66','#e5c33a','#ee9543','#d64d50','#8b4b9c','#952b50'];
const LOCAL_LEVELS:Record<string,number>={'gb-defra':4,'fr-atmo':6,'eu-eea':6,'qaqi':6,'kr-moe':4,'jp-moe':6};
const LOCAL_LABELS:Record<string,string[]>={'gb-defra':['低','中','高','很高'],'fr-atmo':['好','一般','中等','差','很差','极差'],'eu-eea':['好','尚可','中等','差','很差','极差'],'qaqi':['优','良','中等','差','很差','极差'],'kr-moe':['良好','中等','不健康','很不健康']};
const LOCAL_FOUR_COLORS=['#29ad66','#e5c33a','#ee9543','#d64d50'];
const UV_LABELS=['低','中','高','很高','极高'];
const UV_COLORS=['#29ad66','#e5c33a','#ee9543','#d64d50','#8b4b9c'];
const UV_LIMITS=[3,6,8,11,15];
type Meter={category:string;display:string;colors?:string[];position?:number;color?:string;advice?:string};
export function matchedAirQuality(detail:WeatherDetail|undefined,forecast:WeatherForecast,authorityToday:string):WeatherAirQuality|undefined {
 const a=detail?.airQuality;
 if(!a||detail.airQualityStatus&&detail.airQualityStatus!=='available'||!forecast.city||!forecast.locationId||detail?.date!==forecast.date||detail.city!==forecast.city||detail.locationId!==forecast.locationId||a.date!==forecast.date||a.city!==forecast.city||a.locationId!==forecast.locationId||a.kind!==(forecast.date===authorityToday?'current':'daily')||!isWeatherNumber(a.index)||a.index<0||typeof a.displayIndex!=='string'||!a.displayIndex.trim()||typeof a.standardCode!=='string'||!a.standardCode.trim()||typeof a.standardName!=='string'||!a.standardName.trim()||typeof a.category!=='string'||!a.category.trim())return undefined;
 return a;
}
function segmentPosition(n:number,limits:number[]){
 const i=limits.findIndex(v=>n<=v);if(i<0)return 100;
 const lo=limits[i-1]??0;return (i+Math.max(0,Math.min(1,(n-lo)/(limits[i]-lo))))/limits.length*100;
}
function providerColor(a:WeatherAirQuality){
 const channels=[a.color?.red,a.color?.green,a.color?.blue];
 return channels.every(n=>isWeatherNumber(n)&&n>=0&&n<=255)?'rgb('+channels.join(',')+')':undefined;
}
export function airQualityMeter(a:WeatherAirQuality):Meter {
 const code=a.standardCode.toLowerCase(),chinese=CN_CODES.has(code);
 const reportedLevel=/^\d+$/.test(a.level)?Number(a.level):null;
 if(!chinese){
  const count=LOCAL_LEVELS[code];
  // Known foreign scales are ordinal and not comparable with China's numeric AQI.
  // Use only the actual provider level; unknown/unsupported levels show its color.
  if(count&&reportedLevel!==null&&reportedLevel>=1&&reportedLevel<=count)return {display:a.displayIndex,category:LOCAL_LABELS[code]?.[reportedLevel-1]??a.category,colors:count===4?LOCAL_FOUR_COLORS:CN_COLORS,position:(reportedLevel-.5)/count*100,advice:reportedLevel>=count-1?a.advice:undefined};
  return {display:a.displayIndex,category:a.category,color:providerColor(a)};
 }
 const i=CN_LIMITS.findIndex(n=>a.index<=n),level=i<0?5:i;
 const actualCategory=CN_LABELS.indexOf(a.category);
 const actualLevel=reportedLevel!==null&&reportedLevel>=1&&reportedLevel<=6?reportedLevel-1:actualCategory;
 const category=actualCategory>=0?a.category:actualLevel>=0?CN_LABELS[actualLevel]:a.category;
 if(actualLevel!==level||(actualCategory>=0&&actualCategory!==level))return {display:a.displayIndex,category,color:providerColor(a),advice:actualLevel>=2?a.advice:undefined};
 return {display:a.displayIndex,category,colors:CN_COLORS,position:segmentPosition(a.index,CN_LIMITS),advice:level>=2&&typeof a.advice==='string'?a.advice:undefined};
}
export function isChinaAirQuality(a:WeatherAirQuality):boolean{return CN_CODES.has(a.standardCode.toLowerCase());}
export function uvMeter(index:unknown):Meter|undefined {
 if(!isWeatherNumber(index)||index<0)return undefined;
 const i=index<3?0:index<6?1:index<8?2:index<11?3:4;
 return {display:String(index),category:UV_LABELS[i],colors:UV_COLORS,position:segmentPosition(index,UV_LIMITS),advice:i>=3?'尽量避免正午日晒，采用遮阳与防晒措施。':i>=1?'建议遮阳、使用防晒用品。':undefined};
}
export const WHO_UV_ATTRIBUTION={label:'WHO · 紫外线指数建议',url:'https://www.who.int/news-room/questions-and-answers/item/radiation-the-ultraviolet-%28uv%29-index/'};
