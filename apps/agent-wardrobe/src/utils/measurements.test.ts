// C4 compatibility suite. The joint-scale contract has separate scene tests.
import {describe,expect,it} from 'vitest';
import {measurementFrameScale,measurementRows,usableGarmentMeasurements} from './measurements';
import {buildLegacyCollageLayout as buildCollageLayout} from './collageLayout';
const measured=(dimensionsCm:Record<string,number>)=>({source:{kind:'owner_measured'},dimensionsCm});
const official={sizeLabel:'M',productCode:'SYNTHETIC',source:{kind:'official_garment_chart',url:'https://brand.example.invalid/size'},dimensionsCm:{garmentLength:99,chestCircumference:108,chestFlatWidth:54}};
describe('actual garment measurements are optional and dimension-specific',()=>{
 it('does not display absent, guessed, incomplete official charts, unknown dimensions or invalid links',()=>{
  expect(usableGarmentMeasurements(undefined)).toBeUndefined();
  expect(usableGarmentMeasurements({...official,sizeLabel:undefined})).toBeUndefined();
  expect(usableGarmentMeasurements({...official,source:{kind:'body_size_chart'}})).toBeUndefined();
  expect(usableGarmentMeasurements({...official,source:{kind:'official_garment_chart',url:'javascript:bad'}})).toBeUndefined();
  expect(usableGarmentMeasurements(measured({garmentLength:350}))).toBeUndefined();
  expect(usableGarmentMeasurements(measured({unknownLength:60}))).toBeUndefined();
  expect(measurementRows(usableGarmentMeasurements(official)!)).toEqual([
   {key:'garmentLength',label:'衣长',value:99},{key:'chestCircumference',label:'胸围（整圈）',value:108},{key:'chestFlatWidth',label:'胸宽（平铺）',value:54}
  ]);
 });
 it('uses only matching dimension types within strict small layout correction',()=>{
  expect(measurementFrameScale({category:'tops',subcategory:'overcoat',measurements:measured({garmentLength:130})})).toBe(1.1);
  expect(measurementFrameScale({category:'tops',subcategory:'overcoat',measurements:measured({garmentLength:55})})).toBe(.88);
  expect(measurementFrameScale({category:'tops',measurements:measured({shoeOutsoleLength:29})})).toBe(1);
  expect(measurementFrameScale({category:'pants',measurements:measured({pantsInseam:60})})).toBe(1);
  expect(measurementFrameScale({category:'shoes',measurements:measured({shoeInsoleLength:25})})).toBe(1);
  expect(measurementFrameScale({category:'jewelry',measurements:measured({accessoryLength:50})})).toBe(1);
  // down_jacket moved from 96cm long-coat bucket to 70cm regular outerwear bucket
  expect(measurementFrameScale({category:'tops',subcategory:'down_jacket',name:'常规羽绒服',measurements:measured({garmentLength:70})})).toBe(1);
  expect(measurementFrameScale({category:'tops',subcategory:'down_jacket',name:'长款羽绒服',measurements:measured({garmentLength:96})})).toBe(1);
  expect(measurementFrameScale({category:'tops',subcategory:'hardshell',measurements:measured({garmentLength:77})})).toBeCloseTo(1.1,5);
  expect(measurementFrameScale({category:'shoes',subcategory:'hiking_boots',measurements:measured({bootShaftHeight:40})})).toBe(1);
  expect(measurementFrameScale({category:'shoes',subcategory:'hiking_boots',measurements:measured({shoeOutsoleLength:28})})).toBe(1);
  expect(measurementFrameScale({category:'bags',subcategory:'hiking_backpack',measurements:measured({bagHeight:42})})).toBe(1);
  expect(measurementFrameScale({category:'bags',subcategory:'suitcase',measurements:measured({bagHeight:48})})).toBe(1);
 });
 it('leaves legacy accepted collage pixel positions identical, enlarges only proven real length within board',()=>{
  const base=[{category:'tops',subcategory:'overcoat'},{category:'tops',subcategory:'sweater_knit'},{category:'pants',subcategory:'jeans'},{category:'shoes',subcategory:'loafers'}];
  expect(buildCollageLayout(base.map(i=>({...i,measurements:null})))).toEqual(buildCollageLayout(base));
  expect(buildCollageLayout([ {...base[0],measurements:measured({pantsOutseam:100})},...base.slice(1)])).toEqual(buildCollageLayout(base));
  const [coat]=buildCollageLayout([{...base[0],measurements:measured({garmentLength:145})},...base.slice(1)]);
  expect(coat.w).toBeGreaterThan(46);
  const r=Math.abs(coat.rot)*Math.PI/180, h=Math.cos(r)*coat.h+Math.sin(r)*coat.w*1.6;
  expect(coat.y+coat.h/2-h/2).toBeGreaterThanOrEqual(.98);
  expect(coat.y+coat.h/2+h/2).toBeLessThanOrEqual(99.02);
 });
});
