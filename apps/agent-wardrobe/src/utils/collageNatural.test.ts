import { describe, expect, it } from 'vitest';
import type { CollageRole, LayoutItem } from './collageLayout';
import { orderLayers, resolveNatural, type NaturalAxis, type NaturalBagMode } from './collageNatural';
import { parseExplicitCapacityLiters } from './bagLayout';
const measured = (dimensionsCm: Record<string, number>, kind: 'owner_measured' | 'official_garment_chart' = 'owner_measured', notes?: string) => ({
  ...(kind === 'official_garment_chart' ? { sizeLabel: '均码', source: { kind, url: 'https://brand.example.invalid/c', ...(notes ? { notes } : {}) } } : { source: { kind, ...(notes ? { notes } : {}) } }),
  dimensionsCm,
});
const fg = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };
const L = (category: string, subcategory: string, name: string, extra: Partial<LayoutItem> = {}): LayoutItem => ({ category, subcategory, name, ...extra });
const measuredBag = (sub: string, name: string, dims: Record<string, number>, w: number, h: number): LayoutItem =>
  L('bags', sub, name, { measurements: measured(dims), foregroundBox: fg, bodyBox: { x: 0.2, y: 0.2, w: 0.6, h: 0.6 }, imageWidth: w, imageHeight: h });
describe('resolveNatural: measured axes and defaults', () => {
  it('scales measured garment height at 2 px/cm with one uniform frame factor', () => {
    const n = resolveNatural(L('tops', 'shirt', '衬衫', { measurements: measured({ garmentLength: 72, chestFlatWidth: 55 }), foregroundBox: { x: 0.2, y: 0.15, w: 0.6, h: 0.7 }, imageWidth: 800, imageHeight: 1000 }), 'top');
    expect(n).toMatchObject({ axis: 'height', reference: 144, source: 'E1', flags: [] });
    expect(n.frameH).toBeCloseTo(144 / 0.7, 1); expect(n.frameW / n.frameH).toBeCloseTo(0.8, 3); expect(n.body).toEqual(n.foreground);
  });
  it('keeps wide sleeves on the height prior and never treats sleeve span as chest width', () => {
    const n = resolveNatural(L('tops', 'shirt', '宽袖衬衫', { measurements: measured({ garmentLength: 68, chestFlatWidth: 46, shoulderWidth: 38 }), foregroundBox: { x: 0.25, y: 0.1, w: 0.5, h: 0.8 }, imageWidth: 1000, imageHeight: 500 }), 'top');
    expect(n).toMatchObject({ axis: 'height', reference: 136, source: 'E1', flags: ['wide-sleeves'] });
    const prior = resolveNatural(L('tops', 'wide_sleeve', '宽袖衬衫'), 'top');
    expect(prior).toMatchObject({ axis: 'height', reference: 142, source: 'E4' }); expect(prior.flags).toContain('wide-sleeves');
  });
  const CASES: Array<[LayoutItem, CollageRole, NaturalAxis, number, string]> = [
    [L('tops', 'down_jacket', '羽绒服'), 'outer', 'height', 160, 'E4'], [L('tops', 'trench_coat', '风衣'), 'outer', 'height', 190, 'E4'], [L('tops', 'down_jacket', '短款羽绒服'), 'outer', 'height', 130, 'E3'],
    [L('tops', 'sweater_knit', '针织衫'), 'top', 'height', 142, 'E4'], [L('tops', 't_shirt', 'T恤'), 'top', 'height', 122, 'E4'], [L('tops', 't_shirt', '短款T恤'), 'top', 'height', 102, 'E3'],
    [L('pants', 'jeans', '牛仔长裤'), 'bottom', 'height', 182, 'E4'], [L('pants', 'leggings', '打底裤'), 'bottom', 'height', 178, 'E4'], [L('pants', 'casual_shorts', '短裤'), 'bottom', 'height', 108, 'E4'],
    [L('skirts', 'a_line_skirt', '短裙'), 'bottom', 'height', 96, 'E3'], [L('skirts', 'pleated_skirt', '百褶裙'), 'bottom', 'height', 152, 'E4'], [L('skirts', 'a_line_skirt', '及踝长裙'), 'bottom', 'height', 185, 'E3'],
    [L('one_piece', 'dress', '连衣裙'), 'one_piece', 'height', 182, 'E4'], [L('one_piece', 'romper', '连体短裤'), 'one_piece', 'height', 148, 'E4'], [L('one_piece', 'dress', '长款连衣裙'), 'one_piece', 'height', 190, 'E3'],
    [L('shoes', 'sneakers', '运动鞋'), 'shoes', 'width', 92, 'E4'], [L('shoes', 'sneakers', '侧面单鞋', { measurements: measured({ shoeOutsoleLength: 25 }) }), 'shoes', 'width', 50, 'E1'], [L('shoes', 'long_boots', '长靴'), 'shoes', 'height', 124, 'E4'],
    [L('shoes', 'ankle_boots', '短靴'), 'shoes', 'width', 82, 'E4'], [L('hats', 'baseball_cap', '鸭舌帽'), 'hat', 'width', 64, 'E4'], [L('hats', 'beach_hat', '宽檐草帽'), 'hat', 'width', 84, 'E4'],
    [L('accessories', 'watch', '手表'), 'accessory', 'width', 24, 'E4'], [L('accessories', 'gloves', '手套'), 'accessory', 'width', 48, 'E4'], [L('accessories', 'socks', '袜子'), 'accessory', 'width', 46, 'E4'],
    [L('accessories', 'scarf_shawl', '围巾'), 'accessory', 'width', 92, 'E4'], [L('accessories', 'glasses', '眼镜'), 'accessory', 'width', 42, 'E4'], [L('jewelry', 'earrings', '耳饰'), 'accessory', 'width', 20, 'E4'],
    [L('misc', '', '未知物'), 'other', 'width', 72, 'E5'],
    [L('tops', 'vest', '背心'), 'outer', 'height', 160, 'E4'],
  ];
  it('uses approved default reference and evidence tier', () => {
    for (const [item, role, axis, reference, source] of CASES) expect(resolveNatural(item, role)).toMatchObject({ axis, reference, source });
  });
  it('ignores invalid provenance, wrong-axis fields and ambiguous outsole scope', () => {
    const bad = resolveNatural(L('tops', 'shirt', '衬衫', { measurements: { source: { kind: 'body_chart' }, dimensionsCm: { garmentLength: 70 } } }), 'top');
    expect(bad).toMatchObject({ reference: 142, source: 'E4' }); expect(bad.flags).toContain('invalid-measurements');
    const inseam = resolveNatural(L('pants', 'jeans', '长裤', { measurements: measured({ pantsInseam: 78 }) }), 'bottom');
    expect(inseam).toMatchObject({ reference: 182, source: 'E4' }); expect(inseam.flags).toContain('unmatched-measurement');
    expect(resolveNatural(L('shoes', 'long_boots', '长靴', { measurements: measured({ bootShaftHeight: 42, heelHeight: 5, shoeInsoleLength: 26 }) }), 'shoes')).toMatchObject({ axis: 'height', reference: 124, source: 'E4' });
    expect(resolveNatural(L('hats', 'baseball_cap', '棒球帽', { measurements: measured({ hatInnerCircumference: 57 }) }), 'hat')).toMatchObject({ reference: 64, source: 'E4' });
    expect(resolveNatural(L('tops', 'cardigan', '针织开衫', { measurements: measured({ chestCircumference: 104 }) }), 'top')).toMatchObject({ reference: 142, source: 'E4' });
    const pair = resolveNatural(L('shoes', 'sneakers', '双鞋', { measurements: measured({ shoeOutsoleLength: 27 }) }), 'shoes');
    expect(pair).toMatchObject({ axis: 'width', reference: 92, source: 'E4' }); expect(pair.flags).toContain('outsole-scope-unclear');
    expect(resolveNatural(L('shoes', 'sneakers', '双鞋（单只可见）', { measurements: measured({ shoeOutsoleLength: 27 }) }), 'shoes')).toMatchObject({ reference: 54, source: 'E1' });
  });
  it('keeps off-center foreground normalized and survives malformed image pressure inputs', () => {
    const off = { x: 0.3, y: 0.2, w: 0.5, h: 0.6, fillRatio: 0.55 };
    const n = resolveNatural(L('tops', 't_shirt', 'T恤', { measurements: measured({ garmentLength: 60 }), foregroundBox: off, imageWidth: 800, imageHeight: 600 }), 'top');
    expect(n.foreground).toEqual(off); expect(n.body).toEqual(off); expect(n.frameH).toBeCloseTo((60 * 2) / off.h, 2); expect(n.frameH * off.h).toBeCloseTo(120, 6); expect(n.frameW / n.frameH).toBeCloseTo(800 / 600, 3);
    const bad = resolveNatural(L('tops', 't_shirt', 'T恤', { foregroundBox: { x: 0.9, y: 0, w: 0.5, h: 0.5 }, imageWidth: 0, imageHeight: -4 }), 'top');
    expect(bad).toMatchObject({ axis: 'height', reference: 122, source: 'E4' }); expect(bad.foreground).toEqual({ x: 0, y: 0, w: 1, h: 1 }); expect(bad.body).toEqual(bad.foreground);
    expect(bad.flags).toEqual(expect.arrayContaining(['invalid-foreground', 'invalid-dimensions']));
    expect(bad.frameW > 0 && bad.frameH > 0 && Number.isFinite(bad.frameW) && Number.isFinite(bad.frameH)).toBe(true);
    const missing = resolveNatural(L('pants', 'jeans', '长裤'), 'bottom');
    expect(missing.flags).toEqual(expect.arrayContaining(['unknown-foreground', 'unknown-dimensions'])); expect(missing.frameW / missing.frameH).toBeCloseTo(0.68, 2);
  });
});
describe('resolveNatural: bags use one natural ruler', () => {
  const CM_CASES: Array<[LayoutItem, NaturalAxis, number, NaturalBagMode]> = [
    [measuredBag('crossbody_bag', '斜挎包', { bagWidth: 22, bagHeight: 16 }, 1100, 800), 'width', 44, 'accessory'], [measuredBag('tote_bag', '托特包', { bagWidth: 45, bagHeight: 35 }, 900, 700), 'width', 90, 'dedicated'],
    [measuredBag('backpack', '通勤双肩包', { bagWidth: 30, bagHeight: 42 }, 500, 700), 'height', 84, 'adaptive'], [measuredBag('hiking_backpack', '登山包', { bagWidth: 30, bagHeight: 40 }, 600, 800), 'height', 80, 'dedicated'],
    [measuredBag('crossbody_bag', '斜挎包', { bagWidth: 40, bagHeight: 30 }, 800, 600), 'width', 80, 'adaptive'], [measuredBag('tote_bag', '托特包', { bagWidth: 50, bagHeight: 40 }, 1000, 800), 'width', 100, 'dedicated'],
  ];
  it('uses body cm at 2 px/cm without old target clamping', () => {
    for (const [item, axis, reference, mode] of CM_CASES) {
      const n = resolveNatural(item, 'bag');
      expect(n).toMatchObject({ axis, reference, source: 'E1', bagMode: mode, flags: [] });
      if (axis === 'width') expect(n.frameW * n.body.w).toBeCloseTo(reference, 1); else expect(n.frameH * n.body.h).toBeCloseTo(reference, 1);
    }
  });
  it('distinguishes recognized body from handle foreground, marks uncertainty, and uses short sides cautiously', () => {
    const noBody = resolveNatural(L('bags', 'backpack', '通勤双肩包', { foregroundBox: fg, imageWidth: 600, imageHeight: 800 }), 'bag');
    expect(noBody.body).toEqual(fg); expect(noBody.flags).toEqual(expect.arrayContaining(['body-missing', 'body-fallback', 'handle-included-uncertain'])); expect(noBody.frameH * noBody.body.h).toBeCloseTo(96, 1);
    const withBody = resolveNatural(L('bags', 'backpack', '通勤双肩包', { foregroundBox: fg, bodyBox: { x: 0.2, y: 0.2, w: 0.6, h: 0.6 }, imageWidth: 600, imageHeight: 800 }), 'bag');
    expect(withBody.body).toEqual({ x: 0.2, y: 0.2, w: 0.6, h: 0.6 }); expect(withBody.flags).toEqual([]); expect(withBody.frameH).toBeGreaterThan(noBody.frameH); expect(withBody.frameH * withBody.body.h).toBeCloseTo(96, 1);
    expect(resolveNatural(L('bags', 'backpack', '双肩包', { measurements: measured({ bagWidth: 28 }) }), 'bag')).toMatchObject({ axis: 'width', reference: 56, source: 'E2', bagMode: 'adaptive' });
  });
  const CAP_CASES: Array<[LayoutItem, NaturalAxis, number, NaturalBagMode]> = [
    [L('bags', 'hiking_backpack', '登山包 22L'), 'height', 114, 'dedicated'], [L('bags', 'hiking_backpack', '登山包 30L'), 'height', 134, 'dedicated'], [L('bags', 'backpack', '通勤双肩包 25L'), 'height', 101, 'adaptive'],
    [L('bags', 'backpack', '通勤双肩包 30L'), 'height', 106, 'dedicated'], [L('bags', 'tote_bag', '托特包 20L'), 'width', 92, 'adaptive'], [L('bags', 'tote_bag', '托特包 25L'), 'width', 102, 'dedicated'],
    [L('bags', 'duffel_bag', '竖版旅行包 30L'), 'height', 112, 'dedicated'], [L('bags', 'duffel_bag', '旅行驮包 30L', { foregroundBox: fg, imageWidth: 900, imageHeight: 450 }), 'width', 122, 'dedicated'],
    [L('bags', 'backpack', 'Mini 通勤双肩包 30L'), 'height', 106, 'dedicated'], [L('bags', 'other_bags', '包', { notes: '容量 10L' }), 'width', 71.33, 'accessory'],
    [L('bags', 'backpack', '宽版旅行双肩包 25L'), 'height', 107.5, 'dedicated'],
  ];
  it('interpolates capacity only on the same family/orientation curve', () => {
    for (const [item, axis, reference, mode] of CAP_CASES) expect(resolveNatural(item, 'bag')).toMatchObject({ axis, reference, source: 'E3', bagMode: mode });
  });
  it('clamps beyond calibration, flags low-confidence capacity, and ignores ambiguous capacity', () => {
    const over = resolveNatural(L('bags', 'tote_bag', '托特包 80L'), 'bag');
    expect(over).toMatchObject({ axis: 'width', reference: 134, source: 'E3', bagMode: 'dedicated' }); expect(over.flags).toContain('capacity-outside-calibration');
    expect(resolveNatural(L('bags', 'other_bags', '包', { notes: '容量 10L' }), 'bag').flags).toContain('capacity-low-confidence');
    const ambiguous = resolveNatural(L('bags', 'tote_bag', '托特包 20–30 L'), 'bag');
    expect(ambiguous).toMatchObject({ axis: 'width', reference: 90, source: 'E4', bagMode: 'adaptive' }); expect(ambiguous.flags).toContain('capacity-unverified');
    const wide = resolveNatural(L('bags', 'backpack', '宽版旅行双肩包'), 'bag');
    expect(wide).toMatchObject({ axis: 'height', reference: 112, source: 'E3', bagMode: 'adaptive' }); expect(wide.flags).toContain('travel-priority');
  });
  it('records >15% dual-axis conflict and downgrades uncertain measured evidence', () => {
    const bag = resolveNatural(measuredBag('tote_bag', '托特包', { bagWidth: 50, bagHeight: 20 }, 500, 1000), 'bag');
    expect(bag).toMatchObject({ reference: 90, source: 'E4', bagMode: 'adaptive' }); expect(bag.flags).toEqual(expect.arrayContaining(['axis-conflict', 'downgraded']));
    expect(resolveNatural(measuredBag('tote_bag', '托特包', { bagWidth: 40, bagHeight: 20 }, 1000, 500), 'bag')).toMatchObject({ reference: 80, source: 'E1', bagMode: 'adaptive', flags: [] });
    const acc = resolveNatural(L('accessories', 'scarf_shawl', '围巾', { measurements: measured({ accessoryLength: 20, accessoryWidth: 10 }), foregroundBox: { x: 0, y: 0, w: 1, h: 1 }, imageWidth: 100, imageHeight: 400 }), 'accessory');
    expect(acc).toMatchObject({ reference: 92, source: 'E4' }); expect(acc.flags).toEqual(expect.arrayContaining(['axis-conflict', 'downgraded']));
  });
});
describe('parseExplicitCapacityLiters ambiguity guard', () => {
  const CASES: Array<[string, number | undefined]> = [
    ['容量 22 L', 22], ['30升', 30], ['容量 22L；容量 22L', 22], ['Talon 22', undefined], ['尺码 L', undefined], ['型号 30L', undefined], ['20–30 L', undefined], ['22/26 L', undefined],
    ['20+5 L', undefined], ['20L/30L 双容量', undefined], ['容量 22L，净容量 26L', undefined], ['内胆水袋 2L', undefined], ['容量 30L，附 2L 水袋', 30], ['500L 超大水袋', undefined], ['500L 大包', undefined],
    ['22, 26 L', undefined],
  ];
  it('parses only explicit non-ambiguous net capacity', () => {
    for (const [name, expected] of CASES) expect(parseExplicitCapacityLiters({ name })).toBe(expected);
  });
  it('reads source notes and rejects contradictions across fields', () => {
    const official = { ...measured({ bagHeight: 42 }, 'official_garment_chart'), source: { kind: 'official_garment_chart' as const, url: 'https://brand.example.invalid/c', notes: '容量 28L' } };
    expect(parseExplicitCapacityLiters({ name: '双肩包', measurements: official })).toBe(28);
    expect(parseExplicitCapacityLiters({ name: '双肩包 22L', notes: '容量 26L' })).toBeUndefined();
  });
});
describe('orderLayers: explicit-first sparse and stable ordering', () => {
  it('orders upper and lower items outer -> inner by category when no explicit order exists', () => {
    const upper: LayoutItem[] = [L('tops', 't_shirt', 'T恤', { id: 'tee' }), L('tops', 'down_jacket', '羽绒服', { id: 'coat' }), L('tops', 'cardigan', '开衫', { id: 'cardigan' }), L('tops', 'shirt', '衬衫', { id: 'shirt' })];
    expect(orderLayers(upper, 'upper').map((i) => upper[i]!.id)).toEqual(['coat', 'cardigan', 'shirt', 'tee']);
    const lower: LayoutItem[] = [L('pants', 'leggings', '打底裤', { id: 'leggings' }), L('pants', 'jeans', '长裤', { id: 'jeans' }), L('skirts', 'a_line_skirt', '裙', { id: 'skirt' })];
    expect(orderLayers(lower, 'lower').map((i) => lower[i]!.id)).toEqual(['skirt', 'jeans', 'leggings']);
  });
  it('keeps explicit pairs fixed, fills missing items by role/category, and never mutates input', () => {
    const sparse: LayoutItem[] = [
      L('tops', 'base_layer', '打底', { id: 'inner-explicit-high', layerOrder: 8 }), L('tops', 'down_jacket', '羽绒服', { id: 'outer-missing' }), L('tops', 't_shirt', '内搭', { id: 'outer-explicit-low', layerOrder: 1 }),
      L('tops', 'cardigan', '开衫', { id: 'mid-missing' }), L('tops', 't_shirt', '内搭', { id: 'inner-explicit-mid', layerOrder: 5 }),
    ];
    const snapshot = sparse.map((i) => ({ ...i }));
    expect(orderLayers(sparse, 'upper').map((i) => sparse[i]!.id)).toEqual(['outer-missing', 'mid-missing', 'outer-explicit-low', 'inner-explicit-mid', 'inner-explicit-high']);
    expect(sparse).toEqual(snapshot);
    const lowers: LayoutItem[] = [L('pants', 'leggings', '打底裤', { id: 'leggings', layerOrder: 1 }), L('pants', 'jeans', '长裤', { id: 'jeans', layerOrder: 9 })];
    expect(orderLayers(lowers, 'lower').map((i) => lowers[i]!.id)).toEqual(['leggings', 'jeans']);
  });
  it('resolves duplicate layerOrder conflicts by layerRole/category and is shuffle-stable', () => {
    const dup: LayoutItem[] = [
      L('tops', 't_shirt', 'T恤', { id: 'b-base', layerOrder: 3, layerRole: 'base' }), L('tops', 't_shirt', 'T恤', { id: 'a-outer', layerOrder: 3, layerRole: 'outer' }),
      L('tops', 'cardigan', '开衫', { id: 'c-mid', layerOrder: 3, layerRole: 'mid' }),
    ];
    expect(orderLayers(dup, 'upper').map((i) => dup[i]!.id)).toEqual(['a-outer', 'c-mid', 'b-base']);
    const shuffled = [dup[2]!, dup[0]!, dup[1]!];
    expect(orderLayers(shuffled, 'upper').map((i) => shuffled[i]!.id)).toEqual(['a-outer', 'c-mid', 'b-base']);
  });
  it('ignores out-of-range orders and breaks exact ties by id or original index', () => {
    const invalid: LayoutItem[] = [L('tops', 't_shirt', 'T恤', { id: 'z-high', layerOrder: 12 }), L('tops', 'down_jacket', '羽绒服', { id: 'a-low', layerOrder: -1 })];
    expect(orderLayers(invalid, 'upper').map((i) => invalid[i]!.id)).toEqual(['a-low', 'z-high']);
    const byId: LayoutItem[] = [L('tops', 't_shirt', 'T恤', { id: 'b' }), L('tops', 't_shirt', 'T恤', { id: 'a' })];
    expect(orderLayers(byId, 'upper')).toEqual([1, 0]);
    expect(orderLayers([L('tops', 't_shirt', 'T恤'), L('tops', 't_shirt', 'T恤')], 'upper')).toEqual([0, 1]);
  });
});
describe('resolveNatural: per-role scale is frozen and pure', () => {
  const SAMPLES: Array<[CollageRole, LayoutItem, number]> = [
    ['outer', L('tops', 'down_jacket', '羽绒服'), 160], ['top', L('tops', 't_shirt', 'T恤'), 122], ['one_piece', L('one_piece', 'dress', '连衣裙'), 182], ['bottom', L('pants', 'jeans', '长裤'), 182],
    ['shoes', L('shoes', 'sneakers', '运动鞋'), 92], ['bag', L('bags', 'backpack', '通勤双肩包'), 96], ['hat', L('hats', 'baseball_cap', '鸭舌帽'), 64], ['accessory', L('accessories', 'watch', '手表'), 24], ['other', L('misc', '', '未知物'), 72],
  ];
  it('does not depend on other items, layer order, or a previous call', () => {
    for (const [role, sample, reference] of SAMPLES) {
      const first = resolveNatural(sample, role);
      orderLayers([sample, ...SAMPLES.filter(([r]) => r !== role).map(([, s]) => s)], role === 'outer' || role === 'top' || role === 'one_piece' ? 'upper' : 'lower');
      const second = resolveNatural(sample, role);
      expect(second).toEqual(first); expect(second.reference).toBe(reference);
      expect(Number.isFinite(second.frameW) && second.frameW > 0 && Number.isFinite(second.frameH) && second.frameH > 0).toBe(true);
    }
  });
});

describe('independent scale edge cases', () => {
  it('uses handle-inclusive total height once and keeps the body separately comparable', () => {
    const item = measuredBag('backpack', '双肩包', { bagHeight: 32 }, 300, 400);
    const all = resolveNatural({ ...item, notes: '总高含提手' }, 'bag');
    const body = resolveNatural({ ...item, notes: '包身不含提手' }, 'bag');
    expect(all.frameH * all.foreground.h).toBeCloseTo(64, 8);
    expect(all.frameH * all.body.h).toBeCloseTo(48, 8);
    expect(body.frameH * body.body.h).toBeCloseTo(64, 8);
    expect(all.source).toBe('E2');
  });

  it('keeps the upright axis when a visible side explains the extra projected width', () => {
    const item = measuredBag('hiking_backpack', '背包', { bagWidth: 26, bagHeight: 50, bagDepth: 16 }, 720, 1000);
    const n = resolveNatural(item, 'bag');
    expect(n).toMatchObject({ reference: 100, axis: 'height', bagMode: 'dedicated' });
    expect(n.flags).toContain('width-includes-projection');
    expect(resolveNatural({ ...item, notes: '折叠展示' }, 'bag').flags).toContain('axis-uncertain');
  });

  it('uses a flat axis, never a wrist circumference, and separates tall and hiking footwear', () => {
    const item = L('accessories', 'watch', '腕表', { measurements: measured({ accessoryLength: 20 }) });
    expect(resolveNatural({ ...item, notes: '腕围' }, 'accessory').reference).toBe(24);
    expect(resolveNatural({ ...item, notes: '展平' }, 'accessory').reference).toBe(40);
    expect(resolveNatural(L('shoes', 'hiking_boots', '徒步鞋'), 'shoes').reference).toBe(82);
    expect(resolveNatural(L('shoes', 'hiking_boots', '长筒靴'), 'shoes').reference).toBe(124);
  });
});

it('L02 pins explicit zero, treats gaps as partial order, and follows contradictory explicit pairs', () => {
  const list: LayoutItem[] = [
    { id: 'a', layerOrder: 2, layerRole: 'shell' },
    { id: 'b', layerOrder: 0, layerRole: 'base' },
    { id: 'c', layerRole: 'shell' },
    { id: 'd', layerOrder: 1, layerRole: 'mid' },
  ];
  for (const values of [list, [...list].reverse(), [list[2], list[1], list[3], list[0]]])
    expect(orderLayers(values, 'upper').map(i => values[i].id)).toEqual(['b', 'c', 'd', 'a']);
});

it('I02 resolves the axis of one shoe when two clearly separate views agree', () => {
  const data = Uint8Array.from({ length: 1024 }, (_, i) => {
    const x = i % 32, y = Math.floor(i / 32);
    return Number(y < 12 && x < 28 || y >= 20 && x >= 4);
  });
  const item = L('shoes', 'loafers', '并排双鞋', {
    imageWidth: 450, imageHeight: 390, foregroundBox: { x: 0, y: 0, w: 1, h: 1 },
    alphaMask: { size: 32, data }, measurements: measured({ shoeOutsoleLength: 28 }),
  });
  const n = resolveNatural(item, 'shoes');
  expect(n.frameW * 28 / 32).toBeCloseTo(56, 9);
  expect(n.flags).toContain('paired-outsole');
});
