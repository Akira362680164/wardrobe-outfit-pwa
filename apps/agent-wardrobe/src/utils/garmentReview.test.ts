import {describe,it,expect} from 'vitest';
import {candidateValue,confidencePercent,reviewCandidates,restoreReviewField,reviewPatchMatches} from './garmentReview';
import {garmentToDraft,type Garment} from '../contract';
const draft=garmentToDraft({id:'fixture',revision:1,locationId:'fixture',wornDates:[],images:[],createdAt:'2026-12-24',updatedAt:'2026-12-24',name:'Fixture',category:'tops',subcategory:'jacket',colors:{mode:'main_with_accent',primary:'黑',accents:['银']},seasons:[],styles:[],status:'active'} as Garment);
describe('candidate value safety',()=>{
 it('maps exact IDs only and preserves accents',()=>{
  expect(candidateValue('subcategory','softshell',draft)?.draft.subcategory).toBe('softshell');
  expect(candidateValue('subcategory','软壳夹克',draft)).toBeNull();
  expect(candidateValue('subcategory','jeans',draft)).toBeNull();
  expect(candidateValue('colors','深灰',draft)?.draft.colors).toEqual({mode:'main_with_accent',primary:'深灰',accents:['银']});
  expect(candidateValue('temperatureRange','-12–5°C',draft)?.draft.minC).toBe('-12');
  expect(candidateValue('temperatureRange','-21–5°C',draft)).toBeNull();
  expect(candidateValue('temperatureRange','5–12°C unknown',draft)).toBeNull();
 });
 it('sorts actual confidence, leaves absent unquantified, and restores draft',()=>{
  const items=reviewCandidates({field:'subcategory',reason:'fixture',candidates:['jacket','softshell','softshell_pants'],candidateDetails:[{value:'jacket',confidence:.4},{value:'softshell',confidence:.8}]},draft);
  expect(items.map(i=>i.value)).toEqual(['softshell','jacket','softshell_pants']);
  expect(items[2].confidence).toBeNull();expect(items[2].choice).toBeNull();
  expect(confidencePercent(NaN)).toBeNull();expect(confidencePercent(1.2)).toBeNull();
  const choice=candidateValue('subcategory','softshell',draft)!;
  expect(restoreReviewField('subcategory',draft,choice.draft).subcategory).toBe('jacket');
 });
});

it("confirms the actual canonical attribute and cleared optional value in authoritative projection",()=>{
  const g={subcategory:"softshell",colors:{mode:"single",primary:"黑"},seasons:["winter"]} as Garment;
  expect(reviewPatchMatches(g,{subcategory:"softshell"})).toBe(true);
  expect(reviewPatchMatches(g,{subcategory:"jacket"})).toBe(false);
  expect(reviewPatchMatches(g,{material:null})).toBe(true);
  expect(reviewPatchMatches(g,{seasons:[]})).toBe(false);
});
