import { z } from "zod";

const shortText=z.string().trim().min(1).max(200);
const adviceText=z.string().trim().min(1).max(2000);
const primarySchema=z.object({code:shortText,name:shortText,fullName:shortText.optional()});
const indexSchema=z.object({
  code:shortText,name:shortText,aqi:z.number().finite().nonnegative().max(10000),
  aqiDisplay:shortText,level:shortText,category:shortText,
  color:z.object({red:z.number().int().min(0).max(255),green:z.number().int().min(0).max(255),blue:z.number().int().min(0).max(255),alpha:z.number().finite().min(0).max(1)}),
  primaryPollutant:z.unknown().optional(),health:z.unknown().optional(),
});
const metadataSchema=z.object({attributions:z.array(z.string().trim().min(1).max(500)).min(1).max(16)});
const rowSchema=z.object({indexes:z.array(z.unknown()).max(16)});
const dailyRowSchema=rowSchema.extend({forecastStartTime:z.string(),forecastEndTime:z.string()});
const rootCurrent=rowSchema.extend({metadata:metadataSchema});
const rootDaily=z.object({metadata:metadataSchema,days:z.array(dailyRowSchema).max(3)});

export type AirQualityKind="current"|"daily";
export interface AirQualityIndex {
  standardCode:string;standardName:string;index:number;displayIndex:string;level:string;category:string;
  color:{red:number;green:number;blue:number;alpha:number};
  primaryPollutant?:{code:string;name:string;fullName?:string};
  advice?:string;sensitiveAdvice?:string;effect?:string;
}
export interface AirQualityRow{
  indexes:AirQualityIndex[];
  forecastStartTime?:string;forecastEndTime?:string;
}
export interface AirQualityPayload {rows:AirQualityRow[];attributions:string[]}

function text(v:unknown){const r=adviceText.safeParse(v);return r.success?r.data:undefined;}
function projectIndex(raw:unknown):AirQualityIndex|undefined{
  const parsed=indexSchema.safeParse(raw);
  if(!parsed.success)return undefined;
  const v=parsed.data, primary=primarySchema.safeParse(v.primaryPollutant);
  const health=z.object({effect:z.unknown().optional(),advice:z.object({generalPopulation:z.unknown().optional(),sensitivePopulation:z.unknown().optional()}).nullish()}).safeParse(v.health);
  return {standardCode:v.code,standardName:v.name,index:v.aqi,displayIndex:v.aqiDisplay,level:v.level,category:v.category,color:v.color,
    ...(primary.success?{primaryPollutant:primary.data}:{}),
    ...(health.success?{effect:text(health.data.effect),advice:text(health.data.advice?.generalPopulation),sensitiveAdvice:text(health.data.advice?.sensitivePopulation)}:{})};
}
function utc(v:string){
  if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(v))throw Error("invalid air quality time");
  return new Date(v).toISOString();
}
function indexes(v:unknown[]){return v.flatMap(x=>{const r=projectIndex(x);return r?[r]:[];});}
export function parseAirQuality(input:unknown,kind:AirQualityKind):AirQualityPayload{
  if(kind==="current"){
    const v=rootCurrent.parse(input);
    return {rows:[{indexes:indexes(v.indexes)}],attributions:v.metadata.attributions};
  }
  const v=rootDaily.parse(input);
  // Malformed or ambiguous days are not substituted from another interval.
  const rows=v.days.flatMap(d=>{
    try{
      const start=utc(d.forecastStartTime),end=utc(d.forecastEndTime);
      return start<end?[{forecastStartTime:start,forecastEndTime:end,indexes:indexes(d.indexes)}]:[];
    }catch{return [];}
  });
  return {rows,attributions:v.metadata.attributions};
}
