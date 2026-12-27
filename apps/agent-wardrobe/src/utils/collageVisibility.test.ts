// C4 compatibility suite. The joint-scale contract has separate scene tests.
import { describe, expect, it } from 'vitest';
import {
  buildLegacyCollageLayout as buildCollageLayout,
  COLLAGE_ASPECT_RATIO,
  type CollagePlacement,
  type CollageRole,
  type LayoutItem,
} from './collageLayout';
import { evaluateLayoutVisibility, type AlphaMask } from './collageAlpha';
import { evaluateCollageAesthetics } from './collageAesthetics';
import { resolveBagLayout } from './bagLayout';
import { optimizeCollageLayout, scoreCollageCandidate } from './collageOptimizer';

const N = 40;
function gridMask(predicate: (u: number, v: number) => boolean, size = N): AlphaMask {
  const data = new Uint8Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (predicate((x + 0.5) / size, (y + 0.5) / size)) data[y * size + x] = 1;
    }
  }
  return { size, data };
}

// Purely synthetic masks: wide sleeves, long coat, irregular/asymmetric
// silhouette, dense boxy cutout, off-center padded cutout and accessories.
const wideSleeveMask = () => gridMask((u, v) => {
  const torso = u >= 0.27 && u <= 0.73 && v >= 0.08 && v <= 0.94;
  const sleeves = u >= 0.08 && u <= 0.92 && v >= 0.2 && v <= 0.58;
  const neck = u > 0.42 && u < 0.58 && v < 0.18;
  return (torso || sleeves) && !neck;
});
const longCoatMask = () => gridMask((u, v) => {
  const sleeves = u >= 0.07 && u <= 0.93 && v >= 0.18 && v <= 0.56;
  const body = u >= 0.22 && u <= 0.78 && v >= 0.07 && v <= 0.95;
  const neck = u > 0.4 && u < 0.6 && v < 0.18;
  return (sleeves || body) && !neck;
});
const irregularMask = () => gridMask((u, v) => {
  const body = u >= 0.2 && u <= 0.82 && v >= 0.1 && v <= 0.93;
  const leftArm = u >= 0.08 && u <= 0.26 && v >= 0.18 && v <= 0.62;
  const rightArm = u >= 0.74 && u <= 0.94 && v >= 0.1 && v <= 0.5;
  const hem = u >= 0.13 && u <= 0.88 && v >= 0.78 && v <= 0.95;
  return (body || leftArm || rightArm || hem) && !(u < 0.26 && v > 0.78);
});
const boxyMask = () => gridMask((u, v) => u >= 0.04 && u <= 0.96 && v >= 0.04 && v <= 0.96);
const pantsMask = () => gridMask((u, v) => {
  const left = u >= 0.18 && u <= 0.5 && v >= 0.1 && v <= 0.95;
  const right = u >= 0.5 && u <= 0.82 && v >= 0.1 && v <= 0.95;
  return (left || right) && !(u > 0.45 && u < 0.55 && v > 0.5);
});
const leggingsMask = () => gridMask((u, v) => {
  const left = u >= 0.3 && u <= 0.5 && v >= 0.1 && v <= 0.95;
  const right = u >= 0.5 && u <= 0.7 && v >= 0.1 && v <= 0.95;
  return (left || right) && !(u > 0.48 && u < 0.52 && v > 0.5);
});
const shoesMask = () => gridMask((u, v) => u >= 0.24 && u <= 0.86 && v >= 0.54 && v <= 0.9);
const bagMask = () => gridMask((u, v) => {
  const body = u >= 0.2 && u <= 0.8 && v >= 0.25 && v <= 0.92;
  const handle = u >= 0.4 && u <= 0.6 && v >= 0.08 && v <= 0.3;
  return body || handle;
});
const smallBagMask = () => gridMask((u, v) => u >= 0.12 && u <= 0.88 && v >= 0.22 && v <= 0.86);
const accessoryMask = () => gridMask((u, v) => u >= 0.25 && u <= 0.75 && v >= 0.2 && v <= 0.8);
const hatMask = () => gridMask((u, v) => u >= 0.14 && u <= 0.86 && v >= 0.24 && v <= 0.82);
const offCenterWideMask = () => gridMask((u, v) => {
  const body = u >= 0.44 && u <= 0.86 && v >= 0.18 && v <= 0.92;
  const sleeve = u >= 0.24 && u <= 0.92 && v >= 0.28 && v <= 0.62;
  return body || sleeve;
});

const defaultFg = { x: 0.06, y: 0.06, w: 0.88, h: 0.88, fillRatio: 0.55 };
const fg = defaultFg;
const item = (overrides: Partial<LayoutItem> & { id: string }): LayoutItem => ({
  foregroundBox: fg,
  imageWidth: 700,
  imageHeight: 950,
  ...overrides,
});

function rotatedInside(p: CollagePlacement) {
  const rad = Math.abs(p.rot) * Math.PI / 180;
  const w = Math.cos(rad) * p.w + Math.sin(rad) * p.h / COLLAGE_ASPECT_RATIO;
  const h = Math.cos(rad) * p.h + Math.sin(rad) * p.w * COLLAGE_ASPECT_RATIO;
  const cx = p.x + p.w / 2;
  const cy = p.y + p.h / 2;
  expect(p.x).toBeGreaterThanOrEqual(0);
  expect(p.y).toBeGreaterThanOrEqual(0);
  expect(p.x + p.w).toBeLessThanOrEqual(100.01);
  expect(p.y + p.h).toBeLessThanOrEqual(100.01);
  expect(cx - w / 2).toBeGreaterThanOrEqual(0.97);
  expect(cy - h / 2).toBeGreaterThanOrEqual(0.97);
  expect(cx + w / 2).toBeLessThanOrEqual(99.03);
  expect(cy + h / 2).toBeLessThanOrEqual(99.03);
}

function visibilityReport(items: readonly LayoutItem[], layout: readonly CollagePlacement[]) {
  const roles = layout.map((p) => p.role);
  const result = evaluateLayoutVisibility(items, layout, roles, layout.map((p) => p.z ?? 0));
  const mainRoles = new Set<CollageRole>(['outer', 'top', 'one_piece', 'bottom', 'shoes']);
  return {
    result,
    mains: layout.flatMap((p, i) => (mainRoles.has(p.role) ? [result.byIndex.get(i)!] : [])),
    bags: layout.flatMap((p, i) => (p.role === 'bag' ? [result.byIndex.get(i)!] : [])),
    accessories: layout.flatMap((p, i) => (['accessory', 'hat', 'other'].includes(p.role) ? [result.byIndex.get(i)!] : [])),
  };
}

function expectDesignVisibility(items: readonly LayoutItem[], layout: readonly CollagePlacement[], label: string) {
  const report = visibilityReport(items, layout);
  for (const stat of report.mains) {
    expect(stat.visibility, `${label}: ${stat.role} visibility ${(stat.visibility * 100).toFixed(1)}%`).toBeGreaterThanOrEqual(0.60 - 1e-6);
    expect(stat.clippedCells, `${label}: clipped ${stat.role}`).toBe(0);
  }
  for (const stat of report.bags) {
    expect(stat.visibility, `${label}: bag visibility ${(stat.visibility * 100).toFixed(1)}%`).toBeGreaterThanOrEqual(0.90 - 1e-6);
    expect(stat.clippedCells, `${label}: clipped bag`).toBe(0);
  }
  expect(report.result.clipped, `${label}: clipped cells`).toEqual([]);
  layout.forEach(rotatedInside);
  return report;
}

function layeredOutfit(upperDefs: Array<Partial<LayoutItem> & { id: string; mask: AlphaMask; role?: 'outer' | 'top' }>, extras: LayoutItem[]) {
  const upperRoles: Array<{ role: 'shell' | 'outer' | 'mid' | 'base'; name: string; sub: string }> = [
    { role: 'shell', name: '硬壳外层', sub: 'hardshell' },
    { role: 'outer', name: '羽绒中层', sub: 'down_jacket' },
    { role: 'mid', name: '抓绒中层', sub: 'fleece_jacket' },
    { role: 'base', name: '排汗打底', sub: 't_shirt' },
  ];
  const uppers: LayoutItem[] = upperDefs.map((def, index) => {
    const info = upperRoles[index]!;
    return item({
      category: 'tops',
      subcategory: info.sub,
      name: info.name,
      layerRole: info.role,
      layerOrder: index,
      alphaMask: def.mask,
      ...def,
    });
  });
  return [...uppers, ...extras];
}

const pantsItem = item({ id: 'pants', category: 'pants', subcategory: 'jeans', name: '长裤', alphaMask: pantsMask() });
const shoesItem = item({ id: 'shoes', category: 'shoes', subcategory: 'hiking_boots', name: '徒步鞋', imageWidth: 600, imageHeight: 500, alphaMask: shoesMask() });
const bigBag = item({
  id: 'bag', category: 'bags', subcategory: 'hiking_backpack', name: '20L 登山包',
  imageWidth: 500, imageHeight: 700, foregroundBox: { x: 0.08, y: 0.08, w: 0.84, h: 0.84, fillRatio: 0.55 },
  alphaMask: bagMask(),
});

describe('synthetic alpha-mask cumulative visibility optimization', () => {
  it('keeps 3-layer + big bag and 4-layer + big bag garments >=60% and bag >=90% through the final transform', () => {
    const three = layeredOutfit([
      { id: 'shell', mask: longCoatMask() },
      { id: 'down', mask: wideSleeveMask() },
      { id: 'base', mask: irregularMask() },
    ], [pantsItem, shoesItem, bigBag]);
    const threeLayout = buildCollageLayout(three);
    const threeReport = expectDesignVisibility(three, threeLayout, '3-layer big bag');
    // Inner layer stays in front; outer layers keep their left/top semantic role.
    expect(threeLayout[2]!.z).toBeGreaterThan(threeLayout[1]!.z);
    expect(threeLayout[1]!.z).toBeGreaterThan(threeLayout[0]!.z);
    expect(threeLayout[0]!.x + threeLayout[0]!.w / 2).toBeLessThan(threeLayout[2]!.x + threeLayout[2]!.w / 2);
    expect(threeLayout[0]!.y + threeLayout[0]!.h / 2).toBeLessThan(threeLayout[2]!.y + threeLayout[2]!.h / 2);
    expect(threeReport.bags[0]!.visibility).toBeGreaterThanOrEqual(0.90);
    expect(threeLayout[5]!.z).toBeGreaterThan(Math.max(...threeLayout.slice(0, 5).map((p) => p.z)));
    const threeBase = buildCollageLayout(three.map(({ alphaMask: _mask, ...rest }) => rest));
    const threeMetrics = evaluateCollageAesthetics(three, threeLayout, {
      roles: threeLayout.map((p) => p.role),
      orderedUpper: [0, 1, 2],
      orderedLower: [3],
      onePieces: [],
      bagIndices: [5],
      bagPlans: new Map([[5, { sizeClass: 'large', layoutMode: 'dedicated' }]]),
      basePlacements: threeBase,
    }, threeReport.result);
    const linearSize = (index: number) => Math.sqrt(threeLayout[index]!.w * threeLayout[index]!.h);
    expect(linearSize(0)).toBeGreaterThan(linearSize(1));
    expect(linearSize(1)).toBeGreaterThan(linearSize(2));
    expect(threeMetrics.upperComponents).toBe(1);
    expect(threeMetrics.upperMaxOverlaps.some((v) => v >= 0.1)).toBe(true);
    for (const name of ['bag5-upper', 'bag5-lower', 'shoes-lower']) {
      const gap = threeMetrics.gaps.find((g) => g.name === name);
      expect(gap, `missing gap ${name}`).toBeDefined();
      expect(gap!.gapWidthFrac, `${name} gap`).toBeLessThanOrEqual(0.05);
    }

    const four = layeredOutfit([
      { id: 'shell', mask: longCoatMask() },
      { id: 'down', mask: wideSleeveMask() },
      { id: 'fleece', mask: irregularMask() },
      { id: 'base', mask: offCenterWideMask(), foregroundBox: { x: 0.22, y: 0.1, w: 0.68, h: 0.82, fillRatio: 0.6 } },
    ], [pantsItem, shoesItem, bigBag]);
    const fourLayout = buildCollageLayout(four);
    const fourReport = expectDesignVisibility(four, fourLayout, '4-layer big bag');
    expect(fourReport.mains.every((s) => s.visibility >= 0.60 - 1e-6)).toBe(true);
    for (let i = 1; i < 4; i += 1) {
      expect(fourLayout[i]!.z).toBeGreaterThan(fourLayout[i - 1]!.z);
    }
    // Innermost is down/right/front relative to the outermost shoulder.
    const outerCenter = { x: fourLayout[0]!.x + fourLayout[0]!.w / 2, y: fourLayout[0]!.y + fourLayout[0]!.h / 2 };
    const innerCenter = { x: fourLayout[3]!.x + fourLayout[3]!.w / 2, y: fourLayout[3]!.y + fourLayout[3]!.h / 2 };
    expect(innerCenter.y).toBeGreaterThan(outerCenter.y);
    expect(innerCenter.x).toBeGreaterThan(outerCenter.x);
  });

  it('holds up for dense boxy wide cutouts and keeps bag scale stable across combinations', () => {
    const boxy = layeredOutfit([
      { id: 'shell', mask: boxyMask(), foregroundBox: { x: 0.04, y: 0.04, w: 0.92, h: 0.92, fillRatio: 0.85 } },
      { id: 'down', mask: boxyMask(), foregroundBox: { x: 0.04, y: 0.04, w: 0.92, h: 0.92, fillRatio: 0.85 } },
      { id: 'fleece', mask: boxyMask(), foregroundBox: { x: 0.04, y: 0.04, w: 0.92, h: 0.92, fillRatio: 0.85 } },
      { id: 'base', mask: boxyMask(), foregroundBox: { x: 0.04, y: 0.04, w: 0.92, h: 0.92, fillRatio: 0.85 } },
    ], [pantsItem, shoesItem, bigBag]);
    expectDesignVisibility(boxy, buildCollageLayout(boxy), 'boxy 4-layer big bag');

    const combos: LayoutItem[][] = [
      layeredOutfit([
        { id: 'shell', mask: longCoatMask() },
        { id: 'down', mask: wideSleeveMask() },
        { id: 'base', mask: irregularMask() },
      ], [pantsItem, shoesItem, bigBag]),
      layeredOutfit([
        { id: 'shell', mask: longCoatMask() },
        { id: 'down', mask: wideSleeveMask() },
        { id: 'fleece', mask: irregularMask() },
        { id: 'base', mask: wideSleeveMask() },
      ], [pantsItem, shoesItem, bigBag]),
      layeredOutfit([
        { id: 'down', mask: wideSleeveMask() },
        { id: 'base', mask: irregularMask() },
      ], [pantsItem, shoesItem, bigBag]),
    ];
    const sizes = combos.map((items) => {
      const layout = buildCollageLayout(items);
      expectDesignVisibility(items, layout, 'bag stability combo');
      const bagIndex = items.findIndex((it) => it.id === 'bag');
      const bag = layout[bagIndex]!;
      return { w: bag.w, h: bag.h };
    });
    for (const size of sizes) {
      expect(Math.abs(size.w - sizes[0]!.w) / sizes[0]!.w).toBeLessThanOrEqual(0.05);
      expect(Math.abs(size.h - sizes[0]!.h) / sizes[0]!.h).toBeLessThanOrEqual(0.05);
      expect(size.w).toBeCloseTo(sizes[0]!.w, 2);
      expect(size.h).toBeCloseTo(sizes[0]!.h, 2);
    }
  });

  it('keeps small bags in the accessory zone without reserving a big-bag slot', () => {
    const smallBag = item({
      id: 'bag', category: 'bags', subcategory: 'clutch', name: '手拿包',
      measurements: { source: { kind: 'owner_measured' }, dimensionsCm: { bagWidth: 24, bagHeight: 16 } },
      imageWidth: 600, imageHeight: 400,
      foregroundBox: { x: 0.08, y: 0.08, w: 0.84, h: 0.84, fillRatio: 0.5 },
      alphaMask: smallBagMask(),
    });
    const outfit = layeredOutfit([
      { id: 'shell', mask: longCoatMask() },
      { id: 'down', mask: wideSleeveMask() },
      { id: 'base', mask: irregularMask() },
    ], [pantsItem, shoesItem, smallBag]);
    const smallLayout = buildCollageLayout(outfit);
    const smallReport = expectDesignVisibility(outfit, smallLayout, '3-layer small bag');
    const smallP = smallLayout[outfit.findIndex((it) => it.id === 'bag')]!;
    expect(smallP.x <= 18 || smallP.x + smallP.w >= 80 || smallP.y >= 48).toBe(true);
    expect(smallP.z).toBeGreaterThan(Math.max(...smallLayout.slice(0, 1).map((p) => p.z)));
    expect(smallP.w * smallP.h).toBeLessThan(500);
    expect(smallReport.bags[0]!.visibility).toBeGreaterThanOrEqual(0.9);

    const bigOutfit = layeredOutfit([
      { id: 'shell', mask: longCoatMask() },
      { id: 'down', mask: wideSleeveMask() },
      { id: 'base', mask: irregularMask() },
    ], [pantsItem, shoesItem, bigBag]);
    const bigLayout = buildCollageLayout(bigOutfit);
    const bigP = bigLayout[bigOutfit.findIndex((it) => it.id === 'bag')]!;
    expect(bigP.w * bigP.h).toBeGreaterThan(smallP.w * smallP.h * 2);
    expect(bigP.x + bigP.w / 2).toBeGreaterThan(30);
    expect(bigP.x + bigP.w / 2).toBeLessThan(78);
    expect(bigP.y + bigP.h / 2).toBeGreaterThan(42);
  });

  it('jointly optimizes double lowers + dense accessories + big bag, preserving semantic ordering', () => {
    const outfit: LayoutItem[] = [
      item({ id: 'coat', category: 'tops', subcategory: 'down_jacket', name: '外套', alphaMask: longCoatMask() }),
      item({ id: 'tee', category: 'tops', subcategory: 't_shirt', name: '内搭', alphaMask: wideSleeveMask() }),
      item({
        id: 'pants', category: 'pants', subcategory: 'jeans', name: '外裤',
        layerRole: 'outer', layerOrder: 0, bodyZone: 'lower', alphaMask: pantsMask(),
      }),
      item({
        id: 'leggings', category: 'pants', subcategory: 'leggings', name: '打底裤',
        layerRole: 'base', layerOrder: 1, bodyZone: 'lower', alphaMask: leggingsMask(),
      }),
      item({ id: 'shoes', category: 'shoes', subcategory: 'sneakers', name: '球鞋', imageWidth: 700, imageHeight: 400, alphaMask: shoesMask() }),
      item({ id: 'hat', category: 'hats', subcategory: 'beret', name: '贝雷帽', imageWidth: 500, imageHeight: 400, alphaMask: hatMask() }),
      item({ id: 'ear', category: 'jewelry', subcategory: 'earrings', name: '耳饰', imageWidth: 300, imageHeight: 300, alphaMask: accessoryMask() }),
      item({ id: 'watch', category: 'accessories', subcategory: 'watch', name: '腕表', imageWidth: 300, imageHeight: 300, alphaMask: accessoryMask() }),
      item({ id: 'neck', category: 'jewelry', subcategory: 'necklace', name: '项链', imageWidth: 300, imageHeight: 300, alphaMask: accessoryMask() }),
      bigBag,
    ];
    const layout = buildCollageLayout(outfit);
    const report = expectDesignVisibility(outfit, layout, 'double lower accessories + bag');
    for (const stat of report.accessories) {
      expect(stat.visibility, `accessory visibility ${(stat.visibility * 100).toFixed(1)}%`).toBeGreaterThanOrEqual(0.35);
    }
    const pants = layout[2]!;
    const leggings = layout[3]!;
    expect(pants.z).toBeGreaterThan(leggings.z);
    expect(pants.x + pants.w / 2).toBeLessThan(leggings.x + leggings.w / 2);
    expect(pants.y + pants.h / 2).toBeGreaterThan(leggings.y + leggings.h / 2);
    // Hat stays leftmost; bag stays topmost.
    const hat = layout[5]!;
    expect(hat.x).toBeLessThanOrEqual(Math.min(...layout.filter((_, i) => i !== 5).map((p) => p.x)) + 0.5);
    expect(layout[9]!.z).toBeGreaterThan(Math.max(...layout.slice(0, 9).map((p) => p.z)));
  });

  it('leaves the ordinary four-piece baseline unchanged when its masks already meet targets', () => {
    const withMasks: LayoutItem[] = [
      item({ id: 'coat', category: 'tops', subcategory: 'overcoat', name: '大衣', alphaMask: longCoatMask() }),
      item({ id: 'tee', category: 'tops', subcategory: 't_shirt', name: '内搭', alphaMask: wideSleeveMask() }),
      item({ id: 'pants', category: 'pants', subcategory: 'jeans', name: '长裤', alphaMask: pantsMask() }),
      item({ id: 'shoes', category: 'shoes', subcategory: 'loafers', name: '乐福鞋', imageWidth: 700, imageHeight: 400, alphaMask: shoesMask() }),
    ];
    const withoutMasks = withMasks.map((entry) => {
      const { alphaMask: _mask, ...rest } = entry;
      return rest;
    });
    const baseline = buildCollageLayout(withoutMasks);
    const optimized = buildCollageLayout(withMasks);
    expect(optimized).toEqual(baseline);
    expectDesignVisibility(withMasks, optimized, 'ordinary 4pc baseline');
    // Non-complex feasible scenes short-circuit without consuming optimizer candidates.
    const roles = optimized.map((p) => p.role);
    const orderValues = optimized.map((p) => p.z ?? 0);
    const result = optimizeCollageLayout(withMasks, optimized, {
      roles,
      orderValues,
      orderedUpper: [0, 1],
      orderedLower: [2],
      onePieces: [],
      bagIndices: [],
      bagPlans: new Map(),
    });
    expect(result.optimized).toBe(false);
    expect(result.seed).toBe('baseline-ok');
  });
});

describe('category-default bag tiers without fake dimensions', () => {
  it('uses the resolver default tier for explicit medium/large subtypes without image metadata or measurements', () => {
    const hiking = resolveBagLayout({ category: 'bags', subcategory: 'hiking_backpack' });
    expect(hiking).toMatchObject({ family: 'outdoor_backpack', sizeClass: 'large', layoutMode: 'dedicated', evidenceSource: 'category' });
    expect(hiking.targetHeightPx).toBeGreaterThanOrEqual(110);
    expect(hiking.targetHeightPx).toBeLessThanOrEqual(118);
    const daypack = resolveBagLayout({ category: 'bags', subcategory: 'daypack' });
    expect(daypack).toMatchObject({ family: 'backpack', sizeClass: 'large', layoutMode: 'dedicated' });
    expect(daypack.targetHeightPx).toBeGreaterThanOrEqual(86);
    expect(daypack.targetHeightPx).toBeLessThanOrEqual(106);
    const tote = resolveBagLayout({ category: 'bags', subcategory: 'tote_bag' });
    expect(tote).toMatchObject({ family: 'tote', sizeClass: 'medium', layoutMode: 'adaptive' });
    expect(tote.targetWidthPct).toBeGreaterThanOrEqual(20);
    expect(tote.targetWidthPct).toBeLessThanOrEqual(27);
    const duffel = resolveBagLayout({ category: 'bags', subcategory: 'duffel_bag' });
    expect(duffel).toMatchObject({ family: 'travel_duffel', sizeClass: 'large', layoutMode: 'dedicated', primaryAxis: 'width' });
    expect(duffel.targetWidthPx).toBeGreaterThanOrEqual(115);
    expect(duffel.targetWidthPx).toBeLessThanOrEqual(146);
    const suitcase = resolveBagLayout({ category: 'bags', subcategory: 'suitcase' });
    expect(suitcase).toMatchObject({ family: 'suitcase', sizeClass: 'large', layoutMode: 'dedicated', primaryAxis: 'height' });
    expect(suitcase.targetHeightPx).toBeGreaterThanOrEqual(118);
    expect(suitcase.targetHeightPx).toBeLessThanOrEqual(144);
    // Mini only via explicit mini name/size/capacity evidence, never by category.
    expect(resolveBagLayout({ category: 'bags', subcategory: 'backpack', name: '迷你双肩包' }).sizeClass).toBe('small');
    expect(resolveBagLayout({ category: 'bags', subcategory: 'backpack', measurements: { source: { kind: 'owner_measured' }, dimensionsCm: { bagWidth: 20, bagHeight: 26 } } }).sizeClass).toBe('small');
    expect(resolveBagLayout({ category: 'bags', subcategory: 'backpack' }).sizeClass).toBe('large');
  });

  it('lays out bare hiking_backpack/daypack as dedicated big bags but keeps mini, unknown and ordinary four-piece baselines intact', () => {
    const baseItems: LayoutItem[] = [
      item({ id: 'coat', category: 'tops', subcategory: 'down_jacket', name: '羽绒外套' }),
      item({ id: 'tee', category: 'tops', subcategory: 't_shirt', name: '白T恤' }),
      item({ id: 'pants', category: 'pants', subcategory: 'casual_pants', name: '长裤' }),
      item({ id: 'shoes', category: 'shoes', subcategory: 'sneakers', name: '球鞋', imageWidth: 700, imageHeight: 400 }),
    ];
    const withoutBag = buildCollageLayout(baseItems);
    const hikingBag: LayoutItem = { id: 'pack', category: 'bags', subcategory: 'hiking_backpack', name: '登山包' };
    const withHiking = buildCollageLayout([...baseItems, hikingBag]);
    const pack = withHiking[4]!;
    expect(pack.x).toBeGreaterThan(35);
    expect(pack.x + pack.w / 2).toBeLessThan(78);
    expect(pack.h).toBeGreaterThanOrEqual(45);
    expect(pack.z).toBeGreaterThan(Math.max(...withHiking.slice(0, 4).map((p) => p.z)));
    withHiking.forEach(rotatedInside);
    expect(hikingBag.measurements).toBeUndefined();
    expect(Object.keys(hikingBag)).not.toContain('width');
    expect(Object.keys(hikingBag)).not.toContain('height');

    const daypackBag: LayoutItem = { id: 'pack', category: 'bags', subcategory: 'daypack', name: '日用背包' };
    const withDaypack = buildCollageLayout([...baseItems, daypackBag]);
    expect(withDaypack[4]!.x).toBeGreaterThan(35);
    expect(withDaypack[4]!.z).toBeGreaterThan(Math.max(...withDaypack.slice(0, 4).map((p) => p.z)));
    withDaypack.forEach(rotatedInside);

    const miniBag: LayoutItem = { id: 'pack', category: 'bags', subcategory: 'backpack', name: '迷你双肩包' };
    const withMini = buildCollageLayout([...baseItems, miniBag]);
    for (const index of [0, 1, 2, 3]) {
      expect(withMini[index]).toMatchObject({
        x: withoutBag[index]!.x, y: withoutBag[index]!.y, w: withoutBag[index]!.w, h: withoutBag[index]!.h,
      });
    }
    const miniP = withMini[4]!;
    expect(miniP.x <= 18 || miniP.x + miniP.w >= 80 || miniP.y >= 48).toBe(true);
    expect(miniP.w * miniP.h).toBeLessThan(pack.w * pack.h * 0.5);

    // Generic unknown bag category keeps the old simple-composition accessory slot.
    const unknownBag: LayoutItem = { category: 'bags' };
    const unknownLayout = buildCollageLayout([...baseItems, unknownBag]);
    const unknownP = unknownLayout[4]!;
    expect(unknownP).toMatchObject({ x: 2, y: 63, w: 24, h: 30, role: 'bag' });
    expect(unknownP.z).toBe(5);
  });
});

describe('aesthetic candidate selection after visibility saturation', () => {
  const placement = (
    itemIndex: number,
    role: CollageRole,
    z: number,
    x: number,
    y: number,
    w: number,
    h: number,
    rot = 0,
  ): CollagePlacement => ({
    itemIndex, slotIndex: itemIndex, x, y, w, h, rot, z, role, emphasis: 'secondary',
  });

  it('prefers candidate B (compact, light overlap, size-faithful) over candidate A (all visible but scattered and tiny)', () => {
    const items: LayoutItem[] = [
      item({ id: 'shell', category: 'tops', subcategory: 'hardshell', name: '硬壳', layerRole: 'shell', layerOrder: 0, alphaMask: longCoatMask() }),
      item({ id: 'down', category: 'tops', subcategory: 'down_jacket', name: '羽绒', layerRole: 'outer', layerOrder: 1, alphaMask: wideSleeveMask() }),
      item({ id: 'tee', category: 'tops', subcategory: 't_shirt', name: '内搭', layerRole: 'base', layerOrder: 2, alphaMask: irregularMask() }),
      item({ id: 'pants', category: 'pants', subcategory: 'jeans', name: '长裤', alphaMask: pantsMask() }),
      item({ id: 'shoes', category: 'shoes', subcategory: 'sneakers', name: '球鞋', imageWidth: 700, imageHeight: 400, alphaMask: shoesMask() }),
      item({ id: 'bag', category: 'bags', subcategory: 'hiking_backpack', name: '20L 登山包', imageWidth: 500, imageHeight: 700, alphaMask: bagMask() }),
    ];
    const roles = ['outer', 'outer', 'top', 'bottom', 'shoes', 'bag'] as CollageRole[];
    // Semantic order: outer layers < bottom < inner top < shoes < bag.
    const orderValues = [1, 2, 4, 3, 5, 6];
    const basePlacements = [
      placement(0, 'outer', 1, 2, 3, 30, 65, -3),
      placement(1, 'outer', 2, 15, 11, 26.7, 58, -1),
      placement(2, 'top', 4, 28, 28, 21.6, 47, 1),
      placement(3, 'bottom', 3, 50, 5, 34.1, 74, 2),
      placement(4, 'shoes', 5, 60, 72, 26.3, 24, 1),
      placement(5, 'bag', 6, 38, 47, 20, 44.8, 0),
    ];
    const ctx = {
      roles,
      orderValues,
      orderedUpper: [0, 1, 2],
      orderedLower: [3],
      onePieces: [],
      bagIndices: [5],
      bagPlans: new Map([[5, { sizeClass: 'large', layoutMode: 'dedicated', hasEvidence: true }]]),
    };
    // Candidate A: every item fully visible, but tiny and scattered in corners.
    const candidateA = [
      placement(0, 'outer', 1, 2, 2, 15, 32.6, -3),
      placement(1, 'outer', 2, 22, 2, 13.4, 29.1, -1),
      placement(2, 'top', 4, 38, 2, 11.6, 25.2, 1),
      placement(3, 'bottom', 3, 82, 4, 15.7, 34.1, 2),
      placement(4, 'shoes', 5, 84, 80, 12, 11, 1),
      placement(5, 'bag', 6, 62, 50, 20, 44.8, 0),
    ];
    // Candidate B: near-base sizes, light overlap inside groups, bag bridges
    // upper and pants, shoes at hem.
    const candidateB = [
      placement(0, 'outer', 1, 2, 3, 30, 65, -3),
      placement(1, 'outer', 2, 15, 11, 26.7, 58, -1),
      placement(2, 'top', 4, 28, 28, 21.6, 47, 1),
      placement(3, 'bottom', 3, 50, 5, 34.1, 74, 2),
      placement(4, 'shoes', 5, 60, 72, 26.3, 24, 1),
      placement(5, 'bag', 6, 38, 47, 20, 44.8, 0),
    ];
    const scoreA = scoreCollageCandidate(items, candidateA, ctx as any, basePlacements);
    const scoreB = scoreCollageCandidate(items, candidateB, ctx as any, basePlacements);
    // Both meet the hard thresholds with safety margin; A is even more visible.
    expect(scoreA.hardViolations).toBe(0);
    expect(scoreB.hardViolations).toBe(0);
    expect(scoreA.safetyDeficit).toBe(0);
    expect(scoreB.safetyDeficit).toBe(0);
    expect(scoreA.visibility.worstMain).toBeGreaterThan(0.99);
    expect(scoreB.visibility.worstMain).toBeGreaterThanOrEqual(0.65 - 1e-6);
    expect(scoreB.visibility.worstBag).toBeGreaterThanOrEqual(0.95 - 1e-6);
    expect(scoreA.visibility.worstMain).toBeGreaterThan(scoreB.visibility.worstMain);
    // Yet B wins because visibility saturates and aesthetics reward compactness,
    // moderate group overlap, and faithful sizes.
    expect(scoreB.aesthetics.score).toBeLessThan(scoreA.aesthetics.score);
    expect(scoreB.aestheticScore).toBeLessThan(scoreA.aestheticScore);
    expect(scoreB.tuple[0]).toBe(scoreA.tuple[0]);
    expect(scoreB.tuple[1]).toBe(scoreA.tuple[1]);
    expect(scoreB.tuple[2]).toBeLessThan(scoreA.tuple[2]);
    // B's average item linear size is faithful; A is dramatically shrunk.
    const avgRatio = (metrics: typeof scoreA.aesthetics) => {
      const values = Object.values(metrics.sizeScaleRatios);
      return values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
    };
    expect(avgRatio(scoreB.aesthetics)).toBeGreaterThan(0.95);
    expect(avgRatio(scoreA.aesthetics)).toBeLessThan(0.65);
    expect(scoreB.aesthetics.gaps.some((g) => g.name.startsWith('bag') && g.gapWidthFrac > 0.04)).toBe(false);
  });
});

describe('linked lower/upper scaling for two-row and layered layouts', () => {
  const stripMasks = (items: readonly LayoutItem[]): LayoutItem[] =>
    items.map(({ alphaMask: _mask, ...rest }) => rest);
  const linearOf = (p: CollagePlacement) => Math.sqrt(p.w * p.h);
  const scalePlacementAroundCenter = (p: CollagePlacement, factor: number): CollagePlacement => {
    const cx = p.x + p.w / 2;
    const cy = p.y + p.h / 2;
    return { ...p, x: cx - (p.w * factor) / 2, y: cy - (p.h * factor) / 2, w: p.w * factor, h: p.h * factor };
  };
  const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  };
  const linkedOuterPants = item({
    id: 'pants', category: 'pants', subcategory: 'jeans', name: '外裤',
    layerRole: 'outer', layerOrder: 0, bodyZone: 'lower', alphaMask: pantsMask(),
  });
  const linkedLeggings = item({
    id: 'leggings', category: 'pants', subcategory: 'leggings', name: '打底裤',
    layerRole: 'base', layerOrder: 1, bodyZone: 'lower', alphaMask: leggingsMask(),
  });

  it('uses the robust median of actual upper scales (not mean or a fixed count) for lower linkage', () => {
    const four = layeredOutfit([
      { id: 'shell', mask: longCoatMask() },
      { id: 'down', mask: wideSleeveMask() },
      { id: 'fleece', mask: irregularMask() },
      { id: 'base', mask: wideSleeveMask() },
    ], [pantsItem, shoesItem, bigBag]);
    const base = buildCollageLayout(stripMasks(four));
    const ctx = {
      roles: base.map((p) => p.role),
      orderedUpper: [0, 1, 2, 3],
      orderedLower: [4],
      onePieces: [],
      bagIndices: [6],
      bagPlans: new Map([[6, { sizeClass: 'large', layoutMode: 'dedicated' }]]),
      basePlacements: base,
    };
    // One outlier upper at 0.55, three uppers at 1.0: median=1, mean=0.8875.
    const outlierScales = [0.55, 1, 1, 1, 1, 1, 1];
    const outlier = base.map((p, i) => scalePlacementAroundCenter(p, outlierScales[i]!));
    const outlierMetrics = evaluateCollageAesthetics(four, outlier, ctx);
    expect(outlierMetrics.upperScaleMedian).toBeCloseTo(1, 5);
    expect(outlierMetrics.linkedLowerTargetScale).toBeCloseTo(1, 5);
    expect(outlierMetrics.lowerScaleRatios[4]).toBeCloseTo(1, 5);
    expect(outlierMetrics.lowerLinkPenalty).toBeCloseTo(0, 5);

    // All uppers at 0.75; an unscaled lower is penalized, and a linked lower
    // (with the partial shoe target) clears the linkage penalty.
    const shrunkUpper = base.map((p, i) => scalePlacementAroundCenter(p, i < 4 ? 0.75 : 1));
    const shrunkMetrics = evaluateCollageAesthetics(four, shrunkUpper, ctx);
    expect(shrunkMetrics.linkedLowerTargetScale).toBeCloseTo(0.75, 5);
    expect(shrunkMetrics.lowerLinkPenalty).toBeGreaterThan(1);
    const shoeTarget = 0.35 + 0.65 * 0.75;
    const matched = base.map((p, i) => scalePlacementAroundCenter(
      p,
      i < 4 ? 0.75 : i === 4 ? 0.75 : i === 5 ? shoeTarget : 1,
    ));
    const matchedMetrics = evaluateCollageAesthetics(four, matched, ctx);
    expect(matchedMetrics.linkedLowerTargetScale).toBeCloseTo(0.75, 5);
    expect(matchedMetrics.lowerLinkPenalty).toBeCloseTo(0, 5);
    expect(matchedMetrics.shoeLinkPenalty).toBeCloseTo(0, 5);
    expect(matchedMetrics.aspectPenalty).toBeCloseTo(0, 5);
  });

  it('shrinks four-layer two-row lowers with the actual upper median and re-compacts without changing bag scale', () => {
    const four = layeredOutfit([
      { id: 'shell', mask: longCoatMask() },
      { id: 'down', mask: wideSleeveMask() },
      { id: 'fleece', mask: irregularMask() },
      { id: 'base', mask: offCenterWideMask(), foregroundBox: { x: 0.22, y: 0.1, w: 0.68, h: 0.82, fillRatio: 0.6 } },
    ], [pantsItem, shoesItem, bigBag]);
    const base = buildCollageLayout(stripMasks(four));
    const layout = buildCollageLayout(four);
    const report = expectDesignVisibility(four, layout, '4-layer linked lower');
    const metrics = evaluateCollageAesthetics(four, layout, {
      roles: layout.map((p) => p.role),
      orderedUpper: [0, 1, 2, 3],
      orderedLower: [4],
      onePieces: [],
      bagIndices: [6],
      bagPlans: new Map([[6, { sizeClass: 'large', layoutMode: 'dedicated' }]]),
      basePlacements: base,
    }, report.result);
    const upperRatios = [0, 1, 2, 3].map((i) => linearOf(layout[i]!) / linearOf(base[i]!));
    const medianUpper = median(upperRatios);
    const target = Math.min(1, Math.max(0.58, medianUpper));
    expect(metrics.upperScaleMedian).toBeCloseTo(medianUpper, 1);
    const pantsIdx = four.findIndex((i) => i.id === 'pants');
    const shoesIdx = four.findIndex((i) => i.id === 'shoes');
    const bagIdx = four.findIndex((i) => i.id === 'bag');
    const pantsRatio = linearOf(layout[pantsIdx]!) / linearOf(base[pantsIdx]!);
    const shoesRatio = linearOf(layout[shoesIdx]!) / linearOf(base[shoesIdx]!);
    expect(pantsRatio).toBeLessThan(0.95);
    expect(Math.abs(pantsRatio - target)).toBeLessThanOrEqual(0.06);
    expect(layout[pantsIdx]!.h).toBeLessThan(base[pantsIdx]!.h * 0.94);
    expect(shoesRatio).toBeLessThanOrEqual(1.02);
    expect(shoesRatio).toBeGreaterThan(pantsRatio - 0.05);
    expect(Math.abs(shoesRatio - metrics.shoeTargetScale)).toBeLessThanOrEqual(0.08);
    expect(layout[pantsIdx]!.w / layout[pantsIdx]!.h)
      .toBeCloseTo(base[pantsIdx]!.w / base[pantsIdx]!.h, 2);
    expect(layout[bagIdx]!.w).toBeCloseTo(base[bagIdx]!.w, 1);
    expect(layout[bagIdx]!.h).toBeCloseTo(base[bagIdx]!.h, 1);
    // Inner top stays in front, outer left/top; explicit z order preserved.
    expect(layout[3]!.z).toBeGreaterThan(layout[2]!.z);
    expect(layout[2]!.z).toBeGreaterThan(layout[1]!.z);
    expect(layout[1]!.z).toBeGreaterThan(layout[0]!.z);
    expect(layout[bagIdx]!.z).toBeGreaterThan(Math.max(...layout.slice(0, 6).map((p) => p.z!)));
  });

  it('scales double lowers as one consistent group while preserving outer-front and leggings upper-right semantics', () => {
    const outfit = layeredOutfit([
      { id: 'shell', mask: longCoatMask() },
      { id: 'down', mask: wideSleeveMask() },
      { id: 'tee', mask: irregularMask() },
    ], [linkedOuterPants, linkedLeggings, shoesItem, bigBag]);
    const base = buildCollageLayout(stripMasks(outfit));
    const layout = buildCollageLayout(outfit);
    const report = expectDesignVisibility(outfit, layout, 'double lower linked');
    const metrics = evaluateCollageAesthetics(outfit, layout, {
      roles: layout.map((p) => p.role),
      orderedUpper: [0, 1, 2],
      orderedLower: [3, 4],
      onePieces: [],
      bagIndices: [6],
      bagPlans: new Map([[6, { sizeClass: 'large', layoutMode: 'dedicated' }]]),
      basePlacements: base,
    }, report.result);
    const upperRatios = [0, 1, 2].map((i) => linearOf(layout[i]!) / linearOf(base[i]!));
    const target = Math.min(1, Math.max(0.58, median(upperRatios)));
    const outerRatio = linearOf(layout[3]!) / linearOf(base[3]!);
    const innerRatio = linearOf(layout[4]!) / linearOf(base[4]!);
    expect(outerRatio).toBeLessThan(0.98);
    expect(Math.abs(outerRatio - innerRatio)).toBeLessThanOrEqual(0.03);
    expect(Math.abs(outerRatio - target)).toBeLessThanOrEqual(0.06);
    expect(metrics.lowerScaleRatios[3]).toBeCloseTo(outerRatio, 1);
    expect(metrics.lowerScaleRatios[4]).toBeCloseTo(innerRatio, 1);
    const pantsP = layout[3]!;
    const leggingsP = layout[4]!;
    expect(pantsP.z!).toBeGreaterThan(leggingsP.z!);
    expect(pantsP.x + pantsP.w / 2).toBeLessThan(leggingsP.x + leggingsP.w / 2);
    expect(pantsP.y + pantsP.h / 2).toBeGreaterThan(leggingsP.y + leggingsP.h / 2);
    expect(pantsP.w / pantsP.h).toBeCloseTo(base[3]!.w / base[3]!.h, 2);
    expect(leggingsP.w / leggingsP.h).toBeCloseTo(base[4]!.w / base[4]!.h, 2);
    expect(layout[6]!.w).toBeCloseTo(base[6]!.w, 1);
    expect(layout[6]!.h).toBeCloseTo(base[6]!.h, 1);
    // Deterministic repeat.
    expect(buildCollageLayout(outfit)).toEqual(layout);
  });

  it('keeps regular four/five-piece baselines unchanged and stabilizes lower replacement / input order', () => {
    const regular = layeredOutfit([
      { id: 'coat', mask: longCoatMask() },
      { id: 'tee', mask: wideSleeveMask() },
    ], [pantsItem, shoesItem]);
    const regularBase = buildCollageLayout(stripMasks(regular));
    expect(buildCollageLayout(regular)).toEqual(regularBase);
    const smallBag = item({
      id: 'bag', category: 'bags', subcategory: 'clutch', name: '手拿包',
      measurements: { source: { kind: 'owner_measured' }, dimensionsCm: { bagWidth: 24, bagHeight: 16 } },
      imageWidth: 600, imageHeight: 400,
      foregroundBox: { x: 0.08, y: 0.08, w: 0.84, h: 0.84, fillRatio: 0.5 },
      alphaMask: smallBagMask(),
    });
    const regularFive = layeredOutfit([
      { id: 'coat', mask: longCoatMask() },
      { id: 'tee', mask: wideSleeveMask() },
    ], [pantsItem, shoesItem, smallBag]);
    expect(buildCollageLayout(regularFive)).toEqual(buildCollageLayout(stripMasks(regularFive)));

    // Replace the single lower with a short skirt: linked scale and aspect
    // remain intact, role stays bottom, still deterministic.
    const skirt = item({
      id: 'skirt', category: 'skirts', subcategory: 'mini_skirt', name: '短裙',
      layerRole: 'outer', layerOrder: 0, bodyZone: 'lower', alphaMask: pantsMask(),
    });
    const skirtOutfit = layeredOutfit([
      { id: 'shell', mask: longCoatMask() },
      { id: 'down', mask: wideSleeveMask() },
      { id: 'tee', mask: irregularMask() },
    ], [skirt, shoesItem, bigBag]);
    const skirtBase = buildCollageLayout(stripMasks(skirtOutfit));
    const skirtLayout = buildCollageLayout(skirtOutfit);
    const skirtReport = expectDesignVisibility(skirtOutfit, skirtLayout, 'skirt replacement');
    const skirtIdx = skirtOutfit.findIndex((i) => i.id === 'skirt');
    const skirtRatio = linearOf(skirtLayout[skirtIdx]!) / linearOf(skirtBase[skirtIdx]!);
    const upperMedian = median([0, 1, 2].map((i) => linearOf(skirtLayout[i]!) / linearOf(skirtBase[i]!)));
    const target = Math.min(1, Math.max(0.58, upperMedian));
    expect(Math.abs(skirtRatio - target)).toBeLessThanOrEqual(0.06);
    expect(skirtLayout[skirtIdx]!.role).toBe('bottom');
    expect(skirtLayout[skirtIdx]!.w / skirtLayout[skirtIdx]!.h)
      .toBeCloseTo(skirtBase[skirtIdx]!.w / skirtBase[skirtIdx]!.h, 2);
    expect(skirtReport.result.byIndex.get(skirtIdx)!.visibility).toBeGreaterThanOrEqual(0.60 - 1e-6);
    expect(buildCollageLayout(skirtOutfit)).toEqual(skirtLayout);

    // Double-lower input order: reversed list must keep equal linked scales,
    // semantic z/front and upper-right leggings offset stable.
    const ordered = [linkedOuterPants, linkedLeggings, shoesItem, bigBag];
    const uppers = [
      item({ id: 'shell', category: 'tops', subcategory: 'hardshell', name: '硬壳', layerRole: 'shell', layerOrder: 0, alphaMask: longCoatMask() }),
      item({ id: 'down', category: 'tops', subcategory: 'down_jacket', name: '羽绒', layerRole: 'outer', layerOrder: 1, alphaMask: wideSleeveMask() }),
      item({ id: 'tee', category: 'tops', subcategory: 't_shirt', name: '内搭', layerRole: 'base', layerOrder: 2, alphaMask: irregularMask() }),
    ];
    const forwardItems = [...uppers, ...ordered];
    const reversedItems = [...ordered].reverse().concat([...uppers].reverse());
    for (const items of [forwardItems, reversedItems]) {
      const base = buildCollageLayout(stripMasks(items));
      const layout = buildCollageLayout(items);
      expectDesignVisibility(items, layout, 'double lower order stability');
      const byId = (id: string) => {
        const idx = items.findIndex((i) => i.id === id);
        return { idx, p: layout[idx]!, b: base[idx]! };
      };
      const pants = byId('pants');
      const leggings = byId('leggings');
      const bag = byId('bag');
      const pr = linearOf(pants.p) / linearOf(pants.b);
      const lr = linearOf(leggings.p) / linearOf(leggings.b);
      expect(Math.abs(pr - lr)).toBeLessThanOrEqual(0.03);
      expect(pants.p.z!).toBeGreaterThan(leggings.p.z!);
      expect(pants.p.x + pants.p.w / 2).toBeLessThan(leggings.p.x + leggings.p.w / 2);
      expect(pants.p.y + pants.p.h / 2).toBeGreaterThan(leggings.p.y + leggings.p.h / 2);
      expect(bag.p.w).toBeCloseTo(bag.b.w, 1);
      expect(bag.p.h).toBeCloseTo(bag.b.h, 1);
    }
  });

  it('keeps long dress aspect/role, shoes coordinated, and big bag scale/bounds intact', () => {
    const longDress = item({
      id: 'dress', category: 'one_piece', subcategory: 'maxi_dress', name: '及踝长裙',
      alphaMask: longCoatMask(),
    });
    const tote = item({
      id: 'bag', category: 'bags', subcategory: 'tote_bag', name: '超大托特包',
      measurements: { source: { kind: 'owner_measured' }, dimensionsCm: { bagWidth: 52, bagHeight: 40 } },
      imageWidth: 600, imageHeight: 500,
      alphaMask: bagMask(),
    });
    const outfit = layeredOutfit([
      { id: 'shell', mask: longCoatMask() },
      { id: 'down', mask: wideSleeveMask() },
      { id: 'tee', mask: irregularMask() },
    ], [longDress, shoesItem, tote]);
    const base = buildCollageLayout(stripMasks(outfit));
    const layout = buildCollageLayout(outfit);
    const report = expectDesignVisibility(outfit, layout, 'long dress + large bag');
    const metrics = evaluateCollageAesthetics(outfit, layout, {
      roles: layout.map((p) => p.role),
      orderedUpper: [0, 1, 2],
      orderedLower: [],
      onePieces: [3],
      bagIndices: [5],
      bagPlans: new Map([[5, { sizeClass: 'large', layoutMode: 'dedicated' }]]),
      basePlacements: base,
    }, report.result);
    const upperMedian = median([0, 1, 2].map((i) => linearOf(layout[i]!) / linearOf(base[i]!)));
    const target = Math.min(1, Math.max(0.58, upperMedian));
    const dressIdx = 3;
    const shoesIdx = 4;
    const dressRatio = linearOf(layout[dressIdx]!) / linearOf(base[dressIdx]!);
    expect(Math.abs(dressRatio - target)).toBeLessThanOrEqual(0.08);
    expect(dressRatio).toBeGreaterThanOrEqual(0.58);
    expect(layout[dressIdx]!.w / layout[dressIdx]!.h)
      .toBeCloseTo(base[dressIdx]!.w / base[dressIdx]!.h, 2);
    expect(layout[dressIdx]!.role).toBe('one_piece');
    expect(layout[dressIdx]!.h).toBeGreaterThan(layout[shoesIdx]!.h);
    expect(layout[dressIdx]!.z!).toBeGreaterThan(layout[0]!.z!);
    const shoeRatio = linearOf(layout[shoesIdx]!) / linearOf(base[shoesIdx]!);
    expect(shoeRatio).toBeLessThanOrEqual(1.02);
    expect(shoeRatio).toBeGreaterThanOrEqual(Math.max(0.72, target) - 0.08);
    expect(layout[5]!.w).toBeCloseTo(base[5]!.w, 1);
    expect(layout[5]!.h).toBeCloseTo(base[5]!.h, 1);
    for (const name of ['upper-dress', 'bag5-dress', 'shoes-lower']) {
      const gap = metrics.gaps.find((g) => g.name === name);
      expect(gap, `missing gap ${name}`).toBeDefined();
      expect(gap!.gapWidthFrac, `${name} gap`).toBeLessThanOrEqual(0.07);
    }
    expect(buildCollageLayout(outfit)).toEqual(layout);
  });
});
