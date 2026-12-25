// Conditions and natural atmospheric scenes aligned to QWeather Weather v1 & Icons (62 codes).
export const WEATHER_CONDITIONS=[
 [100,'晴','sun','light'],[101,'多云','cloud','light'],[102,'少云','partly','light'],[103,'晴间多云','partly','medium'],[104,'阴','cloud','high'],
 [300,'阵雨','rain','medium'],[301,'强阵雨','rain','high'],[302,'雷阵雨','thunder','medium'],[303,'强雷阵雨','thunder','high'],[304,'雷阵雨伴有冰雹','thunder','high'],
 [305,'小雨','rain','light'],[306,'中雨','rain','medium'],[307,'大雨','rain','high'],[308,'极端降雨','rain','high'],[309,'毛毛雨 / 细雨','rain','light'],[310,'暴雨','rain','high'],[311,'大暴雨','rain','high'],[312,'特大暴雨','rain','high'],[313,'冻雨','mix','medium'],[314,'小到中雨','rain','medium'],[315,'中到大雨','rain','high'],[316,'大到暴雨','rain','high'],[317,'暴雨到大暴雨','rain','high'],[318,'大暴雨到特大暴雨','rain','high'],[399,'雨','rain','medium'],
 [400,'小雪','snow','light'],[401,'中雪','snow','medium'],[402,'大雪','snow','high'],[403,'暴雪','snow','high'],[404,'雨夹雪','mix','medium'],[405,'雨雪天气','mix','medium'],[406,'阵雨夹雪','mix','medium'],[407,'阵雪','snow','medium'],[408,'小到中雪','snow','medium'],[409,'中到大雪','snow','high'],[410,'大到暴雪','snow','high'],[499,'雪','snow','medium'],
 [500,'薄雾','fog','light'],[501,'雾','fog','medium'],[502,'霾','fog','medium'],[503,'扬沙','dust','medium'],[504,'浮尘','dust','light'],[507,'沙尘暴','dust','high'],[508,'强沙尘暴','dust','high'],[509,'浓雾','fog','high'],[510,'强浓雾','fog','high'],[511,'中度霾','fog','medium'],[512,'重度霾','fog','high'],[513,'严重霾','fog','high'],[514,'大雾','fog','high'],[515,'特强浓雾','fog','high'],
 [900,'热','heat','medium'],[901,'冷','cold','medium'],[999,'未知','unknown','light'],
 [150,'晴（夜间）','night','light'],[151,'多云（夜间）','cloud','light'],[152,'少云（夜间）','partly','light'],[153,'晴间多云（夜间）','partly','medium'],[350,'阵雨（夜间）','rainnight','medium'],[351,'强阵雨（夜间）','rainnight','high'],[456,'阵雨夹雪（夜间）','mix','medium'],[457,'阵雪（夜间）','snow','medium']
] as const;
const NIGHT_CODES=new Set<number>([150,151,152,153,350,351,456,457]);
export type WeatherScene=typeof WEATHER_CONDITIONS[number][2];
export function weatherScene(code:string|number|undefined,night=false):{code:number;label:string;scene:WeatherScene;density:'light'|'medium'|'high';night:boolean} {
 const entry=WEATHER_CONDITIONS.find(c=>String(c[0])===String(code))??WEATHER_CONDITIONS.find(c=>c[0]===999)!;
 const resolvedNight=entry[0]!==999&&(night||NIGHT_CODES.has(entry[0]));
 const scene:WeatherScene=resolvedNight&&entry[2]==='sun'?'night':resolvedNight&&entry[2]==='rain'?'rainnight':entry[2];
 return {code:entry[0],label:entry[1],scene,density:entry[3],night:resolvedNight};
}
