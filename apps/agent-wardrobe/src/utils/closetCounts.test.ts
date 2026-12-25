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
