import { describe, expect, it } from 'vitest';
import type { Garment } from '../contract';
import { buildSavedOutfitStrips, type FlatLayMember } from './savedOutfitFlatLay';

const members = (n: number): FlatLayMember[] => Array.from({length:n},(_,i)=>({id:String(i)}));
const makeGarment = (id: string, category: string, subcategory?: string): Garment => ({
  id, revision: 1, name: id, category, subcategory,
  colors: { mode: 'single', primary: '黑' }, seasons: ['autumn'], styles: ['casual'],
  locationId: 'home', status: 'active', wornDates: [], images: [],
  createdAt: '2026-12-25T00:00:00Z', updatedAt: '2026-12-25T00:00:00Z',
});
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
  it('keeps semantic core (upper/lower/head/primary shoe/primary bag) together in the first strip when > 9 items', () => {
    const outfit: FlatLayMember[] = [
      { id: 'ear', garment: makeGarment('ear', 'jewelry', 'earrings') },
      { id: 'coat', garment: makeGarment('coat', 'tops', 'overcoat') },
      { id: 'watch', garment: makeGarment('watch', 'accessories', 'watch') },
      { id: 'knit', garment: makeGarment('knit', 'tops', 'cardigan') },
      { id: 'dress', garment: makeGarment('dress', 'one_piece', 'dress') },
      { id: 'neck', garment: makeGarment('neck', 'jewelry', 'necklace') },
      { id: 'boots', garment: makeGarment('boots', 'shoes', 'long_boots') },
      { id: 'bag', garment: makeGarment('bag', 'bags', 'crossbody_bag') },
      { id: 'socks', garment: makeGarment('socks', 'accessories', 'socks') },
      { id: 'hat', garment: makeGarment('hat', 'hats', 'beret') },
      { id: 'ring', garment: makeGarment('ring', 'jewelry', 'ring') },
    ];
    const strips = buildSavedOutfitStrips(outfit);
    expect(strips).toHaveLength(2);
    const firstIds = new Set(strips[0]!.map((m) => m.id));
    for (const id of ['coat', 'knit', 'dress', 'boots', 'bag', 'hat']) {
      expect(firstIds.has(id)).toBe(true);
    }
    expect(strips.every((s) => s.length <= 9)).toBe(true);
    expect(strips.flat().map((m) => m.id).sort()).toEqual(outfit.map((m) => m.id).sort());
  });
  it('has an explicit empty state', () => expect(buildSavedOutfitStrips([])).toEqual([]));
});
