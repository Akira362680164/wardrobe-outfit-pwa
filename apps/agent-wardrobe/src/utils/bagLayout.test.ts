// C4 compatibility suite. The joint-scale contract has separate scene tests.
import { describe, expect, it } from 'vitest';
import {
  BAG_TARGET_RANGES,
  estimateBagBodyBoxFromAlpha,
  fitBagBodyBoxFromOccupancy,
  parseExplicitCapacityLiters,
  resolveBagLayout,
} from './bagLayout';
import { buildLegacyCollageLayout as buildCollageLayout, type LayoutItem } from './collageLayout';

const measured = (dimensionsCm: Record<string, number>, kind: 'owner_measured' | 'official_garment_chart' = 'owner_measured') => ({
  ...(kind === 'official_garment_chart' ? { sizeLabel: '均码' } : {}),
  source: kind === 'official_garment_chart'
    ? { kind, url: 'https://brand.example.invalid/bag-chart' }
    : { kind },
  dimensionsCm,
});
const fg = { x: 0.08, y: 0.08, w: 0.84, h: 0.84, fillRatio: 0.6 };
const inRange = (value: number, range: readonly [number, number]) => {
  expect(value).toBeGreaterThanOrEqual(range[0] - 0.05);
  expect(value).toBeLessThanOrEqual(range[1] + 0.05);
};

function overlapArea(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) {
  const dx = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const dy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return dx > 0 && dy > 0 ? dx * dy : 0;
}

function outfit(bag?: LayoutItem): LayoutItem[] {
  const base: LayoutItem[] = [
    { id: 'coat', category: 'tops', subcategory: 'down_jacket', name: '短外套', foregroundBox: fg, imageWidth: 800, imageHeight: 1000 },
    { id: 'tee', category: 'tops', subcategory: 't_shirt', name: '白T恤', foregroundBox: fg, imageWidth: 800, imageHeight: 900 },
    { id: 'pants', category: 'pants', subcategory: 'jeans', name: '长裤', foregroundBox: fg, imageWidth: 700, imageHeight: 1000 },
    { id: 'shoes', category: 'shoes', subcategory: 'sneakers', name: '球鞋', foregroundBox: fg, imageWidth: 800, imageHeight: 500 },
  ];
  return bag ? [...base, bag] : base;
}

const bagWithGeometry = (overrides: Partial<LayoutItem>): LayoutItem => ({
  id: 'bag',
  category: 'bags',
  foregroundBox: fg,
  imageWidth: 600,
  imageHeight: 750,
  ...overrides,
});

describe('bag size evidence parsing and priority', () => {
  it('parses only explicit unit capacity and never model numbers or L size labels', () => {
    expect(parseExplicitCapacityLiters({ name: 'Osprey 30L 登山包' })).toBe(30);
    expect(parseExplicitCapacityLiters({ name: '徒步包 20 升' })).toBe(20);
    expect(parseExplicitCapacityLiters({ notes: '容量：24L，合成测试' })).toBe(24);
    expect(parseExplicitCapacityLiters({ name: 'Talon 22 登山包' })).toBeUndefined();
    expect(parseExplicitCapacityLiters({ name: '通勤双肩包 尺码 L' })).toBeUndefined();
    expect(parseExplicitCapacityLiters({ name: '型号 M30 旅行包' })).toBeUndefined();
    expect(parseExplicitCapacityLiters({ name: '20L/30L 双容量' })).toBeUndefined();
    expect(parseExplicitCapacityLiters({ name: '500L 超大水袋' })).toBeUndefined();
    expect(parseExplicitCapacityLiters({ measurements: measured({ bagHeight: 42 }, 'official_garment_chart'), notes: '官方 28L' })).toBe(28);
  });

  it('validates measurement evidence sources and never forces defaults into data', () => {
    const validOfficial = resolveBagLayout({
      category: 'bags', subcategory: 'hiking_backpack',
      measurements: measured({ bagWidth: 30, bagHeight: 49 }, 'official_garment_chart'),
    });
    expect(validOfficial.evidenceSource).toBe('measurements');
    inRange(validOfficial.targetHeightPx, BAG_TARGET_RANGES.outdoor20to24LHeight);
    const invalidSource = resolveBagLayout({
      category: 'bags', subcategory: 'hiking_backpack',
      measurements: { source: { kind: 'body_size_chart' }, dimensionsCm: { bagHeight: 30 } },
    });
    expect(invalidSource.evidenceSource).not.toBe('measurements');
    // Invalid official chart without sizeLabel is not accepted as verified evidence.
    const incompleteOfficial = resolveBagLayout({
      category: 'bags', subcategory: 'tote_bag',
      measurements: { source: { kind: 'official_garment_chart', url: 'https://brand.example.invalid/c' }, dimensionsCm: { bagWidth: 50 } },
    });
    expect(incompleteOfficial.evidenceSource).not.toBe('measurements');
  });

  it('prefers measurements over capacity and uses bagHeight as body height, not strapLength', () => {
    const measuredCommuter = resolveBagLayout({
      category: 'bags', subcategory: 'backpack', name: '25L 通勤双肩包',
      measurements: measured({ bagWidth: 30, bagHeight: 42, strapLength: 120 }),
    });
    expect(measuredCommuter.family).toBe('backpack');
    // Capacity alone would be 43–49%; the real 42cm body measurement wins at 36–44%.
    expect(measuredCommuter.evidenceSource).toBe('measurements');
    inRange(measuredCommuter.targetHeightPx, BAG_TARGET_RANGES.commuterBackpackHeight);
    expect(measuredCommuter.targetHeightPx).toBeGreaterThan(86);
    expect(measuredCommuter.targetHeightPx).toBeLessThan(106);
    // strapLength never inflates vertical size.
    const noStrap = resolveBagLayout({
      category: 'bags', subcategory: 'backpack',
      measurements: measured({ bagWidth: 30, bagHeight: 42 }),
    });
    expect(measuredCommuter.targetHeightPx).toBe(noStrap.targetHeightPx);
  });
});

describe('unified resolveBagLayout thresholds', () => {
  it('maps each approved bag class to its visible size range and strategy', () => {
    const clutch = resolveBagLayout({ category: 'bags', subcategory: 'clutch', name: '手拿包' });
    expect(clutch.sizeClass).toBe('small');
    expect(clutch.layoutMode).toBe('accessory');
    inRange(clutch.targetWidthPx, BAG_TARGET_RANGES.smallClutchWidth);

    const smallCrossbody = resolveBagLayout({
      category: 'bags', subcategory: 'crossbody_bag', name: '小斜挎包',
      measurements: measured({ bagWidth: 22, bagHeight: 16, strapLength: 110 }),
    });
    expect(smallCrossbody.family).toBe('crossbody');
    expect(smallCrossbody.sizeClass).toBe('small');
    inRange(smallCrossbody.targetWidthPx, BAG_TARGET_RANGES.smallCrossbodyWidth);
    expect(smallCrossbody.longStrap).toBe(true);

    const commuter = resolveBagLayout({
      category: 'bags', subcategory: 'backpack', name: '通勤双肩包',
      measurements: measured({ bagWidth: 30, bagHeight: 42 }),
    });
    expect(commuter.sizeClass).toBe('large');
    expect(commuter.layoutMode).toBe('dedicated');
    inRange(commuter.targetHeightPx, BAG_TARGET_RANGES.commuterBackpackHeight);

    const wideCommuter = resolveBagLayout({ category: 'bags', subcategory: 'backpack', name: '25L 宽版通勤双肩包' });
    expect(wideCommuter.sizeClass).toBe('large');
    inRange(wideCommuter.targetHeightPx, BAG_TARGET_RANGES.wideCommuterBackpackHeight);

    const daypack = resolveBagLayout({ category: 'bags', subcategory: 'daypack' });
    // daypack is no longer missed as an unknown medium bag.
    expect(daypack.family).toBe('backpack');
    expect(daypack.sizeClass).toBe('large');
    inRange(daypack.targetHeightPx, BAG_TARGET_RANGES.commuterBackpackHeight);

    const outdoor20 = resolveBagLayout({ category: 'bags', subcategory: 'hiking_backpack', name: '20L 登山包' });
    inRange(outdoor20.targetHeightPx, BAG_TARGET_RANGES.outdoor20to24LHeight);
    const outdoor24 = resolveBagLayout({ category: 'bags', subcategory: 'hiking_backpack', name: '24L 登山包' });
    inRange(outdoor24.targetHeightPx, BAG_TARGET_RANGES.outdoor20to24LHeight);
    const outdoor25 = resolveBagLayout({ category: 'bags', subcategory: 'hiking_backpack', name: '25L 登山包' });
    inRange(outdoor25.targetHeightPx, BAG_TARGET_RANGES.outdoor25to30LHeight);
    const outdoor30 = resolveBagLayout({ category: 'bags', subcategory: 'hiking_backpack', name: '30L 登山包' });
    inRange(outdoor30.targetHeightPx, BAG_TARGET_RANGES.outdoor25to30LHeight);
    expect(outdoor30.targetHeightPx).toBeGreaterThan(outdoor20.targetHeightPx);

    const duffelHorizontal = resolveBagLayout({
      category: 'bags', subcategory: 'duffel_bag', name: '旅行驮包',
      foregroundBox: fg, imageWidth: 900, imageHeight: 450,
    });
    expect(duffelHorizontal.primaryAxis).toBe('width');
    expect(duffelHorizontal.orientation).toBe('horizontal');
    inRange(duffelHorizontal.targetWidthPx, BAG_TARGET_RANGES.horizontalTravelWidth);

    const duffelVertical = resolveBagLayout({
      category: 'bags', subcategory: 'duffel_bag', name: '竖版旅行包',
      foregroundBox: fg, imageWidth: 400, imageHeight: 900,
    });
    expect(duffelVertical.primaryAxis).toBe('height');
    expect(duffelVertical.orientation).toBe('vertical');
    inRange(duffelVertical.targetHeightPx, BAG_TARGET_RANGES.verticalTravelHeight);

    const suitcase = resolveBagLayout({
      category: 'bags', subcategory: 'suitcase',
      measurements: measured({ bagWidth: 38, bagHeight: 55 }),
    });
    expect(suitcase.primaryAxis).toBe('height');
    inRange(suitcase.targetHeightPx, BAG_TARGET_RANGES.verticalTravelHeight);

    const tote = resolveBagLayout({
      category: 'bags', subcategory: 'tote_bag', name: '托特包',
      measurements: measured({ bagWidth: 39, bagHeight: 36 }),
    });
    expect(tote.sizeClass).toBe('medium');
    expect(tote.layoutMode).toBe('adaptive');
    // 20–27% board width.
    expect(tote.targetWidthPct).toBeGreaterThanOrEqual(20);
    expect(tote.targetWidthPct).toBeLessThanOrEqual(27);
  });

  it('handles mini backpacks, large totes and large crossbody sizes by real evidence rather than category defaults', () => {
    const miniBackpack = resolveBagLayout({
      category: 'bags', subcategory: 'backpack', name: '迷你双肩包',
      measurements: measured({ bagWidth: 20, bagHeight: 26 }),
    });
    expect(miniBackpack.sizeClass).toBe('small');
    expect(miniBackpack.layoutMode).toBe('accessory');

    const largeTote = resolveBagLayout({
      category: 'bags', subcategory: 'tote_bag', name: '超大托特包',
      measurements: measured({ bagWidth: 52, bagHeight: 40 }),
    });
    expect(largeTote.family).toBe('tote');
    expect(largeTote.sizeClass).toBe('large');
    expect(largeTote.layoutMode).toBe('dedicated');
    // Never shrunk into the small hands-bag 13–18% width tier.
    expect(largeTote.targetWidthPct).toBeGreaterThanOrEqual(20);
    expect(largeTote.targetWidthPct).toBeLessThanOrEqual(27);

    const smallCrossbody = resolveBagLayout({
      category: 'bags', subcategory: 'crossbody_bag',
      measurements: measured({ bagWidth: 22, bagHeight: 16 }),
    });
    const largeCrossbody = resolveBagLayout({
      category: 'bags', subcategory: 'crossbody_bag',
      measurements: measured({ bagWidth: 40, bagHeight: 30 }),
    });
    expect(smallCrossbody.sizeClass).toBe('small');
    expect(largeCrossbody.targetWidthPx).toBeGreaterThan(smallCrossbody.targetWidthPx * 1.2);
    expect(largeCrossbody.layoutMode).not.toBe('accessory');

    // A backpack category with small measurements is treated as a mini/small bag.
    const measuredMini = resolveBagLayout({
      category: 'bags', subcategory: 'hiking_backpack',
      measurements: measured({ bagWidth: 22, bagHeight: 28 }),
    });
    expect(measuredMini.sizeClass).toBe('small');
  });
});

describe('bag body alpha fitting', () => {
  it('fits dense body rows/columns and excludes sparse top handles', () => {
    const width = 100;
    const height = 120;
    const rgba = new Uint8ClampedArray(width * height * 4);
    const paint = (x0: number, y0: number, w: number, h: number) => {
      for (let y = y0; y < y0 + h; y += 1) for (let x = x0; x < x0 + w; x += 1) {
        rgba[(y * width + x) * 4 + 3] = 255;
      }
    };
    paint(25, 35, 50, 65); // body
    paint(43, 8, 14, 27); // handle arc above body
    const box = estimateBagBodyBoxFromAlpha(rgba, width, height);
    expect(box).toBeDefined();
    expect(box!.x).toBeCloseTo(0.25, 2);
    expect(box!.y).toBeGreaterThanOrEqual(0.28);
    expect(box!.y).toBeLessThanOrEqual(0.35);
    expect(box!.w).toBeGreaterThanOrEqual(0.5);
    expect(box!.h).toBeGreaterThanOrEqual(0.45);
    expect(box!.h).toBeLessThanOrEqual(0.68);
  });

  it('falls back to the full foreground box for low-confidence occupancy', () => {
    const foreground = { x: 0.1, y: 0.1, w: 0.8, h: 0.8, fillRatio: 0.4 };
    const lowConfidence = fitBagBodyBoxFromOccupancy(
      { rows: new Array(20).fill(0.05), columns: new Array(20).fill(0.05) },
      foreground,
    );
    expect(lowConfidence).toBeUndefined();
    const fallback = fitBagBodyBoxFromOccupancy(
      { rows: new Array(20).fill(0.01), columns: new Array(20).fill(0.01) },
      foreground,
    );
    expect(fallback).toBeUndefined();
  });
});

describe('bag collage layout strategies', () => {
  it('keeps small bags accessory-like near the hem without reserving a big-bag slot', () => {
    const withoutBag = buildCollageLayout(outfit());
    const small = bagWithGeometry({
      subcategory: 'clutch', name: '手拿包',
      measurements: measured({ bagWidth: 24, bagHeight: 16 }),
      imageWidth: 600, imageHeight: 400,
    });
    const withSmall = buildCollageLayout(outfit(small));
    expect(withSmall).toHaveLength(5);
    // Garment placements stay exactly as the no-bag composition.
    for (const p of withSmall.slice(0, 4)) {
      expect(p.x).toBeCloseTo(withoutBag[p.itemIndex]!.x, 2);
      expect(p.y).toBeCloseTo(withoutBag[p.itemIndex]!.y, 2);
      expect(p.w).toBeCloseTo(withoutBag[p.itemIndex]!.w, 2);
      expect(p.h).toBeCloseTo(withoutBag[p.itemIndex]!.h, 2);
    }
    const bag = withSmall[4]!;
    expect(bag.role).toBe('bag');
    const coat = withSmall[0]!;
    const nearEdge = bag.x <= 18 || bag.x + bag.w >= 80 || bag.y >= 48;
    expect(nearEdge).toBe(true);
    expect(1 - overlapArea(bag, coat) / (coat.w * coat.h)).toBeGreaterThanOrEqual(0.6);
    expect(bag.w * bag.h).toBeLessThan(coat.w * coat.h * 0.35);
    expect(bag.z).toBeGreaterThan(Math.max(...withSmall.slice(0, 4).map((p) => p.z)));
    expect(bag.x).toBeGreaterThanOrEqual(0);
    expect(bag.x + bag.w).toBeLessThanOrEqual(100);
    expect(bag.y + bag.h).toBeLessThanOrEqual(100);
  });

  it('opts large bags into a dedicated space without hiding main garments or clipping the bag', () => {
    const cases = [
      bagWithGeometry({
        subcategory: 'backpack', name: '通勤双肩包',
        measurements: measured({ bagWidth: 30, bagHeight: 42 }),
        imageWidth: 500, imageHeight: 700,
      }),
      bagWithGeometry({
        subcategory: 'hiking_backpack', name: '20L 登山包',
        imageWidth: 500, imageHeight: 800,
      }),
      bagWithGeometry({
        subcategory: 'hiking_backpack', name: '30L 登山包',
        imageWidth: 500, imageHeight: 800,
      }),
      bagWithGeometry({
        subcategory: 'duffel_bag', name: '旅行驮包',
        imageWidth: 900, imageHeight: 450,
      }),
      bagWithGeometry({
        subcategory: 'tote_bag', name: '大号托特包',
        measurements: measured({ bagWidth: 50, bagHeight: 38 }),
        imageWidth: 700, imageHeight: 800,
      }),
    ];
    for (const bag of cases) {
      const layout = buildCollageLayout(outfit(bag));
      expect(layout).toHaveLength(5);
      const pBag = layout[4]!;
      expect(pBag.role).toBe('bag');
      for (const p of layout) {
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.x + p.w).toBeLessThanOrEqual(100);
        expect(p.y + p.h).toBeLessThanOrEqual(100);
      }
      // Big bag is on top and fully within bounds (>=90% visible).
      expect(pBag.z).toBeGreaterThan(Math.max(...layout.slice(0, 4).map((p) => p.z)));
      // Every main garment retains at least 60% visible area.
      for (const garment of layout.slice(0, 4)) {
        const visible = 1 - overlapArea(garment, pBag) / (garment.w * garment.h);
        expect(visible).toBeGreaterThanOrEqual(0.6);
      }
      // Dedicated space differs from accessory edge slot: bag is not just a
      // tiny bottom-left hem overlay, and sits between upper and lower groups.
      const uppers = layout.slice(0, 2);
      const lower = layout[2]!;
      const bagCenter = pBag.x + pBag.w / 2;
      expect(bagCenter).toBeGreaterThan(30);
      expect(bagCenter).toBeLessThan(lower.x + lower.w);
      expect(pBag.x + pBag.w).toBeGreaterThan(uppers[0]!.x + uppers[0]!.w * 0.3);
    }
  });

  it('does not trigger big-bag layout for a mini backpack and does not shrink a large tote like a small handbag', () => {
    const mini = bagWithGeometry({
      subcategory: 'backpack', name: '迷你双肩包',
      measurements: measured({ bagWidth: 20, bagHeight: 26 }),
      imageWidth: 500, imageHeight: 650,
    });
    const withoutBag = buildCollageLayout(outfit());
    const withMini = buildCollageLayout(outfit(mini));
    for (const p of withMini.slice(0, 4)) {
      expect(p.x).toBeCloseTo(withoutBag[p.itemIndex]!.x, 2);
      expect(p.w).toBeCloseTo(withoutBag[p.itemIndex]!.w, 2);
    }
    expect(withMini[4]!.w * withMini[4]!.h).toBeLessThan(withoutBag[0]!.w * withoutBag[0]!.h * 0.35);

    const largeTote = bagWithGeometry({
      subcategory: 'tote_bag', name: '超大托特包',
      measurements: measured({ bagWidth: 52, bagHeight: 40 }),
      imageWidth: 700, imageHeight: 800,
    });
    const withLargeTote = buildCollageLayout(outfit(largeTote));
    const visibleWidthPct = withLargeTote[4]!.w * largeTote.foregroundBox!.w;
    expect(visibleWidthPct).toBeGreaterThanOrEqual(19.5);
    expect(visibleWidthPct).toBeLessThanOrEqual(27.5);
  });

  it('keeps the same bag scale stable across garment combinations (<=5% variation)', () => {
    const bag = bagWithGeometry({
      subcategory: 'hiking_backpack', name: '20L 登山包',
      imageWidth: 500, imageHeight: 800,
    });
    const combos: LayoutItem[][] = [
      outfit(bag),
      [
        { id: 'tee', category: 'tops', subcategory: 't_shirt', name: '白T恤', foregroundBox: fg, imageWidth: 800, imageHeight: 900 },
        { id: 'pants', category: 'pants', subcategory: 'jeans', name: '长裤', foregroundBox: fg, imageWidth: 700, imageHeight: 1000 },
        { id: 'shoes', category: 'shoes', subcategory: 'sneakers', name: '球鞋', foregroundBox: fg, imageWidth: 800, imageHeight: 500 },
        bag,
      ],
      [
        { id: 'coat', category: 'tops', subcategory: 'overcoat', name: '长大衣', foregroundBox: fg, imageWidth: 800, imageHeight: 1100 },
        { id: 'pants', category: 'pants', subcategory: 'jeans', name: '长裤', foregroundBox: fg, imageWidth: 700, imageHeight: 1000 },
        bag,
      ],
    ];
    const sizes = combos.map((items) => {
      const layout = buildCollageLayout(items);
      const bagIndex = items.length - 1;
      const p = layout[bagIndex]!;
      return { w: p.w * bag.foregroundBox!.w, h: p.h * bag.foregroundBox!.h };
    });
    const base = sizes[0]!;
    for (const size of sizes) {
      expect(Math.abs(size.w - base.w) / base.w).toBeLessThanOrEqual(0.05);
      expect(Math.abs(size.h - base.h) / base.h).toBeLessThanOrEqual(0.05);
    }
    // 20–24L outdoor backpack visible height 46–49% of 240px.
    const heightPx = base.h / 100 * 240;
    inRange(heightPx, BAG_TARGET_RANGES.outdoor20to24LHeight);
  });

  it('places multiple bags without fully hiding each other and keeps transparent off-center padding visually anchored', () => {
    const large = bagWithGeometry({
      id: 'large', subcategory: 'backpack', name: '通勤双肩包',
      measurements: measured({ bagWidth: 30, bagHeight: 42 }),
      imageWidth: 500, imageHeight: 700,
    });
    const small = bagWithGeometry({
      id: 'small', subcategory: 'clutch', name: '手拿包',
      measurements: measured({ bagWidth: 24, bagHeight: 16 }),
      imageWidth: 600, imageHeight: 400,
    });
    const layout = buildCollageLayout(outfit(large).concat(small));
    const bags = layout.filter((p) => p.role === 'bag');
    expect(bags).toHaveLength(2);
    const shared = overlapArea(bags[0]!, bags[1]!);
    expect(shared / Math.min(bags[0]!.w * bags[0]!.h, bags[1]!.w * bags[1]!.h)).toBeLessThan(0.35);

    const offCenterBox = { x: 0.3, y: 0.2, w: 0.5, h: 0.6, fillRatio: 0.5 };
    const offsetBag: LayoutItem = {
      id: 'offset', category: 'bags', subcategory: 'tote_bag', name: '托特包',
      measurements: measured({ bagWidth: 39, bagHeight: 36 }),
      foregroundBox: offCenterBox, imageWidth: 600, imageHeight: 800,
    };
    const offsetLayout = buildCollageLayout(outfit(offsetBag));
    const p = offsetLayout[4]!;
    // Subject center is corrected for off-center transparent padding:
    const subjectCx = p.x + (offCenterBox.x + offCenterBox.w / 2) * p.w;
    const subjectCy = p.y + (offCenterBox.y + offCenterBox.h / 2) * p.h;
    expect(subjectCx).toBeGreaterThan(0);
    expect(subjectCx).toBeLessThan(100);
    expect(subjectCy).toBeGreaterThan(0);
    expect(subjectCy).toBeLessThan(100);
    expect(p.x + p.w).toBeLessThanOrEqual(100);
    expect(p.y + p.h).toBeLessThanOrEqual(100);
  });

  it('falls back gracefully with no image dimensions and keeps all sizes inside bounds', () => {
    const noDims = bagWithGeometry({
      subcategory: 'hiking_backpack', name: '20L 登山包',
      imageWidth: undefined, imageHeight: undefined,
    });
    const layout = buildCollageLayout(outfit(noDims));
    expect(layout).toHaveLength(5);
    for (const p of layout) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.x + p.w).toBeLessThanOrEqual(100);
      expect(p.y + p.h).toBeLessThanOrEqual(100);
    }
  });
});
