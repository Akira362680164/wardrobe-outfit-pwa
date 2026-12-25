import { describe, expect, it } from 'vitest';
import { buildSavedOutfitStrips, type FlatLayMember } from './savedOutfitFlatLay';

const members = (n: number): FlatLayMember[] => Array.from({length:n},(_,i)=>({id:String(i)}));
describe('saved outfits reuse the Today composition', () => {
  it('keeps 1–9 members in the same editorial collage', () => {
    for(let n=1;n<=9;n++) expect(buildSavedOutfitStrips(members(n))).toEqual([members(n)]);
  });
  it('keeps missing-id placeholders and input order', () => {
    const items=[{id:'missing'},{id:'other'}];expect(buildSavedOutfitStrips(items)).toEqual([items]);
  });
  it('balances extraordinary large outfits without dropping or hiding members', () => {
    for(const size of [10,12,16,25]){
      const strips=buildSavedOutfitStrips(members(size));
      expect(strips.every(s=>s.length<=9)).toBe(true);
      expect(Math.max(...strips.map(s=>s.length))-Math.min(...strips.map(s=>s.length))).toBeLessThanOrEqual(1);
      expect(strips.flat()).toEqual(members(size));
    }
  });
  it('has an explicit empty state', () => expect(buildSavedOutfitStrips([])).toEqual([]));
});
