/**
 * M3 topology planning and natural-scale composition.
 *
 * Boards are partitioned deterministically by semantics and continuous layer
 * segments; every board is composed from the frozen natural frames using real
 * alpha-mask overlap sweeps and real body/entity contact, never AABB stand-ins.
 */
import { orderLayers } from './collageNatural';
import {
  atomKeyRectAt,
  bodyRectAt,
  coarseOcclusionFraction,
  coarseOverlapRatioAt,
  fgRectAt,
  geometryAt,
  imageToBoard,
  maskOccupiedAt,
  placementAngle,
  rectGap,
  rectOverlapArea,
  shapeGapAt,
  sweepPlacement,
  type BoardMeta,
  type PlacedGeom,
  type SceneAtom,
  type SceneRect,
} from './collageSceneScore';

export interface BoardSegment {
  ids: number[];
  kind: string;
}

export interface CompositionOption {
  upperMode: string;
  bagRoute: 'bridge' | 'side';
}

export interface ComposedBoard {
  ids: number[];
  topology: string;
  meta: BoardMeta;
  positions: Map<number, [number, number]>;
}

export interface SceneCandidate {
  name: string;
  boards: ComposedBoard[];
}

type Vec = [number, number];

const MAX_PER_BOARD = 9;
const MAX_UPPER_PER_BOARD = 4;
const MAX_LOWER_PER_BOARD = 4;
const PACK_GAP = 4;
const PACK_ROW_GAP = 6;
const NEUTRAL_TOUCH_TARGET = 0.08;
const NEUTRAL_TOUCH_MIN = 0.07;
const NEUTRAL_TOUCH_MAX = 0.09;
const NEUTRAL_TOUCH_CAP = 0.12;

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function orderedLayerIds(atoms: readonly SceneAtom[], ids: readonly number[], zone: 'upper' | 'lower'): number[] {
  if (ids.length === 0) return [];
  const items = ids.map((id) => atoms[id]!.item);
  const order = orderLayers(items, zone);
  return order.map((i) => ids[i]!);
}

function isWishlistCandidate(atom: SceneAtom): boolean {
  const id = atom.item.id;
  return typeof id === 'string' && id.startsWith('wishlist/');
}

function isGarmentRole(atom: SceneAtom): boolean {
  return atom.role === 'outer' || atom.role === 'top' || atom.role === 'one_piece' || atom.role === 'bottom';
}

export function planSceneBoards(atoms: readonly SceneAtom[]): BoardSegment[] {
  const n = atoms.length;
  if (n === 0) return [];
  const allIds = atoms.map((a) => a.orderIndex);
  const allUpper = allIds.filter((id) => {
    const r = atoms[id]!.role;
    return r === 'outer' || r === 'top';
  });
  const allLower = allIds.filter((id) => atoms[id]!.role === 'bottom');
  const ownedUpper = allUpper.filter((id) => !isWishlistCandidate(atoms[id]!));
  const ownedLower = allLower.filter((id) => !isWishlistCandidate(atoms[id]!));
  const upper = [
    ...orderedLayerIds(atoms, ownedUpper, 'upper'),
    ...allUpper.filter((id) => isWishlistCandidate(atoms[id]!)),
  ];
  const lower = [
    ...orderedLayerIds(atoms, ownedLower, 'lower'),
    ...allLower.filter((id) => isWishlistCandidate(atoms[id]!)),
  ];
  const onePieces = allIds.filter((id) => atoms[id]!.role === 'one_piece');
  const shoes = allIds.filter((id) => atoms[id]!.role === 'shoes');
  const bags = allIds.filter((id) => atoms[id]!.role === 'bag');
  const accessories = allIds.filter((id) => {
    const r = atoms[id]!.role;
    return r === 'accessory' || r === 'hat' || r === 'other';
  });
  const hasAccessories = allIds.some((id) => {
    const r = atoms[id]!.role;
    return r === 'accessory' || r === 'hat';
  });
  const superLong = ownedUpper.length > MAX_UPPER_PER_BOARD || ownedLower.length > MAX_LOWER_PER_BOARD;
  let split: boolean;
  if (n >= 13) split = true;
  else if (superLong) split = true;
  else if (n <= 9) split = false;
  else split = !hasAccessories;
  if (!split) return [{ ids: allIds, kind: 'single' }];

  // Distribute complete layer runs before adding a second shoe or bag to
  // any one board. In particular a 50-item plan may have five pairs of shoes.
  const nBoards = Math.max(Math.ceil(n / MAX_PER_BOARD),
    Math.ceil(ownedUpper.length / MAX_UPPER_PER_BOARD), Math.ceil(ownedLower.length / MAX_LOWER_PER_BOARD),
    Math.ceil(onePieces.length / 2), Math.ceil(shoes.length / 2), Math.ceil(bags.length / 3));
  const pages = Array.from({ length: nBoards }, () => [] as number[]);
  const distributeRun = (ids: number[]) => {
    let cursor = 0;
    for (let i = 0; i < nBoards; i++) {
      const count = Math.ceil((ids.length - cursor) / (nBoards - i));
      pages[i]!.push(...ids.slice(cursor, cursor + count));
      cursor += count;
    }
  };
  distributeRun(upper);
  distributeRun(lower);
  distributeRun(onePieces);
  const distribute = (ids: number[]) => {
    const used = pages.map(() => 0);
    for (const id of ids) {
      let best = -1;
      for (let i = 0; i < pages.length; i++) {
        if (pages[i]!.length >= MAX_PER_BOARD) continue;
        if (best < 0 || used[i]! < used[best]! ||
          (used[i] === used[best] && pages[i]!.length < pages[best]!.length && used[0]! > 0)) best = i;
      }
      if (best < 0) { best = pages.length; pages.push([]); used.push(0); }
      pages[best]!.push(id);
      used[best] = used[best]! + 1;
    }
  };
  distribute(shoes);
  distribute(sortBags(atoms, bags));
  const zones = new Map<string, number[]>();
  for (const id of accessories) {
    const zone = atoms[id]!.zone;
    const group = zones.get(zone) ?? [];
    group.push(id);
    zones.set(zone, group);
  }
  for (const ids of zones.values()) distribute(ids);
  return pages.filter(ids => ids.length).map(ids => ({ ids, kind: 'segment' }));
}

function upperModesForCount(count: number): string[] {
  if (count <= 1) return ['single'];
  if (count === 2) return ['two-wide', 'two-right', 'two-diag'];
  if (count === 3) return ['fan', 'three-fold', 'three-stair', 'three-tight'];
  if (count === 4) return ['fan', 'four-2+2', 'four-3+1', 'stair'];
  return ['stair', 'stair-tight'];
}

function bagPriority(atom: SceneAtom): number {
  if (atom.bagMode === 'dedicated' || atom.bagTier === 'large') return 0;
  if (atom.bagMode === 'adaptive' || atom.bagTier === 'medium') return 1;
  return 2;
}

function sortBags(atoms: readonly SceneAtom[], ids: readonly number[]): number[] {
  return [...ids].sort((a, b) => {
    const pa = bagPriority(atoms[a]!);
    const pb = bagPriority(atoms[b]!);
    if (pa !== pb) return pa - pb;
    const areaDiff = atoms[b]!.bodyArea - atoms[a]!.bodyArea;
    if (areaDiff !== 0) return areaDiff;
    return a - b;
  });
}

function bridgeCandidate(atoms: readonly SceneAtom[], ids: readonly number[]): number | null {
  const bags = sortBags(atoms, ids.filter((id) => atoms[id]!.role === 'bag'));
  if (bags.length === 0) return null;
  const top = bags[0]!;
  return bagPriority(atoms[top]!) < 2 ? top : null;
}

function boardOptions(atoms: readonly SceneAtom[], segment: BoardSegment): CompositionOption[] {
  let upperCount = 0;
  let hasGarments = false;
  for (const id of segment.ids) {
    const a = atoms[id]!;
    if ((a.role === 'outer' || a.role === 'top') && !isWishlistCandidate(a)) upperCount += 1;
    if (isGarmentRole(a)) hasGarments = true;
  }
  const upperModes = upperModesForCount(upperCount);
  const cand = bridgeCandidate(atoms, segment.ids);
  let bagRoutes: Array<'bridge' | 'side'> = ['side'];
  if (cand !== null && hasGarments) {
    bagRoutes = bagPriority(atoms[cand]!) === 0 ? ['bridge'] : ['bridge', 'side'];
  }
  const options: CompositionOption[] = [];
  for (const upperMode of upperModes) {
    for (const bagRoute of bagRoutes) options.push({ upperMode, bagRoute });
  }
  return options.slice(0, 8);
}

export function buildSceneCandidates(atoms: readonly SceneAtom[], segments: readonly BoardSegment[]): SceneCandidate[] {
  if (segments.length === 0) return [];
  const optionLists = segments.map((seg) => ({ seg, options: boardOptions(atoms, seg) }));
  const maxLen = Math.max(1, ...optionLists.map((o) => o.options.length));
  const multi = segments.length > 1;
  const limit = multi ? (atoms.length > 24 ? 3 : 4) : 8;
  const count = Math.min(limit, maxLen);
  const candidates: SceneCandidate[] = [];
  for (let c = 0; c < count; c += 1) {
    const boards: ComposedBoard[] = [];
    for (let bi = 0; bi < optionLists.length; bi += 1) {
      const list = optionLists[bi]!;
      const opt = list.options[c % list.options.length]!;
      boards.push(composeBoard(atoms, list.seg.ids, opt, bi, segments.length, list.seg.kind));
    }
    candidates.push({ name: `candidate-${c}`, boards });
  }
  return candidates;
}

interface LayerStep {
  parent: number;
  dir: Vec;
  target: number;
}

function upperSteps(mode: string, count: number): LayerStep[] {
  const steps: LayerStep[] = [];
  const add = (parent: number, dx: number, dy: number, target = 0.17): void => {
    steps.push({ parent, dir: [dx, dy], target });
  };
  if (mode === 'fan') {
    for (let k = 1; k < count; k++) add(k - 1, 1, k % 2 ? .34 : -.10, .165);
  } else if (mode === 'two-right') add(0, 0.88, 0.45, 0.17);
  else if (mode === 'two-diag') add(0, 0.68, 0.73, 0.18);
  else if (mode === 'two-wide') add(0, 1, .22, .135);
  else if (mode === 'three-fold') {
    add(0, 0.9, 0.43, 0.17);
    add(1, 0.45, 0.9, 0.17);
  } else if (mode === 'three-stair') {
    add(0, 0.85, 0.53, 0.17);
    add(1, 0.85, 0.53, 0.17);
  } else if (mode === 'three-tight') {
    add(0, 0.78, 0.63, 0.18);
    add(1, 0.78, 0.63, 0.18);
  } else if (mode === 'four-2+2') {
    add(0, 0.92, 0.38, 0.17);
    add(0, .31, .95, .155);
    add(1, .47, .88, .155);
  } else if (mode === 'four-3+1') {
    // Keep three shoulders in one broken line and tuck the fourth
    // garment against the third. Three steep drops would form a staircase.
    add(0, 1, .27, .19);
    add(1, 1, .12, .18);
    add(2, .74, .75, .19);
  } else if (mode === 'stair-tight') {
    for (let k = 1; k < count; k += 1) add(k - 1, 0.78, 0.63, 0.18);
  } else {
    // 'stair' and any fallback: diagonal staircase.
    for (let k = 1; k < count; k += 1) add(k - 1, 0.85, 0.53, 0.17);
  }
  while (steps.length < count - 1) add(steps.length, 0.8, 0.6, 0.17);
  return steps.slice(0, Math.max(0, count - 1));
}

function unionRects(rects: readonly SceneRect[]): SceneRect {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const r of rects) {
    if (r.left < left) left = r.left;
    if (r.top < top) top = r.top;
    if (r.right > right) right = r.right;
    if (r.bottom > bottom) bottom = r.bottom;
  }
  if (!Number.isFinite(left)) {
    left = 0;
    top = 0;
    right = 0;
    bottom = 0;
  }
  return {
    left,
    top,
    right,
    bottom,
    cx: (left + right) / 2,
    cy: (top + bottom) / 2,
    w: right - left,
    h: bottom - top,
  };
}

function packFreestanding(atoms: readonly SceneAtom[], ids: readonly number[]): Map<number, Vec> {
  const positions = new Map<number, Vec>();
  if (ids.length === 0) return positions;
  const dims = ids.map((id) => ({ id, w: atoms[id]!.fgW, h: atoms[id]!.fgH }))
    .sort((a, b) => {
      const priority = (id: number) => atoms[id]!.role === 'bag' ? 0 : atoms[id]!.role === 'shoes' ? 1 : 2;
      return priority(a.id) - priority(b.id) || b.h - a.h || a.id - b.id;
    });
  const area = dims.reduce((sum, d) => sum + d.w * d.h, 0);
  const maxW = Math.max(...dims.map((d) => d.w));
  const targetWidth = ids.length === 1 ? maxW : clamp(Math.sqrt(area * 2.6), maxW, 360);
  const rows: Array<{ items: typeof dims; width: number; height: number }> = [];
  let current: typeof dims = [];
  let curW = 0;
  let curH = 0;
  for (const d of dims) {
    const nextW = current.length === 0 ? d.w : curW + PACK_GAP + d.w;
    if (current.length > 0 && nextW > targetWidth) {
      rows.push({ items: current, width: curW, height: curH });
      current = [];
      curW = 0;
      curH = 0;
    }
    curW = current.length === 0 ? d.w : curW + PACK_GAP + d.w;
    curH = Math.max(curH, d.h);
    current.push(d);
  }
  if (current.length > 0) rows.push({ items: current, width: curW, height: curH });
  const totalH = rows.reduce((sum, r) => sum + r.height, 0) + PACK_ROW_GAP * (rows.length - 1);
  let yTop = -totalH / 2;
  for (const row of rows) {
    let xLeft = -row.width / 2;
    for (const d of row.items) {
      const atom = atoms[d.id]!;
      const centerX = xLeft + d.w / 2;
      const centerY = yTop + (row.height - d.h) / 2 + d.h / 2;
      positions.set(d.id, [centerX - atom.fgOffsetX, centerY - atom.fgOffsetY]);
      xLeft += d.w + PACK_GAP;
    }
    yTop += row.height + PACK_ROW_GAP;
  }
  // Recenter around origin (row widths may differ).
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const id of ids) {
    const r = fgRectAt(atoms[id]!, positions.get(id)!);
    if (r.left < minX) minX = r.left;
    if (r.right > maxX) maxX = r.right;
    if (r.top < minY) minY = r.top;
    if (r.bottom > maxY) maxY = r.bottom;
  }
  const dx = -(minX + maxX) / 2;
  const dy = -(minY + maxY) / 2;
  for (const id of ids) {
    const p = positions.get(id)!;
    positions.set(id, [p[0] + dx, p[1] + dy]);
  }
  return positions;
}

interface MainEntry {
  id: number;
  atom: SceneAtom;
  pos: Vec;
  rect: SceneRect;
  fgRect: SceneRect;
}

function placeBridgeBag(
  atoms: readonly SceneAtom[],
  bagId: number,
  sideU: readonly number[],
  sideL: readonly number[],
  occlusionIds: readonly number[],
  pos: Map<number, Vec>,
): Vec {
  const bag = atoms[bagId]!;
  const bw = bag.bodyW;
  const bh = bag.bodyH;
  const pick = (ids: readonly number[], fn: (r: SceneRect) => number, mode: 'max' | 'min'): number | undefined => {
    let bestId: number | undefined;
    let bestVal = mode === 'max' ? -Infinity : Infinity;
    for (const id of ids) {
      if (!pos.has(id)) continue;
      const r = fgRectAt(atoms[id]!, pos.get(id)!);
      const v = fn(r);
      if (mode === 'max' ? v > bestVal : v < bestVal) {
        bestVal = v;
        bestId = id;
      }
    }
    return bestId;
  };
  const refU = sideU.length > 0
    ? pick(sideU, (r) => (sideL.length > 0 ? r.right : r.bottom), 'max')
    : undefined;
  const refL = sideL.length > 0 ? pick(sideL, (r) => r.left, 'min') : undefined;
  let base: Vec;
  if (refU !== undefined && refL !== undefined) {
    const rU = fgRectAt(atoms[refU]!, pos.get(refU)!);
    const rL = fgRectAt(atoms[refL]!, pos.get(refL)!);
    const sideSpace = rL.left - rU.right;
    // A short outer skirt can end well above a legging. Let the bag
    // meet its hem in the negative space, keeping contact with both sides.
    const lowerReach = Math.max(...sideL.map(id => fgRectAt(atoms[id]!, pos.get(id)!).bottom));
    const drop = Math.min(.32 * bh, .58 * (lowerReach - rL.bottom));
    base = [(rU.right + rL.left) / 2, sideSpace > 0
      ? Math.min(rU.bottom + .04 * bh, rL.bottom - .33 * bh + drop)
      : Math.min(rU.bottom, rL.bottom) + .3 * bh];
  } else if (refU !== undefined) {
    const rU = fgRectAt(atoms[refU]!, pos.get(refU)!);
    // A dress, long coat or lone upper already uses the space below its
    // hem for shoes. Bring the body alongside the hem, leaving the toe free.
    base = [rU.right + .37 * bw, rU.bottom - .39 * bh];
  } else if (refL !== undefined) {
    const rL = fgRectAt(atoms[refL]!, pos.get(refL)!);
    base = [rL.left - .37 * bw, rL.bottom - .39 * bh];
  } else {
    base = [0, 0];
  }
  const sideEntries: MainEntry[] = [];
  for (const id of [...(refU !== undefined ? [refU] : []), ...(refL !== undefined ? [refL] : [])]) {
    const atom = atoms[id]!;
    const p = pos.get(id)!;
    sideEntries.push({ id, atom, pos: p, rect: fgRectAt(atom, p), fgRect: fgRectAt(atom, p) });
  }
  const occEntries: MainEntry[] = [];
  for (const id of occlusionIds) {
    if (!pos.has(id)) continue;
    const atom = atoms[id]!;
    const p = pos.get(id)!;
    occEntries.push({ id, atom, pos: p, rect: fgRectAt(atom, p), fgRect: fgRectAt(atom, p) });
  }
  const dxs = [-0.18, -0.09, 0, 0.09, 0.18];
  const dys = [-0.24, -0.12, 0, 0.12, 0.24];
  let best: Vec = base;
  let bestCost = Infinity;
  for (const dxf of dxs) {
    for (const dyf of dys) {
      const cand: Vec = [base[0] + dxf * bw, base[1] + dyf * bh];
      const myBody = bodyRectAt(bag, cand);
      const myFg = fgRectAt(bag, cand);
      let cost = 0.5 * (Math.abs(dxf) + Math.abs(dyf));
      for (const e of sideEntries) {
        const rg = rectGap(myBody, e.rect);
        if (rg > 40) {
          cost += 80 + rg * 2;
          continue;
        }
        const ov = coarseOverlapRatioAt(bag, cand, e.atom, e.pos);
        const gap = ov > 0 ? 0 : shapeGapAt(bag, cand, e.atom, e.pos);
        cost += gap * 8 - Math.min(ov, 0.06) * 340;
      }
      for (const e of occEntries) {
        if (rectGap(myFg, e.fgRect) > 0) continue;
        const occ = coarseOcclusionFraction(e.atom, e.pos, bag, cand);
        cost += Math.max(0, occ - 0.1) * 240 + occ * occ * 40;
        if (e.atom.role === 'shoes') cost += occ * 240;
      }
      if (cost < bestCost - 1e-9) {
        bestCost = cost;
        best = cand;
      }
    }
  }
  return best;
}

function placeSideBag(
  atoms: readonly SceneAtom[],
  bagId: number,
  smallHostId: number | null,
  sharedHem: boolean,
  contactIds: readonly number[],
  occlusionIds: readonly number[],
  placedBagIds: readonly number[],
  pos: Map<number, Vec>,
): Vec {
  const bag = atoms[bagId]!;
  const bw = bag.bodyW;
  const bh = bag.bodyH;
  const toEntries = (ids: readonly number[]): MainEntry[] => ids.flatMap((id) => {
    if (!pos.has(id)) return [];
    const atom = atoms[id]!;
    const p = pos.get(id)!;
    return [{ id, atom, pos: p, rect: fgRectAt(atom, p), fgRect: fgRectAt(atom, p) }];
  });
  const contactAll = toEntries(contactIds);
  const occAll = toEntries(occlusionIds);
  const hostEntry = smallHostId !== null ? contactAll.find((e) => e.id === smallHostId) ?? null : null;
  const contactTargets = hostEntry ? [hostEntry] : contactAll;
  const placedBags: MainEntry[] = toEntries(placedBagIds);
  const cluster = unionRects(contactAll.map((e) => e.rect));
  const bases: Vec[] = [];
  if (hostEntry) {
    const hr = hostEntry.fgRect;
    // Bag body slightly overlaps the coat/main hem on the lower-left.
    for (const x of [.05, .20, .35, .5]) {
      bases.push([hr.left + x * bw, hr.bottom - .28 * bh]);
    }
    // Two compact bags cannot both occupy the same corner. Try the adjacent
    // seam and the remaining hem using full silhouettes, including handles.
    // The ordinary single-bag seed and the scene-wide scale stay untouched.
    const prior = placedBags.filter(e => e.atom.bagTier === 'small');
    if (sharedHem) {
      for (const x of [-.4, -.26, -.1]) {
        bases.push([hr.left + x * bw, hr.bottom - .12 * bh]);
      }
    }
    if (prior.length) {
      const used = unionRects(prior.map(e => e.fgRect));
      const bounds = fgRectAt(bag, [0, 0]);
      const outside = prior.reduce((a, b) => a.fgRect.left <= b.fgRect.left ? a : b);
      const above = outside.fgRect.top - bounds.bottom - 1;
      const next = used.right - bounds.left + 1;
      for (const inset of [.17, .32, .45, .59]) {
        bases.push([hr.left - inset * bw, above], [next, hr.bottom + inset * bh]);
      }
    }
  } else {
    const H = cluster.bottom - cluster.top;
    bases.push(
      [cluster.right + 0.22 * bw, cluster.bottom - 0.3 * bh],
      [cluster.right + 0.22 * bw, cluster.top + 0.55 * H],
      [cluster.left - 0.22 * bw, cluster.bottom - 0.3 * bh],
      [cluster.left - 0.22 * bw, cluster.top + 0.5 * H],
      [cluster.right - 0.25 * bw, cluster.top + 0.1 * bh],
      [cluster.left + 0.25 * bw, cluster.top + 0.1 * bh],
      [cluster.right + 0.45 * bw, cluster.bottom - 0.3 * bh],
      [cluster.right + 0.45 * bw, cluster.top + 0.55 * H],
      [cluster.left - 0.45 * bw, cluster.bottom - 0.3 * bh],
      [cluster.left - 0.45 * bw, cluster.top + 0.5 * H],
    );
  }
  // Leave the head/ear cluster a landing spot at the outer shoulder.
  const shoulder = atoms.some(a => a.role === 'hat' || a.zone === 'head' || a.zone === 'ear')
    ? contactAll[0]?.fgRect : undefined;
  const costAt = (cand: Vec): number => {
    const myBody = bodyRectAt(bag, cand);
    const myFg = fgRectAt(bag, cand);
    let cost = 0;
    if (shoulder && myFg.left < shoulder.cx && myFg.right > shoulder.left - 32 &&
        myFg.top < shoulder.top + 12 && myFg.bottom > shoulder.top - 32) cost += 160;
    for (const pb of placedBags) {
      const rg = rectGap(myFg, pb.fgRect);
      if (rg > 0) continue;
      const ov = coarseOverlapRatioAt(bag, cand, pb.atom, pb.pos);
      const fgOv = rectOverlapArea(myFg, pb.fgRect) / Math.max(1, myFg.w * myFg.h);
      cost += ov * 1200 + fgOv * 420;
    }
    let minGap = Infinity;
    let maxOv = 0;
    for (const e of contactTargets) {
      const rg = rectGap(myBody, e.rect);
      if (rg > 36) {
        if (rg < minGap) minGap = rg + 12;
        continue;
      }
      const ov = coarseOverlapRatioAt(bag, cand, e.atom, e.pos);
      const gap = ov > 0 ? 0 : shapeGapAt(bag, cand, e.atom, e.pos);
      if (gap < minGap) minGap = gap;
      if (ov > maxOv) maxOv = ov;
    }
    if (!Number.isFinite(minGap)) minGap = 60;
    cost += minGap * 7 - Math.min(maxOv, 0.05) * 300;
    const occlTargets = hostEntry ? [hostEntry, ...occAll.filter((e) => e.id !== hostEntry.id)] : occAll;
    for (const e of occlTargets) {
      if (rectGap(myFg, e.fgRect) > 0) continue;
      const occ = coarseOcclusionFraction(e.atom, e.pos, bag, cand);
      cost += Math.max(0, occ - 0.1) * 240 + occ * occ * 30;
    }
    return cost;
  };
  let bestBase = bases[0]!;
  let bestCost = Infinity;
  for (const base of bases) {
    const c = costAt(base);
    if (c < bestCost - 1e-9) {
      bestCost = c;
      bestBase = base;
    }
  }
  let best = bestBase;
  const refineX = [-0.12, 0, 0.12];
  const refineY = [-0.12, 0, 0.12];
  for (const rx of refineX) {
    for (const ry of refineY) {
      const cand: Vec = [bestBase[0] + rx * bw, bestBase[1] + ry * bh];
      const c = costAt(cand) + 0.05 * (Math.abs(rx) + Math.abs(ry));
      if (c < bestCost - 1e-9) {
        bestCost = c;
        best = cand;
      }
    }
  }
  return best;
}

// Estimate a visible cuff at the lower end of the outer sleeve. Sampling the
// edge of the foreground avoids a wrist floating next to a short sleeve.
// A straight or unreadable silhouette falls back to the original side search.
function sleeveEnd(host: SceneAtom, rect: SceneRect): Vec | undefined {
  const { size, data, source, box } = host.mask;
  if (source !== 'alpha' || size < 12 || !['outer', 'top', 'one_piece'].includes(host.role)) return;
  const edge: number[] = [];
  for (let y = 0; y < size; y++) {
    let x = 0;
    while (x < size && !data[y * size + x]) x++;
    edge.push(x);
  }
  const rim = Math.min(...edge.slice(Math.floor(.13 * size), Math.ceil(.7 * size)));
  if (rim > .15 * size) return;
  for (let y = Math.floor(.85 * size); y > .18 * size; y--) {
    if (edge[y]! > rim + .09 * size || edge[y - 1]! > rim + .1 * size) continue;
    const f = host.natural.foreground;
    const u = (box.x + box.w * (edge[y]! + .5) / size - f.x) / f.w;
    const v = (box.y + box.h * (y + .5) / size - f.y) / f.h;
    return [rect.left + rect.w * u, rect.top + rect.h * v];
  }
}

function placeAccessory(
  atoms: readonly SceneAtom[],
  accId: number,
  hostId: number,
  contactIds: readonly number[],
  placedAccIds: readonly number[],
  placedBagIds: readonly number[],
  pos: Map<number, Vec>,
): Vec {
  const acc = atoms[accId]!;
  const host = atoms[hostId]!;
  const hostPos = pos.get(hostId)!;
  const hostRect = host.isBag ? bodyRectAt(host, hostPos) : fgRectAt(host, hostPos);
  const hostFg = fgRectAt(host, hostPos);
  const aw = acc.fgW;
  const ah = acc.fgH;
  const keyRect = atomKeyRectAt(host, hostPos);
  const candidates: Vec[] = [];
  const cuff = acc.zone === 'wrist' ? sleeveEnd(host, hostFg) : undefined;
  if (cuff) {
    for (const dy of [.18, 0, -.22]) {
      for (const dx of [-.27, -.42, -.12]) candidates.push([cuff[0] + dx * aw, cuff[1] + dy * ah]);
    }
  }
  const isTopLeft = acc.role === 'hat' || acc.zone === 'head' || acc.zone === 'ear';
  if (isTopLeft) {
    const bx = hostFg.left - 0.15 * aw;
    const by = hostFg.top - 0.05 * ah;
    candidates.push(
      [bx, by],
      [bx, by - 0.35 * ah],
      [bx - 0.35 * aw, by + 0.1 * ah],
      [bx + 0.25 * aw, by - 0.35 * ah],
      [hostFg.left + 0.05 * aw, hostFg.top + 0.15 * ah],
    );
  } else {
    let baseT = 0.16;
    if (acc.zone === 'wrist') baseT = 0.64;
    else if (acc.zone === 'waist') baseT = host.role === 'bottom' ? 0.18 : 0.36;
    else if (acc.zone === 'feet') baseT = host.role === 'shoes' ? 0.45 : 0.86;
    else if (acc.zone === 'bag') baseT = 0.35;
    else if (acc.zone === 'neck' || acc.zone === 'chest') baseT = 0.16;
    const baseY = hostRect.top + baseT * hostRect.h;
    for (const side of [1, -1]) {
      const x = side === 1 ? hostRect.right + 0.05 * aw : hostRect.left - 0.05 * aw;
      const aroundNeck = acc.zone === 'neck' || acc.zone === 'chest';
      for (const dyMul of aroundNeck ? [0, .2, -.15, .35] : [0, .6, -.6, 1.2, -1.2, 1.8, -1.8]) {
        candidates.push([x, baseY + dyMul * ah]);
      }
    }
  }
  const mainEntries: MainEntry[] = contactIds.flatMap((id) => {
    if (!pos.has(id)) return [];
    const atom = atoms[id]!;
    const p = pos.get(id)!;
    return [{ id, atom, pos: p, rect: fgRectAt(atom, p), fgRect: fgRectAt(atom, p) }];
  });
  const prevAcc: MainEntry[] = placedAccIds.flatMap((id) => {
    if (!pos.has(id)) return [];
    const atom = atoms[id]!;
    const p = pos.get(id)!;
    return [{ id, atom, pos: p, rect: fgRectAt(atom, p), fgRect: fgRectAt(atom, p) }];
  });
  const prevBags: MainEntry[] = placedBagIds.flatMap((id) => {
    if (!pos.has(id)) return [];
    const atom = atoms[id]!;
    const p = pos.get(id)!;
    return [{ id, atom, pos: p, rect: fgRectAt(atom, p), fgRect: fgRectAt(atom, p) }];
  });
  let best = candidates[0]!;
  let bestCost = Infinity;
  candidates.forEach((cand, idx) => {
    const myRect = fgRectAt(acc, cand);
    let cost = idx * 0.05;
    if (acc.zone === 'neck' || acc.zone === 'chest') {
      cost += Math.abs(cand[1] - (hostFg.top + .19 * hostFg.h)) * .45;
    }
    if (acc.zone === 'wrist') {
      cost += cuff
        ? Math.hypot(cand[0] - cuff[0] + .26 * aw, cand[1] - cuff[1] - .12 * ah)
        : .8 * Math.abs(cand[1] - (hostFg.top + .6 * hostFg.h));
      if (cand[0] > hostFg.cx && contactIds.length > 1) cost += 12;
    }
    const keyOv = rectOverlapArea(myRect, keyRect) / Math.max(1, hostFg.w * hostFg.h);
    cost += keyOv * 1400;
    for (const e of prevAcc) {
      const ovRect = rectOverlapArea(myRect, e.fgRect);
      if (ovRect <= 0) continue;
      const ov = coarseOverlapRatioAt(acc, cand, e.atom, e.pos);
      cost += ov * 360 + (ovRect / Math.max(1, myRect.w * myRect.h)) * 90;
    }
    for (const e of prevBags) {
      const ovRect = rectOverlapArea(myRect, e.fgRect);
      if (ovRect <= 0) continue;
      cost += (ovRect / Math.max(1, myRect.w * myRect.h)) * 420;
    }
    const rg = rectGap(myRect, hostRect);
    if (rg > 30) {
      cost += 60 + rg * 2;
    } else {
      const ov = coarseOverlapRatioAt(acc, cand, host, hostPos);
      const gap = ov > 0 ? 0 : shapeGapAt(acc, cand, host, hostPos);
      cost += Math.min(gap, 50) * 5 - Math.min(ov, 0.08) * 160;
    }
    for (const e of mainEntries) {
      if (rectGap(myRect, e.fgRect) > 0) continue;
      const occ = coarseOcclusionFraction(e.atom, e.pos, acc, cand);
      cost += occ * 600;
    }
    if (cost < bestCost - 1e-9) {
      bestCost = cost;
      best = cand;
    }
  });
  return best;
}

function placeShoes(
  atoms: readonly SceneAtom[],
  shoeIds: readonly number[],
  refId: number,
  pos: Map<number, Vec>,
): void {
  const refAtom = atoms[refId]!;
  const refPos = pos.get(refId)!;
  const refRect = fgRectAt(refAtom, refPos);
  const placedShoes: number[] = [];
  shoeIds.forEach((sid, idx) => {
    const atom = atoms[sid]!;
    let base: Vec;
    if (atom.isTallBoot) {
      const stagger = idx > 0 ? idx * atom.fgW * 0.55 : 0;
      base = [refRect.right + 0.1 * atom.fgW + stagger, refRect.bottom + 0.03 * atom.fgH + (idx % 2) * atom.fgH * 0.12];
    } else {
      let frac: number;
      if (shoeIds.length === 1) frac = .09;
      else if (shoeIds.length === 2) frac = idx === 0 ? 0.22 : -0.22;
      else frac = 0.26 - (idx / Math.max(1, shoeIds.length - 1)) * 0.52;
      base = [refRect.cx + frac * refRect.w, refRect.bottom + .34 * atom.fgH];
    }
    const dxs = [0, -0.14, 0.14, -0.28, 0.28];
    const dys = [0, -0.1, 0.1];
    let best = base;
    let bestCost = Infinity;
    for (const dxf of dxs) {
      for (const dyf of dys) {
        const cand: Vec = [base[0] + dxf * atom.fgW, base[1] + dyf * atom.fgH];
        const ov = coarseOverlapRatioAt(atom, cand, refAtom, refPos);
        const gap = ov > 0 ? 0 : shapeGapAt(atom, cand, refAtom, refPos);
        let cost = gap * 8 + Math.abs(ov - .08) * 40;
        // Prefer a toe just beyond the leg over maximum pixel contact at the
        // far corner. Keep the bridge lane free where a lower meets a bag.
        if (!atom.isTallBoot && shoeIds.length === 1) {
          cost += Math.abs(dxf) * 15 + Math.max(0, -dxf) * 4 + Math.max(0, ov - .14) * 80;
        }
        for (const pid of placedShoes) {
          const pov = coarseOverlapRatioAt(atom, cand, atoms[pid]!, pos.get(pid)!);
          cost += pov * 220 + (pov > 0.35 ? 200 : 0);
        }
        cost += (Math.abs(dxf) + Math.abs(dyf)) * 0.05;
        if (cost < bestCost - 1e-9) {
          bestCost = cost;
          best = cand;
        }
      }
    }
    pos.set(sid, best);
    placedShoes.push(sid);
  });
}

interface NeutralShape {
  atom: SceneAtom;
  geom: PlacedGeom;
  bounds: SceneRect;
  sampleX: Float64Array;
  sampleY: Float64Array;
  sampleCount: number;
  keyX: Float64Array;
  keyY: Float64Array;
}

interface NeutralPeer {
  shape: NeutralShape;
  front: boolean;
}

interface NeutralPairMetrics {
  maxPair: number;
  unionCandCover: number;
}

function rotatedFgBoundsAt(
  atom: SceneAtom,
  pos: readonly [number, number],
  rot: number,
): SceneRect {
  const g = geometryAt(atom, pos[0], pos[1], 1, rot);
  const box = atom.natural.foreground;
  const boxX = [box.x, box.x + box.w, box.x + box.w, box.x];
  const boxY = [box.y, box.y, box.y + box.h, box.y + box.h];
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (let i = 0; i < 4; i += 1) {
    const [bx, by] = imageToBoard(g, boxX[i]!, boxY[i]!);
    if (bx < left) left = bx;
    if (bx > right) right = bx;
    if (by < top) top = by;
    if (by > bottom) bottom = by;
  }
  return {
    left,
    top,
    right,
    bottom,
    cx: (left + right) / 2,
    cy: (top + bottom) / 2,
    w: right - left,
    h: bottom - top,
  };
}

function makeNeutralShape(
  atom: SceneAtom,
  pos: readonly [number, number],
  rot: number,
): NeutralShape {
  const geom = geometryAt(atom, pos[0], pos[1], 1, rot);
  const bounds = rotatedFgBoundsAt(atom, pos, rot);
  const set = atom.entity;
  // This is a position probe, not the visibility gate. Stratify by occupied
  // cells instead of walking every source pixel at every search offset.
  const total = Math.min(113, set.fineTotal);
  const sampleX = new Float64Array(total);
  const sampleY = new Float64Array(total);
  const keyXs: number[] = [];
  const keyYs: number[] = [];
  for (let i = 0; i < total; i += 1) {
    const j = Math.floor((i + .5) * set.fineTotal / total);
    const [bx, by] = imageToBoard(geom, set.fine[j * 2]!, set.fine[j * 2 + 1]!);
    sampleX[i] = bx;
    sampleY[i] = by;
    if (set.keyFine[j]) {
      keyXs.push(bx);
      keyYs.push(by);
    }
  }
  return {
    atom,
    geom,
    bounds,
    sampleX,
    sampleY,
    sampleCount: total,
    keyX: Float64Array.from(keyXs),
    keyY: Float64Array.from(keyYs),
  };
}

function neutralShapeOccupies(shape: NeutralShape, bx: number, by: number): boolean {
  const g = shape.geom;
  const dx = bx - g.cx;
  const dy = by - g.cy;
  const u = 0.5 + (g.cos * dx + g.sin * dy) * g.invDw;
  const v = 0.5 + (-g.sin * dx + g.cos * dy) * g.invDh;
  return maskOccupiedAt(shape.atom.mask, u, v);
}

function neutralCandidateOccupies(
  samples: NeutralShape,
  px: number,
  py: number,
  bx: number,
  by: number,
): boolean {
  const g = samples.geom;
  const cx = px + g.cx;
  const cy = py + g.cy;
  const dx = bx - cx;
  const dy = by - cy;
  const u = 0.5 + (g.cos * dx + g.sin * dy) * g.invDw;
  const v = 0.5 + (-g.sin * dx + g.cos * dy) * g.invDh;
  return maskOccupiedAt(samples.atom.mask, u, v);
}

function probeNeutralPeers(
  samples: NeutralShape,
  peers: readonly NeutralPeer[],
  pos: readonly [number, number],
): NeutralPairMetrics {
  const total = samples.sampleCount;
  if (total <= 0 || peers.length === 0) return { maxPair: 0, unionCandCover: 0 };
  const hits = new Array<number>(peers.length).fill(0);
  let union = 0;
  const px = pos[0];
  const py = pos[1];
  for (let i = 0; i < total; i += 1) {
    const bx = px + samples.sampleX[i]!;
    const by = py + samples.sampleY[i]!;
    let any = false;
    for (let p = 0; p < peers.length; p += 1) {
      if (neutralShapeOccupies(peers[p]!.shape, bx, by)) {
        hits[p] = hits[p]! + 1;
        any = true;
      }
    }
    if (any) union += 1;
  }
  let maxPair = 0;
  for (let p = 0; p < peers.length; p += 1) {
    const peer = peers[p]!.shape;
    let ratio: number;
    if (samples.atom.bodyArea <= peer.atom.bodyArea) {
      ratio = hits[p]! / total;
    } else {
      const peerTotal = peer.sampleCount;
      if (peerTotal <= 0) {
        ratio = 0;
      } else {
        let peerHits = 0;
        for (let i = 0; i < peerTotal; i += 1) {
          if (neutralCandidateOccupies(samples, px, py, peer.sampleX[i]!, peer.sampleY[i]!)) {
            peerHits += 1;
          }
        }
        ratio = peerHits / peerTotal;
      }
    }
    if (ratio > maxPair) maxPair = ratio;
  }
  return { maxPair, unionCandCover: union / total };
}

function neutralCandidateBounds(
  samples: NeutralShape,
  pos: readonly [number, number],
): SceneRect {
  const b = samples.bounds;
  const left = pos[0] + b.left;
  const right = pos[0] + b.right;
  const top = pos[1] + b.top;
  const bottom = pos[1] + b.bottom;
  return {
    left,
    top,
    right,
    bottom,
    cx: (left + right) / 2,
    cy: (top + bottom) / 2,
    w: right - left,
    h: bottom - top,
  };
}

function neutralPairRank(metrics: NeutralPairMetrics): number {
  let cost = Math.abs(metrics.maxPair - NEUTRAL_TOUCH_TARGET) * 120;
  if (metrics.maxPair <= 1e-9) cost += 600;
  if (metrics.maxPair < NEUTRAL_TOUCH_MIN) {
    cost += 140 + (NEUTRAL_TOUCH_MIN - metrics.maxPair) * 4000;
  } else if (metrics.maxPair > NEUTRAL_TOUCH_MAX) {
    cost += 140 + (metrics.maxPair - NEUTRAL_TOUCH_MAX) * 4000;
  }
  if (metrics.maxPair > NEUTRAL_TOUCH_CAP) {
    cost += 9000 + (metrics.maxPair - NEUTRAL_TOUCH_CAP) * 70000;
  }
  if (metrics.unionCandCover > NEUTRAL_TOUCH_CAP) {
    cost += 4500 + (metrics.unionCandCover - NEUTRAL_TOUCH_CAP) * 50000;
  } else if (metrics.unionCandCover > NEUTRAL_TOUCH_MAX) {
    cost += (metrics.unionCandCover - NEUTRAL_TOUCH_MAX) * 800;
  }
  return cost;
}

function tuneNeutralLine(
  samples: NeutralShape,
  peers: readonly NeutralPeer[],
  posAt: (d: number) => Vec,
  maxPen: number,
): { pos: Vec; metrics: NeutralPairMetrics } {
  let bestPos = posAt(0);
  let bestMetrics = probeNeutralPeers(samples, peers, bestPos);
  let bestRank = neutralPairRank(bestMetrics);
  const consider = (d: number): NeutralPairMetrics => {
    const pos = posAt(d);
    const metrics = probeNeutralPeers(samples, peers, pos);
    const rank = neutralPairRank(metrics);
    if (rank < bestRank - 1e-9) {
      bestRank = rank;
      bestPos = pos;
      bestMetrics = metrics;
    }
    return metrics;
  };
  let lo = 0;
  let hi = 0;
  let bracketed = false;
  if (bestMetrics.maxPair >= NEUTRAL_TOUCH_TARGET) {
    let d = -Math.max(0.5, maxPen * 0.25);
    let prevD = 0;
    while (d >= -maxPen - 1e-9) {
      const metrics = consider(d);
      if (metrics.maxPair < NEUTRAL_TOUCH_TARGET) {
        lo = d;
        hi = prevD;
        bracketed = true;
        break;
      }
      prevD = d;
      d *= 2;
    }
    if (!bracketed && prevD < -1e-9) {
      lo = prevD;
      hi = 0;
      bracketed = true;
    }
  } else {
    const steps = 5;
    let prevD = 0;
    for (let i = 1; i <= steps; i += 1) {
      const d = (maxPen * i) / steps;
      const metrics = consider(d);
      if (metrics.maxPair >= NEUTRAL_TOUCH_TARGET) {
        lo = prevD;
        hi = d;
        bracketed = true;
        break;
      }
      prevD = d;
    }
  }
  if (bracketed) {
    for (let iter = 0; iter < 4; iter += 1) {
      const mid = (lo + hi) / 2;
      const metrics = consider(mid);
      if (metrics.maxPair < NEUTRAL_TOUCH_TARGET) lo = mid;
      else hi = mid;
    }
  }
  return { pos: bestPos, metrics: bestMetrics };
}

function neutralPlacementCost(
  samples: NeutralShape,
  peers: readonly NeutralPeer[],
  obstacles: readonly NeutralShape[],
  pos: readonly [number, number],
  oldBounds: SceneRect,
  pairMetrics: NeutralPairMetrics,
): number {
  let cost = neutralPairRank(pairMetrics);
  const cb = neutralCandidateBounds(samples, pos);
  let obstacleOverlap = 0;
  for (const obstacle of obstacles) {
    if (rectOverlapArea(cb, obstacle.bounds) <= 0) continue;
    let candHits = 0;
    for (let i = 0; i < samples.sampleCount; i += 1) {
      if (neutralShapeOccupies(obstacle, pos[0] + samples.sampleX[i]!, pos[1] + samples.sampleY[i]!)) {
        candHits += 1;
      }
    }
    let obsHits = 0;
    for (let i = 0; i < obstacle.sampleCount; i += 1) {
      if (neutralCandidateOccupies(samples, pos[0], pos[1], obstacle.sampleX[i]!, obstacle.sampleY[i]!)) {
        obsHits += 1;
      }
    }
    const candCov = samples.sampleCount > 0 ? candHits / samples.sampleCount : 0;
    const obsCov = obstacle.sampleCount > 0 ? obsHits / obstacle.sampleCount : 0;
    const cov = Math.max(candCov, obsCov);
    if (cov > obstacleOverlap) obstacleOverlap = cov;
  }
  cost += obstacleOverlap * 80000 + (obstacleOverlap > 1e-6 ? 8000 : 0);
  let candKeyCover = 0;
  const keyTotal = samples.keyX.length;
  if (keyTotal > 0) {
    let covered = 0;
    for (let i = 0; i < keyTotal; i += 1) {
      const bx = pos[0] + samples.keyX[i]!;
      const by = pos[1] + samples.keyY[i]!;
      let hit = false;
      for (const peer of peers) {
        if (peer.front && neutralShapeOccupies(peer.shape, bx, by)) {
          hit = true;
          break;
        }
      }
      if (!hit) {
        for (const obstacle of obstacles) {
          if (rectOverlapArea(cb, obstacle.bounds) > 0 && neutralShapeOccupies(obstacle, bx, by)) {
            hit = true;
            break;
          }
        }
      }
      if (hit) covered += 1;
    }
    candKeyCover = covered / keyTotal;
  }
  let peerKeyCover = 0;
  for (const peer of peers) {
    if (peer.front) continue;
    const peerKeyTotal = peer.shape.keyX.length;
    if (peerKeyTotal === 0) continue;
    let covered = 0;
    for (let i = 0; i < peerKeyTotal; i += 1) {
      if (neutralCandidateOccupies(samples, pos[0], pos[1], peer.shape.keyX[i]!, peer.shape.keyY[i]!)) {
        covered += 1;
      }
    }
    const fraction = covered / peerKeyTotal;
    if (fraction > peerKeyCover) peerKeyCover = fraction;
  }
  cost += peerKeyCover * 8000;
  cost += candKeyCover * 1500;
  const addedW = Math.max(0, cb.right - oldBounds.right) + Math.max(0, oldBounds.left - cb.left);
  const addedH = Math.max(0, cb.bottom - oldBounds.bottom) + Math.max(0, oldBounds.top - cb.top);
  cost += (addedW + addedH) * 0.5;
  return cost;
}

function placeNeutralCandidate(
  atoms: readonly SceneAtom[],
  candidateId: number,
  peerIds: readonly number[],
  placedIds: readonly number[],
  pos: ReadonlyMap<number, Vec>,
  meta: BoardMeta,
): Vec {
  const candidateAtom = atoms[candidateId]!;
  const samples = makeNeutralShape(candidateAtom, [0, 0], placementAngle(candidateAtom, meta));
  const peerSet = new Set(peerIds);
  const peers: NeutralPeer[] = [];
  for (const id of peerIds) {
    const p = pos.get(id);
    if (!p) continue;
    const atom = atoms[id]!;
    const shape = makeNeutralShape(atom, p, placementAngle(atom, meta));
    const front = (candidateAtom.role === 'outer' || candidateAtom.role === 'top') && atom.role === 'one_piece';
    peers.push({ shape, front });
  }
  if (peers.length === 0) return [0, 0];
  const obstacles: NeutralShape[] = [];
  const boundRects: SceneRect[] = peers.map((peer) => peer.shape.bounds);
  for (const id of placedIds) {
    if (peerSet.has(id)) continue;
    const p = pos.get(id);
    if (!p) continue;
    const atom = atoms[id]!;
    const shape = makeNeutralShape(atom, p, placementAngle(atom, meta));
    obstacles.push(shape);
    boundRects.push(shape.bounds);
  }
  const oldBounds = unionRects(boundRects);
  const group = unionRects(peers.map((peer) => peer.shape.bounds));
  if (
    !(samples.sampleCount > 0) ||
    !(group.w > 0) ||
    !(group.h > 0) ||
    !Number.isFinite(group.left) ||
    !Number.isFinite(group.top)
  ) {
    return [group.cx, group.cy];
  }
  const rb = samples.bounds;
  if (!(rb.w > 0) || !(rb.h > 0)) return [group.cx, group.cy];
  const centerX = (rb.left + rb.right) / 2;
  const centerY = (rb.top + rb.bottom) / 2;
  const alignments = [.5, .24, .76];
  const lines: Array<{ posAt: (d: number) => Vec; maxPen: number }> = [];
  for (const t of alignments) {
    const y = group.top + t * group.h - centerY;
    lines.push({
      maxPen: Math.max(1, rb.w / 2),
      posAt: (d) => [group.right - d - rb.left, y],
    });
    lines.push({
      maxPen: Math.max(1, rb.w / 2),
      posAt: (d) => [group.left + d - rb.right, y],
    });
  }
  for (const t of alignments) {
    const x = group.left + t * group.w - centerX;
    lines.push({
      maxPen: Math.max(1, rb.h / 2),
      posAt: (d) => [x, group.bottom - d - rb.top],
    });
    lines.push({
      maxPen: Math.max(1, rb.h / 2),
      posAt: (d) => [x, group.top + d - rb.bottom],
    });
  }
  let bestPos: Vec = [group.cx, group.cy];
  let bestCost = Infinity;
  for (const line of lines) {
    const tuned = tuneNeutralLine(samples, peers, line.posAt, line.maxPen);
    const cost = neutralPlacementCost(samples, peers, obstacles, tuned.pos, oldBounds, tuned.metrics);
    if (cost < bestCost - 1e-9) {
      bestCost = cost;
      bestPos = tuned.pos;
    }
  }
  return bestPos;
}

function composeFreestanding(
  atoms: readonly SceneAtom[],
  ids: readonly number[],
  ordinal: number,
  total: number,
  segmentKind: string,
): ComposedBoard {
  const positions = packFreestanding(atoms, ids);
  const shoes = ids.filter((id) => atoms[id]!.role === 'shoes');
  const bagIds = sortBags(atoms, ids.filter((id) => atoms[id]!.role === 'bag'));
  const smallBags = bagIds.filter((id) => atoms[id]!.bagTier === 'small');
  const sideBags = bagIds.filter((id) => !smallBags.includes(id));
  const accOrder = ids.filter((id) => {
    const r = atoms[id]!.role;
    return r === 'accessory' || r === 'hat' || r === 'other';
  });
  const hosts: Record<number, number | null> = {};
  for (const id of accOrder) hosts[id] = null;
  const base = `freestanding-pack(${shoes.length}s,${bagIds.length}b,${accOrder.length}a)`;
  const topology = total > 1 ? `${segmentKind}#${ordinal + 1}:${base}` : base;
  const meta: BoardMeta = {
    topology,
    upperOrder: [],
    lowerOrder: [],
    upperCluster: [],
    uppers: [],
    onePieces: [],
    lowers: [],
    shoes,
    bags: bagIds,
    primaryBridge: null,
    smallBags,
    sideBags,
    accOrder,
    hosts,
    hasGarments: false,
  };
  return { ids: [...ids], topology, meta, positions };
}

function composeBoard(
  atoms: readonly SceneAtom[],
  ids: readonly number[],
  option: CompositionOption,
  ordinal: number,
  total: number,
  segmentKind: string,
): ComposedBoard {
  const hasGarments = ids.some((id) => isGarmentRole(atoms[id]!));
  if (!hasGarments) return composeFreestanding(atoms, ids, ordinal, total, segmentKind);

  const pos = new Map<number, Vec>();
  const allUpperIds = ids.filter((id) => {
    const r = atoms[id]!.role;
    return r === 'outer' || r === 'top';
  });
  const allLowerIds = ids.filter((id) => atoms[id]!.role === 'bottom');
  const ownedUpperIds = allUpperIds.filter((id) => !isWishlistCandidate(atoms[id]!));
  const ownedLowerIds = allLowerIds.filter((id) => !isWishlistCandidate(atoms[id]!));
  const candidateUpperIds = allUpperIds.filter((id) => isWishlistCandidate(atoms[id]!));
  const candidateLowerIds = allLowerIds.filter((id) => isWishlistCandidate(atoms[id]!));
  const onePieces = ids.filter((id) => atoms[id]!.role === 'one_piece');
  // A wishlist upper/lower candidate never enters the owned layer sequence:
  // its same-zone owned group keeps its own order and geometry unchanged and
  // the candidate is juxtaposed at the group's outer contour afterwards.
  const neutralUpperIds = ownedUpperIds.length > 0 || onePieces.length > 0 ? candidateUpperIds : [];
  const neutralLowerIds = ownedLowerIds.length > 0 ? candidateLowerIds : [];
  const normalUpperIds = neutralUpperIds.length === candidateUpperIds.length ? [] : candidateUpperIds;
  const normalLowerIds = neutralLowerIds.length === candidateLowerIds.length ? [] : candidateLowerIds;
  const upperOrder = orderedLayerIds(atoms, [...ownedUpperIds, ...normalUpperIds], 'upper');
  const lowerOrder = orderedLayerIds(atoms, [...ownedLowerIds, ...normalLowerIds], 'lower');
  const neutralCandidateIds = [...neutralUpperIds, ...neutralLowerIds].sort((a, b) => a - b);
  const shoes = ids.filter((id) => atoms[id]!.role === 'shoes');
  const bagIds = ids.filter((id) => atoms[id]!.role === 'bag');
  const accIds = ids.filter((id) => {
    const r = atoms[id]!.role;
    return r === 'accessory' || r === 'hat' || r === 'other';
  });

  // ---- Uppers: outer -> inner with explicit orderLayers, sweep to ~18% real overlap ----
  if (upperOrder.length > 0) {
    pos.set(upperOrder[0]!, [0, 0]);
    const steps = upperSteps(option.upperMode, upperOrder.length);
    for (let k = 1; k < upperOrder.length; k += 1) {
      const step = steps[k - 1]!;
      const parentId = upperOrder[step.parent]!;
      const parentPos = pos.get(parentId)!;
      const placed = sweepPlacement(atoms[parentId]!, parentPos, atoms[upperOrder[k]!]!, step.dir, step.target);
      pos.set(upperOrder[k]!, placed);
    }
  }

  // ---- One-piece layers attach to the innermost upper (never split) ----
  const upperCluster = [...upperOrder, ...onePieces];
  onePieces.forEach((op, j) => {
    const prevId = j === 0 ? (upperOrder.length > 0 ? upperOrder[upperOrder.length - 1] : undefined) : onePieces[j - 1];
    if (prevId === undefined) {
      pos.set(op, [0, 0]);
      return;
    }
    const dir: Vec = j === 0 ? [0.9, 0.42] : [0.82, 0.57];
    pos.set(op, sweepPlacement(atoms[prevId]!, pos.get(prevId)!, atoms[op]!, dir, 0.16));
  });

  // Reserve the footprint of a bridging bag before placing the trouser leg.
  // Carting the bag under an already packed layout costs a full row of height.
  const primaryBridge = option.bagRoute === 'bridge' ? bridgeCandidate(atoms, ids) : null;
  const layAcross = !['two-diag', 'three-tight', 'stair-tight'].includes(option.upperMode);
  // ---- Lowers: outer front-left, inner base right/back with raised waist ----
  if (lowerOrder.length > 0) {
    let refId: number | undefined;
    if (onePieces.length > 0) {
      refId = onePieces[onePieces.length - 1];
    } else if (upperOrder.length > 0) {
      let bestRight = -Infinity;
      for (const id of upperOrder) {
        const r = fgRectAt(atoms[id]!, pos.get(id)!);
        if (r.right > bestRight) {
          bestRight = r.right;
          refId = id;
        }
      }
    }
    const lower = atoms[lowerOrder[0]!]!;
    if (refId === undefined) pos.set(lowerOrder[0]!, [0, 0]);
    else if (layAcross) {
      const anchor = atoms[refId]!;
      const ref = fgRectAt(anchor, pos.get(refId)!);
      const group = unionRects(upperCluster.map(id => fgRectAt(atoms[id]!, pos.get(id)!)));
      // Keep waistlines near the upper group, even after two rows of uppers.
      const top = group.cy - lower.fgH * .55 + (lowerOrder.length > 1 ? .10 * lower.fgH : 0);
      const cy = Math.max(group.top - .18 * lower.fgH,
        Math.min(group.bottom - .40 * lower.fgH, top)) + .5 * lower.fgH;
      let x = ref.right + .5 * lower.fgW;
      if (primaryBridge !== null) {
        const gap = atoms[primaryBridge]!.bodyW * .61;
        x += Math.max(0, gap - .08 * anchor.fgW);
      } else {
        const step = Math.min(anchor.fgW, lower.fgW) * .04;
        for (let j = 0; j < 14; j++) {
          if (coarseOverlapRatioAt(anchor, pos.get(refId)!, lower, [x, cy]) >= .03) break;
          x -= step;
        }
      }
      pos.set(lowerOrder[0]!, [x, cy]);
    } else {
      pos.set(lowerOrder[0]!, sweepPlacement(atoms[refId]!, pos.get(refId)!, lower, [.96, .24], .04));
    }
    // Match upper edges rather than centers when combining short skirts with leggings.
    for (let k = 1; k < lowerOrder.length; k++) {
      const prevId = lowerOrder[k - 1]!;
      const prev = atoms[prevId]!, cur = atoms[lowerOrder[k]!]!;
      const prior = pos.get(prevId)!;
      const stagger = Math.min(.35 * prev.fgH, .12 * Math.min(cur.fgH, prev.fgH) +
        Math.max(0, cur.fgH - prev.fgH * 1.25) * .22);
      const waist = prior[1] - .5 * prev.fgH - stagger;
      const cy = waist + cur.fgH / 2;
      const step = .03 * Math.min(cur.fgW, prev.fgW);
      let x = prior[0] + .5 * (prev.fgW + cur.fgW);
      for (let j = 0; j < 26; j++) {
        if (coarseOverlapRatioAt(prev, prior, cur, [x, cy]) >= .16) break;
        x -= step;
      }
      pos.set(lowerOrder[k]!, [x, cy]);
    }
  }

  // ---- Shoes below the lowest lower/one-piece/upper hem ----
  if (shoes.length > 0) {
    const refPool = lowerOrder.length > 0 ? lowerOrder : onePieces.length > 0 ? onePieces : upperOrder;
    let refId: number | undefined;
    let lowest = -Infinity;
    for (const id of refPool) {
      if (!pos.has(id)) continue;
      const r = fgRectAt(atoms[id]!, pos.get(id)!);
      if (r.bottom > lowest) {
        lowest = r.bottom;
        refId = id;
      }
    }
    if (refId !== undefined) placeShoes(atoms, shoes, refId, pos);
  }

  // ---- Bags ----
  const bagsZOrder = sortBags(atoms, bagIds);
  const smallBags = bagsZOrder.filter((id) => atoms[id]!.bagTier === 'small' && id !== primaryBridge);
  const sideBags = bagsZOrder.filter((id) => id !== primaryBridge && !smallBags.includes(id));
  const mainIds = [...new Set([...upperCluster, ...lowerOrder])];
  const occlusionIds = [...new Set([...upperCluster, ...lowerOrder, ...shoes])];
  const placedBagIds: number[] = [];
  if (primaryBridge !== null) {
    const placed = placeBridgeBag(atoms, primaryBridge, upperCluster, lowerOrder, occlusionIds, pos);
    pos.set(primaryBridge, placed);
    placedBagIds.push(primaryBridge);
  }
  const smallHostId = upperOrder[0] ?? onePieces[0] ?? lowerOrder[0] ?? null;
  for (const bid of [...smallBags, ...sideBags]) {
    const isSmall = smallBags.includes(bid);
    const placed = placeSideBag(
      atoms,
      bid,
      isSmall ? smallHostId : null,
      smallBags.length > 1,
      mainIds,
      occlusionIds,
      placedBagIds,
      pos,
    );
    pos.set(bid, placed);
    placedBagIds.push(bid);
  }

  // ---- Accessories & hats ----
  const hosts: Record<number, number | null> = {};
  const placedAccIds: number[] = [];
  const hostlessIds: number[] = [];
  const isHeadAcc = (atom: SceneAtom): boolean => atom.role === 'hat' || atom.zone === 'head' || atom.zone === 'ear';
  const headIds = accIds.filter((id) => isHeadAcc(atoms[id]!));
  const headHost = upperOrder[0] ?? onePieces[0] ?? (upperOrder.length > 0 ? upperOrder[upperOrder.length - 1] : undefined) ?? lowerOrder[0] ?? primaryBridge ?? bagsZOrder[0];
  if (headIds.length > 0) {
    if (headHost !== undefined && pos.has(headHost)) {
      const relative = packFreestanding(atoms, headIds);
      const cluster = unionRects(headIds.map((id) => fgRectAt(atoms[id]!, relative.get(id)!)));
      const hostFg = fgRectAt(atoms[headHost]!, pos.get(headHost)!);
      const shiftX = hostFg.left + 0.22 * cluster.w - cluster.right;
      const shiftY = hostFg.top + 0.38 * cluster.h - cluster.bottom;
      for (const id of headIds) {
        const p = relative.get(id)!;
        pos.set(id, [p[0] + shiftX, p[1] + shiftY]);
        placedAccIds.push(id);
        hosts[id] = headHost;
      }
    } else {
      for (const id of headIds) {
        hostlessIds.push(id);
        hosts[id] = null;
      }
    }
  }
  // Place larger accessories first so smaller ones take the remaining slots.
  const nonHeadIds = accIds
    .filter((id) => !isHeadAcc(atoms[id]!))
    .sort((a, b) => {
      const areaA = atoms[a]!.fgW * atoms[a]!.fgH;
      const areaB = atoms[b]!.fgW * atoms[b]!.fgH;
      if (areaA !== areaB) return areaB - areaA;
      return a - b;
    });
  for (const aid of nonHeadIds) {
    const atom = atoms[aid]!;
    let hostId: number | undefined;
    if (atom.zone === 'neck' || atom.zone === 'chest') {
      hostId = upperOrder[0] ?? onePieces[0] ?? (upperOrder.length > 0 ? upperOrder[upperOrder.length - 1] : undefined) ?? lowerOrder[0] ?? primaryBridge ?? bagsZOrder[0];
    } else if (atom.zone === 'wrist') {
      hostId = upperOrder[0] ?? onePieces[0] ?? (upperOrder.length > 0 ? upperOrder[upperOrder.length - 1] : undefined) ?? lowerOrder[0];
    } else if (atom.zone === 'waist') {
      hostId = lowerOrder[0] ?? onePieces[0] ?? upperOrder[0];
    } else if (atom.zone === 'feet') {
      hostId = shoes[0] ?? lowerOrder[0] ?? onePieces[0] ?? upperOrder[0];
    } else if (atom.zone === 'bag') {
      hostId = primaryBridge ?? bagsZOrder[0];
    }
    if (hostId === undefined || !pos.has(hostId)) {
      hostlessIds.push(aid);
      hosts[aid] = null;
      continue;
    }
    const contactIds = [hostId, ...occlusionIds];
    const placed = placeAccessory(
      atoms,
      aid,
      hostId,
      contactIds,
      placedAccIds,
      placedBagIds,
      pos,
    );
    pos.set(aid, placed);
    placedAccIds.push(aid);
    hosts[aid] = hostId;
  }
  if (hostlessIds.length > 0) {
    const relative = packFreestanding(atoms, hostlessIds);
    const clusterRects = hostlessIds.map((id) => fgRectAt(atoms[id]!, relative.get(id)!));
    const cluster = unionRects(clusterRects);
    const placedRects: SceneRect[] = [];
    for (const id of [...upperCluster, ...lowerOrder, ...shoes, ...bagIds, ...placedAccIds]) {
      if (pos.has(id)) placedRects.push(fgRectAt(atoms[id]!, pos.get(id)!));
    }
    const mainBounds = unionRects([
      ...upperCluster.filter((id) => pos.has(id)).map((id) => fgRectAt(atoms[id]!, pos.get(id)!)),
      ...lowerOrder.filter((id) => pos.has(id)).map((id) => fgRectAt(atoms[id]!, pos.get(id)!)),
    ]);
    const translations: Vec[] = [
      [mainBounds.right + 4 - cluster.left, mainBounds.top - cluster.top],
      [mainBounds.left - 4 - cluster.right, mainBounds.bottom - cluster.bottom],
      [mainBounds.left - 4 - cluster.right, mainBounds.top - cluster.top],
      [mainBounds.right + 4 - cluster.left, mainBounds.bottom - cluster.bottom],
      [mainBounds.cx - cluster.cx, mainBounds.bottom + 4 - cluster.top],
      [mainBounds.cx - cluster.cx, mainBounds.top - 4 - cluster.bottom],
    ];
    let bestShift = translations[0]!;
    let bestCost = Infinity;
    for (const shift of translations) {
      const moved: SceneRect = {
        left: cluster.left + shift[0],
        right: cluster.right + shift[0],
        top: cluster.top + shift[1],
        bottom: cluster.bottom + shift[1],
        cx: cluster.cx + shift[0],
        cy: cluster.cy + shift[1],
        w: cluster.w,
        h: cluster.h,
      };
      let cost = rectGap(moved, mainBounds) * 2;
      for (const r of placedRects) cost += rectOverlapArea(moved, r) * 60;
      if (cost < bestCost - 1e-9) {
        bestCost = cost;
        bestShift = shift;
      }
    }
    for (const id of hostlessIds) {
      const p = relative.get(id)!;
      pos.set(id, [p[0] + bestShift[0], p[1] + bestShift[1]]);
    }
  }

  // ---- Wishlist candidate: neutral juxtaposition outside its owned zone ----
  if (neutralCandidateIds.length > 0) {
    const placementMeta: BoardMeta = {
      topology: '',
      upperOrder,
      lowerOrder,
      upperCluster,
      uppers: upperOrder,
      onePieces,
      lowers: lowerOrder,
      shoes,
      bags: bagsZOrder,
      primaryBridge,
      smallBags,
      sideBags,
      accOrder: accIds,
      hosts,
      hasGarments: true,
    };
    for (const cid of neutralCandidateIds) {
      const peerIds = neutralUpperIds.includes(cid) ? [...upperOrder, ...onePieces] : [...lowerOrder];
      const placedIds = ids.filter((id) => id !== cid && pos.has(id));
      const placed = placeNeutralCandidate(atoms, cid, peerIds, placedIds, pos, placementMeta);
      pos.set(cid, placed);
    }
  }

  const parts: string[] = [];
  if (upperOrder.length >= 2) parts.push(`upper-${option.upperMode}`);
  else if (upperOrder.length === 1) parts.push('single-upper');
  if (onePieces.length > 0) parts.push(upperOrder.length > 0 ? 'one-piece-layer' : 'one-piece');
  if (lowerOrder.length >= 2) parts.push('lower-' + lowerOrder.length);
  else if (lowerOrder.length === 1) parts.push('lower');
  if (shoes.length > 0) parts.push('shoes');
  if (primaryBridge !== null) parts.push('bag-bridge');
  else if (smallBags.length > 0) parts.push('bag-hem');
  else if (sideBags.length > 0) parts.push('bag-side');
  if (accIds.length > 0) parts.push('accessories');
  if (neutralCandidateIds.length > 0) parts.push('wishlist-neutral');
  const baseTopology = parts.join('+') || 'scene';
  const topology = total > 1 ? `${segmentKind}#${ordinal + 1}:${baseTopology}` : baseTopology;
  const meta: BoardMeta = {
    topology,
    upperOrder,
    lowerOrder,
    upperCluster,
    uppers: upperOrder,
    onePieces,
    lowers: lowerOrder,
    shoes,
    bags: bagsZOrder,
    primaryBridge,
    smallBags,
    sideBags,
    accOrder: accIds,
    hosts,
    hasGarments: true,
  };
  return { ids: [...ids], topology, meta, positions: pos };
}
