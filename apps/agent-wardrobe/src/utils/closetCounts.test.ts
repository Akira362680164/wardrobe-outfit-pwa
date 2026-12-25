import {it,expect} from 'vitest';
import {closetCounts,readClosetPages,seasonForDate} from './closetCounts';
import type {Garment} from '../contract';
const g=(id:string,status:Garment['status'],seasons:string[],needsReview=false)=>({id,status,seasons,needsReview} as Garment);
it('counts nonarchived full inventory, active known-season/all and nonarchived review',()=>{
 expect(seasonForDate('2026-12-25')).toBe('winter');
 expect(seasonForDate('2027-03-01')).toBe('spring');
 expect(closetCounts([g('a','active',['all']),g('b','active',['winter']),g('c','laundry',['winter'],true),g('d','archived',['winter'],true),g('e','repair',[],true),g('f','active',[])],'winter')).toEqual({all:5,seasonal:2,pending:2});
});
it('loads all authoritative pages, rejects drifting versions',async()=>{
 const make=(version:number)=>({listGarments:async(args:any)=>({items:args.cursor?[g('b','active',[])]:[g('a','active',[])],nextCursor:args.cursor?null:'1',total:2,stats:{total:2,archived:0,laundry:0,repair:0},syncVersion:args.cursor?version:1})});
 expect((await readClosetPages(make(1))).items.map(i=>i.id)).toEqual(['a','b']);
 await expect(readClosetPages(make(2))).rejects.toThrow('衣橱列表已更新');
});
it('loads 201 and 405 items across multiple pages without truncation',async()=>{
 for(const count of [201,405]){
  const all=Array.from({length:count},(_,i)=>g(`g-${i+1}`,'active',['winter']));
  const source={listGarments:async(args:any)=>{
   const offset=args.cursor?Number(args.cursor):0;
   const limit=args.limit??200;
   const items=all.slice(offset,offset+limit);
   return {items,nextCursor:offset+limit<all.length?String(offset+limit):null,total:all.length,stats:{total:all.length,archived:0,laundry:0,repair:0},syncVersion:10};
  }};
  const res=await readClosetPages(source);
  expect(res.items).toHaveLength(count);
  expect(res.syncVersion).toBe(10);
 }
});
it('retries transient syncVersion or total drift and rejects cursor loops',async()=>{
 let calls=0;
 const drifting={listGarments:async(args:any)=>{
  calls+=1;
  const secondAttempt=calls>=3;
  const v=secondAttempt?2:args.cursor?2:1;
  return {items:args.cursor?[g('b','active',[])]:[g('a','active',[])],nextCursor:args.cursor?null:'1',total:2,stats:{total:2,archived:0,laundry:0,repair:0},syncVersion:v};
 }};
 expect((await readClosetPages(drifting)).items.map(i=>i.id)).toEqual(['a','b']);
 expect(calls).toBe(4);
 let totalCalls=0;
 const totalDrift={listGarments:async(args:any)=>{
  totalCalls+=1;
  const stable=totalCalls>=3;
  return {items:args.cursor?[g('b','active',[])]:[g('a','active',[])],nextCursor:args.cursor?null:'1',total:stable?2:args.cursor?3:2,stats:{total:2,archived:0,laundry:0,repair:0},syncVersion:5};
 }};
 expect((await readClosetPages(totalDrift)).items.map(i=>i.id)).toEqual(['a','b']);
 const loop={listGarments:async()=>({items:[g('a','active',[])],nextCursor:'same',total:2,stats:{total:2,archived:0,laundry:0,repair:0},syncVersion:1})};
 await expect(readClosetPages(loop)).rejects.toThrow('分页异常');
});
