import { describe, expect, it } from 'vitest';
import type { CollagePlacement, ImageForegroundBox, LayoutItem } from './collageLayout';
import { roleForCategory } from './collageLayout';
import type { AlphaMask } from './collageAlpha';
import { resolveNatural } from './collageNatural';
import { solveCollageScene, type ScenePlan } from './collageScene';

type MaskWithBox = AlphaMask & { box?: ImageForegroundBox };

const BOARD_W = 384;
const BOARD_H = 240;
const DEFAULT_FG: ImageForegroundBox = { x: 0.12, y: 0.08, w: 0.76, h: 0.84 };

function fillMaskInBox(box: ImageForegroundBox, size = 24): AlphaMask {
  const data = new Uint8Array(size * size);
  for (let gy = 0; gy < size; gy += 1) {
    const v = (gy + 0.5) / size;
    if (v < box.y || v > box.y + box.h) continue;
    for (let gx = 0; gx < size; gx += 1) {
      const u = (gx + 0.5) / size;
      if (u >= box.x && u <= box.x + box.w) data[gy * size + gx] = 1;
    }
  }
  return { size, data };
}

function makeItem(
  id: string,
  category: string,
  subcategory: string,
  name: string,
  extra: Partial<LayoutItem> = {},
): LayoutItem {
  const { foregroundBox, alphaMask, imageWidth, imageHeight, ...rest } = extra;
  const fg = foregroundBox ?? DEFAULT_FG;
  return {
    id,
    category,
    subcategory,
    name,
    foregroundBox: fg,
    imageWidth: imageWidth ?? 800,
    imageHeight: imageHeight ?? 1000,
    alphaMask: alphaMask ?? fillMaskInBox(fg, 24),
    ...rest,
  };
}

function measured(dimensionsCm: Record<string, number>) {
  return { source: { kind: 'owner_measured' as const }, dimensionsCm };
}

function makeBag(id: string, subcategory: string, name: string): LayoutItem {
  const fg: ImageForegroundBox = { x: 0.15, y: 0.1, w: 0.7, h: 0.8 };
  return makeItem(id, 'bags', subcategory, name, {
    measurements: measured({ bagWidth: 22, bagHeight: 16 }),
    bodyBox: { x: 0.2, y: 0.25, w: 0.6, h: 0.6 },
    foregroundBox: fg,
    imageWidth: 1000,
    imageHeight: 800,
  });
}

interface MaskInfo {
  size: number;
  data: ArrayLike<number>;
  box: ImageForegroundBox;
  points: Array<[number, number]>;
}

const maskCache = new WeakMap<LayoutItem, MaskInfo>();

function maskInfo(item: LayoutItem): MaskInfo {
  const cached = maskCache.get(item);
  if (cached) return cached;
  const raw = item.alphaMask as MaskWithBox | undefined;
  if (!raw) throw new Error('synthetic alpha mask missing');
  const box = raw.box ?? { x: 0, y: 0, w: 1, h: 1 };
  const points: Array<[number, number]> = [];
  for (let gy = 0; gy < raw.size; gy += 1) {
    for (let gx = 0; gx < raw.size; gx += 1) {
      if ((raw.data[gy * raw.size + gx] ?? 0) <= 0) continue;
      points.push([
        box.x + ((gx + 0.5) / raw.size) * box.w,
        box.y + ((gy + 0.5) / raw.size) * box.h,
      ]);
    }
  }
  const info: MaskInfo = { size: raw.size, data: raw.data, box, points };
  maskCache.set(item, info);
  return info;
}

interface ItemGeom {
  dw: number;
  dh: number;
  cx: number;
  cy: number;
  cos: number;
  sin: number;
  natural: ReturnType<typeof resolveNatural>;
}

function itemRole(item: LayoutItem) {
  return roleForCategory(item.category, item.subcategory);
}

function geomOf(item: LayoutItem, placement: CollagePlacement): ItemGeom {
  const natural = resolveNatural(item, itemRole(item));
  const fw = (placement.w / 100) * BOARD_W;
  const fh = (placement.h / 100) * BOARD_H;
  const dimsW = item.imageWidth ?? item.width;
  const dimsH = item.imageHeight ?? item.height;
  let dw = fw;
  let dh = fh;
  if (
    typeof dimsW === 'number' && typeof dimsH === 'number' &&
    Number.isFinite(dimsW) && Number.isFinite(dimsH) && dimsW > 0 && dimsH > 0
  ) {
    const k = Math.min(fw / dimsW, fh / dimsH);
    dw = dimsW * k;
    dh = dimsH * k;
  }
  const rad = (placement.rot * Math.PI) / 180;
  return {
    dw,
    dh,
    cx: ((placement.x + placement.w / 2) / 100) * BOARD_W,
    cy: ((placement.y + placement.h / 2) / 100) * BOARD_H,
    cos: Math.cos(rad),
    sin: Math.sin(rad),
    natural,
  };
}

function toBoard(g: ItemGeom, u: number, v: number): [number, number] {
  const lx = (u - 0.5) * g.dw;
  const ly = (v - 0.5) * g.dh;
  return [g.cx + g.cos * lx - g.sin * ly, g.cy + g.sin * lx + g.cos * ly];
}

function occupiedAt(item: LayoutItem, g: ItemGeom, bx: number, by: number): boolean {
  const info = maskInfo(item);
  const dx = bx - g.cx;
  const dy = by - g.cy;
  const u = 0.5 + (g.cos * dx + g.sin * dy) / g.dw;
  const v = 0.5 + (-g.sin * dx + g.cos * dy) / g.dh;
  if (u < info.box.x || u > info.box.x + info.box.w || v < info.box.y || v > info.box.y + info.box.h) {
    return false;
  }
  const gx = Math.min(info.size - 1, Math.max(0, Math.floor(((u - info.box.x) / info.box.w) * info.size)));
  const gy = Math.min(info.size - 1, Math.max(0, Math.floor(((v - info.box.y) / info.box.h) * info.size)));
  return (info.data[gy * info.size + gx] ?? 0) > 0;
}

function silhouetteArea(item: LayoutItem, placement: CollagePlacement): number {
  const info = maskInfo(item);
  const g = geomOf(item, placement);
  const cellArea = (info.box.w * info.box.h) / (info.size * info.size);
  return info.points.length * cellArea * g.natural.frameW * g.natural.frameH;
}

/** Same real alpha overlap convention as the scene evaluator: smaller body sampled into the other mask. */
function pairOverlap(
  aItem: LayoutItem,
  aPlacement: CollagePlacement,
  bItem: LayoutItem,
  bPlacement: CollagePlacement,
): number {
  const areaA = silhouetteArea(aItem, aPlacement);
  const areaB = silhouetteArea(bItem, bPlacement);
  const samplerIsA = areaA <= areaB;
  const samplerItem = samplerIsA ? aItem : bItem;
  const samplerP = samplerIsA ? aPlacement : bPlacement;
  const otherItem = samplerIsA ? bItem : aItem;
  const otherP = samplerIsA ? bPlacement : aPlacement;
  const samplerInfo = maskInfo(samplerItem);
  const gS = geomOf(samplerItem, samplerP);
  const gO = geomOf(otherItem, otherP);
  if (samplerInfo.points.length === 0) return 0;
  let hits = 0;
  for (const [u, v] of samplerInfo.points) {
    const [bx, by] = toBoard(gS, u, v);
    if (occupiedAt(otherItem, gO, bx, by)) hits += 1;
  }
  return hits / samplerInfo.points.length;
}

interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function fgBoundsOf(item: LayoutItem, placement: CollagePlacement): Bounds {
  const g = geomOf(item, placement);
  const fg = g.natural.foreground;
  const corners: Array<[number, number]> = [
    [fg.x, fg.y],
    [fg.x + fg.w, fg.y],
    [fg.x + fg.w, fg.y + fg.h],
    [fg.x, fg.y + fg.h],
  ];
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const [u, v] of corners) {
    const [bx, by] = toBoard(g, u, v);
    if (bx < left) left = bx;
    if (bx > right) right = bx;
    if (by < top) top = by;
    if (by > bottom) bottom = by;
  }
  return { left, top, right, bottom };
}

function fgCenterOf(item: LayoutItem, placement: CollagePlacement): [number, number] {
  const g = geomOf(item, placement);
  const fg = g.natural.foreground;
  return toBoard(g, fg.x + fg.w / 2, fg.y + fg.h / 2);
}

function unionBounds(list: readonly Bounds[]): Bounds {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const b of list) {
    if (b.left < left) left = b.left;
    if (b.right > right) right = b.right;
    if (b.top < top) top = b.top;
    if (b.bottom > bottom) bottom = b.bottom;
  }
  return { left, top, right, bottom };
}

function placementOf(plan: ScenePlan, items: readonly LayoutItem[], id: string): CollagePlacement {
  const index = items.findIndex((item) => item.id === id);
  expect(index, `missing item ${id}`).toBeGreaterThanOrEqual(0);
  for (const board of plan.boards) {
    for (const placement of board.placements) {
      if (placement.itemIndex === index) return placement;
    }
  }
  throw new Error(`missing placement for ${id}`);
}

function placementMap(plan: ScenePlan, items: readonly LayoutItem[]): Map<string, CollagePlacement> {
  const map = new Map<string, CollagePlacement>();
  for (const board of plan.boards) {
    for (const placement of board.placements) {
      const id = items[placement.itemIndex]!.id!;
      map.set(id, placement);
    }
  }
  return map;
}

function expectSingleScale(plan: ScenePlan, items: readonly LayoutItem[]): void {
  const scale = plan.scale;
  expect(scale).toBeDefined();
  for (const board of plan.boards) {
    for (const placement of board.placements) {
      const item = items[placement.itemIndex]!;
      const natural = resolveNatural(item, itemRole(item));
      expect((placement.w / 100) * BOARD_W).toBeCloseTo(natural.frameW * scale!, 8);
      expect((placement.h / 100) * BOARD_H).toBeCloseTo(natural.frameH * scale!, 8);
    }
  }
}

function expectNeutralCandidate(
  plan: ScenePlan,
  items: readonly LayoutItem[],
  candidateId: string,
  groupIds: readonly string[],
): { candidate: CollagePlacement; maxPair: number } {
  expect(plan.state, plan.reasons.join(',')).toBe('ready');
  expect(plan.boards[0]!.topology).toContain('wishlist-neutral');
  const candidate = placementOf(plan, items, candidateId);
  const candidateItem = items.find((item) => item.id === candidateId)!;
  const group = groupIds.map((id) => ({
    id,
    item: items.find((item) => item.id === id)!,
    placement: placementOf(plan, items, id),
  }));
  for (const peer of group) {
    expect(peer.item).toBeDefined();
  }
  const overlaps = group.map((peer) =>
    pairOverlap(candidateItem, candidate, peer.item, peer.placement),
  );
  const maxPair = Math.max(0, ...overlaps);
  expect(maxPair).toBeGreaterThan(0.04);
  expect(maxPair).toBeLessThanOrEqual(0.12 + 1e-6);
  const groupZ = group.map((peer) => peer.placement.z);
  expect(
    candidate.z > Math.max(...groupZ) || candidate.z < Math.min(...groupZ),
    'candidate must not be sandwiched inside the owned layer sequence',
  ).toBe(true);
  const groupBounds = unionBounds(
    group.map((peer) => fgBoundsOf(peer.item, peer.placement)),
  );
  const [cx, cy] = fgCenterOf(candidateItem, candidate);
  const outside =
    cx < groupBounds.left - 1e-3 ||
    cx > groupBounds.right + 1e-3 ||
    cy < groupBounds.top - 1e-3 ||
    cy > groupBounds.bottom + 1e-3;
  expect(outside, 'candidate should sit at the outer edge of the owned group').toBe(true);
  return { candidate, maxPair };
}

function expectOwnedGroupOverlap(
  plan: ScenePlan,
  items: readonly LayoutItem[],
  groupIds: readonly string[],
): number {
  let best = 0;
  for (let i = 0; i < groupIds.length; i += 1) {
    for (let j = i + 1; j < groupIds.length; j += 1) {
      const a = groupIds[i]!;
      const b = groupIds[j]!;
      const itemA = items.find((item) => item.id === a)!;
      const itemB = items.find((item) => item.id === b)!;
      const pA = placementOf(plan, items, a);
      const pB = placementOf(plan, items, b);
      best = Math.max(best, pairOverlap(itemA, pA, itemB, pB));
    }
  }
  expect(best).toBeGreaterThanOrEqual(0.06 - 1e-6);
  return best;
}

describe('P05 wishlist neutral juxtaposition', () => {
  it('keeps multi-upper owned layer order and z, placing the candidate outside the group', () => {
    const items: LayoutItem[] = [
      makeItem('owned/coat', 'tops', 'down_jacket', '羽绒外套', { layerOrder: 3 }),
      makeItem('owned/tee', 'tops', 't_shirt', '内搭T恤', { layerOrder: 1 }),
      makeItem('wishlist/top', 'tops', 'shirt', '种草衬衫'),
      makeItem('owned/pants', 'pants', 'jeans', '长裤'),
      makeItem('owned/shoes', 'shoes', 'sneakers', '运动鞋', { imageWidth: 1200, imageHeight: 600 }),
    ];
    const snapshot = JSON.stringify(items);
    const candidateBefore = resolveNatural(items[2]!, itemRole(items[2]!));
    const plan = solveCollageScene(items);
    expect(JSON.stringify(items)).toBe(snapshot);
    expect(resolveNatural(items[2]!, itemRole(items[2]!))).toEqual(candidateBefore);

    expect(plan.boards).toHaveLength(1);
    const { candidate } = expectNeutralCandidate(plan, items, 'wishlist/top', ['owned/tee', 'owned/coat']);
    const tee = placementOf(plan, items, 'owned/tee');
    const coat = placementOf(plan, items, 'owned/coat');
    // Explicit owned layerOrder wins over category semantics (tee order 1 < coat order 3).
    expect(tee.z).toBeLessThan(coat.z);
    expect(candidate.z).toBeGreaterThan(coat.z);
    expectOwnedGroupOverlap(plan, items, ['owned/tee', 'owned/coat']);
    expectSingleScale(plan, items);
    expect(plan.audit.estimatedMasks).not.toContain('wishlist/top');

    const baselineItems = items.filter((item) => item.id !== 'wishlist/top');
    const baseline = solveCollageScene(baselineItems);
    const baselineOrder = baselineItems
      .filter((item) => item.id !== undefined)
      .map((item) => ({
        id: item.id!,
        z: placementOf(baseline, baselineItems, item.id!).z,
      }))
      .sort((a, b) => a.z - b.z)
      .map((entry) => entry.id);
    const withCandidateOrder = baselineItems
      .map((item) => ({
        id: item.id!,
        z: placementOf(plan, items, item.id!).z,
      }))
      .sort((a, b) => a.z - b.z)
      .map((entry) => entry.id);
    expect(withCandidateOrder).toEqual(baselineOrder);
  });

  it('handles same-category upper garments with explicit order shuffled around a candidate', () => {
    const items: LayoutItem[] = [
      makeItem('owned/a', 'tops', 't_shirt', '同款A', { layerOrder: 2 }),
      makeItem('owned/b', 'tops', 't_shirt', '同款B', { layerOrder: 1 }),
      makeItem('wishlist/c', 'tops', 'shirt', '种草衬衫'),
    ];
    const plan = solveCollageScene(items);
    const { candidate } = expectNeutralCandidate(plan, items, 'wishlist/c', ['owned/b', 'owned/a']);
    const a = placementOf(plan, items, 'owned/a');
    const b = placementOf(plan, items, 'owned/b');
    expect(b.z).toBeLessThan(a.z);
    expect(candidate.z).toBeGreaterThan(a.z);
    expectOwnedGroupOverlap(plan, items, ['owned/b', 'owned/a']);

    const reversed = [...items].reverse();
    const shuffled = [items[2]!, items[0]!, items[1]!];
    const baseMap = placementMap(plan, items);
    for (const variant of [reversed, shuffled]) {
      const variantPlan = solveCollageScene(variant);
      expect(variantPlan.boards[0]!.topology).toBe(plan.boards[0]!.topology);
      expect(variantPlan.scale!).toBeCloseTo(plan.scale!, 10);
      const variantMap = placementMap(variantPlan, variant);
      for (const item of items) {
        const aP = baseMap.get(item.id!)!;
        const bP = variantMap.get(item.id!)!;
        expect(bP.x).toBeCloseTo(aP.x, 8);
        expect(bP.y).toBeCloseTo(aP.y, 8);
        expect(bP.w).toBeCloseTo(aP.w, 8);
        expect(bP.h).toBeCloseTo(aP.h, 8);
        expect(bP.rot).toBe(aP.rot);
        expect(bP.z).toBe(aP.z);
      }
    }
  });

  it('handles double lowers with explicit layer order and a candidate bottom', () => {
    const items: LayoutItem[] = [
      makeItem('owned/jeans', 'pants', 'jeans', '牛仔长裤', { layerOrder: 1 }),
      makeItem('owned/leggings', 'pants', 'leggings', '打底裤', { layerOrder: 0 }),
      makeItem('wishlist/skirt', 'skirts', 'a_line_skirt', '种草半裙'),
    ];
    const plan = solveCollageScene(items);
    const { candidate } = expectNeutralCandidate(plan, items, 'wishlist/skirt', ['owned/leggings', 'owned/jeans']);
    const jeans = placementOf(plan, items, 'owned/jeans');
    const leggings = placementOf(plan, items, 'owned/leggings');
    // Explicit lower order 0 (leggings) is outer/front in front of jeans order 1.
    expect(leggings.z).toBeGreaterThan(jeans.z);
    expect(candidate.z).toBeGreaterThan(leggings.z);
    expectOwnedGroupOverlap(plan, items, ['owned/leggings', 'owned/jeans']);
    expectSingleScale(plan, items);
  });

  it('separates wishlist and owned sources with identical names and keeps owned/wishlist out of candidates', () => {
    const ownedShared = makeItem('owned/shared', 'tops', 'shirt', '同名衬衫');
    const ownedFake = makeItem('owned/wishlist/shared', 'tops', 't_shirt', '同名衬衫');
    const ownedOnly = [ownedShared, ownedFake];
    const ownedPlan = solveCollageScene(ownedOnly);
    expect(ownedPlan.boards[0]!.topology).not.toContain('wishlist-neutral');
    const pShared = placementOf(ownedPlan, ownedOnly, 'owned/shared');
    const pFake = placementOf(ownedPlan, ownedOnly, 'owned/wishlist/shared');
    expect(pShared.z).toBeLessThan(pFake.z);
    expectOwnedGroupOverlap(ownedPlan, ownedOnly, ['owned/shared', 'owned/wishlist/shared']);

    const candidate = makeItem('wishlist/shared', 'tops', 'shirt', '同名衬衫');
    const items = [...ownedOnly, candidate];
    const plan = solveCollageScene(items);
    const { candidate: candidatePlacement } = expectNeutralCandidate(
      plan,
      items,
      'wishlist/shared',
      ['owned/shared', 'owned/wishlist/shared'],
    );
    const withShared = placementOf(plan, items, 'owned/shared');
    const withFake = placementOf(plan, items, 'owned/wishlist/shared');
    expect(withShared.z).toBeLessThan(withFake.z);
    expect(candidatePlacement.z).toBeGreaterThan(withFake.z);
    expectOwnedGroupOverlap(plan, items, ['owned/shared', 'owned/wishlist/shared']);
  });

  it('handles a single owned peer in the same zone for both upper and lower candidates', () => {
    const upperItems: LayoutItem[] = [
      makeItem('owned/coat', 'tops', 'down_jacket', '羽绒外套'),
      makeItem('owned/pants', 'pants', 'jeans', '长裤'),
      makeItem('owned/shoes', 'shoes', 'sneakers', '运动鞋', { imageWidth: 1200, imageHeight: 600 }),
      makeItem('wishlist/top', 'tops', 'shirt', '种草衬衫'),
    ];
    const upperPlan = solveCollageScene(upperItems);
    expectNeutralCandidate(upperPlan, upperItems, 'wishlist/top', ['owned/coat']);

    const lowerItems: LayoutItem[] = [
      makeItem('owned/coat', 'tops', 'down_jacket', '羽绒外套'),
      makeItem('owned/jeans', 'pants', 'jeans', '长裤'),
      makeItem('owned/shoes', 'shoes', 'sneakers', '运动鞋', { imageWidth: 1200, imageHeight: 600 }),
      makeItem('wishlist/skirt', 'skirts', 'a_line_skirt', '种草半裙'),
    ];
    const lowerPlan = solveCollageScene(lowerItems);
    expectNeutralCandidate(lowerPlan, lowerItems, 'wishlist/skirt', ['owned/jeans']);
  });

  it('leaves wishlist bags, shoes and accessories on their normal layout paths', () => {
    const outfit = [
      makeItem('owned/coat', 'tops', 'down_jacket', '羽绒外套'),
      makeItem('owned/tee', 'tops', 't_shirt', '内搭T恤'),
      makeItem('owned/pants', 'pants', 'jeans', '长裤'),
      makeItem('owned/shoes', 'shoes', 'sneakers', '运动鞋', { imageWidth: 1200, imageHeight: 600 }),
    ];
    const bagItems = [...outfit, makeBag('wishlist/bag', 'crossbody_bag', '种草小包')];
    const bagPlan = solveCollageScene(bagItems);
    expect(bagPlan.boards[0]!.topology).not.toContain('wishlist-neutral');
    const bag = placementOf(bagPlan, bagItems, 'wishlist/bag');
    expect(bag.role).toBe('bag');
    expect(bag.z).toBeGreaterThan(placementOf(bagPlan, bagItems, 'owned/shoes').z);

    const shoeItems = [
      makeItem('owned/pants', 'pants', 'jeans', '长裤'),
      makeItem('wishlist/shoes', 'shoes', 'sneakers', '种草运动鞋', { imageWidth: 1200, imageHeight: 600 }),
    ];
    const shoePlan = solveCollageScene(shoeItems);
    expect(shoePlan.boards[0]!.topology).not.toContain('wishlist-neutral');
    const shoes = placementOf(shoePlan, shoeItems, 'wishlist/shoes');
    expect(shoes.role).toBe('shoes');
    expect(shoes.z).toBeGreaterThan(placementOf(shoePlan, shoeItems, 'owned/pants').z);

    const accItems = [
      makeItem('owned/coat', 'tops', 'down_jacket', '羽绒外套'),
      makeItem('wishlist/watch', 'accessories', 'watch', '种草手表'),
    ];
    const accPlan = solveCollageScene(accItems);
    expect(accPlan.boards[0]!.topology).not.toContain('wishlist-neutral');
    const watch = placementOf(accPlan, accItems, 'wishlist/watch');
    expect(watch.role).toBe('accessory');
    expect(watch.z).toBeGreaterThan(placementOf(accPlan, accItems, 'owned/coat').z);

    const loneBagItems = [makeBag('wishlist/bag', 'crossbody_bag', '种草小包')];
    const loneBagPlan = solveCollageScene(loneBagItems);
    expect(loneBagPlan.boards[0]!.topology).toContain('freestanding-pack');
    expect(loneBagPlan.boards[0]!.topology).not.toContain('wishlist-neutral');
    expect(placementOf(loneBagPlan, loneBagItems, 'wishlist/bag').role).toBe('bag');
  });

  it('keeps owned-only compositions deterministic and ignores fake wishlist prefixes under owned/', () => {
    const items: LayoutItem[] = [
      makeItem('owned/wishlist/coat', 'tops', 'down_jacket', '羽绒外套'),
      makeItem('owned/tee', 'tops', 't_shirt', '内搭T恤'),
      makeItem('owned/pants', 'pants', 'jeans', '长裤'),
      makeItem('owned/shoes', 'shoes', 'sneakers', '运动鞋', { imageWidth: 1200, imageHeight: 600 }),
    ];
    const snapshot = JSON.stringify(items);
    const base = solveCollageScene(items);
    expect(JSON.stringify(items)).toBe(snapshot);
    expect(base.boards[0]!.topology).not.toContain('wishlist-neutral');
    expect(base.state, base.reasons.join(',')).toBe('ready');
    expectOwnedGroupOverlap(base, items, ['owned/wishlist/coat', 'owned/tee']);
    expectSingleScale(base, items);

    const shuffled = [...items].reverse();
    const variant = solveCollageScene(shuffled);
    expect(variant.boards[0]!.topology).toBe(base.boards[0]!.topology);
    expect(variant.scale!).toBeCloseTo(base.scale!, 10);
    const baseMap = placementMap(base, items);
    const variantMap = placementMap(variant, shuffled);
    for (const item of items) {
      const a = baseMap.get(item.id!)!;
      const b = variantMap.get(item.id!)!;
      expect(b.x).toBeCloseTo(a.x, 8);
      expect(b.y).toBeCloseTo(a.y, 8);
      expect(b.w).toBeCloseTo(a.w, 8);
      expect(b.h).toBeCloseTo(a.h, 8);
      expect(b.rot).toBe(a.rot);
      expect(b.z).toBe(a.z);
    }
  });
});
