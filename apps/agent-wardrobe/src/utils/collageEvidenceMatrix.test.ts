import { describe, expect, it } from 'vitest';
import type { OutfitLayoutMember, PlanEntry } from '../contract';
import {
  estimateBagBodyBoxFromAlpha,
  parseExplicitCapacityLiters,
  resolveBagLayout,
  type BagLayoutItem,
} from './bagLayout';
import type { LayoutItem } from './collageLayout';
import {
  orderLayers,
  resolveNatural,
  type NaturalAxis,
  type NaturalBagMode,
} from './collageNatural';
import { buildOwnedCollageMembers } from './collageMembers';
import { buildOutfitImagePrompt, buildPlanOutfitImagePrompt } from './prompts';
import {
  buildDraftAdoptArgs,
  createTodayDraft,
  replaceDraftItem,
  restoreDraft,
} from './todayDraft';

const ownerMeasurements = (dimensionsCm: Record<string, number>) => ({
  source: { kind: 'owner_measured' as const },
  dimensionsCm,
});

const bag = (
  subcategory: string,
  name?: string,
  extra: Partial<LayoutItem> = {},
): LayoutItem => ({
  category: 'bags',
  subcategory,
  ...(name !== undefined ? { name } : {}),
  ...extra,
});

const makeLayer = (
  id: string,
  category: string,
  subcategory: string,
  name: string,
  extra: Partial<LayoutItem> = {},
): LayoutItem => ({ id, category, subcategory, name, ...extra });

const layerIds = (items: readonly LayoutItem[], order: readonly number[]) =>
  order.map((index) => items[index]!.id);

describe('B04 bag capacity interpolation matrix', () => {
  // Liter capacity is a style prior (E3). Only a comparable partial physical axis is E2.
  const CAPACITIES = [6, 12, 12.1, 18, 20, 22, 24, 24.5, 25, 30, 50] as const;
  type CapacityFamily = {
    label: string;
    subcategory: string;
    baseName: string;
    axis: NaturalAxis;
    values: readonly number[];
    mode: (liters: number) => NaturalBagMode;
  };
  const FAMILIES: readonly CapacityFamily[] = [
    {
      label: 'commuter', subcategory: 'backpack', baseName: '日用通勤双肩包', axis: 'height',
      values: [62, 76, 76.27, 92, 94.67, 97.33, 100, 100.5, 101, 106, 130.67],
      mode: (c) => (c <= 12 ? 'accessory' : c >= 30 ? 'dedicated' : 'adaptive'),
    },
    {
      label: 'outdoor', subcategory: 'hiking_backpack', baseName: '高瘦户外登山包', axis: 'height',
      values: [61.82, 76, 76.43, 101.5, 110, 114, 118, 118.5, 119, 134, 150],
      mode: (c) => (c <= 12 ? 'accessory' : c >= 20 ? 'dedicated' : 'adaptive'),
    },
    {
      label: 'travelH', subcategory: 'duffel_bag', baseName: '横版旅行驮包', axis: 'width',
      values: [61.82, 76, 76.49, 105.25, 115, 116.4, 117.8, 118.15, 118.5, 122, 132],
      mode: (c) => (c <= 12 ? 'accessory' : c >= 20 ? 'dedicated' : 'adaptive'),
    },
    {
      label: 'travelV', subcategory: 'duffel_bag', baseName: '竖版旅行包', axis: 'height',
      values: [61.82, 76, 76.34, 96.25, 103, 104.8, 106.6, 107.05, 107.5, 112, 136],
      mode: (c) => (c <= 12 ? 'accessory' : c >= 20 ? 'dedicated' : 'adaptive'),
    },
    {
      label: 'tote', subcategory: 'tote_bag', baseName: '托特包', axis: 'width',
      values: [62, 76, 76.2, 88, 92, 96, 100, 101, 102, 109, 134],
      mode: (c) => (c <= 12 ? 'accessory' : c >= 25 ? 'dedicated' : 'adaptive'),
    },
  ];

  it('interpolates hand-computed knot segments from name or notes and applies family modes', () => {
    for (const family of FAMILIES) {
      const references: number[] = [];
      CAPACITIES.forEach((liters, index) => {
        const fromName = index % 2 === 0;
        const item = bag(
          family.subcategory,
          fromName ? `${family.baseName} ${liters}L` : family.baseName,
          fromName ? {} : { notes: `容量 ${liters}L` },
        );
        const natural = resolveNatural(item, 'bag');
        expect(natural.axis, `${family.label} ${liters}L axis`).toBe(family.axis);
        expect(
          Math.abs(natural.reference - family.values[index]!),
          `${family.label} ${liters}L reference`,
        ).toBeLessThanOrEqual(0.01);
        expect(natural.bagMode, `${family.label} ${liters}L mode`).toBe(family.mode(liters));
        expect(natural.source, `${family.label} ${liters}L source`).toBe('E3');
        expect(natural.flags).not.toContain('capacity-unverified');
        expect(natural.flags).not.toContain('capacity-outside-calibration');
        references.push(natural.reference);
      });
      for (let i = 1; i < references.length; i += 1) {
        expect(references[i]!, `${family.label} must stay strictly monotonic`).toBeGreaterThan(
          references[i - 1]!,
        );
      }
    }
  });
});

describe('B05 ambiguous capacity evidence', () => {
  const PARSE_CASES: Array<
    [Pick<BagLayoutItem, 'name' | 'notes' | 'measurements'>, number | undefined]
  > = [
    [{ name: 'Mini 双肩包', notes: '容量 30L' }, 30],
    [{ name: '型号 X24L 登山包' }, undefined],
    [{ name: '通勤双肩包 尺码 L' }, undefined],
    [{ name: '户外登山包 20–30 L' }, undefined],
    [{ notes: '内胆容量 5L，总容量 30L' }, 30],
    [{ notes: '总容量 30L，附 5L 内胆' }, 30],
    [{ notes: '内胆容量 5L' }, undefined],
    [{ name: '双肩包 18L', notes: '容量 24L' }, undefined],
    [{ notes: '净容量 22L，主容量 26L' }, undefined],
    [{ notes: '尺寸 34×28×12 cm' }, undefined],
    [{ measurements: ownerMeasurements({ bagWidth: 34, bagHeight: 28, bagDepth: 12 }) }, undefined],
  ];

  it('parses only the unambiguous main capacity and never substitutes a liner or conflict', () => {
    for (const [input, expected] of PARSE_CASES) {
      expect(parseExplicitCapacityLiters(input)).toBe(expected);
    }
  });

  it('resolves explicit 30L over Mini cue, keeps liners separate, and downgrades unreliable capacity', () => {
    const mini30 = resolveNatural(
      bag('backpack', 'Mini 双肩包', { notes: '容量 30L' }),
      'bag',
    );
    expect(mini30).toMatchObject({ axis: 'height', reference: 106, source: 'E3', bagMode: 'dedicated' });
    expect(mini30.flags).not.toContain('capacity-unverified');

    const linerWithTotal = resolveNatural(
      bag('backpack', '多隔层双肩包', { notes: '内胆容量 5L，总容量 30L' }),
      'bag',
    );
    expect(linerWithTotal).toMatchObject({ axis: 'height', reference: 106, source: 'E3', bagMode: 'dedicated' });
    expect(linerWithTotal.flags).not.toContain('capacity-unverified');

    const linerOnly = resolveNatural(
      bag('tote_bag', '托特包', { notes: '内胆容量 5L' }),
      'bag',
    );
    expect(linerOnly).toMatchObject({ axis: 'width', reference: 90, source: 'E4', bagMode: 'adaptive' });
    expect(linerOnly.flags).toContain('capacity-unverified');

    const range = resolveNatural(bag('hiking_backpack', '户外登山包 20–30 L'), 'bag');
    expect(range).toMatchObject({ axis: 'height', reference: 114, source: 'E4', bagMode: 'dedicated' });
    expect(range.flags).toContain('capacity-unverified');

    const conflict = resolveNatural(
      bag('backpack', '双肩包 18L', { notes: '容量 24L' }),
      'bag',
    );
    expect(conflict).toMatchObject({ axis: 'height', reference: 96, source: 'E4', bagMode: 'adaptive' });
    expect(conflict.flags).toContain('capacity-unverified');
  });

  it('does not convert dimensions or depth into liters', () => {
    const dims = ownerMeasurements({ bagWidth: 34, bagHeight: 28, bagDepth: 12 });
    expect(parseExplicitCapacityLiters({ measurements: dims })).toBeUndefined();
    const layout = resolveBagLayout({ category: 'bags', subcategory: 'tote_bag', measurements: dims });
    expect(layout.capacityLiters).toBeUndefined();
    expect(layout.sizeCm).toEqual({ width: 34, height: 28, depth: 12 });
    const natural = resolveNatural(bag('tote_bag', '托特包', { measurements: dims }), 'bag');
    expect(natural).toMatchObject({ axis: 'width', reference: 68, source: 'E1', bagMode: 'adaptive' });
    expect(natural.flags).not.toContain('capacity-unverified');
    expect(natural.flags).not.toContain('capacity-outside-calibration');
  });
});

describe('B06 bag body scale, holes, straps and reliable evidence', () => {
  function paintAlpha(
    rgba: Uint8ClampedArray,
    width: number,
    rect: { x: number; y: number; w: number; h: number },
    alpha: number,
  ) {
    for (let y = rect.y; y < rect.y + rect.h; y += 1) {
      for (let x = rect.x; x < rect.x + rect.w; x += 1) {
        rgba[(y * width + x) * 4 + 3] = alpha;
      }
    }
  }
  function syntheticBagAlpha(withHole: boolean, strapHeight: number): Uint8ClampedArray {
    const width = 100;
    const height = 140;
    const rgba = new Uint8ClampedArray(width * height * 4);
    paintAlpha(rgba, width, { x: 45, y: 40 - strapHeight, w: 10, h: strapHeight }, 255);
    paintAlpha(rgba, width, { x: 20, y: 40, w: 60, h: 80 }, 255);
    if (withHole) paintAlpha(rgba, width, { x: 40, y: 60, w: 20, h: 20 }, 0);
    return rgba;
  }

  it('keeps the same bag body box across strap lengths and interior alpha holes', () => {
    for (const [withHole, strapHeight] of [[false, 12], [true, 12], [true, 38]] as const) {
      const box = estimateBagBodyBoxFromAlpha(syntheticBagAlpha(withHole, strapHeight), 100, 140);
      expect(box).toBeDefined();
      expect(box!.x).toBeCloseTo(0.2, 6);
      expect(box!.y).toBeCloseTo(40 / 140, 6);
      expect(box!.w).toBeCloseTo(0.6, 6);
      expect(box!.h).toBeCloseTo(80 / 140, 6);
    }
  });

  it('keeps natural body scale and full-frame aspect when only strap length changes', () => {
    const shortStrap = bag('tote_bag', '托特包', {
      measurements: ownerMeasurements({ bagWidth: 36, bagHeight: 30 }),
      foregroundBox: { x: 0.2, y: 0.4, w: 0.6, h: 0.6 },
      bodyBox: { x: 0.2, y: 0.5, w: 0.6, h: 0.5 },
      imageWidth: 600,
      imageHeight: 600,
    });
    const longStrap = bag('tote_bag', '托特包', {
      measurements: ownerMeasurements({ bagWidth: 36, bagHeight: 30 }),
      foregroundBox: { x: 0.2, y: 0.1875, w: 0.6, h: 0.75 },
      bodyBox: { x: 0.2, y: 0.5625, w: 0.6, h: 0.375 },
      imageWidth: 600,
      imageHeight: 800,
    });
    const a = resolveNatural(shortStrap, 'bag');
    const b = resolveNatural(longStrap, 'bag');
    expect(a).toMatchObject({ axis: 'width', reference: 72, source: 'E1', bagMode: 'adaptive', flags: [] });
    expect(b).toMatchObject({ axis: 'width', reference: 72, source: 'E1', bagMode: 'adaptive', flags: [] });
    expect(a.foreground).toEqual({ x: 0.2, y: 0.4, w: 0.6, h: 0.6 });
    expect(b.foreground).toEqual({ x: 0.2, y: 0.1875, w: 0.6, h: 0.75 });
    for (const [natural, imageW, imageH] of [[a, 600, 600], [b, 600, 800]] as const) {
      expect(natural.frameW / natural.frameH).toBeCloseTo(imageW / imageH, 8);
      expect(natural.frameW / imageW).toBeCloseTo(0.2, 8);
      expect(natural.frameH / imageH).toBeCloseTo(0.2, 8);
      expect(natural.frameW * natural.body.w).toBeCloseTo(72, 8);
      expect(natural.frameH * natural.body.h).toBeCloseTo(60, 8);
    }
  });

  it('falls back to the complete foreground outline when bodyBox escapes it', () => {
    const natural = resolveNatural(
      bag('tote_bag', '托特包', {
        measurements: ownerMeasurements({ bagWidth: 36, bagHeight: 30 }),
        foregroundBox: { x: 0.2, y: 0.25, w: 0.6, h: 0.5 },
        bodyBox: { x: 0.1, y: 0.25, w: 0.6, h: 0.5 },
        imageWidth: 600,
        imageHeight: 600,
      }),
      'bag',
    );
    expect(natural.body).toEqual(natural.foreground);
    expect(natural.flags).toContain('body-fallback');
    expect(natural.reference).toBe(72);
  });

  it('only upgrades side-view, roll-top or handle cues with reliable body evidence', () => {
    for (const notes of ['侧面展示', '卷口', '含提手']) {
      const bare = resolveNatural(bag('backpack', '双肩包', { notes }), 'bag');
      expect(bare).toMatchObject({ axis: 'height', reference: 96, source: 'E4', bagMode: 'adaptive' });
      expect(bare.flags).not.toContain('height-includes-handle');
      expect(bare.flags).not.toContain('width-includes-projection');
    }

    const sideReliable = resolveNatural(
      bag('backpack', '双肩包', {
        measurements: ownerMeasurements({ bagWidth: 28, bagHeight: 42, bagDepth: 14 }),
        foregroundBox: { x: 0.1, y: 0.15, w: 0.8, h: 0.7 },
        bodyBox: { x: 0.2, y: 0.2, w: 0.6, h: 0.56 },
        imageWidth: 600,
        imageHeight: 800,
      }),
      'bag',
    );
    expect(sideReliable).toMatchObject({ axis: 'height', reference: 84, source: 'E1', bagMode: 'adaptive' });
    expect(sideReliable.flags).toEqual(['axis-conflict', 'width-includes-projection']);

    const sideDepthTooSmall = resolveNatural(
      bag('backpack', '双肩包', {
        measurements: ownerMeasurements({ bagWidth: 28, bagHeight: 42, bagDepth: 2 }),
        foregroundBox: { x: 0.1, y: 0.15, w: 0.8, h: 0.7 },
        bodyBox: { x: 0.2, y: 0.2, w: 0.6, h: 0.56 },
        imageWidth: 600,
        imageHeight: 800,
      }),
      'bag',
    );
    expect(sideDepthTooSmall).toMatchObject({ reference: 96, source: 'E4', bagMode: 'adaptive' });
    expect(sideDepthTooSmall.flags).toEqual(expect.arrayContaining(['axis-conflict', 'downgraded']));
    expect(sideDepthTooSmall.flags).not.toContain('width-includes-projection');

    const sideWithoutBody = resolveNatural(
      bag('backpack', '双肩包', {
        measurements: ownerMeasurements({ bagWidth: 28, bagHeight: 42, bagDepth: 14 }),
        foregroundBox: { x: 0.1, y: 0.15, w: 0.8, h: 0.7 },
        imageWidth: 600,
        imageHeight: 800,
      }),
      'bag',
    );
    expect(sideWithoutBody).toMatchObject({ reference: 96, source: 'E4', bagMode: 'adaptive' });
    expect(sideWithoutBody.flags).toEqual(
      expect.arrayContaining(['axis-conflict', 'downgraded', 'body-fallback']),
    );
    expect(sideWithoutBody.flags).not.toContain('width-includes-projection');

    const handleReliable = resolveNatural(
      bag('backpack', '双肩包', {
        notes: '含提手',
        measurements: ownerMeasurements({ bagWidth: 28, bagHeight: 48 }),
        foregroundBox: { x: 0.1, y: 0.05, w: 0.8, h: 0.9 },
        bodyBox: { x: 0.15, y: 0.25, w: 0.7, h: 0.5 },
        imageWidth: 600,
        imageHeight: 800,
      }),
      'bag',
    );
    expect(handleReliable).toMatchObject({ axis: 'height', source: 'E2', bagMode: 'accessory' });
    expect(handleReliable.reference).toBeCloseTo(48 * (0.5 / 0.9) * 2, 6);
    expect(handleReliable.flags).toEqual(['height-includes-handle']);
  });
});

describe('B08 bare bag category defaults without size, capacity or outline', () => {
  it('keeps category-default axes and lengths for daypack, hiking, tote, clutch and other_bags', () => {
    const defaults: Array<[string, NaturalAxis, number, NaturalBagMode]> = [
      ['daypack', 'height', 96, 'adaptive'],
      ['hiking_backpack', 'height', 114, 'dedicated'],
      ['tote_bag', 'width', 90, 'adaptive'],
      ['clutch', 'width', 60, 'accessory'],
      ['other_bags', 'width', 84, 'adaptive'],
    ];
    for (const [subcategory, axis, reference, bagMode] of defaults) {
      const natural = resolveNatural({ category: 'bags', subcategory }, 'bag');
      expect(natural, subcategory).toMatchObject({ axis, reference, source: 'E4', bagMode });
      expect(natural.flags).toEqual(
        expect.arrayContaining(['unknown-foreground', 'unknown-dimensions', 'body-missing']),
      );
    }
  });
});

describe('L01-L04 layer order, swap cleanup and plan/outfit isolation', () => {
  it('L01 honors reversed explicit layer order, identical down roles and two mid layers', () => {
    const reversed = [
      makeLayer('rev-coat', 'tops', 'down_jacket', '羽绒服', { layerOrder: 9 }),
      makeLayer('rev-knit', 'tops', 'cardigan', '开衫', { layerOrder: 4 }),
      makeLayer('rev-tee', 'tops', 't_shirt', 'T恤', { layerOrder: 0 }),
    ];
    expect(layerIds(reversed, orderLayers(reversed, 'upper'))).toEqual(['rev-tee', 'rev-knit', 'rev-coat']);

    const downRoles = [
      makeLayer('down-in', 'tops', 'down_jacket', '羽绒服', { layerRole: 'base' }),
      makeLayer('down-out', 'tops', 'down_jacket', '羽绒服', { layerRole: 'outer' }),
      makeLayer('down-mid', 'tops', 'down_jacket', '羽绒服', { layerRole: 'mid' }),
    ];
    expect(layerIds(downRoles, orderLayers(downRoles, 'upper'))).toEqual(['down-out', 'down-mid', 'down-in']);

    const downNumbered = [
      makeLayer('num-out', 'tops', 'down_jacket', '羽绒服', { layerRole: 'outer', layerOrder: 2 }),
      makeLayer('num-mid', 'tops', 'down_jacket', '羽绒服', { layerRole: 'mid', layerOrder: 1 }),
      makeLayer('num-base', 'tops', 'down_jacket', '羽绒服', { layerRole: 'base', layerOrder: 0 }),
    ];
    expect(layerIds(downNumbered, orderLayers(downNumbered, 'upper'))).toEqual(['num-base', 'num-mid', 'num-out']);

    const twoMids = [
      makeLayer('mid-b', 'tops', 'down_jacket', '羽绒服', { layerRole: 'mid', layerOrder: 2 }),
      makeLayer('mid-a', 'tops', 'down_jacket', '羽绒服', { layerRole: 'mid', layerOrder: 2 }),
      makeLayer('shared-outer', 'tops', 'down_jacket', '羽绒服', { layerRole: 'outer', layerOrder: 2 }),
    ];
    expect(layerIds(twoMids, orderLayers(twoMids, 'upper'))).toEqual(['shared-outer', 'mid-a', 'mid-b']);

    const lowers = [
      makeLayer('low-skirt', 'skirts', 'a_line_skirt', '半身裙', { layerOrder: 2 }),
      makeLayer('low-leggings', 'pants', 'leggings', '打底裤', { layerOrder: 0 }),
      makeLayer('low-jeans', 'pants', 'jeans', '长裤', { layerOrder: 1 }),
    ];
    expect(layerIds(lowers, orderLayers(lowers, 'lower'))).toEqual(['low-leggings', 'low-jeans', 'low-skirt']);
  });

  it('L02 is shuffle-stable, orders sparse 0/2 and ignores out-of-range layer numbers', () => {
    const sparse = [
      makeLayer('sp-coat', 'tops', 'down_jacket', '羽绒服', { layerOrder: 0 }),
      makeLayer('sp-tee', 'tops', 't_shirt', 'T恤', { layerOrder: 2 }),
      makeLayer('sp-knit', 'tops', 'cardigan', '开衫'),
    ];
    const expected = ['sp-coat', 'sp-knit', 'sp-tee'];
    expect(layerIds(sparse, orderLayers(sparse, 'upper'))).toEqual(expected);
    for (const permutation of [[0, 2, 1], [1, 0, 2], [2, 1, 0]]) {
      const shuffled = permutation.map((index) => sparse[index]!);
      expect(layerIds(shuffled, orderLayers(shuffled, 'upper'))).toEqual(expected);
    }
    const flipped = [
      makeLayer('flip-tee', 'tops', 't_shirt', 'T恤', { layerOrder: 0 }),
      makeLayer('flip-coat', 'tops', 'down_jacket', '羽绒服', { layerOrder: 2 }),
    ];
    expect(layerIds(flipped, orderLayers(flipped, 'upper'))).toEqual(['flip-tee', 'flip-coat']);

    const invalid = [
      makeLayer('inv-tee', 'tops', 't_shirt', 'T恤', { layerOrder: -1 }),
      makeLayer('inv-coat', 'tops', 'down_jacket', '羽绒服', { layerOrder: 10 }),
      makeLayer('inv-knit', 'tops', 'cardigan', '开衫', { layerOrder: 5 }),
      makeLayer('inv-shirt', 'tops', 'shirt', '衬衫', { layerOrder: 1.5 }),
    ];
    expect(layerIds(invalid, orderLayers(invalid, 'upper'))).toEqual([
      'inv-coat', 'inv-knit', 'inv-shirt', 'inv-tee',
    ]);
  });

  const makePlan = (itemIds: string[], layoutMembers: OutfitLayoutMember[]): PlanEntry => ({
    id: 'plan-layers',
    revision: 1,
    date: '2026-12-24',
    role: 'primary',
    status: 'planned',
    title: '合成层级计划',
    itemIds,
    layoutMembers,
    updatedAt: '2026-12-24T07:00:00.000Z',
  });

  it('L03 migrates layer metadata on same-category swaps and clears only cross-category entries', () => {
    const plan = makePlan(['g-outer', 'g-mid', 'g-lower'], [
      { garmentId: 'g-outer', layerRole: 'outer', layerOrder: 0, bodyZone: 'upper' },
      { garmentId: 'g-mid', layerRole: 'mid', layerOrder: 1, bodyZone: 'upper' },
      { garmentId: 'g-lower', layerRole: 'outer', layerOrder: 0, bodyZone: 'lower' },
    ]);
    const categories = new Map([
      ['g-outer', { category: 'tops' }],
      ['g-mid', { category: 'tops' }],
      ['g-mid2', { category: 'tops' }],
      ['g-lower', { category: 'pants' }],
      ['g-shoes', { category: 'shoes' }],
    ]);
    const draft = createTodayDraft('2026-12-24', plan);
    const same = replaceDraftItem(draft, 1, 'g-mid2', categories);
    expect(same.layoutMembers).toEqual([
      { garmentId: 'g-outer', layerRole: 'outer', layerOrder: 0, bodyZone: 'upper' },
      { garmentId: 'g-mid2', layerRole: 'mid', layerOrder: 1, bodyZone: 'upper' },
      { garmentId: 'g-lower', layerRole: 'outer', layerOrder: 0, bodyZone: 'lower' },
    ]);
    expect(same.layoutMembers?.some((member) => member.garmentId === 'g-mid')).toBe(false);
    expect(same.layoutMembers![1]).not.toBe(draft.layoutMembers![1]);
    expect(plan.layoutMembers![1]).toEqual({
      garmentId: 'g-mid', layerRole: 'mid', layerOrder: 1, bodyZone: 'upper',
    });

    const cross = replaceDraftItem(same, 0, 'g-shoes', categories);
    expect(cross.itemIds).toEqual(['g-shoes', 'g-mid2', 'g-lower']);
    expect(cross.layoutMembers).toEqual([
      { garmentId: 'g-mid2', layerRole: 'mid', layerOrder: 1, bodyZone: 'upper' },
      { garmentId: 'g-lower', layerRole: 'outer', layerOrder: 0, bodyZone: 'lower' },
    ]);
    expect(cross.layoutMembers?.some((member) => member.garmentId === 'g-outer')).toBe(false);

    const onlyOne = replaceDraftItem(
      createTodayDraft('2026-12-24', makePlan(['g-outer'], [
        { garmentId: 'g-outer', layerRole: 'outer', layerOrder: 0 },
      ])),
      0,
      'g-shoes',
      categories,
    );
    expect(onlyOne.layoutMembers).toBeUndefined();
    const restored = restoreDraft(cross);
    expect(restored.layoutMembers).toEqual(plan.layoutMembers);
    expect(buildDraftAdoptArgs(same, 'mut-layer').layoutMembers).toEqual(same.layoutMembers);
  });

  it('L04 keeps plan and saved-outfit layer metadata isolated for identical garment ids', () => {
    const names = new Map([['g-a', { name: '外套' }], ['g-b', { name: '长裤' }]]);
    const outfitLayers: OutfitLayoutMember[] = [
      { garmentId: 'g-a', layerRole: 'outer', layerOrder: 0 },
      { garmentId: 'g-b', layerRole: 'base', layerOrder: 1 },
    ];
    const planLayers: OutfitLayoutMember[] = [
      { garmentId: 'g-a', layerRole: 'mid', layerOrder: 4 },
      { garmentId: 'g-b', layerRole: 'outer', layerOrder: 2 },
    ];
    const outfitPrompt = buildOutfitImagePrompt(
      { id: 'outfit-layers', name: '合成套装', itemIds: ['g-a', 'g-b'], layoutMembers: outfitLayers },
      names,
    )!;
    const planPrompt = buildPlanOutfitImagePrompt(
      {
        id: 'plan-layers',
        date: '2026-12-25',
        role: 'primary',
        title: '合成计划',
        outfitId: 'outfit-layers',
        itemIds: ['g-a', 'g-b'],
        layoutMembers: planLayers,
      },
      names,
    )!;
    expect(outfitPrompt).toContain('"layerRole":"outer","layerOrder":0');
    expect(outfitPrompt).toContain('"layerRole":"base","layerOrder":1');
    expect(outfitPrompt).not.toContain('"layerRole":"mid","layerOrder":4');
    expect(outfitPrompt).not.toContain('"layerRole":"outer","layerOrder":2');
    expect(planPrompt).toContain('"layerRole":"mid","layerOrder":4');
    expect(planPrompt).toContain('"layerRole":"outer","layerOrder":2');
    expect(planPrompt).not.toContain('"layerRole":"base","layerOrder":1');
    expect(planPrompt).not.toContain('"layerRole":"outer","layerOrder":0');

    const saved = buildOwnedCollageMembers(['g-a', 'g-b'], undefined, outfitLayers);
    const draft = createTodayDraft('2026-12-24', makePlan(['g-a', 'g-b'], planLayers));
    expect(saved.layoutMembers).toEqual(outfitLayers);
    expect(draft.layoutMembers).toEqual(planLayers);
    saved.layoutMembers[0]!.layerOrder = 9;
    draft.layoutMembers![0]!.layerOrder = 8;
    expect(outfitLayers[0]!.layerOrder).toBe(0);
    expect(planLayers[0]!.layerOrder).toBe(4);
  });
});
