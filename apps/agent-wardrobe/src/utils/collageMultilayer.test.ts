// C4 compatibility suite. The joint-scale contract has separate scene tests.
import { describe, expect, it } from 'vitest';
import { GARMENT_CATEGORY_CATALOG } from '../generated/catalog';
import {
  buildLegacyCollageLayout as buildCollageLayout,
  COLLAGE_ASPECT_RATIO,
  COLLAGE_VISIBLE_TARGET_RANGES,
  resolveVisibleTarget,
  type CollagePlacement,
  type CollageRole,
  type LayoutItem,
} from './collageLayout';
import { resolveCollageHit, sourcePixelForContain } from './collageHitTest';

const fg = { x: 0.08, y: 0.08, w: 0.84, h: 0.84, fillRatio: 0.6 };
const measured = (dimensionsCm: Record<string, number>) => ({
  source: { kind: 'owner_measured' as const },
  dimensionsCm,
});
const item = (overrides: Partial<LayoutItem> & { id: string }): LayoutItem => ({
  foregroundBox: fg,
  imageWidth: 700,
  imageHeight: 950,
  ...overrides,
});

const overlapArea = (a: Pick<CollagePlacement, 'x' | 'y' | 'w' | 'h'>, b: Pick<CollagePlacement, 'x' | 'y' | 'w' | 'h'>) => {
  const dx = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const dy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return dx > 0 && dy > 0 ? dx * dy : 0;
};
const visibleHeight = (p: CollagePlacement, box = fg) => p.h * box.h;
const visibleWidth = (p: CollagePlacement, box = fg) => p.w * box.w;
const rotatedBox = (p: CollagePlacement) => {
  const rad = Math.abs(p.rot) * Math.PI / 180;
  return {
    w: Math.cos(rad) * p.w + Math.sin(rad) * p.h / COLLAGE_ASPECT_RATIO,
    h: Math.cos(rad) * p.h + Math.sin(rad) * p.w * COLLAGE_ASPECT_RATIO,
  };
};
function assertInside(p: CollagePlacement) {
  expect(p.x).toBeGreaterThanOrEqual(0);
  expect(p.y).toBeGreaterThanOrEqual(0);
  expect(p.w).toBeGreaterThan(0);
  expect(p.h).toBeGreaterThan(0);
  expect(p.x + p.w).toBeLessThanOrEqual(100.01);
  expect(p.y + p.h).toBeLessThanOrEqual(100.01);
  const box = rotatedBox(p);
  const cx = p.x + p.w / 2;
  const cy = p.y + p.h / 2;
  expect(cx - box.w / 2).toBeGreaterThanOrEqual(0.97);
  expect(cy - box.h / 2).toBeGreaterThanOrEqual(0.97);
  expect(cx + box.w / 2).toBeLessThanOrEqual(99.03);
  expect(cy + box.h / 2).toBeLessThanOrEqual(99.03);
}
function byId(items: readonly LayoutItem[], placements: readonly CollagePlacement[]) {
  const out: Record<string, { x: number; y: number; w: number; h: number; z: number; rot: number; role: CollageRole }> = {};
  placements.forEach((p) => {
    const id = items[p.itemIndex]!.id ?? String(p.itemIndex);
    out[id] = { x: p.x, y: p.y, w: p.w, h: p.h, z: p.z, rot: p.rot, role: p.role };
  });
  return out;
}
const permutations = [
  [3, 2, 1, 0],
  [1, 3, 0, 2],
];
function expectShuffleInvariant(items: LayoutItem[]) {
  const base = byId(items, buildCollageLayout(items));
  for (const order of permutations) {
    const shuffled = order.map((i) => items[i]!).filter(Boolean);
    const withRest = [...shuffled, ...items.filter((_, i) => !order.includes(i))];
    const layout = buildCollageLayout(withRest);
    const map = byId(withRest, layout);
    for (const id of Object.keys(base)) {
      expect(map[id], `placement for ${id} must not depend on input order`).toEqual(base[id]);
    }
  }
}

describe('layered garment visible-size targets (384x240 reference board)', () => {
  const coat = item({ id: 'coat', category: 'tops', subcategory: 'down_jacket', name: '羽绒外套' });
  const longCoat = item({ id: 'long', category: 'tops', subcategory: 'overcoat', name: '羊毛大衣' });
  const tee = item({ id: 'tee', category: 'tops', subcategory: 't_shirt', name: '白T恤' });
  const pants = item({ id: 'pants', category: 'pants', subcategory: 'jeans', name: '长裤' });
  const shoes = item({ id: 'shoes', category: 'shoes', subcategory: 'loafers', name: '乐福鞋', imageWidth: 700, imageHeight: 400 });

  it('keeps ordinary outerwear, inner top, trousers and shoe width in approved ranges', () => {
    const [outerP, teeP, pantsP, shoeP] = buildCollageLayout([coat, tee, pants, shoes]);
    expect(visibleHeight(outerP!)).toBeGreaterThanOrEqual(65);
    expect(visibleHeight(outerP!)).toBeLessThanOrEqual(71);
    expect(visibleHeight(teeP!)).toBeGreaterThanOrEqual(46);
    expect(visibleHeight(teeP!)).toBeLessThanOrEqual(53);
    expect(visibleHeight(pantsP!)).toBeGreaterThanOrEqual(73);
    expect(visibleHeight(pantsP!)).toBeLessThanOrEqual(79);
    expect(visibleWidth(shoeP!)).toBeGreaterThanOrEqual(19);
    expect(visibleWidth(shoeP!)).toBeLessThanOrEqual(29);
    // Old positional relationship preserved by visual center (not frame corner).
    expect(outerP!.x + outerP!.w / 2).toBeLessThan(teeP!.x + teeP!.w / 2);
    expect(teeP!.x + teeP!.w / 2).toBeLessThan(pantsP!.x + pantsP!.w / 2);
    expect(shoeP!.x + shoeP!.w / 2).toBeGreaterThan(pantsP!.x + pantsP!.w / 2);
    expect(shoeP!.y + shoeP!.h / 2).toBeGreaterThan(65);
    [outerP!, teeP!, pantsP!, shoeP!].forEach(assertInside);
    // Inner top stays in front of outerwear and trousers; shoes stay in front.
    expect(teeP!.z).toBeGreaterThan(outerP!.z);
    expect(teeP!.z).toBeGreaterThan(pantsP!.z);
    expect(shoeP!.z).toBeGreaterThan(outerP!.z);
    expect(overlapArea(teeP!, outerP!) / (teeP!.w * teeP!.h)).toBeLessThan(0.45);
  });

  it('sizes a long trench/overcoat in 76–82% without board overflow', () => {
    const longTrench = item({
      id: 'trench', category: 'tops', subcategory: 'trench_coat', name: '长风衣',
      imageWidth: 600, imageHeight: 1100,
    });
    const layout = buildCollageLayout([longTrench, tee, pants, shoes]);
    const longP = layout[0]!;
    expect(visibleHeight(longP)).toBeGreaterThanOrEqual(76);
    expect(visibleHeight(longP)).toBeLessThanOrEqual(82);
    layout.forEach(assertInside);
    expect(longCoat).toBeDefined();
  });

  it('lays out 3 and 4 upper layers as a top-left to bottom-right staircase with target heights', () => {
    const shell = item({ id: 'shell', category: 'tops', subcategory: 'hardshell', name: '硬壳冲锋衣' });
    const down = item({ id: 'down', category: 'tops', subcategory: 'down_jacket', name: '羽绒服' });
    const fleece = item({ id: 'fleece', category: 'tops', subcategory: 'fleece_jacket', name: '抓绒中层' });
    const base = item({ id: 'base', category: 'tops', subcategory: 't_shirt', name: '排汗打底' });
    const three = buildCollageLayout([shell, down, base, pants, shoes]);
    expect(three[0]!.x).toBeLessThan(three[1]!.x);
    expect(three[1]!.x).toBeLessThan(three[2]!.x);
    expect(three[0]!.y).toBeLessThan(three[1]!.y);
    expect(three[1]!.y).toBeLessThan(three[2]!.y);
    expect(visibleHeight(three[0]!)).toBeGreaterThanOrEqual(65);
    expect(visibleHeight(three[0]!)).toBeLessThanOrEqual(71);
    expect(visibleHeight(three[1]!)).toBeGreaterThanOrEqual(57);
    expect(visibleHeight(three[1]!)).toBeLessThanOrEqual(62);
    expect(visibleHeight(three[2]!)).toBeGreaterThanOrEqual(46);
    expect(visibleHeight(three[2]!)).toBeLessThanOrEqual(53);
    // Inner layers in front (z) and smaller so shoulder lines/collars remain readable.
    expect(three[1]!.z).toBeGreaterThan(three[0]!.z);
    expect(three[2]!.z).toBeGreaterThan(three[1]!.z);
    expect(three[2]!.w * three[2]!.h).toBeLessThan(three[1]!.w * three[1]!.h);
    expect(three[1]!.w * three[1]!.h).toBeLessThan(three[0]!.w * three[0]!.h);
    // Each inner layer is shifted down/right so the outer shoulder/collar strip stays visible.
    for (let i = 1; i < 3; i += 1) {
      expect(three[i]!.x - three[i - 1]!.x).toBeGreaterThan(4);
      expect(three[i]!.y - three[i - 1]!.y).toBeGreaterThan(4);
    }
    three.forEach(assertInside);

    const four = buildCollageLayout([shell, down, fleece, base, pants, shoes]);
    expect(four).toHaveLength(6);
    for (let i = 1; i < 4; i += 1) {
      expect(four[i]!.x).toBeGreaterThan(four[i - 1]!.x);
      expect(four[i]!.y).toBeGreaterThan(four[i - 1]!.y);
      expect(four[i]!.z).toBeGreaterThan(four[i - 1]!.z);
    }
    const inner4 = visibleHeight(four[3]!);
    expect(inner4).toBeGreaterThanOrEqual(42);
    expect(inner4).toBeLessThanOrEqual(47);
    expect(visibleHeight(four[0]!)).toBeGreaterThanOrEqual(65);
    expect(visibleHeight(four[0]!)).toBeLessThanOrEqual(71);
    expect(visibleHeight(four[1]!)).toBeGreaterThanOrEqual(57);
    expect(visibleHeight(four[1]!)).toBeLessThanOrEqual(62);
    four.forEach(assertInside);
  });

  it('sizes short/midi/maxi skirts and dresses in their approved ranges', () => {
    const shortSkirt = item({ id: 'short-skirt', category: 'skirts', subcategory: 'pleated_skirt', name: '百褶短裙' });
    const midiSkirt = item({ id: 'midi-skirt', category: 'skirts', subcategory: 'a_line_skirt', name: '半身裙' });
    const maxiSkirt = item({ id: 'maxi-skirt', category: 'skirts', subcategory: 'a_line_skirt', name: '及踝长裙' });
    const dress = item({ id: 'dress', category: 'one_piece', subcategory: 'dress', name: '及踝连衣裙' });
    const shortL = buildCollageLayout([coat, tee, shortSkirt, shoes]);
    expect(visibleHeight(shortL[2]!)).toBeGreaterThanOrEqual(36);
    expect(visibleHeight(shortL[2]!)).toBeLessThanOrEqual(43);
    expect(shortL[2]!.h).toBeLessThan(visibleHeight(shortL[2]!) + 15);
    const midiL = buildCollageLayout([coat, tee, midiSkirt, shoes]);
    expect(visibleHeight(midiL[2]!)).toBeGreaterThanOrEqual(58);
    expect(visibleHeight(midiL[2]!)).toBeLessThanOrEqual(70);
    const maxiL = buildCollageLayout([coat, tee, maxiSkirt, shoes]);
    expect(visibleHeight(maxiL[2]!)).toBeGreaterThanOrEqual(73);
    expect(visibleHeight(maxiL[2]!)).toBeLessThanOrEqual(82);
    maxiL.forEach(assertInside);
    const dressL = buildCollageLayout([
      item({ id: 'c', category: 'tops', subcategory: 'overcoat', name: '大衣' }),
      item({ id: 'm', category: 'tops', subcategory: 'cardigan', name: '针织开衫' }),
      dress,
      shoes,
    ]);
    expect(visibleHeight(dressL[2]!)).toBeGreaterThanOrEqual(73);
    expect(visibleHeight(dressL[2]!)).toBeLessThanOrEqual(82);
    dressL.forEach(assertInside);
  });
});

describe('semantic layering rules', () => {
  it('puts outer trousers/skirt in front of leggings, offset upper-right, with both waistbands and a leg strip visible', () => {
    const outerPants = item({
      id: 'outer-pants', category: 'pants', subcategory: 'jeans', name: '外裤',
      layerRole: 'outer', layerOrder: 0, bodyZone: 'lower',
    });
    const leggings = item({
      id: 'leggings', category: 'pants', subcategory: 'leggings', name: '打底裤',
      layerRole: 'base', layerOrder: 1, bodyZone: 'lower',
    });
    const outfit = [
      item({ id: 'coat', category: 'tops', subcategory: 'down_jacket', name: '外套' }),
      item({ id: 'tee', category: 'tops', subcategory: 't_shirt', name: '内搭' }),
      outerPants,
      leggings,
      item({ id: 'shoes', category: 'shoes', subcategory: 'sneakers', name: '球鞋', imageWidth: 700, imageHeight: 400 }),
    ];
    const layout = buildCollageLayout(outfit);
    const outerP = layout[2]!;
    const leggingP = layout[3]!;
    expect(outerP.role).toBe('bottom');
    expect(leggingP.role).toBe('bottom');
    expect(outerP.z).toBeGreaterThan(leggingP.z);
    expect(outerP.x).toBeLessThan(leggingP.x);
    expect(outerP.y).toBeGreaterThan(leggingP.y + 1);
    expect(outerP.x + outerP.w).toBeLessThan(leggingP.x + leggingP.w - 1);
    // Waistband strips visible above the outer garment and on the right side.
    expect(leggingP.y < outerP.y && outerP.y > 0).toBe(true);
    expect(leggingP.x + leggingP.w > outerP.x + outerP.w).toBe(true);
    expect(visibleHeight(outerP)).toBeGreaterThanOrEqual(73);
    expect(visibleHeight(outerP)).toBeLessThanOrEqual(79);
    layout.forEach(assertInside);
    expectShuffleInvariant(outfit);

    // Explicit layerOrder overrides default legging-last ordering.
    const explicitFlipped = buildCollageLayout([
      { ...leggings, layerRole: 'outer', layerOrder: 0 },
      { ...outerPants, layerRole: 'base', layerOrder: 1 },
      outfit[0]!,
      outfit[1]!,
      outfit[4]!,
    ]);
    // First input (now outer by explicit order) must be drawn in front.
    expect(explicitFlipped[0]!.z).toBeGreaterThan(explicitFlipped[1]!.z);
    expect(explicitFlipped[0]!.x).toBeLessThan(explicitFlipped[1]!.x);
    expect(explicitFlipped[0]!.y).toBeGreaterThan(explicitFlipped[1]!.y);
  });

  it('keeps a layered dress once, complete (front-most main piece), and between outer layers and back', () => {
    const items = [
      item({ id: 'coat', category: 'tops', subcategory: 'overcoat', name: '羊毛大衣' }),
      item({ id: 'cardigan', category: 'tops', subcategory: 'cardigan', name: '针织开衫' }),
      item({ id: 'dress', category: 'one_piece', subcategory: 'dress', name: '及踝连衣裙' }),
      item({ id: 'shoes', category: 'shoes', subcategory: 'long_boots', name: '长筒靴', imageWidth: 500, imageHeight: 900 }),
      item({
        id: 'bag', category: 'bags', subcategory: 'crossbody_bag', name: '小斜挎包',
        measurements: measured({ bagWidth: 22, bagHeight: 16 }), imageWidth: 600, imageHeight: 400,
      }),
      item({ id: 'ear', category: 'jewelry', subcategory: 'earrings', name: '珍珠耳饰' }),
      item({ id: 'neck', category: 'jewelry', subcategory: 'necklace', name: '锁骨项链' }),
    ];
    const layout = buildCollageLayout(items);
    expect(layout.filter((p) => p.role === 'one_piece')).toHaveLength(1);
    const dressP = layout[2]!;
    const coatP = layout[0]!;
    const cardiganP = layout[1]!;
    expect(dressP.x).toBeGreaterThan(coatP.x);
    expect(dressP.x).toBeGreaterThan(cardiganP.x);
    expect(dressP.z).toBeGreaterThan(coatP.z);
    expect(dressP.z).toBeGreaterThan(cardiganP.z);
    // Dress body remains visible; no main garment covers more than 40%.
    for (const other of layout.filter((p) => ['outer', 'top', 'bottom'].includes(p.role))) {
      const occluded = overlapArea(dressP, other) / (dressP.w * dressP.h);
      expect(occluded).toBeLessThan(0.4);
    }
    expect(visibleHeight(dressP)).toBeGreaterThanOrEqual(73);
    expect(visibleHeight(dressP)).toBeLessThanOrEqual(82);
    layout.forEach(assertInside);
    expectShuffleInvariant(items);
  });

  it('keeps explicit layoutMembers layer order respected regardless of input order', () => {
    const items = [
      item({ id: 'base', category: 'tops', subcategory: 't_shirt', name: '内搭', layerRole: 'base', layerOrder: 2 }),
      item({ id: 'shell', category: 'tops', subcategory: 'hardshell', name: '外壳', layerRole: 'shell', layerOrder: 0 }),
      item({ id: 'mid', category: 'tops', subcategory: 'fleece_jacket', name: '中层', layerRole: 'mid', layerOrder: 1 }),
      item({ id: 'pants', category: 'pants', subcategory: 'jeans', name: '长裤' }),
      item({ id: 'shoes', category: 'shoes', subcategory: 'sneakers', name: '球鞋', imageWidth: 700, imageHeight: 400 }),
    ];
    const layout = buildCollageLayout(items);
    const shellP = layout[1]!;
    const midP = layout[2]!;
    const baseP = layout[0]!;
    expect(shellP.x).toBeLessThan(midP.x);
    expect(midP.x).toBeLessThan(baseP.x);
    expect(shellP.z).toBeLessThan(midP.z);
    expect(midP.z).toBeLessThan(baseP.z);
    expectShuffleInvariant(items);
  });
});

describe('4 uppers + 2 lowers eight-piece layout', () => {
  const items: LayoutItem[] = [
    item({ id: 'shell', category: 'tops', subcategory: 'hardshell', name: '外壳', layerRole: 'shell', layerOrder: 0 }),
    item({ id: 'down', category: 'tops', subcategory: 'down_jacket', name: '羽绒', layerRole: 'outer', layerOrder: 1 }),
    item({ id: 'fleece', category: 'tops', subcategory: 'fleece_jacket', name: '抓绒', layerRole: 'mid', layerOrder: 2 }),
    item({ id: 'tee', category: 'tops', subcategory: 't_shirt', name: '打底', layerRole: 'base', layerOrder: 3 }),
    item({ id: 'pants', category: 'pants', subcategory: 'jeans', name: '外裤', layerRole: 'outer', layerOrder: 0, bodyZone: 'lower' }),
    item({ id: 'leggings', category: 'pants', subcategory: 'leggings', name: '打底裤', layerRole: 'base', layerOrder: 1, bodyZone: 'lower' }),
    item({ id: 'shoes', category: 'shoes', subcategory: 'hiking_boots', name: '徒步鞋', imageWidth: 600, imageHeight: 500 }),
    item({
      id: 'bag', category: 'bags', subcategory: 'backpack', name: '通勤双肩包',
      measurements: measured({ bagWidth: 30, bagHeight: 42 }), imageWidth: 500, imageHeight: 700,
    }),
  ];

  it('keeps all eight items inside bounds with semantic stacks and shuffle stability', () => {
    const layout = buildCollageLayout(items);
    expect(layout).toHaveLength(8);
    expect(new Set(layout.map((p) => p.z)).size).toBe(8);
    layout.forEach(assertInside);
    for (let i = 1; i < 4; i += 1) {
      expect(layout[i]!.x).toBeGreaterThan(layout[i - 1]!.x);
      expect(layout[i]!.z).toBeGreaterThan(layout[i - 1]!.z);
    }
    const pants = layout[4]!;
    const leggings = layout[5]!;
    expect(pants.z).toBeGreaterThan(leggings.z);
    expect(pants.x).toBeLessThan(leggings.x);
    expect(pants.y).toBeGreaterThan(leggings.y);
    // Main garments remain at least 60% visible after bag placement.
    const bag = layout[7]!;
    for (const garment of layout.slice(0, 6)) {
      expect(1 - overlapArea(garment, bag) / (garment.w * garment.h)).toBeGreaterThanOrEqual(0.6);
    }
    expectShuffleInvariant(items);
  });
});

describe('accessories anchor zones and edge cases', () => {
  it('places headwear leftmost, earrings adjacent to garment, wrist item below sleeve cuff and shoes bottom-right', () => {
    const items = [
      item({ id: 'coat', category: 'tops', subcategory: 'trench_coat', name: '风衣' }),
      item({ id: 'tee', category: 'tops', subcategory: 't_shirt', name: '内搭' }),
      item({ id: 'pants', category: 'pants', subcategory: 'jeans', name: '长裤' }),
      item({ id: 'shoes', category: 'shoes', subcategory: 'loafers', name: '乐福鞋', imageWidth: 700, imageHeight: 400 }),
      item({ id: 'ear', category: 'jewelry', subcategory: 'earrings', name: '耳饰' }),
      item({ id: 'watch', category: 'accessories', subcategory: 'watch', name: '腕表' }),
      item({ id: 'neck', category: 'jewelry', subcategory: 'necklace', name: '项链' }),
      item({ id: 'hat', category: 'hats', subcategory: 'beret', name: '贝雷帽' }),
    ];
    const layout = buildCollageLayout(items);
    const [coat, , pants, shoes, ear, watch, neck, hat] = layout;
    const minX = Math.min(...layout.map((p) => p.x));
    expect(hat!.x).toBeLessThanOrEqual(minX + 0.5);
    expect(hat!.x + hat!.w / 2).toBeLessThan(coat!.x + coat!.w / 2);
    // Earring lies inside/next to the upper garment's visual bounds.
    const earCx = ear!.x + ear!.w / 2;
    const earCy = ear!.y + ear!.h / 2;
    expect(earCx).toBeGreaterThanOrEqual(coat!.x);
    expect(earCx).toBeLessThanOrEqual(coat!.x + coat!.w);
    expect(earCy).toBeGreaterThanOrEqual(coat!.y);
    expect(earCy).toBeLessThanOrEqual(coat!.y + coat!.h * 0.5);
    // Wrist item below the long-sleeve cuff (trench coat).
    expect(watch!.y).toBeGreaterThan(coat!.y + coat!.h * 0.55);
    expect(watch!.w).toBeLessThan(coat!.w / 3);
    expect(neck!.y).toBeLessThan(coat!.y + coat!.h * 0.3);
    // Shoes bottom-right and width target.
    const visibleW = visibleWidth(shoes!);
    expect(visibleW).toBeGreaterThanOrEqual(19);
    expect(visibleW).toBeLessThanOrEqual(29);
    expect(shoes!.y + shoes!.h / 2).toBeGreaterThan(pants!.y + pants!.h * 0.65);
    expect(shoes!.x + shoes!.w / 2).toBeGreaterThan(pants!.x + pants!.w * 0.5);
    layout.forEach(assertInside);
    expectShuffleInvariant(items);
  });

  it('handles unknown categories, missing dimensions/foreground boxes and long garments without overflow', () => {
    const unknown = buildCollageLayout([
      { id: 'u1', category: 'mystery', name: '未知物品' },
      { id: 'u2', category: undefined, name: '无类别' },
      { id: 'dress', category: 'one_piece', subcategory: 'dress', name: '长裙' },
    ]);
    expect(unknown).toHaveLength(3);
    unknown.forEach(assertInside);
    const noGeometry = buildCollageLayout([
      { id: 'coat', category: 'tops', subcategory: 'overcoat' },
      { id: 'tee', category: 'tops', subcategory: 't_shirt' },
      { id: 'pants', category: 'pants', subcategory: 'jeans' },
      { id: 'shoes', category: 'shoes' },
      { id: 'hat', category: 'hats' },
    ]);
    noGeometry.forEach(assertInside);
    // All real catalog subtypes with silhouette geometry stay bounded.
    const all = GARMENT_CATEGORY_CATALOG.flatMap((category) =>
      category.subcategories.map((sub) => item({ id: `${category.id}-${sub.id}`, category: category.id, subcategory: sub.id })),
    );
    for (const entry of all) {
      const layout = buildCollageLayout([
        item({ id: 'coat', category: 'tops', subcategory: 'overcoat' }),
        entry,
        item({ id: 'shoes', category: 'shoes', subcategory: 'loafers', imageWidth: 700, imageHeight: 400 }),
      ]);
      layout.forEach(assertInside);
    }
  });

  it('keeps final hit geometry aligned with the rendered transform and allows transparent holes to hit lower layers', () => {
    const layout = buildCollageLayout([
      item({ id: 'coat', category: 'tops', subcategory: 'overcoat' }),
      item({ id: 'tee', category: 'tops', subcategory: 't_shirt' }),
      item({ id: 'pants', category: 'pants', subcategory: 'jeans' }),
      item({ id: 'shoes', category: 'shoes', subcategory: 'loafers', imageWidth: 700, imageHeight: 400 }),
    ]);
    const front = layout[1]!; // inner top above coat
    const back = layout[0]!;
    const boardWidth = 384;
    const boardHeight = 240;
    const centerOf = (p: CollagePlacement) => ({
      x: (p.x + p.w / 2) / 100 * boardWidth,
      y: (p.y + p.h / 2) / 100 * boardHeight,
    });
    const rad = front.rot * Math.PI / 180;
    const matrix = { a: Math.cos(rad), b: Math.sin(rad), c: -Math.sin(rad), d: Math.cos(rad) };
    const boxWidth = front.w / 100 * boardWidth;
    const boxHeight = front.h / 100 * boardHeight;
    const frontCenter = centerOf(front);
    const backCenter = centerOf(back);
    const layers = [
      {
        index: 1, zIndex: front.z, center: frontCenter, matrix,
        boxWidth, boxHeight, naturalWidth: 100, naturalHeight: 100,
        hasImage: true,
      },
      {
        index: 0, zIndex: back.z, center: backCenter,
        matrix: { a: Math.cos(back.rot * Math.PI / 180), b: Math.sin(back.rot * Math.PI / 180), c: -Math.sin(back.rot * Math.PI / 180), d: Math.cos(back.rot * Math.PI / 180) },
        boxWidth: back.w / 100 * boardWidth, boxHeight: back.h / 100 * boardHeight,
        naturalWidth: 100, naturalHeight: 100, hasImage: true,
      },
    ];
    // Pick a pointer inside the overlap where the front layer's pixel is transparent.
    const px = (Math.max(front.x, back.x) + Math.min(front.x + front.w, back.x + back.w)) / 2 / 100 * boardWidth;
    const py = (Math.max(front.y, back.y) + Math.min(front.y + front.h, back.y + back.h)) / 2 / 100 * boardHeight;
    const result = resolveCollageHit({ x: px, y: py }, layers, (layer, source) => {
      if (layer.index === 1) {
        const mapped = sourcePixelForContain(0, 0, boxWidth, boxHeight, 100, 100);
        expect(mapped).not.toBeNull();
        return 0; // transparent hole
      }
      return source.x >= 0 && source.y >= 0 ? 255 : 0;
    });
    expect(result).toEqual({ index: 0, via: 'pixel' });
    // And an opaque front pixel wins over the back layer.
    expect(resolveCollageHit({ x: frontCenter.x, y: frontCenter.y }, layers, (layer) => (layer.index === 1 ? 255 : 0))).toEqual({
      index: 1, via: 'pixel',
    });
  });

  it('exposes visible target resolution for each role without mutating inputs', () => {
    const snapshot = JSON.stringify(itemsSample());
    const sample = itemsSample();
    expect(resolveVisibleTarget(sample[0]!, 'outer', 0, 2)).toMatchObject({ axis: 'height' });
    expect(resolveVisibleTarget(sample[1]!, 'top', 1, 2)).toMatchObject({ axis: 'height' });
    expect(resolveVisibleTarget(sample[2]!, 'bottom', 0, 1)).toMatchObject({ axis: 'height' });
    expect(resolveVisibleTarget(sample[3]!, 'shoes', 0, 0)).toMatchObject({ axis: 'width' });
    buildCollageLayout(sample);
    expect(JSON.stringify(sample)).toBe(snapshot);
    expect(COLLAGE_VISIBLE_TARGET_RANGES.longPantsHeight).toEqual([73, 79]);
  });
});

function itemsSample(): LayoutItem[] {
  return [
    item({ id: 'coat', category: 'tops', subcategory: 'down_jacket', name: '外套' }),
    item({ id: 'tee', category: 'tops', subcategory: 't_shirt', name: '内搭' }),
    item({ id: 'pants', category: 'pants', subcategory: 'jeans', name: '长裤' }),
    item({ id: 'shoes', category: 'shoes', subcategory: 'loafers', name: '鞋', imageWidth: 700, imageHeight: 400 }),
  ];
}
