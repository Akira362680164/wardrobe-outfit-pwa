import { describe, expect, it } from 'vitest';
import type { CollagePlacement, CollageRole, ImageForegroundBox, LayoutItem } from './collageLayout';
import { buildCollageLayout, roleForCategory } from './collageLayout';
import { orderLayers, resolveNatural, type NaturalItem } from './collageNatural';
import type { AlphaMask } from './collageAlpha';
import { solveCollageScene, type ScenePlan } from './collageScene';

type MaskWithBox = AlphaMask & { box?: ImageForegroundBox };

const DEFAULT_FG: ImageForegroundBox = { x: 0.12, y: 0.08, w: 0.76, h: 0.84 };
const BOARD_W = 384;
const BOARD_H = 240;

function measured(dimensionsCm: Record<string, number>) {
  return { source: { kind: 'owner_measured' as const }, dimensionsCm };
}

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

function makeBag(
  id: string,
  subcategory: string,
  name: string,
  bagWidth: number,
  bagHeight: number,
): LayoutItem {
  const fg: ImageForegroundBox = { x: 0.15, y: 0.1, w: 0.7, h: 0.8 };
  return makeItem(id, 'bags', subcategory, name, {
    measurements: measured({ bagWidth, bagHeight }),
    bodyBox: { x: 0.2, y: 0.25, w: 0.6, h: 0.6 },
    foregroundBox: fg,
    imageWidth: 1000,
    imageHeight: 800,
  });
}

function roleOf(item: LayoutItem): CollageRole {
  return roleForCategory(item.category, item.subcategory);
}

function safeZone(x: number, y: number): boolean {
  const dx = Math.max(Math.abs(x - BOARD_W / 2) - 138, 0);
  const dy = Math.max(Math.abs(y - BOARD_H / 2) - 66, 0);
  return dx * dx + dy * dy <= 52 * 52 + 1e-5;
}

interface FrameGeom {
  natural: NaturalItem;
  fw: number;
  fh: number;
  dw: number;
  dh: number;
  cx: number;
  cy: number;
  cos: number;
  sin: number;
}

function frameGeomOf(item: LayoutItem, placement: CollagePlacement): FrameGeom {
  const natural = resolveNatural(item, roleOf(item));
  const fw = (placement.w / 100) * BOARD_W;
  const fh = (placement.h / 100) * BOARD_H;
  const dimsW = item.imageWidth ?? item.width;
  const dimsH = item.imageHeight ?? item.height;
  let dw = fw;
  let dh = fh;
  if (typeof dimsW === 'number' && typeof dimsH === 'number' && dimsW > 0 && dimsH > 0) {
    const k = Math.min(fw / dimsW, fh / dimsH);
    dw = dimsW * k;
    dh = dimsH * k;
  }
  const rad = (placement.rot * Math.PI) / 180;
  return {
    natural,
    fw,
    fh,
    dw,
    dh,
    cx: ((placement.x + placement.w / 2) / 100) * BOARD_W,
    cy: ((placement.y + placement.h / 2) / 100) * BOARD_H,
    cos: Math.cos(rad),
    sin: Math.sin(rad),
  };
}

function toBoard(g: FrameGeom, u: number, v: number): [number, number] {
  const lx = (u - 0.5) * g.dw;
  const ly = (v - 0.5) * g.dh;
  return [g.cx + g.cos * lx - g.sin * ly, g.cy + g.sin * lx + g.cos * ly];
}

function maskViewOf(item: LayoutItem): MaskWithBox | undefined {
  const raw = item.alphaMask as MaskWithBox | undefined;
  if (!raw || typeof raw.size !== 'number' || !raw.data || raw.data.length !== raw.size * raw.size) return undefined;
  return raw;
}

function newMaskReader(item: LayoutItem): { occupied: (u: number, v: number) => boolean; points: Array<[number, number]> } {
  const raw = maskViewOf(item)!;
  const box = raw.box ?? { x: 0, y: 0, w: 1, h: 1 };
  const points: Array<[number, number]> = [];
  for (let gy = 0; gy < raw.size; gy += 1) {
    for (let gx = 0; gx < raw.size; gx += 1) {
      if ((raw.data[gy * raw.size + gx] ?? 0) > 0) {
        points.push([box.x + ((gx + 0.5) / raw.size) * box.w, box.y + ((gy + 0.5) / raw.size) * box.h]);
      }
    }
  }
  const occupied = (u: number, v: number): boolean => {
    if (u < box.x || u > box.x + box.w || v < box.y || v > box.y + box.h) return false;
    const gx = Math.min(raw.size - 1, Math.max(0, Math.floor(((u - box.x) / box.w) * raw.size)));
    const gy = Math.min(raw.size - 1, Math.max(0, Math.floor(((v - box.y) / box.h) * raw.size)));
    return (raw.data[gy * raw.size + gx] ?? 0) > 0;
  };
  return { occupied, points };
}

function pointInBox(u: number, v: number, box: ImageForegroundBox): boolean {
  return u >= box.x && u <= box.x + box.w && v >= box.y && v <= box.y + box.h;
}

/** Independent mask-based visibility check (not using the solver's evaluator). */
function expectVisibilityGates(plan: ScenePlan, items: readonly LayoutItem[]): void {
  for (const board of plan.boards) {
    const entries = board.placements.map((p) => {
      const item = items[p.itemIndex]!;
      const g = frameGeomOf(item, p);
      const reader = newMaskReader(item);
      const bodyPoints = roleOf(item) === 'bag'
        ? reader.points.filter(([u, v]) => pointInBox(u, v, g.natural.body))
        : reader.points;
      return { p, item, g, reader, bodyPoints };
    });
    for (const e of entries) {
      const fronts = entries.filter((f) => f.p.z > e.p.z);
      const visOf = (pts: Array<[number, number]>): number => {
        if (pts.length === 0) return 1;
        let visible = 0;
        for (const [u, v] of pts) {
          const [bx, by] = toBoard(e.g, u, v);
          let covered = false;
          for (const f of fronts) {
            const dx = bx - f.g.cx;
            const dy = by - f.g.cy;
            const lx = f.g.cos * dx + f.g.sin * dy;
            const ly = -f.g.sin * dx + f.g.cos * dy;
            const fu = 0.5 + lx / f.g.dw;
            const fv = 0.5 + ly / f.g.dh;
            if (f.reader.occupied(fu, fv)) {
              covered = true;
              break;
            }
          }
          if (!covered) visible += 1;
        }
        return visible / pts.length;
      };
      const role = roleOf(e.item);
      const vis = visOf(e.reader.points);
      if (role === 'outer' || role === 'top' || role === 'one_piece' || role === 'bottom' || role === 'shoes') {
        expect(vis, `${e.item.id} visibility`).toBeGreaterThanOrEqual(0.6 - 1e-6);
      } else if (role === 'bag') {
        const bodyVis = visOf(e.bodyPoints);
        expect(vis, `${e.item.id} bag visibility`).toBeGreaterThanOrEqual(0.9 - 1e-6);
        expect(bodyVis, `${e.item.id} bag body visibility`).toBeGreaterThanOrEqual(0.9 - 1e-6);
      } else {
        expect(vis, `${e.item.id} accessory visibility`).toBeGreaterThanOrEqual(0.45 - 1e-6);
      }
    }
  }
}

function validatePlan(plan: ScenePlan, items: readonly LayoutItem[]): void {
  const imaged = items.flatMap((item, index) => (item.hasImage === false ? [] : [index]));
  const omitted = items.flatMap((item, index) => (item.hasImage === false ? [index] : []));
  expect(plan.omissions).toEqual(omitted);
  const seen: number[] = [];
  for (const board of plan.boards) {
    expect(board.placements.length).toBeLessThanOrEqual(plan.boards.length > 1 ? 9 : 12);
    for (const p of board.placements) seen.push(p.itemIndex);
  }
  expect([...seen].sort((a, b) => a - b)).toEqual(imaged);
  expect(plan.audit.initialCandidates).toBeLessThanOrEqual(8);
  expect(plan.audit.coarseEvals).toBeLessThanOrEqual(136);
  expect(plan.audit.fineEvals).toBeLessThanOrEqual(4);
  if (imaged.length === 0) {
    expect(plan.scale).toBeUndefined();
    expect(plan.boards).toEqual([]);
    return;
  }
  const scale = plan.scale!;
  expect(Number.isFinite(scale)).toBe(true);
  expect(scale).toBeGreaterThan(0);
  for (const board of plan.boards) {
    for (const p of board.placements) {
      const item = items[p.itemIndex]!;
      const natural = resolveNatural(item, roleOf(item));
      expect(p.w).toBeCloseTo((natural.frameW * scale * 100) / BOARD_W, 8);
      expect(p.h).toBeCloseTo((natural.frameH * scale * 100) / BOARD_H, 8);
      expect((p.w / 100) * BOARD_W / natural.frameW).toBeCloseTo(scale, 8);
      expect((p.h / 100) * BOARD_H / natural.frameH).toBeCloseTo(scale, 8);
      expect(Math.abs(p.rot)).toBeLessThanOrEqual(6);
      const g = frameGeomOf(item, p);
      const boxes: ImageForegroundBox[] = [natural.foreground, natural.body];
      const raw = maskViewOf(item);
      if (raw?.box) boxes.push(raw.box);
      for (const box of boxes) {
        for (const [u, v] of [
          [box.x, box.y],
          [box.x + box.w, box.y],
          [box.x + box.w, box.y + box.h],
          [box.x, box.y + box.h],
        ] as Array<[number, number]>) {
          const [bx, by] = toBoard(g, u, v);
          expect(safeZone(bx, by), `${item.id} safe zone`).toBe(true);
          expect(bx).toBeGreaterThanOrEqual(0);
          expect(bx).toBeLessThanOrEqual(BOARD_W);
          expect(by).toBeGreaterThanOrEqual(0);
          expect(by).toBeLessThanOrEqual(BOARD_H);
        }
      }
    }
  }
  if (plan.state === 'ready') expect(plan.audit.failures).toEqual([]);
  if (plan.state === 'degraded' && plan.audit.failures.length > 0) {
    expect(plan.reasons.some((r) => r.startsWith('degraded:'))).toBe(true);
  }
}

function placementById(plan: ScenePlan, items: readonly LayoutItem[], id: string): CollagePlacement {
  const index = items.findIndex((item) => item.id === id);
  expect(index).toBeGreaterThanOrEqual(0);
  for (const board of plan.boards) {
    for (const p of board.placements) {
      if (p.itemIndex === index) return p;
    }
  }
  throw new Error(`missing placement for ${id}`);
}

function standardPool(): LayoutItem[] {
  return [
    makeItem('outer-coat', 'tops', 'down_jacket', '羽绒服'),
    makeItem('top-knit', 'tops', 'sweater_knit', '针织衫'),
    makeItem('bottom-jeans', 'pants', 'jeans', '牛仔长裤'),
    makeItem('shoes-sneakers', 'shoes', 'sneakers', '运动鞋', { imageWidth: 1200, imageHeight: 600 }),
    makeBag('bag-small', 'crossbody_bag', '斜挎包', 22, 16),
    makeItem('acc-hat', 'hats', 'beach_hat', '宽檐草帽', { imageWidth: 800, imageHeight: 800 }),
    makeItem('acc-watch', 'accessories', 'watch', '手表'),
    makeItem('acc-belt', 'accessories', 'belt_chain', '腰带'),
    makeItem('acc-socks', 'accessories', 'socks', '袜子'),
    makeItem('acc-earrings', 'jewelry', 'earrings', '耳饰'),
    makeItem('acc-necklace', 'accessories', 'necklace', '项链'),
    makeItem('acc-glasses', 'accessories', 'sunglasses', '墨镜'),
  ];
}

describe('solveCollageScene: state, membership and unique scale', () => {
  it('returns empty without scale for an empty set', () => {
    const plan = solveCollageScene([]);
    expect(plan.state).toBe('empty');
    expect(plan.scale).toBeUndefined();
    expect('scale' in plan).toBe(false);
    expect(plan.boards).toEqual([]);
    expect(plan.omissions).toEqual([]);
    expect(plan.reasons.length).toBeGreaterThan(0);
    expect(plan.audit.initialCandidates).toBe(0);
  });

  it('omits hasImage===false items, marks degraded and keeps the rest solvable', () => {
    const items = [
      makeItem('outer-coat', 'tops', 'down_jacket', '羽绒服'),
      { ...makeItem('missing-item', 'tops', 'sweater_knit', '缺图针织衫'), hasImage: false },
      makeItem('bottom-jeans', 'pants', 'jeans', '牛仔长裤'),
    ];
    const plan = solveCollageScene(items);
    expect(plan.state).toBe('degraded');
    expect(plan.omissions).toEqual([1]);
    expect(plan.boards.flatMap((b) => b.placements.map((p) => p.itemIndex)).sort((a, b) => a - b)).toEqual([0, 2]);
    expect(plan.reasons).toContain('missing-image:missing-item');
    expect(plan.audit.failures).toEqual([]);
    expect(plan.scale).toBeGreaterThan(0);
    validatePlan(plan, items);
  });

  it('returns degraded with no boards or scale when every item lacks an image', () => {
    const items = [
      { ...makeItem('a', 'tops', 'down_jacket', '外套'), hasImage: false },
      { ...makeItem('b', 'pants', 'jeans', '长裤'), hasImage: false },
    ];
    const plan = solveCollageScene(items);
    expect(plan.state).toBe('degraded');
    expect(plan.omissions).toEqual([0, 1]);
    expect(plan.boards).toEqual([]);
    expect(plan.scale).toBeUndefined();
    expect(plan.reasons).toContain('missing-image:a');
    expect(plan.reasons).toContain('missing-image:b');
  });

  it('centers a single garment on the board with a safe single scale <= 1.35', () => {
    const items = [makeItem('outer-coat', 'tops', 'down_jacket', '羽绒服')];
    const plan = solveCollageScene(items);
    expect(plan.state, plan.reasons.join(',')).toBe('ready');
    expect(plan.boards).toHaveLength(1);
    expect(plan.scale!).toBeLessThanOrEqual(1.35);
    expect(plan.scale!).toBeGreaterThan(0.65);
    validatePlan(plan, items);
    expectVisibilityGates(plan, items);
    const p = plan.boards[0]!.placements[0]!;
    const g = frameGeomOf(items[0]!, p);
    const fg = g.natural.foreground;
    const [bx, by] = toBoard(g, fg.x + fg.w / 2, fg.y + fg.h / 2);
    expect(bx).toBeCloseTo(192, 0);
    expect(by).toBeCloseTo(120, 0);
  });

  it('solves 1..12 items on a whole board for <=9 and for 10..12 with accessories, with one shared scale', () => {
    const pool = standardPool();
    for (let n = 1; n <= 12; n += 1) {
      const items = pool.slice(0, n);
      const plan = solveCollageScene(items);
      expect(plan.state, 'n=' + n + ' ' + plan.reasons.join(',')).toBe('ready');
      expect(plan.boards, `n=${n}`).toHaveLength(1);
      expect(plan.scale, `n=${n}`).toBeGreaterThanOrEqual(0.52);
      expect(plan.scale, `n=${n}`).toBeLessThanOrEqual(n === 1 ? 1.35 : 1.12);
      validatePlan(plan, items);
      expectVisibilityGates(plan, items);
      for (const p of plan.boards[0]!.placements) expect(p.itemIndex).toBeLessThan(n);
    }
  });

  it('keeps measured true-size proportions frozen under the single scene scale', () => {
    const coat = makeItem('outer-measured', 'tops', 'down_jacket', '羽绒服', {
      measurements: measured({ garmentLength: 70 }),
    });
    const knit = makeItem('top-measured', 'tops', 'sweater_knit', '针织衫', {
      measurements: measured({ garmentLength: 60 }),
    });
    const pants = makeItem('pants-measured', 'pants', 'jeans', '长裤', {
      measurements: measured({ pantsOutseam: 95 }),
    });
    const shoes = makeItem('shoes', 'shoes', 'sneakers', '运动鞋', { imageWidth: 1200, imageHeight: 600 });
    const items = [coat, knit, pants, shoes];
    const plan = solveCollageScene(items);
    expect(plan.state, plan.reasons.join(',')).toBe('ready');
    validatePlan(plan, items);
    expectVisibilityGates(plan, items);
    const nCoat = resolveNatural(coat, 'outer');
    const nKnit = resolveNatural(knit, 'top');
    const nPants = resolveNatural(pants, 'bottom');
    expect(nCoat.reference).toBe(140);
    expect(nKnit.reference).toBe(120);
    expect(nPants.reference).toBe(190);
    const pc = placementById(plan, items, 'outer-measured');
    const pk = placementById(plan, items, 'top-measured');
    const pp = placementById(plan, items, 'pants-measured');
    const scale = plan.scale!;
    expect(pc.h).toBeCloseTo((nCoat.frameH * scale * 100) / BOARD_H, 8);
    expect(pk.h).toBeCloseTo((nKnit.frameH * scale * 100) / BOARD_H, 8);
    expect(pp.h).toBeCloseTo((nPants.frameH * scale * 100) / BOARD_H, 8);
    expect(pk.h / pc.h).toBeCloseTo(nKnit.frameH / nCoat.frameH, 8);
    expect(pp.h / pc.h).toBeCloseTo(nPants.frameH / nCoat.frameH, 8);
  });
});

describe('solveCollageScene: composition, safety and visibility gates', () => {
  it('solves the standard two-upper + pants + shoes + small bag outfit with preferred overlap and contacts', () => {
    const items = standardPool().slice(0, 5);
    const plan = solveCollageScene(items);
    expect(plan.state, plan.reasons.join(',')).toBe('ready');
    validatePlan(plan, items);
    expectVisibilityGates(plan, items);
    expect(plan.boards).toHaveLength(1);
    const outer = placementById(plan, items, 'outer-coat');
    const inner = placementById(plan, items, 'top-knit');
    const pants = placementById(plan, items, 'bottom-jeans');
    const shoes = placementById(plan, items, 'shoes-sneakers');
    const bag = placementById(plan, items, 'bag-small');
    expect(outer.z).toBeLessThan(inner.z);
    // In the compatibility seed the smaller inner top can lie in front
    // of the side seam. The waist must remain identifiable.
    expect(inner.z).toBeGreaterThan(pants.z);
    const cx = (p: CollagePlacement) => ((p.x + p.w / 2) / 100) * BOARD_W;
    const cy = (p: CollagePlacement) => ((p.y + p.h / 2) / 100) * BOARD_H;
    expect(cx(inner)).toBeGreaterThan(cx(outer));
    expect(cy(inner)).toBeGreaterThan(cy(outer));
    expect(cx(pants)).toBeGreaterThan(cx(outer));
    expect(cy(shoes)).toBeGreaterThan(cy(pants));
    expect(cx(bag)).toBeLessThan(cx(outer));
    expect(plan.scale!).toBeGreaterThanOrEqual(0.65);
    expect(plan.scale!).toBeLessThanOrEqual(1.05);
    const audit = plan.audit.boardAudits[0]!;
    expect(audit.worstMain).toBeGreaterThanOrEqual(0.6);
    expect(audit.worstBag).toBeGreaterThanOrEqual(0.9);
    expect(audit.worstAccessory).toBeNull(); // no accessory in this outfit
    expect(audit.occupancy).toBeGreaterThanOrEqual(0.32);
    expect(audit.occupancy).toBeLessThanOrEqual(0.55);
    expect(audit.centroid.x).toBeGreaterThanOrEqual(0.43);
    expect(audit.centroid.x).toBeLessThanOrEqual(0.57);
    expect(audit.centroid.y).toBeGreaterThanOrEqual(0.41);
    expect(audit.centroid.y).toBeLessThanOrEqual(0.59);
    expect(audit.score).toBeGreaterThan(85);
    expect(plan.audit.scoreComponents.groupOverlap).toBeCloseTo(1, 5);
    expect(plan.audit.scoreComponents.keyRegion).toBeGreaterThan(0.85);
  });

  it('keeps short hiking boots under the hem and reserves the side for tall shafts', () => {
    const lower = makeItem('leg', 'pants', 'jeans', '长裤', { imageWidth: 410, imageHeight: 1024 });
    const offset = (sub: string, name: string) => {
      const items = [lower, makeItem('boot', 'shoes', sub, name, { imageWidth: 850, imageHeight: 530 })];
      const plan = solveCollageScene(items);
      expect(plan.state, plan.reasons.join(',')).toBe('ready');
      validatePlan(plan, items);
      const leg = placementById(plan, items, 'leg'), boot = placementById(plan, items, 'boot');
      expect(boot.y + boot.h / 2).toBeGreaterThan(leg.y + leg.h / 2);
      return (boot.x + boot.w / 2 - leg.x - leg.w / 2) / leg.w;
    };
    expect(Math.abs(offset('hiking_boots', '短靴'))).toBeLessThan(.33);
    expect(Math.abs(offset('long_boots', '短靴'))).toBeLessThan(.33);
    expect(offset('long_boots', '长筒靴')).toBeGreaterThan(.33);
  });

  it('locates wristwear along a cropped sleeve rather than at the torso midline', () => {
    const mask = { ...fillMaskInBox(DEFAULT_FG, 40), data: new Uint8Array(40 * 40).fill(1) };
    for (let y = 0; y < 40; y++) {
      for (let x = 0; x < 40; x++) {
        if ((x < 10 || x >= 30) && y >= 13) mask.data[y * 40 + x] = 0;
      }
    }
    const items = [makeItem('coat', 'tops', 'jacket', '短袖', { alphaMask: mask }),
      makeItem('watch', 'accessories', 'watch', '腕表')];
    const plan = solveCollageScene(items);
    expect(plan.state, plan.reasons.join(',')).toBe('ready');
    const coat = placementById(plan, items, 'coat'), watch = placementById(plan, items, 'watch');
    const t = ((watch.y + watch.h / 2 - coat.y) / coat.h - DEFAULT_FG.y) / DEFAULT_FG.h;
    expect(t).toBeGreaterThan(.21);
    expect(t).toBeLessThan(.47);
    expect(watch.x + watch.w / 2).toBeLessThan(coat.x + coat.w * .25);
  });

  it('handles wide sleeves without stretching or clipping the real entity', () => {
    const wide = makeItem('top-wide', 'tops', 'wide_sleeve', '宽袖衬衫', {
      foregroundBox: { x: 0.08, y: 0.16, w: 0.84, h: 0.68 },
      imageWidth: 1000,
      imageHeight: 600,
    });
    const pants = makeItem('bottom-jeans', 'pants', 'jeans', '牛仔长裤');
    const shoes = makeItem('shoes-sneakers', 'shoes', 'sneakers', '运动鞋', { imageWidth: 1200, imageHeight: 600 });
    const items = [wide, pants, shoes];
    const plan = solveCollageScene(items);
    expect(plan.state, plan.reasons.join(',')).toBe('ready');
    validatePlan(plan, items);
    expectVisibilityGates(plan, items);
    const natural = resolveNatural(wide, 'top');
    expect(natural.flags).toContain('wide-sleeves');
    const p = placementById(plan, items, 'top-wide');
    expect((p.w / 100) * BOARD_W).toBeCloseTo(natural.frameW * plan.scale!, 7);
    expect((p.h / 100) * BOARD_H).toBeCloseTo(natural.frameH * plan.scale!, 7);
  });

  it('uses alphaMask.box and bag body anchor for off-center handles, keeping the body centered', () => {
    const bodyBox: ImageForegroundBox = { x: 0.2, y: 0.35, w: 0.5, h: 0.5 };
    const fgBox: ImageForegroundBox = { x: 0.05, y: 0.02, w: 0.9, h: 0.9 };
    const boxedMask: MaskWithBox = { size: 16, data: new Uint8Array(16 * 16).fill(1), box: bodyBox };
    const bag = makeItem('bag-offcenter', 'bags', 'tote_bag', '托特包', {
      measurements: measured({ bagWidth: 40, bagHeight: 32 }),
      foregroundBox: fgBox,
      bodyBox,
      alphaMask: boxedMask,
      imageWidth: 1000,
      imageHeight: 1000,
    });
    const items = [bag];
    const plan = solveCollageScene(items);
    expect(plan.state, plan.reasons.join(',')).toBe('ready');
    validatePlan(plan, items);
    expect(plan.reasons.some((r) => r.includes('mask-estimated'))).toBe(false);
    expect(plan.reasons.some((r) => r.includes('mask-invalid'))).toBe(false);
    const p = plan.boards[0]!.placements[0]!;
    const g = frameGeomOf(bag, p);
    const bcx = bodyBox.x + bodyBox.w / 2;
    const bcy = bodyBox.y + bodyBox.h / 2;
    const [bx, by] = toBoard(g, bcx, bcy);
    expect(bx).toBeCloseTo(192, 2);
    expect(by).toBeCloseTo(120, 2);
    // Frame center is displaced by ((.5-cx)*fw, (.5-cy)*fh) from the body target.
    expect(g.cx - bx).toBeCloseTo((0.5 - bcx) * g.fw, 6);
    expect(g.cy - by).toBeCloseTo((0.5 - bcy) * g.fh, 6);
    expect(g.cx).toBeGreaterThan(bx + 5);
    expect(g.cy).toBeLessThan(by - 10);
    expect(plan.scale!).toBeLessThan(1.35);
    expect(plan.scale!).toBeGreaterThan(1.0);
  });

  it('reserves the hem of a one-piece for shoes when both sides carry bags', () => {
    const items = [
      makeItem('dress', 'one_piece', 'dress', '连衣裙', { imageWidth: 460, imageHeight: 960, bodyZone: 'one_piece' }),
      makeItem('pair', 'shoes', 'sneakers', '运动鞋', { imageWidth: 800, imageHeight: 660 }),
      makeBag('travel', 'travel_bag', '旅行包', 53, 28),
      makeBag('side', 'tote_bag', '托特包', 42, 37),
    ];
    const plan = solveCollageScene(items);
    expect(plan.state, plan.reasons.join(',')).toBe('ready');
    expect(placementById(plan, items, 'dress').role).toBe('one_piece');
    expect(plan.audit.boardAudits[0]!.worstMain).toBeGreaterThanOrEqual(.60);
    expect(plan.audit.boardAudits[0]!.worstBag).toBeGreaterThanOrEqual(.90);
    expectVisibilityGates(plan, items);
    validatePlan(plan, items);
  });

  it('estimates unreadable pixels and records the reason', () => {
    const missingMask = makeItem('no-mask', 'tops', 'down_jacket', '羽绒服');
    delete missingMask.alphaMask;
    const emptyMask = makeItem('empty-mask', 'pants', 'jeans', '长裤', {
      alphaMask: { size: 16, data: new Uint8Array(16 * 16) },
    });
    const items = [missingMask, emptyMask];
    const plan = solveCollageScene(items);
    expect(plan.state).toBe('degraded');
    expect(plan.audit.boardAudits[0]?.worstMain).toBeNull();
    expect(plan.reasons).toContain('mask-estimated:no-mask');
    expect(plan.reasons).toContain('mask-empty:empty-mask');
    expect(plan.reasons).toContain('mask-estimated:empty-mask');
    expect(plan.audit.estimatedMasks).toEqual(expect.arrayContaining(['no-mask', 'empty-mask']));
    validatePlan(plan, items);
  });

  it('places head accessories top-left and side accessories near their host across multiple zones', () => {
    const items = standardPool().slice(0, 9);
    const plan = solveCollageScene(items);
    expect(plan.state, plan.reasons.join(',')).toBe('ready');
    validatePlan(plan, items);
    expectVisibilityGates(plan, items);
    const outer = placementById(plan, items, 'outer-coat');
    const pants = placementById(plan, items, 'bottom-jeans');
    const shoes = placementById(plan, items, 'shoes-sneakers');
    expect(plan.audit.boardAudits[0]!.worstAccessory).toBeGreaterThanOrEqual(.45);
    const hat = placementById(plan, items, 'acc-hat');
    const watch = placementById(plan, items, 'acc-watch');
    const belt = placementById(plan, items, 'acc-belt');
    const socks = placementById(plan, items, 'acc-socks');
    const cx = (p: CollagePlacement) => ((p.x + p.w / 2) / 100) * BOARD_W;
    const cy = (p: CollagePlacement) => ((p.y + p.h / 2) / 100) * BOARD_H;
    expect(cx(hat)).toBeLessThan(cx(outer));
    expect(cy(hat)).toBeLessThan(cy(outer));
    expect(watch.z).toBeGreaterThan(outer.z);
    const sleeveX = Math.abs(cx(watch) - cx(outer)) / (outer.w * BOARD_W / 100);
    expect(sleeveX).toBeGreaterThan(.25);
    expect(sleeveX).toBeLessThan(.7);
    expect(Math.abs(cy(watch) - cy(outer))).toBeLessThan(outer.h * BOARD_H / 100 * .4);
    expect(belt.z).toBeGreaterThan(pants.z);
    expect(socks.z).toBeGreaterThan(shoes.z);
    expect(plan.boards[0]!.placements.some((p) => p.itemIndex === items.findIndex((it) => it.id === 'acc-hat'))).toBe(true);
  });

  it('keeps each compact bag visible at a shared garment hem in either input order', () => {
    const look = [
      ...standardPool().slice(0, 5),
      makeBag('second', 'daypack', '迷你双肩包', 20, 26),
    ];
    for (const items of [look, [...look].reverse()]) {
      const plan = solveCollageScene(items);
      expect(plan.state, plan.reasons.join(',')).toBe('ready');
      expect(plan.boards).toHaveLength(1);
      expect(plan.boards[0]!.topology).toContain('bag-hem');
      validatePlan(plan, items);
      expectVisibilityGates(plan, items);
      expect(plan.audit.boardAudits[0]!.worstBag).toBeGreaterThanOrEqual(.9);
    }
  });

  // 616:800 agrees with the measured 20:26 body. 1000:800 deliberately
  // disagrees, forcing the wider low-confidence reference without clipping.
  it.each([616, 1000])('follows a short skirt seam for three compact bags (%i px wide)', (imageWidth) => {
    const items = [
      makeItem('skirt', 'skirts', 'mini_skirt', '短裙', {
        imageWidth: 900, imageHeight: 760, measurements: measured({ skirtLength: 43 }),
      }),
      makeItem('base', 'pants', 'leggings', '打底裤', {
        imageWidth: 580, measurements: measured({ pantsOutseam: 92 }),
      }),
      ...['a', 'b', 'c'].map(id => ({ ...makeBag(id, 'daypack', '迷你双肩包', 20, 26), imageWidth })),
    ];
    const plan = solveCollageScene(items);
    expect(plan.state, plan.reasons.join(',')).toBe('ready');
    expect(plan.boards).toHaveLength(1);
    expect(plan.boards[0]!.topology).toContain('bag-hem');
    validatePlan(plan, items);
    expectVisibilityGates(plan, items);
    expect(plan.audit.boardAudits[0]!.worstBag).toBeGreaterThanOrEqual(.9);
  });

  it('gives medium bags both bridge and side routes and keeps multiple bags/shoes without virtual garment slots', () => {
    const mediumBag = makeBag('bag-medium', 'tote_bag', '托特包', 36, 28);
    const outfit = [
      makeItem('outer-coat', 'tops', 'down_jacket', '羽绒服'),
      makeItem('top-knit', 'tops', 'sweater_knit', '针织衫'),
      makeItem('bottom-jeans', 'pants', 'jeans', '牛仔长裤'),
      makeItem('shoes-sneakers', 'shoes', 'sneakers', '运动鞋', { imageWidth: 1200, imageHeight: 600 }),
    ];
    const withBag = [...outfit, mediumBag];
    const planReady = solveCollageScene(withBag);
    expect(planReady.state).toBe('ready');
    expect(planReady.audit.initialCandidates).toBeGreaterThanOrEqual(2);
    validatePlan(planReady, withBag);
    expectVisibilityGates(planReady, withBag);

    const onlyBags = [
      makeBag('bag-large-a', 'tote_bag', '大托特包', 45, 35),
      makeBag('bag-small-b', 'crossbody_bag', '斜挎包', 22, 16),
      makeBag('bag-small-c', 'crossbody_bag', '小包', 22, 16),
    ];
    const bagPlan = solveCollageScene(onlyBags);
    expect(bagPlan.state).toBe('ready');
    validatePlan(bagPlan, onlyBags);
    expectVisibilityGates(bagPlan, onlyBags);
    const bagAudit = bagPlan.audit.boardAudits[0]!;
    expect(bagAudit.centroid.x).toBeGreaterThanOrEqual(0.43);
    expect(bagAudit.centroid.x).toBeLessThanOrEqual(0.57);
    expect(bagAudit.centroid.y).toBeGreaterThanOrEqual(0.41);
    expect(bagAudit.centroid.y).toBeLessThanOrEqual(0.59);

    const onlyShoes = [
      makeItem('shoe-a', 'shoes', 'sneakers', '运动鞋A', { imageWidth: 1200, imageHeight: 600 }),
      makeItem('shoe-b', 'shoes', 'ankle_boots', '短靴B', { imageWidth: 1200, imageHeight: 600 }),
    ];
    const shoePlan = solveCollageScene(onlyShoes);
    expect(shoePlan.state).toBe('ready');
    validatePlan(shoePlan, onlyShoes);
    expectVisibilityGates(shoePlan, onlyShoes);
    expect(shoePlan.boards[0]!.placements.every((p) => p.role === 'shoes')).toBe(true);
  });

  it('splits 12 items without accessories, long layer chains and 14 items deterministically with pages <= 9', () => {
    const items12 = [
      makeItem('top-outer', 'tops', 'down_jacket', '羽绒服'),
      makeItem('top-knit', 'tops', 'sweater_knit', '针织衫'),
      makeItem('top-shirt', 'tops', 'shirt', '衬衫'),
      makeItem('pants-a', 'pants', 'jeans', '长裤A'),
      makeItem('pants-b', 'pants', 'jeans', '长裤B'),
      makeItem('shoes-a', 'shoes', 'sneakers', '运动鞋A', { imageWidth: 1200, imageHeight: 600 }),
      makeItem('shoes-b', 'shoes', 'sneakers', '运动鞋B', { imageWidth: 1200, imageHeight: 600 }),
      ...['bag-l0', 'bag-l1', 'bag-l2', 'bag-l3', 'bag-l4'].map((id) => makeBag(id, 'tote_bag', '大托特包', 45, 35)),
    ];
    expect(items12).toHaveLength(12);
    const plan12 = solveCollageScene(items12);
    expect(plan12.boards.length).toBeGreaterThanOrEqual(2);
    expect(plan12.state, plan12.reasons.join(',')).toBe('ready');
    validatePlan(plan12, items12);
    expectVisibilityGates(plan12, items12);

    const longChain = [
      makeItem('u0', 'tops', 'down_jacket', '外套0'),
      makeItem('u1', 'tops', 'overcoat', '大衣1'),
      makeItem('u2', 'tops', 'sweater_knit', '针织衫2'),
      makeItem('u3', 'tops', 'shirt', '衬衫3'),
      makeItem('u4', 'tops', 't_shirt', 'T恤4'),
      makeItem('u5', 'tops', 't_shirt', 'T恤5'),
      makeItem('pants', 'pants', 'jeans', '长裤'),
      makeItem('shoes', 'shoes', 'sneakers', '运动鞋', { imageWidth: 1200, imageHeight: 600 }),
    ];
    const chainPlan = solveCollageScene(longChain);
    expect(chainPlan.boards.length).toBeGreaterThanOrEqual(2);
    expect(chainPlan.state).toBe('ready');
    validatePlan(chainPlan, longChain);
    expectVisibilityGates(chainPlan, longChain);
    // Upper layer continuity preserved across page segments.
    const upperItems = longChain.slice(0, 6);
    const expectedUpperIds = orderLayers(upperItems, 'upper').map((i) => upperItems[i]!.id!);
    const perBoardUpper = chainPlan.boards
      .map((b) => b.placements
        .filter((p) => p.itemIndex < 6)
        .sort((a, c) => a.z - c.z)
        .map((p) => longChain[p.itemIndex]!.id!))
      .filter((ids) => ids.length > 0);
    expect(perBoardUpper.length).toBeGreaterThanOrEqual(2);
    expect(perBoardUpper.flat()).toEqual(expectedUpperIds);

    const many = [
      ...standardPool().slice(0, 5),
      ...standardPool().slice(5, 12),
      makeBag('bag-extra', 'tote_bag', '托特包', 45, 35),
      makeItem('acc-extra-gloves', 'accessories', 'gloves', '手套'),
    ];
    expect(many).toHaveLength(14);
    const plan14 = solveCollageScene(many);
    expect(plan14.boards.length).toBe(2);
    expect(plan14.state, plan14.reasons.join(',')).toBe('ready');
    validatePlan(plan14, many);
    expectVisibilityGates(plan14, many);
    const scales = plan14.boards.flatMap((b) => b.placements).map((p) => (p.w / 100) * BOARD_W / resolveNatural(many[p.itemIndex]!, roleOf(many[p.itemIndex]!)).frameW);
    for (const s of scales) expect(s).toBeCloseTo(plan14.scale!, 8);
  });

  it('completes a 50-item scene with every item once, pages <= 9 and one shared scale', () => {
    const items: LayoutItem[] = [
      makeItem('top-outer', 'tops', 'down_jacket', '羽绒服'),
      makeItem('top-knit', 'tops', 'sweater_knit', '针织衫'),
      makeItem('top-shirt', 'tops', 'shirt', '衬衫'),
      makeItem('pants-a', 'pants', 'jeans', '长裤A'),
      makeItem('pants-b', 'pants', 'jeans', '长裤B'),
      makeItem('shoes-a', 'shoes', 'sneakers', '运动鞋A', { imageWidth: 1200, imageHeight: 600 }),
      makeItem('shoes-b', 'shoes', 'sneakers', '运动鞋B', { imageWidth: 1200, imageHeight: 600 }),
      makeBag('bag-big', 'tote_bag', '大托特包', 45, 35),
      makeBag('bag-mini', 'crossbody_bag', '斜挎包', 22, 16),
    ];
    const kinds: Array<{ cat: string; sub: string; name: string; extra?: Partial<LayoutItem> }> = [
      { cat: 'accessories', sub: 'watch', name: '手表' },
      { cat: 'accessories', sub: 'necklace', name: '项链' },
      { cat: 'jewelry', sub: 'earrings', name: '耳饰' },
      { cat: 'accessories', sub: 'sunglasses', name: '墨镜' },
      { cat: 'accessories', sub: 'belt_chain', name: '腰带' },
      { cat: 'accessories', sub: 'socks', name: '袜子' },
      { cat: 'accessories', sub: 'gloves', name: '手套' },
      { cat: 'hats', sub: 'beach_hat', name: '宽檐草帽', extra: { imageWidth: 800, imageHeight: 800 } },
    ];
    for (let i = 0; i < 41; i += 1) {
      const kind = kinds[i % kinds.length]!;
      items.push(makeItem(`acc-many-${String(i).padStart(2, '0')}`, kind.cat, kind.sub, `${kind.name}${i}`, kind.extra));
    }
    expect(items).toHaveLength(50);
    const plan = solveCollageScene(items);
    expect(plan.state, plan.reasons.join(',')).toBe('ready');
    expect(plan.audit.failures).toEqual([]);
    expect(plan.boards.length).toBeGreaterThanOrEqual(6);
    validatePlan(plan, items);
    expectVisibilityGates(plan, items);
    const byIndex = plan.boards.flatMap((b) => b.placements.map((p) => p.itemIndex));
    expect(byIndex).toHaveLength(50);
    expect(new Set(byIndex).size).toBe(50);
    const scale = plan.scale!;
    expect(Number.isFinite(scale)).toBe(true);
    for (const p of plan.boards.flatMap((b) => b.placements)) {
      const item = items[p.itemIndex]!;
      const natural = resolveNatural(item, roleOf(item));
      expect((p.w / 100) * BOARD_W).toBeCloseTo(natural.frameW * scale, 7);
      expect((p.h / 100) * BOARD_H).toBeCloseTo(natural.frameH * scale, 7);
    }
    expect(plan.audit.initialCandidates).toBeLessThanOrEqual(8);
    expect(plan.audit.fineEvals).toBeLessThanOrEqual(4);
  });
});

describe('solveCollageScene: determinism, identity ordering and explicit layers', () => {
  it('is stable under input shuffling and never mutates the input array/items', () => {
    const items = standardPool().slice(0, 8);
    const snapshot = JSON.stringify(items);
    const base = solveCollageScene(items);
    expect(base.state).toBe('ready');
    const idSet = new Set(items.map((it) => it.id));
    const variants = [
      [...items].reverse(),
      [items[3]!, items[0]!, items[7]!, items[2]!, items[5]!, items[1]!, items[6]!, items[4]!],
      [...items.slice(4), ...items.slice(0, 4)],
    ];
    const baseMap = new Map<string, CollagePlacement>();
    for (const p of base.boards.flatMap((b) => b.placements)) baseMap.set(items[p.itemIndex]!.id!, p);
    for (const variant of variants) {
      expect(JSON.stringify(items)).toBe(snapshot);
      const plan = solveCollageScene(variant);
      expect(plan.state).toBe(base.state);
      expect(plan.scale).toBeCloseTo(base.scale!, 12);
      expect(plan.reasons).toEqual(base.reasons);
      expect(plan.boards.map((b) => b.topology)).toEqual(base.boards.map((b) => b.topology));
      const variantIndex = new Map(variant.map((it, i) => [it.id!, i]));
      for (const p of plan.boards.flatMap((b) => b.placements)) {
        const id = variant[p.itemIndex]!.id!;
        expect(idSet.has(id)).toBe(true);
        expect(p.itemIndex).toBe(variantIndex.get(id));
        const ref = baseMap.get(id)!;
        expect(p.x).toBeCloseTo(ref.x, 9);
        expect(p.y).toBeCloseTo(ref.y, 9);
        expect(p.w).toBeCloseTo(ref.w, 9);
        expect(p.h).toBeCloseTo(ref.h, 9);
        expect(p.rot).toBe(ref.rot);
        expect(p.z).toBe(ref.z);
      }
    }
  });

  it('honors explicit layerOrder over category semantics for both upper and lower groups', () => {
    // Conflict: category says down_jacket is outer, explicit layerOrder puts t_shirt outside first.
    const top = makeItem('layer-top', 'tops', 't_shirt', 'T恤', { layerOrder: 1 });
    const coat = makeItem('layer-coat', 'tops', 'down_jacket', '羽绒服', { layerOrder: 5 });
    const upperItems = [coat, top];
    const upperPlan = solveCollageScene(upperItems);
    expect(upperPlan.state).toBe('ready');
    validatePlan(upperPlan, upperItems);
    const pTop = placementById(upperPlan, upperItems, 'layer-top');
    const pCoat = placementById(upperPlan, upperItems, 'layer-coat');
    expect(pTop.z).toBeLessThan(pCoat.z);
    const cx = (p: CollagePlacement) => ((p.x + p.w / 2) / 100) * BOARD_W;
    expect(cx(pCoat)).toBeGreaterThan(cx(pTop));
    const expectedUpperOrder = orderLayers([top, coat], 'upper');
    expect(expectedUpperOrder).toEqual([0, 1]);

    const leggings = makeItem('layer-leggings', 'pants', 'leggings', '打底裤', { layerOrder: 1 });
    const skirt = makeItem('layer-skirt', 'skirts', 'a_line_skirt', '半身裙', { layerOrder: 4 });
    const lowerItems = [skirt, leggings];
    const lowerPlan = solveCollageScene(lowerItems);
    expect(lowerPlan.state).toBe('ready');
    validatePlan(lowerPlan, lowerItems);
    const pLeggings = placementById(lowerPlan, lowerItems, 'layer-leggings');
    const pSkirt = placementById(lowerPlan, lowerItems, 'layer-skirt');
    // Lower z decreases outer -> inner, so the explicit outer layer (order 1) sits in front.
    expect(pLeggings.z).toBeGreaterThan(pSkirt.z);
    const cy = (p: CollagePlacement) => ((p.y + p.h / 2) / 100) * BOARD_H;
    expect(cx(pSkirt)).toBeGreaterThan(cx(pLeggings));
    expect(cy(pSkirt)).toBeLessThan(cy(pLeggings));
  });

  it('respects layerRole when no explicit layer number is present', () => {
    const base = makeItem('role-base', 'pants', 'leggings', '打底裤', { layerRole: 'base' });
    const outer = makeItem('role-skirt', 'skirts', 'a_line_skirt', '半身裙', { layerRole: 'outer' });
    const items = [base, outer];
    const plan = solveCollageScene(items);
    expect(plan.state, plan.reasons.join(',')).toBe('ready');
    validatePlan(plan, items);
    const pBase = placementById(plan, items, 'role-base');
    const pOuter = placementById(plan, items, 'role-skirt');
    expect(pOuter.z).toBeGreaterThan(pBase.z);
  });
});

describe('joint scale regressions at the public entry point', () => {
  it('keeps every physical axis, including the bag and watch, coupled across layer changes', () => {
    const pool = standardPool();
    const sleeve = makeItem('shell', 'tops', 'hardshell', '外壳', { measurements: measured({ garmentLength: 80 }) });
    const base = makeItem('liner', 'tops', 't_shirt', '短袖', { measurements: measured({ garmentLength: 60 }) });
    const pants = { ...pool[2]!, measurements: measured({ pantsOutseam: 96 }) };
    const common = [sleeve, base, pants, pool[3]!, pool[4]!, pool[6]!];
    const sizes: number[] = [];
    for (const additions of [[], [pool[0]!], [pool[0]!, pool[1]!]]) {
      const items = [...common, ...additions];
      const scene = solveCollageScene(items);
      expect(scene.state, scene.reasons.join(',')).toBe('ready');
      const layout = buildCollageLayout(items);
      expect(layout.map(p => p.itemIndex)).toEqual(items.map((_, i) => i));
      const scale = scene.scale!;
      sizes.push(scale);
      const height = (i: number) => layout[i]!.h * 2.4 * DEFAULT_FG.h;
      expect(height(0)).toBeCloseTo(160 * scale, 8);
      expect(height(1)).toBeCloseTo(120 * scale, 8);
      expect(height(2)).toBeCloseTo(192 * scale, 8);
      expect(height(0) / height(2)).toBeCloseTo(80 / 96, 8);
      expect(layout[4]!.w * 3.84 * .6).toBeCloseTo(44 * scale, 8);
      expect(height(5)).toBeCloseTo(24 * scale, 8);
      expectVisibilityGates(scene, items);
    }
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeGreaterThan(.05);
  });

  it('does not promote a tiny measured backpack to a dedicated bridge by name', () => {
    const conflicting = makeBag('pack', 'hiking_backpack', '户外背包 32L', 18, 24);
    // A horizontal view cannot verify a vertical axis. Re-test with a matching view.
    expect(resolveNatural(conflicting, 'bag').flags).toContain('axis-conflict');
    const small = { ...conflicting, imageWidth: 600, imageHeight: 800 };
    expect(resolveNatural(small, 'bag')).toMatchObject({ source: 'E1', reference: 48 });
    const large = makeBag('tote', 'tote_bag', '手提包', 48, 35);
    const items = standardPool().slice(0, 4);
    expect(solveCollageScene([...items, small]).boards[0]!.topology).toContain('bag-hem');
    expect(solveCollageScene([...items, large]).boards[0]!.topology).toContain('bag-bridge');
  });

  it('distinguishes an unreadably small physical subject from a verified placement', () => {
    const tiny = makeBag('mini', 'clutch', '小手包', 8, 6);
    const plan = solveCollageScene([tiny]);
    expect(plan.state).toBe('degraded');
    expect(plan.reasons).toContain('degraded:limited-readability');
    expect(plan.boards[0]!.placements).toHaveLength(1);
    expect(plan.scale).toBeLessThanOrEqual(1.35);
  });
});
