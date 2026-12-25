import { describe, expect, it } from 'vitest';
import type { ImageRef } from '../contract';
import { GARMENT_CATEGORY_CATALOG } from '../generated/catalog';
import {
  buildCollageLayout,
  COLLAGE_ASPECT_RATIO,
  pickPrimaryImage,
  roleForCategory,
  type CollagePlacement,
} from './collageLayout';

type LayoutItem = { category?: string; subcategory?: string };

function overlapArea(a: CollagePlacement, b: CollagePlacement): number {
  const dx = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const dy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return dx > 0 && dy > 0 ? dx * dy : 0;
}

function area(p: CollagePlacement): number {
  return p.w * p.h;
}

describe('collage role mapping & canvas ratio', () => {
  it('uses a 1.5–1.65 canvas ratio and prioritises outerwear subcategories', () => {
    expect(COLLAGE_ASPECT_RATIO).toBeGreaterThanOrEqual(1.5);
    expect(COLLAGE_ASPECT_RATIO).toBeLessThanOrEqual(1.65);
    expect(COLLAGE_ASPECT_RATIO).toBeCloseTo(1.6, 5);
    expect(roleForCategory('tops', 'overcoat')).toBe('outer');
    expect(roleForCategory('tops', 'trench_coat')).toBe('outer');
    expect(roleForCategory('tops', 'down_jacket')).toBe('outer');
    expect(roleForCategory('tops', 'suit_jacket')).toBe('outer');
    expect(roleForCategory('tops', 't_shirt')).toBe('top');
    expect(roleForCategory('tops', 'sweater_knit')).toBe('top');
    expect(roleForCategory('tops')).toBe('top');
    expect(roleForCategory('pants', 'shorts')).toBe('bottom');
    expect(roleForCategory('skirts')).toBe('bottom');
    expect(roleForCategory('one_piece')).toBe('one_piece');
    expect(roleForCategory('shoes')).toBe('shoes');
    expect(roleForCategory('bags')).toBe('bag');
    expect(roleForCategory('hats')).toBe('hat');
    expect(roleForCategory('jewelry')).toBe('accessory');
    expect(roleForCategory('accessories')).toBe('accessory');
    expect(roleForCategory(undefined)).toBe('other');
  });
});

describe('4-piece target composition', () => {
  const items: LayoutItem[] = [
    { category: 'tops', subcategory: 'overcoat' },
    { category: 'tops', subcategory: 't_shirt' },
    { category: 'pants', subcategory: 'jeans' },
    { category: 'shoes' },
  ];

  it('keeps established left coat / right pants / offset top / shoe composition with small foreground pieces', () => {
    const [coat, tee, pants, shoes] = buildCollageLayout(items);
    expect(coat).toMatchObject({ x: 4, w: 46, h: 91, rot: -4, role: 'outer' });
    expect(coat.y).toBeLessThan(4);
    expect(pants).toMatchObject({ x: 57, y: 6, w: 37, h: 70, rot: 4, role: 'bottom' });
    expect(tee).toMatchObject({ x: 34, y: 26, w: 38, h: 60, role: 'top' });
    expect(shoes).toMatchObject({ x: 61.22, y: 71.56, w: 32.56, h: 22.88, role: 'shoes' });
    expect(tee.z).toBeGreaterThan(coat.z); // 小压大，内搭完整可辨
    expect(tee.z).toBeGreaterThan(pants.z);
    expect(shoes.z).toBeGreaterThan(coat.z);
    expect(overlapArea(tee, coat)).toBeGreaterThan(0);
    expect(overlapArea(tee, coat) / area(tee)).toBeLessThan(0.45);
    expect(overlapArea(shoes, pants) / area(pants)).toBeLessThan(0.15);
    expect(overlapArea(tee, pants)).toBeGreaterThan(0);
    expect(area(shoes)).toBeLessThan(area(tee) / 2);
    expect(shoes.x+shoes.w/2).toBeCloseTo(59+37/2);
    expect(shoes.y+shoes.h/2).toBeCloseTo(70+26/2);
  });

  it('keeps the coat left and behind smaller inner top even when input order changes', () => {
    const shuffled = [items[1],items[0],items[2],items[3]];
    const original = buildCollageLayout(items);
    const layout = buildCollageLayout(shuffled);
    expect(layout[1]).toMatchObject({ x: original[0].x, y: original[0].y, z: original[0].z, role: 'outer' });
    expect(layout[0]).toMatchObject({ x: original[1].x, y: original[1].y, z: original[1].z, role: 'top' });
    expect(layout[0].z).toBeGreaterThan(layout[1].z);
  });

  it('keeps same-role slot positions stable when swapping a replacement of the same category', () => {
    const base = buildCollageLayout(items);
    expect(buildCollageLayout([items[0],{category:'tops',subcategory:'blouse'},items[2],items[3]])).toEqual(base);
    const replacedCoat = buildCollageLayout([{category:'tops',subcategory:'hoodie_sweatshirt'},items[1],items[2],items[3]]);
    expect(replacedCoat.map(p=>p.slotIndex)).toEqual(base.map(p=>p.slotIndex));
  });

  it('orders larger placement boxes behind smaller ones even for multiple layers', () => {
    const layers=buildCollageLayout([
      {category:'tops',subcategory:'trench_coat'},
      {category:'tops',subcategory:'shirt'},
      {category:'tops',subcategory:'denim_jacket'},
      {category:'tops',subcategory:'sweater_knit'},
    ]);
    const backToFront=[...layers].sort((a,b)=>a.z-b.z);
    expect(backToFront.every((p,i)=>i===0||area(p)<=area(backToFront[i-1]))).toBe(true);
  });
});

describe('2/3-piece layered compositions', () => {
  it('gives two pieces distinct heights and modest actual overlap', () => {
    const [coat, bottom] = buildCollageLayout([{category:'tops',subcategory:'overcoat'},{category:'pants',subcategory:'shorts'}]);
    expect(coat.h).toBeGreaterThan(bottom.h);
    expect(overlapArea(coat,bottom)).toBeGreaterThan(0);
    expect(overlapArea(coat,bottom)/area(bottom)).toBeLessThan(.4);
  });

  it('smaller inner comes forward even in a two-piece set', () => {
    const [inner,outer]=buildCollageLayout([{category:'tops',subcategory:'t_shirt'},{category:'tops',subcategory:'overcoat'}]);
    expect(inner.z).toBeGreaterThan(outer.z);
    expect(overlapArea(outer,inner)).toBeGreaterThan(0);
    expect(overlapArea(outer,inner)/area(inner)).toBeLessThan(.4);
  });

  it('retains staggered top/pants/shoes with smaller footwear', () => {
    const [coat,pants,shoes] = buildCollageLayout([{category:'tops',subcategory:'overcoat'},{category:'pants',subcategory:'shorts'},{category:'shoes'}]);
    expect(overlapArea(coat,pants)).toBeGreaterThan(0);
    expect(overlapArea(shoes,pants)).toBeGreaterThan(0);
    expect(area(shoes)).toBeLessThan(area(pants)/2);
    expect(shoes.z).toBeGreaterThan(coat.z);
  });

  it('keeps an inner-top three-piece set readable by putting the small top forward', () => {
    const [coat,pants,inner] = buildCollageLayout([{category:'tops',subcategory:'overcoat'},{category:'pants',subcategory:'shorts'},{category:'tops',subcategory:'t_shirt'}]);
    expect(inner.z).toBeGreaterThan(coat.z);
    expect(overlapArea(coat,inner)/area(inner)).toBeLessThan(.45);
    expect(overlapArea(coat,inner)).toBeGreaterThan(0);
    expect(overlapArea(pants,inner)).toBeGreaterThan(0);
  });
});

describe('5+ and 8+ layered layouts', () => {
  it('extends the 4-piece hierarchy with layered smaller accents for 5 pieces', () => {
    const layout = buildCollageLayout([
      { category: 'tops', subcategory: 'overcoat' },
      { category: 'tops', subcategory: 't_shirt' },
      { category: 'pants', subcategory: 'jeans' },
      { category: 'shoes' },
      { category: 'bags' },
    ]);
    expect(layout).toHaveLength(5);
    expect(layout[0]).toMatchObject({ x: 4, w: 46, h: 91, z: 1 });
    expect(layout[3]).toMatchObject({ x: 61.22, y: 71.56, w: 32.56, h: 22.88, z: 4 });
    expect(layout[4].z).toBe(5);
    expect(area(layout[4])).toBeLessThan(area(layout[0]));
    expect(overlapArea(layout[4], layout[0])).toBeGreaterThan(0);
  });

  it('does not fall back to an equal-size matrix for 8+ pieces and keeps all inside bounds', () => {
    const eight: LayoutItem[] = [
      { category: 'tops', subcategory: 'overcoat' },
      { category: 'tops', subcategory: 't_shirt' },
      { category: 'pants', subcategory: 'jeans' },
      { category: 'shoes' },
      { category: 'bags' },
      { category: 'hats' },
      { category: 'jewelry' },
      { category: 'accessories' },
    ];
    const layout = buildCollageLayout(eight);
    expect(layout).toHaveLength(8);
    const areas = layout.map(area);
    expect(Math.max(...areas) / Math.min(...areas)).toBeGreaterThan(2.5);
    expect(new Set(layout.map((p) => p.h)).size).toBeGreaterThan(3);
    expect(new Set(layout.map((p) => p.z)).size).toBe(8);
    expect(layout.some((p, index) => layout.some((q, j) => j > index && overlapArea(p, q) > 0))).toBe(
      true,
    );
    layout.forEach((p) => {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.x + p.w).toBeLessThanOrEqual(100);
      expect(p.y + p.h).toBeLessThanOrEqual(100);
    });
  });

  it('handles 1–16 items completely with unique slots inside the canvas', () => {
    for (const count of [1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 16]) {
      const items: LayoutItem[] = Array.from({ length: count }, (_, index) => ({
        category:
          index === 0 ? 'tops' : index === 1 ? 'pants' : index === 2 ? 'shoes' : 'accessories',
        subcategory: index === 0 ? 'overcoat' : undefined,
      }));
      const layout = buildCollageLayout(items);
      expect(layout).toHaveLength(count);
      expect(new Set(layout.map((p) => p.itemIndex)).size).toBe(count);
      expect(new Set(layout.map((p) => p.slotIndex)).size).toBe(count);
      layout.forEach((p, index) => {
        expect(p.itemIndex).toBe(index);
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.w).toBeGreaterThan(0);
        expect(p.h).toBeGreaterThan(0);
        expect(p.x + p.w).toBeLessThanOrEqual(100);
        expect(p.y + p.h).toBeLessThanOrEqual(100);
        expect(Math.abs(p.rot)).toBeLessThanOrEqual(6);
        expect(p.z).toBeGreaterThanOrEqual(1);
      });
    }
  });

  it('handles unknown categories and empty input', () => {
    expect(buildCollageLayout([])).toEqual([]);
    const placements = buildCollageLayout([{ category: 'mystery' }, { category: undefined }]);
    expect(placements).toHaveLength(2);
    expect(placements.every((p) => p.x + p.w <= 100 && p.y + p.h <= 100)).toBe(true);
  });
});

describe('accessories follow actual garment anchor zones', () => {
  it('positions ear jewelry left of the neck, necklace by collar, wrist below sleeve, and hat above', () => {
    const layout=buildCollageLayout([
      {category:'tops',subcategory:'trench_coat'},
      {category:'tops',subcategory:'sweater_knit'},
      {category:'pants',subcategory:'jeans'},
      {category:'shoes',subcategory:'loafers'},
      {category:'bags',subcategory:'fashion_bag'},
      {category:'jewelry',subcategory:'earrings'},
      {category:'accessories',subcategory:'watch'},
      {category:'jewelry',subcategory:'necklace'},
      {category:'hats',subcategory:'beret'},
    ]);
    const [coat,inner,pants,shoes,bag,ear,watch,neck,hat]=layout;
    const cx=(p:CollagePlacement)=>p.x+p.w/2;
    expect(cx(ear)).toBeLessThan(cx(coat));
    expect(ear.y).toBeLessThan(coat.y+coat.h*.35);
    expect(Math.abs(cx(neck)-cx(coat))).toBeLessThan(coat.w*.55);
    expect(neck.y).toBeLessThan(coat.y+coat.h*.30);
    expect(watch.y).toBeGreaterThan(coat.y+coat.h*.57);
    expect(watch.w).toBeLessThan(coat.w/3);
    expect(hat.y).toBeLessThan(coat.y+coat.h*.18);
    expect(shoes.y).toBeGreaterThan(pants.y+pants.h*.8);
    expect(bag.x<16 || bag.x>66).toBe(true);
    expect(inner.z).toBeGreaterThan(coat.z);
    const accessories=[shoes,bag,ear,watch,neck,hat];
    expect(accessories.every(p=>p.w*p.h<coat.w*coat.h*.4)).toBe(true);
    for(let i=0;i<accessories.length;i++)for(let j=i+1;j<accessories.length;j++){
      const a=accessories[i],b=accessories[j];
      expect(overlapArea(a,b)/Math.min(area(a),area(b))).toBeLessThan(.25);
    }
    expect(layout.every(p=>p.x>=0&&p.y>=0&&p.x+p.w<=100&&p.y+p.h<=100)).toBe(true);
  });
  it('recognizes older unclassified jewelry by its name without reclassifying a genuine top', () => {
    const [coat,ear,watch,neck]=buildCollageLayout([
      {category:'tops',subcategory:'overcoat',name:'耳环印花大衣'},
      {category:'jewelry',subcategory:'other_jewelry',name:'珍珠耳钉'},
      {category:'accessories',name:'金属腕表'},
      {category:'accessories',subcategory:'scarf'},
    ]);
    expect(coat.role).toBe('outer');
    expect(ear.x+ear.w/2).toBeLessThan(coat.x+coat.w/2);
    expect(watch.y).toBeGreaterThan(coat.y+coat.h*.57);
    expect(neck.y).toBeLessThan(coat.y+coat.h*.30);
  });
  it('keeps unknown or accessory-only sets available without inventing garment anchors', () => {
    const items=[{category:'jewelry',subcategory:'earrings'},{category:'accessories',subcategory:'watch'}];
    const result=buildCollageLayout(items);
    expect(result).toHaveLength(2);
    expect(result.every(p=>p.role==='accessory'&&p.w>0 && p.h>0)).toBe(true);
  });
});

function assertRotatedInside(p:CollagePlacement) {
  const r=Math.abs(p.rot)*Math.PI/180;
  const rw=Math.cos(r)*p.w+Math.sin(r)*p.h/COLLAGE_ASPECT_RATIO;
  const rh=Math.cos(r)*p.h+Math.sin(r)*p.w*COLLAGE_ASPECT_RATIO;
  const cx=p.x+p.w/2,cy=p.y+p.h/2;
  expect(cx-rw/2).toBeGreaterThanOrEqual(.98);
  expect(cy-rh/2).toBeGreaterThanOrEqual(.98);
  expect(cx+rw/2).toBeLessThanOrEqual(99.02);
  expect(cy+rh/2).toBeLessThanOrEqual(99.02);
}
describe('full wardrobe size semantics and rotation-safe framing', () => {
  it('keeps long windbreaker and maxi dress taller than a short top and tiny jewelry', () => {
    const items=[
      {category:'tops',subcategory:'trench_coat',name:'长款风衣'},
      {category:'one_piece',subcategory:'dress',name:'及踝连衣裙'},
      {category:'tops',subcategory:'t_shirt',name:'短款上衣'},
      {category:'jewelry',subcategory:'necklace'},
      {category:'shoes',subcategory:'loafers'},
    ];
    const [coat,dress,tee,neck,shoes]=buildCollageLayout(items);
    expect(coat.h).toBeGreaterThan(tee.h);
    expect(dress.h).toBeGreaterThan(tee.h);
    expect(dress.h).toBeGreaterThanOrEqual(82);
    expect(shoes.h).toBeLessThan(tee.h/2);
    expect(neck.h).toBeLessThan(tee.h/2);
    buildCollageLayout(items).forEach(assertRotatedInside);
  });
  it('gives explicitly short bottoms smaller frames than long pants and maxi skirts', () => {
    const base=[{category:'tops',subcategory:'overcoat'}, {category:'tops',subcategory:'sweater_knit'},{category:'shoes',subcategory:'loafers'}];
    const long=buildCollageLayout([base[0],base[1],{category:'pants',subcategory:'jeans'},base[2]])[2];
    const short=buildCollageLayout([base[0],base[1],{category:'pants',subcategory:'denim_shorts'},base[2]])[2];
    const skirt=buildCollageLayout([base[0],base[1],{category:'skirts',subcategory:'a_line_skirt',name:'及踝长裙'},base[2]])[2];
    const mini=buildCollageLayout([base[0],base[1],{category:'skirts',subcategory:'pleated_skirt',name:'百褶短裙'},base[2]])[2];
    expect(long.h).toBeGreaterThan(short.h);
    expect(skirt.h).toBeGreaterThan(mini.h);
    [long,short,skirt,mini].forEach(assertRotatedInside);
  });
  it('preserves long boots as taller accents while keeping ordinary shoes 12% smaller and a clutch smaller than luggage', () => {
    const top={category:'tops',subcategory:'overcoat'},pants={category:'pants',subcategory:'jeans'};
    const low=buildCollageLayout([top,pants,{category:'shoes',subcategory:'loafers'}])[2];
    const long=buildCollageLayout([top,pants,{category:'shoes',subcategory:'long_boots'}])[2];
    const clutch=buildCollageLayout([top,pants,{category:'bags',subcategory:'clutch'}])[2];
    const luggage=buildCollageLayout([top,pants,{category:'bags',subcategory:'luggage'}])[2];
    expect(long.h).toBeGreaterThan(low.h);
    expect(long.w).toBeLessThan(low.w);
    expect(area(clutch)).toBeLessThan(area(luggage));
    [low,long,clutch,luggage].forEach(assertRotatedInside);
  });
  it('covers every actual catalog subtype, unknowns, multiple bags/shoes and jewelry with bounded rotated frames', () => {
    const all=GARMENT_CATEGORY_CATALOG.flatMap(c=>c.subcategories.map(s=>({category:c.id,subcategory:s.id})));
    for(const item of all){
      for(const group of [[item],[{category:'tops',subcategory:'trench_coat'},item,{category:'shoes',subcategory:'loafers'}]])
        buildCollageLayout(group).forEach(assertRotatedInside);
    }
    const combos=[
      [{category:'shoes',subcategory:'long_boots'},{category:'bags',subcategory:'luggage'},{category:'bags',subcategory:'backpack'},{category:'shoes',subcategory:'loafers'}],
      [{category:'jewelry',subcategory:'earrings'},{category:'jewelry',subcategory:'bracelet_bangle'},{category:'jewelry',subcategory:'necklace'},{category:'jewelry',subcategory:'ring'}],
      [{category:'unknown',subcategory:'new_type'},{category:undefined},{category:'one_piece',subcategory:'jumpsuit'}],
      ...[6,9,12,16].map(n=>Array.from({length:n},(_,i)=>all[i%all.length])),
    ];
    for(const group of combos){
      const out=buildCollageLayout(group);expect(out).toHaveLength(group.length);
      out.forEach(assertRotatedInside);
    }
  });
});

describe('pickPrimaryImage', () => {
  const makeImage = (assetId: string, isPrimary: boolean): ImageRef => ({
    assetId,
    thumbUrl: `https://example.invalid/${assetId}.webp`,
    originalUrl: `https://example.invalid/${assetId}.jpg`,
    expiresAt: '2030-01-01T00:00:00.000Z',
    isPrimary,
  });

  it('prefers the isPrimary image and falls back to the first image', () => {
    const first = makeImage('a', false);
    const primary = makeImage('b', true);
    expect(pickPrimaryImage([first, primary])?.assetId).toBe('b');
    expect(pickPrimaryImage([first])?.assetId).toBe('a');
    expect(pickPrimaryImage([])).toBeNull();
    expect(pickPrimaryImage(undefined)).toBeNull();
  });
});
