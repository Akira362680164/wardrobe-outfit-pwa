/**
 * Mask-aware joint layout search for collages.
 *
 * Only runs when explicit alpha occupancy masks are present (browser decodes
 * local images; tests provide synthetic masks). It searches structured seeds
 * (compact stagger, two-row upper layouts, scale variants) and refines item
 * placements with cumulative alpha visibility scoring through the final
 * rotation/contain transform. Legacy geometry without masks is untouched.
 */
import type { CollagePlacement, CollageRole, LayoutItem } from './collageLayout';
import type { ResolvedBagLayout } from './bagLayout';
import {
  COLLAGE_VISIBILITY_TARGETS,
  evaluateLayoutVisibility,
  isMainVisibilityRole,
  isValidAlphaMask,
  type LayoutVisibilityResult,
} from './collageAlpha';
import { evaluateCollageAesthetics, type AestheticsMetrics } from './collageAesthetics';

export interface CollageOptimizerContext {
  roles: CollageRole[];
  /** Higher value = in front; derived from explicit semantic z order. */
  orderValues: number[];
  orderedUpper: number[];
  orderedLower: number[];
  onePieces: number[];
  bagIndices: number[];
  bagPlans: Map<number, ResolvedBagLayout>;
}

export interface OptimizedCollageResult {
  placements: CollagePlacement[];
  optimized: boolean;
  minMainVisibility: number;
  minBagVisibility: number;
  minAccessoryVisibility: number;
  worstKeyVisibility: number;
  hardViolations: number;
  seed: string;
  evaluations: number;
}

interface Score {
  tuple: [number, number, number];
  vis: LayoutVisibilityResult;
  aesthetics: AestheticsMetrics;
  minMain: number;
  minBag: number;
  minAccessory: number;
  worstKey: number;
  hardViolations: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function rotatedBox(w: number, h: number, rot: number) {
  const rad = Math.abs(rot) * Math.PI / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return {
    w: c * w + s * h / 1.6,
    h: c * h + s * w * 1.6,
  };
}

/** Keep the rotated frame inside the board, matching fitRotatedFrame. */
function fitRectAtCenter(cx: number, cy: number, w: number, h: number, rot: number) {
  let fw = w;
  let fh = h;
  const original = rotatedBox(fw, fh, rot);
  const limit = 97.98;
  const k = Math.min(1, limit / original.w, limit / original.h);
  if (k < 1) {
    fw = round2(fw * k);
    fh = round2(fh * k);
  }
  const aabb = rotatedBox(fw, fh, rot);
  const inset = 1.01;
  const minCx = inset + aabb.w / 2;
  const maxCx = 100 - inset - aabb.w / 2;
  const minCy = inset + aabb.h / 2;
  const maxCy = 100 - inset - aabb.h / 2;
  const ncx = maxCx >= minCx ? clamp(cx, minCx, maxCx) : 50;
  const ncy = maxCy >= minCy ? clamp(cy, minCy, maxCy) : 50;
  return { x: round2(ncx - fw / 2), y: round2(ncy - fh / 2), w: round2(fw), h: round2(fh) };
}

function withCenter(p: CollagePlacement, cx: number, cy: number, w: number, h: number): CollagePlacement {
  const fitted = fitRectAtCenter(cx, cy, w, h, p.rot);
  return { ...p, ...fitted };
}

function scaledAround(p: CollagePlacement, factor: number): CollagePlacement {
  const cx = p.x + p.w / 2;
  const cy = p.y + p.h / 2;
  return withCenter(p, cx, cy, p.w * factor, p.h * factor);
}

function shifted(p: CollagePlacement, dx: number, dy: number): CollagePlacement {
  const cx = p.x + p.w / 2 + dx;
  const cy = p.y + p.h / 2 + dy;
  return withCenter(p, cx, cy, p.w, p.h);
}

function centerOf(p: Pick<CollagePlacement, 'x' | 'y' | 'w' | 'h'>) {
  return { x: p.x + p.w / 2, y: p.y + p.h / 2 };
}

function clonePlacements(placements: readonly CollagePlacement[]): CollagePlacement[] {
  return placements.map((p) => ({ ...p }));
}

const LINKED_LOWER_MIN_SCALE = 0.58;
const LINKED_LOWER_MAX_SCALE = 1;
const LINKED_SHOE_MIN_SCALE = 0.72;
const LINKED_SHOE_MAX_SCALE = 1;

function robustMedian(values: readonly number[]): number {
  if (!values.length) return 1;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

function placementLinearScale(base: CollagePlacement, placement: CollagePlacement): number {
  return Math.sqrt(
    (placement.w * placement.h) / Math.max(0.0001, base.w * base.h),
  );
}

/** Scale a base group uniformly around its bottom-center anchor, scaling both
 * member sizes and their relative offsets (double lowers stay one cluster). */
function scaleGroupAroundBase(
  base: readonly CollagePlacement[],
  next: CollagePlacement[],
  indices: readonly number[],
  factor: number,
): void {
  if (!indices.length || Math.abs(factor - 1) < 1e-6) return;
  let minX = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const idx of indices) {
    const bp = base[idx];
    if (!bp) continue;
    minX = Math.min(minX, bp.x);
    maxX = Math.max(maxX, bp.x + bp.w);
    maxY = Math.max(maxY, bp.y + bp.h);
  }
  if (![minX, maxX, maxY].every(Number.isFinite)) return;
  const anchorX = (minX + maxX) / 2;
  const anchorY = maxY;
  for (const idx of indices) {
    const bp = base[idx];
    if (!bp) continue;
    const c = centerOf(bp);
    const nx = anchorX + (c.x - anchorX) * factor;
    const ny = anchorY + (c.y - anchorY) * factor;
    next[idx] = withCenter(bp, nx, ny, bp.w * factor, bp.h * factor);
  }
}

/** Link lower garments (pants/skirts/dresses) to the robust median scale of
 * the actually placed upper layers, relative to the unscaled reference base;
 * shoes follow moderately. Bag/accessory sizes and positions are untouched. */
function applyLinkedBodyScale(
  base: readonly CollagePlacement[],
  next: CollagePlacement[],
  ctx: CollageOptimizerContext,
): void {
  const upperScales = ctx.orderedUpper.flatMap((idx) => {
    const bp = base[idx];
    const p = next[idx];
    return bp && p ? [placementLinearScale(bp, p)] : [];
  });
  if (!upperScales.length) return;
  const median = robustMedian(upperScales);
  const lowerFactor = Math.min(LINKED_LOWER_MAX_SCALE, Math.max(LINKED_LOWER_MIN_SCALE, median));
  const bodyIndices = [...new Set([...ctx.orderedLower, ...ctx.onePieces])];
  scaleGroupAroundBase(base, next, bodyIndices, lowerFactor);
  const shoeFactor = Math.min(
    LINKED_SHOE_MAX_SCALE,
    Math.max(LINKED_SHOE_MIN_SCALE, 0.35 + 0.65 * lowerFactor),
  );
  const shoeIndices = ctx.roles.flatMap((role, idx) => (role === 'shoes' ? [idx] : []));
  scaleGroupAroundBase(base, next, shoeIndices, shoeFactor);
}

function hasExplicitMasks(items: readonly LayoutItem[]): boolean {
  return items.some((item) => item.hasImage !== false && isValidAlphaMask(item.alphaMask));
}

interface SemanticState {
  base: CollagePlacement[];
  ctx: CollageOptimizerContext;
}

export function semanticPenalty(placements: readonly CollagePlacement[], itemIndex: number, candidate: CollagePlacement, state: SemanticState): number {
  const { base, ctx } = state;
  const role = ctx.roles[itemIndex];
  const candidateCenter = centerOf(candidate);
  const baseP = base[itemIndex]!;
  const baseCenter = centerOf(baseP);
  let penalty = 0;
  const trial = [...placements];
  trial[itemIndex] = candidate;
  // Base position proximity (moderate regularizer; hard visibility outranks it).
  const moved = Math.hypot(candidateCenter.x - baseCenter.x, candidateCenter.y - baseCenter.y);
  penalty += moved * 0.012;
  if (role === 'bag') {
    const plan = ctx.bagPlans.get(itemIndex);
    if (plan) {
      // Large bags keep their dedicated space and exact size; small bags stay
      // in the accessory hem/edge zone.
      const maxMove = plan.sizeClass === 'large' ? 20 : 13;
      penalty += Math.max(0, moved - maxMove) * 2.5;
      const edge = candidate.x <= 18 || candidate.x + candidate.w >= 80 || candidate.y >= 48;
      if (plan.sizeClass !== 'large' && !edge) penalty += 2;
      if (plan.sizeClass === 'large' && candidateCenter.y < 42) penalty += 2.5;
      // Same bag scale is preserved (no size change is generated).
      if (Math.abs(candidate.w - baseP.w) > 0.01 || Math.abs(candidate.h - baseP.h) > 0.01) penalty += 100;
    }
  } else if (role === 'accessory' || role === 'hat' || role === 'other') {
    const maxMove = 13;
    penalty += Math.max(0, moved - maxMove) * 4;
    if (role === 'hat') {
      const minOtherX = Math.min(...trial.flatMap((p, i) => (i !== itemIndex && p?.role !== 'hat' ? [p.x] : [])));
      if (Number.isFinite(minOtherX) && candidate.x > minOtherX + 1.5) penalty += (candidate.x - minOtherX) * 0.8;
    }
  } else if (role === 'shoes') {
    const maxMove = 24;
    penalty += Math.max(0, moved - maxMove) * 2;
    if (candidateCenter.x < 48) penalty += (48 - candidateCenter.x) * 0.12;
    if (candidateCenter.y < 52) penalty += (52 - candidateCenter.y) * 0.12;
  } else if (role === 'bottom') {
    const maxMove = 28;
    penalty += Math.max(0, moved - maxMove) * 1.5;
    const isSkirtOrPants = itemIndex !== undefined && ctx.orderedLower.includes(itemIndex);
    if (isSkirtOrPants && candidateCenter.x < 48) penalty += (48 - candidateCenter.x) * 0.1;
  } else if (role === 'one_piece') {
    if (candidateCenter.x < 22) penalty += (22 - candidateCenter.x) * 0.12;
  } else if (role === 'outer' || role === 'top') {
    penalty += Math.max(0, moved - 36) * 1.5;
  }
  // Upper layer semantic order: outermost left/top, inner layers down/right.
  const uppers = ctx.orderedUpper;
  if (uppers.length >= 2 && uppers.includes(itemIndex)) {
    const centers = uppers.map((idx) => ({ idx, c: centerOf(trial[idx]!) }));
    const outer = centers[0]!;
    const inner = centers[centers.length - 1]!;
    const tolerance = 1;
    // Outermost layer stays left-most/top-most-ish; innermost shifts down/front.
    for (const other of centers.slice(1)) {
      if (outer.c.x > other.c.x + tolerance) penalty += (outer.c.x - other.c.x) * 0.06;
      if (outer.c.y > other.c.y + tolerance + 4) penalty += (outer.c.y - other.c.y - tolerance) * 0.03;
    }
    if (inner.c.y < outer.c.y + 6) penalty += (outer.c.y + 6 - inner.c.y) * 0.05;
    if (inner.c.x < outer.c.x + 4) penalty += (outer.c.x + 4 - inner.c.x) * 0.04;
    if (uppers.length <= 3) {
      for (let i = 1; i < centers.length; i += 1) {
        const prev = centers[i - 1]!;
        const cur = centers[i]!;
        if (cur.c.x < prev.c.x - tolerance) penalty += (prev.c.x - cur.c.x) * 0.05;
        if (cur.c.y < prev.c.y - tolerance) penalty += (prev.c.y - cur.c.y) * 0.05;
      }
    }
  }
  // Double lower: outer trousers/skirt in front, leggings offset up-right.
  if (ctx.orderedLower.length >= 2 && ctx.orderedLower.includes(itemIndex)) {
    const [outerIdx, innerIdx] = ctx.orderedLower;
    const outer = trial[outerIdx!];
    const inner = trial[innerIdx!];
    if (outer && inner) {
      const oc = centerOf(outer);
      const ic = centerOf(inner);
      if (oc.x > ic.x - 1) penalty += (oc.x - ic.x + 1) * 0.12;
      if (oc.y < ic.y + 1) penalty += (ic.y + 1 - oc.y) * 0.12;
    }
  }
  return penalty;
}

function evaluateScore(
  items: readonly LayoutItem[],
  placements: readonly CollagePlacement[],
  state: SemanticState,
  evaluations: { count: number },
): Score {
  evaluations.count += 1;
  const { ctx } = state;
  const vis = evaluateLayoutVisibility(items, placements, ctx.roles, ctx.orderValues);
  const mainTarget = COLLAGE_VISIBILITY_TARGETS.main;
  const bagTarget = COLLAGE_VISIBILITY_TARGETS.bag;
  const safeMain = COLLAGE_VISIBILITY_TARGETS.safeMain;
  const safeBag = COLLAGE_VISIBILITY_TARGETS.safeBag;
  let hardViolations = 0;
  let worstKey = 1;
  let worstAccessory = 1;
  for (const [index, stat] of vis.byIndex) {
    const role = ctx.roles[index]!;
    if (isMainVisibilityRole(role)) {
      if (stat.visibility < mainTarget - 1e-6) hardViolations += 1;
      if (stat.clippedCells > 0) hardViolations += 1;
      worstKey = Math.min(worstKey, stat.keyVisibility);
    } else if (role === 'bag') {
      if (stat.visibility < bagTarget - 1e-6) hardViolations += 1;
      if (stat.clippedCells > 0) hardViolations += 1;
      worstKey = Math.min(worstKey, stat.keyVisibility);
    } else {
      worstAccessory = Math.min(worstAccessory, stat.visibility);
      if (stat.visibility < 0.25) hardViolations += 1;
    }
  }
  // Hard targets are 60%/90%; a ~5% safety margin (65%/95%) is enough and
  // visibility saturates there. Above it, composition quality decides.
  const safetyDeficit = Math.max(0, safeMain - vis.worstMain) + Math.max(0, safeBag - vis.worstBag);
  const aesthetics = evaluateCollageAesthetics(items, placements, {
    roles: ctx.roles,
    orderedUpper: ctx.orderedUpper,
    orderedLower: ctx.orderedLower,
    onePieces: ctx.onePieces,
    bagIndices: ctx.bagIndices,
    bagPlans: ctx.bagPlans,
    basePlacements: state.base,
  }, vis);
  const aesthetic = aesthetics.score + semanticPenaltyTotal(placements, state);
  return {
    tuple: [
      hardViolations,
      safetyDeficit,
      aesthetic,
    ],
    vis,
    aesthetics,
    minMain: vis.worstMain,
    minBag: vis.worstBag,
    minAccessory: worstAccessory,
    worstKey,
    hardViolations,
  };
}

export interface CollageCandidateScore {
  tuple: [number, number, number];
  hardViolations: number;
  safetyDeficit: number;
  aestheticScore: number;
  visibility: LayoutVisibilityResult;
  aesthetics: AestheticsMetrics;
}

/** Deterministic scoring entry used by optimizer tests to compare candidate
 * layouts with the exact same tuple as the search. */
export function scoreCollageCandidate(
  items: readonly LayoutItem[],
  placements: readonly CollagePlacement[],
  ctx: CollageOptimizerContext,
  basePlacements: readonly CollagePlacement[],
): CollageCandidateScore {
  const state: SemanticState = { base: basePlacements.map((p) => ({ ...p })), ctx };
  const score = evaluateScore(items, placements, state, { count: 0 });
  return {
    tuple: score.tuple,
    hardViolations: score.hardViolations,
    safetyDeficit: score.tuple[1],
    aestheticScore: score.tuple[2],
    visibility: score.vis,
    aesthetics: score.aesthetics,
  };
}

function semanticPenaltyTotal(placements: readonly CollagePlacement[], state: SemanticState): number {
  const { ctx } = state;
  let penalty = 0;
  const baseCenterCache = state.base.map((p) => centerOf(p));
  for (let i = 0; i < placements.length; i += 1) {
    const p = placements[i]!;
    const role = ctx.roles[i]!;
    const c = centerOf(p);
    const bc = baseCenterCache[i]!;
    const moved = Math.hypot(c.x - bc.x, c.y - bc.y);
    // Light per-item role constraints (position proximity is in sizeAndPositionPenalty).
    if (role === 'bag') {
      const plan = ctx.bagPlans.get(i);
      if (plan) {
        if (plan.sizeClass === 'large') {
          // Large bags keep their dedicated space/size but may relocate within
          // the reserved central-lower aisle if the initial placement is poor.
          if (c.x < 28 || c.x > 78 || c.y < 42) {
            penalty += Math.max(0, 28 - c.x, c.x - 78, 42 - c.y) * 1.5;
          }
        } else if (moved > 13) {
          penalty += (moved - 13) * 2.5;
        }
        const edge = p.x <= 18 || p.x + p.w >= 80 || p.y >= 48;
        if (plan.sizeClass !== 'large' && !edge) penalty += 2;
      }
    } else if (role === 'accessory' || role === 'hat' || role === 'other') {
      if (moved > 13) penalty += (moved - 13) * 4;
    } else if (role === 'shoes') {
      if (moved > 24) penalty += (moved - 24) * 2;
      if (c.x < 48) penalty += (48 - c.x) * 0.12;
      if (c.y < 52) penalty += (52 - c.y) * 0.12;
    } else if (role === 'bottom' && ctx.orderedLower.includes(i)) {
      if (c.x < 48) penalty += (48 - c.x) * 0.1;
    } else if (role === 'one_piece' && c.x < 22) {
      penalty += (22 - c.x) * 0.12;
    }
  }
  // Upper semantic order summary.
  const uppers = ctx.orderedUpper;
  if (uppers.length >= 2) {
    const centers = uppers.map((idx) => ({ idx, c: centerOf(placements[idx]!) }));
    const outer = centers[0]!;
    const inner = centers[centers.length - 1]!;
    for (const other of centers.slice(1)) {
      if (outer.c.x > other.c.x + 1) penalty += (outer.c.x - other.c.x) * 0.06;
      if (outer.c.y > other.c.y + 5) penalty += (outer.c.y - other.c.y - 1) * 0.03;
    }
    if (inner.c.y < outer.c.y + 6) penalty += (outer.c.y + 6 - inner.c.y) * 0.05;
    if (inner.c.x < outer.c.x + 4) penalty += (outer.c.x + 4 - inner.c.x) * 0.04;
    if (uppers.length <= 3) {
      for (let i = 1; i < centers.length; i += 1) {
        const prev = centers[i - 1]!;
        const cur = centers[i]!;
        if (cur.c.x < prev.c.x - 1) penalty += (prev.c.x - cur.c.x) * 0.05;
        if (cur.c.y < prev.c.y - 1) penalty += (prev.c.y - cur.c.y) * 0.05;
      }
    }
  }
  // Hat leftmost constraint.
  for (let i = 0; i < placements.length; i += 1) {
    if (ctx.roles[i] !== 'hat') continue;
    const p = placements[i]!;
    for (let j = 0; j < placements.length; j += 1) {
      if (i === j || ctx.roles[j] === 'hat') continue;
      const other = placements[j]!;
      if (p.x > other.x + 1.5) penalty += (p.x - other.x) * 0.8;
    }
  }
  // Double-lower ordering.
  if (ctx.orderedLower.length >= 2) {
    const [outerIdx, innerIdx] = ctx.orderedLower;
    const outer = placements[outerIdx!];
    const inner = placements[innerIdx!];
    if (outer && inner) {
      const oc = centerOf(outer);
      const ic = centerOf(inner);
      if (oc.x > ic.x - 1) penalty += (oc.x - ic.x + 1) * 0.12;
      if (oc.y < ic.y + 1) penalty += (ic.y + 1 - oc.y) * 0.12;
    }
  }
  return penalty;
}

function betterScore(a: Score, b: Score): boolean {
  for (let i = 0; i < a.tuple.length; i += 1) {
    const diff = a.tuple[i]! - b.tuple[i]!;
    if (Math.abs(diff) > 1e-9) return diff < 0;
  }
  return false;
}

function isComplexScene(items: readonly LayoutItem[], ctx: CollageOptimizerContext): boolean {
  const accessoryCount = ctx.roles.filter((r) => r === 'hat' || r === 'accessory' || r === 'other').length;
  let largeBag = false;
  for (const plan of ctx.bagPlans.values()) {
    if (plan.layoutMode === 'dedicated') largeBag = true;
  }
  return ctx.orderedUpper.length >= 3
    || ctx.orderedLower.length >= 2
    || (ctx.onePieces.length >= 1 && ctx.orderedUpper.length >= 1)
    || largeBag
    || accessoryCount >= 3
    || items.length >= 8;
}

/** Standard 4/5-piece editorial baseline (2 uppers + 1 lower + shoes, plus at
 * most one bag, no extra accessories) keeps its old approved geometry when it
 * already satisfies hard visibility targets. Other simple scenes (e.g. a
 * 1-upper + bottom pair with a huge gap) may still be compacted. */
function isRegularBaselineComposition(ctx: CollageOptimizerContext, count: number): boolean {
  const accessoryCount = ctx.roles.filter((r) => r === 'hat' || r === 'accessory' || r === 'other').length;
  return (count === 4 || count === 5)
    && ctx.orderedUpper.length === 2
    && ctx.orderedLower.length === 1
    && ctx.onePieces.length === 0
    && ctx.bagIndices.length <= 1
    && accessoryCount === 0;
}

function buildUpperSeeds(
  base: CollagePlacement[],
  ctx: CollageOptimizerContext,
): Array<{ name: string; placements: CollagePlacement[] }> {
  const seeds: Array<{ name: string; placements: CollagePlacement[] }> = [];
  const uppers = ctx.orderedUpper;
  if (uppers.length < 3) return seeds;
  // Region available to upper layers: left of lower garments / bag / dress,
  // bounded inside the board.
  const nonUpperObstacles = base.flatMap((p, i) => {
    if (uppers.includes(i)) return [];
    if (['bottom', 'one_piece'].includes(ctx.roles[i]!)) return [p];
    return [];
  });
  let rightBound = 96;
  for (const obstacle of nonUpperObstacles) rightBound = Math.min(rightBound, obstacle.x - 1.2);
  const largeBagIndices = [...ctx.bagIndices].filter((idx) => ctx.bagPlans.get(idx)?.sizeClass === 'large');
  for (const idx of largeBagIndices) {
    const bp = base[idx]!;
    rightBound = Math.min(rightBound, 58 - bp.w / 2 - 1);
  }
  rightBound = Math.max(34, Math.min(72, rightBound));
  const leftBound = 1.6;
  const regionW = Math.max(28, rightBound - leftBound);
  const relocateLargeBags = (next: CollagePlacement[]) => {
    for (const idx of largeBagIndices) {
      const bp = base[idx]!;
      next[idx] = withCenter(bp, 58, 97 - bp.h / 2, bp.w, bp.h);
    }
    return next;
  };

  const scaledSeed = (factor: number, name: string) => {
    const next = clonePlacements(base);
    for (const idx of uppers) next[idx] = scaledAround(base[idx]!, factor);
    applyLinkedBodyScale(base, next, ctx);
    seeds.push({ name, placements: next });
  };
  for (const factor of [0.84, 0.72, 0.6, 0.48]) scaledSeed(factor, `upper-scale-${factor}`);

  const n = uppers.length;
  const rowTemplates: Array<{ rows: number; cols: number; name: string; fills: number[] }> = n === 4
    ? [{ rows: 2, cols: 2, name: 'upper-two-row', fills: [1.0, 1.15, 1.3, 1.42] }]
    : n === 3
      ? [
          { rows: 2, cols: 2, name: 'upper-two-row', fills: [1.0, 1.15, 1.3, 1.42] },
          { rows: 1, cols: 3, name: 'upper-one-row', fills: [0.92, 1.08] },
        ]
      : [{ rows: 2, cols: Math.max(2, Math.ceil(n / 2)), name: 'upper-grid', fills: [0.95, 1.12] }];
  for (const tmpl of rowTemplates) {
    for (const cellFill of tmpl.fills) {
      for (const rowShift of [0, 2.5]) {
        const next = clonePlacements(base);
        const rowGap = 1.5;
        const cellH = (94 - rowGap * (tmpl.rows - 1)) / tmpl.rows;
        const cellW = (regionW - 1.2 * (tmpl.cols - 1)) / tmpl.cols;
        // Common scale preserves approved/measured relative sizes across the
        // group (outer coat stays larger than mid layer and inner top).
        const commonScale = Math.min(...uppers.map((idx) => {
          const bp = base[idx]!;
          return Math.min(cellW / Math.max(0.1, bp.w), cellH / Math.max(0.1, bp.h));
        })) * cellFill;
        let placed = 0;
        for (let row = 0; row < tmpl.rows; row += 1) {
          for (let col = 0; col < tmpl.cols; col += 1) {
            const layerPos = row * tmpl.cols + col;
            if (layerPos >= uppers.length) break;
            const idx = uppers[layerPos]!;
            const bp = base[idx]!;
            const w = Math.min(56, bp.w * commonScale);
            const h = Math.min(84, bp.h * commonScale);
            const cellLeft = leftBound + col * (cellW + 1.2);
            const cellTop = 2 + row * (cellH + rowGap);
            const cx = cellLeft + cellW / 2 + (row === 1 ? rowShift : 0);
            const cy = cellTop + cellH / 2;
            next[idx] = withCenter(bp, cx, cy, w, h);
            placed += 1;
          }
        }
        if (placed === uppers.length) {
          applyLinkedBodyScale(base, next, ctx);
          relocateLargeBags(next);
          seeds.push({
            name: `${tmpl.name}-fill${cellFill}-shift${rowShift}`,
            placements: next,
          });
        }
      }
    }
  }
  if (n === 3) {
    // Three-layer L-shape: outermost large on the left, middle and innermost
    // stacked on the right so all three keep generous scale and clear shoulders.
    const rightW = regionW * 0.5;
    const leftW = Math.min(regionW * 0.64, regionW - rightW + regionW * 0.14);
    const rowGap = 1.4;
    const rowH = (94 - rowGap) / 2;
    for (const cellFill of [0.98, 1.1, 1.22, 1.32]) {
      for (const sideFill of [0.98, 1.08]) {
        const next = clonePlacements(base);
        const outerIdx = uppers[0]!;
        const outerBase = base[outerIdx]!;
        const outerFit = Math.min(leftW / outerBase.w, 76 / outerBase.h) * sideFill;
        const outerW = Math.min(44, outerBase.w * outerFit);
        const outerH = Math.min(78, outerBase.h * outerFit);
        next[outerIdx] = withCenter(outerBase, leftBound + outerW / 2, 2 + outerH / 2, outerW, outerH);
        const rightLayers = [uppers[1]!, uppers[2]!];
        const rightCommonScale = Math.min(...rightLayers.map((idx) => {
          const bp = base[idx]!;
          return Math.min(rightW / Math.max(0.1, bp.w), rowH / Math.max(0.1, bp.h));
        })) * cellFill;
        for (let row = 0; row < 2; row += 1) {
          const idx = uppers[row + 1]!;
          const bp = base[idx]!;
          const w = Math.min(40, bp.w * rightCommonScale);
          const h = Math.min(64, bp.h * rightCommonScale);
          const cx = leftBound + regionW - rightW / 2;
          const cy = 2 + rowH / 2 + row * (rowH + rowGap);
          next[idx] = withCenter(bp, cx, cy, w, h);
        }
        applyLinkedBodyScale(base, next, ctx);
        relocateLargeBags(next);
        seeds.push({ name: `upper-l-shape-fill${cellFill}-side${sideFill}`, placements: next });
      }
    }
  }
  return seeds;
}

function buildGeneralSeeds(
  base: CollagePlacement[],
  ctx: CollageOptimizerContext,
): Array<{ name: string; placements: CollagePlacement[] }> {
  const seeds: Array<{ name: string; placements: CollagePlacement[] }> = [{ name: 'base', placements: clonePlacements(base) }];
  if (ctx.orderedUpper.length >= 3) {
    seeds.push(...buildUpperSeeds(base, ctx));
  } else if (ctx.orderedUpper.length === 2) {
    // Scale-down variants help wide-sleeve two-layer pairs too.
    for (const factor of [0.85, 0.72]) {
      const next = clonePlacements(base);
      for (const idx of ctx.orderedUpper) next[idx] = scaledAround(base[idx]!, factor);
      applyLinkedBodyScale(base, next, ctx);
      seeds.push({ name: `upper-scale-${factor}`, placements: next });
    }
  }
  if (ctx.orderedLower.length >= 2) {
    for (const factor of [0.86, 0.74]) {
      const next = clonePlacements(base);
      scaleGroupAroundBase(base, next, ctx.orderedLower, factor);
      seeds.push({ name: `lower-scale-${factor}`, placements: next });
    }
  }
  // Compact-cluster bridge seeds: pull garment/bag/shoe centers toward the
  // composition centroid without changing their sizes or accessory anchors.
  const clusterIndices = ctx.roles.flatMap((role, idx) => (
    ['outer', 'top', 'one_piece', 'bottom', 'shoes', 'bag'].includes(role) && base[idx] ? [idx] : []
  ));
  if (clusterIndices.length >= 3) {
    const centroid = clusterIndices.reduce((acc, idx) => {
      const c = centerOf(base[idx]!);
      return { x: acc.x + c.x / clusterIndices.length, y: acc.y + c.y / clusterIndices.length };
    }, { x: 0, y: 0 });
    for (const factor of [0.9, 0.82]) {
      const next = clonePlacements(base);
      for (const idx of clusterIndices) {
        const bp = base[idx]!;
        const c = centerOf(bp);
        const nx = centroid.x + (c.x - centroid.x) * factor;
        const ny = centroid.y + (c.y - centroid.y) * factor;
        next[idx] = withCenter(bp, nx, ny, bp.w, bp.h);
      }
      seeds.push({ name: `compact-cluster-${factor}`, placements: next });
    }
  }
  return seeds;
}

function candidatePlacementsFor(
  placements: readonly CollagePlacement[],
  index: number,
  state: SemanticState,
): CollagePlacement[] {
  const p = placements[index]!;
  const role = state.ctx.roles[index]!;
  const baseP = state.base[index]!;
  const candidates: CollagePlacement[] = [];
  const push = (candidate: CollagePlacement) => {
    // Reject degenerate frames and duplicates.
    if (candidate.w < 6 || candidate.h < 6) return;
    if (Math.abs(candidate.x - p.x) < 0.01 && Math.abs(candidate.y - p.y) < 0.01 && Math.abs(candidate.w - p.w) < 0.01 && Math.abs(candidate.h - p.h) < 0.01) return;
    if (candidates.some((c) => Math.abs(c.x - candidate.x) < 0.05 && Math.abs(c.y - candidate.y) < 0.05 && Math.abs(c.w - candidate.w) < 0.05 && Math.abs(c.h - candidate.h) < 0.05)) return;
    candidates.push(candidate);
  };
  const isBag = role === 'bag';
  const isAccessory = role === 'accessory' || role === 'hat' || role === 'other';
  if (isBag) {
    const step = 6;
    const offsets: Array<[number, number]> = [
      [0, 0],
      [step, 0], [-step, 0], [0, step], [0, -step],
      [step, step], [step, -step], [-step, step], [-step, -step],
      [step * 2, 0], [-step * 2, 0], [0, step * 2], [0, -step * 2],
    ];
    for (const [dx, dy] of offsets) {
      const next = shifted(p, dx, dy);
      const bc = centerOf(baseP);
      const nc = centerOf(next);
      const plan = state.ctx.bagPlans.get(index);
      if (plan?.sizeClass === 'large') {
        if (nc.x < 28 || nc.x > 78 || nc.y < 42) continue;
      } else if (Math.hypot(nc.x - bc.x, nc.y - bc.y) > 14) {
        continue;
      }
      push(next);
    }
    return candidates;
  }
  if (isAccessory) {
    const step = 4.5;
    const offsets: Array<[number, number]> = [
      [step, 0], [-step, 0], [0, step], [0, -step],
      [step, step], [step, -step], [-step, step], [-step, -step],
    ];
    const bc = centerOf(baseP);
    for (const [dx, dy] of offsets) {
      const next = shifted(p, dx, dy);
      const nc = centerOf(next);
      if (Math.hypot(nc.x - bc.x, nc.y - bc.y) > 14) continue;
      push(next);
    }
    return candidates;
  }
  // Main garments & shoes: shifts + uniform scales (preserve aspect ratio).
  const isUpper = state.ctx.orderedUpper.includes(index);
  const step = isUpper ? 6.5 : role === 'shoes' ? 5 : 5.5;
  const offsets: Array<[number, number]> = [
    [step, 0], [-step, 0], [0, step], [0, -step],
    [step, step], [step, -step], [-step, step], [-step, -step],
  ];
  if (isUpper || role === 'bottom' || role === 'one_piece') {
    offsets.push([step * 2, 0], [-step * 2, 0], [0, step * 2], [0, -step * 2]);
  }
  // Double lowers are scaled only by the group move in refineSeed, so their
  // relative scale always stays consistent (outer pants/skirt + leggings).
  const isGroupedLower = role === 'bottom'
    && state.ctx.orderedLower.length >= 2
    && state.ctx.orderedLower.includes(index);
  const scaleOptions = isGroupedLower
    ? []
    : role === 'shoes'
    ? [0.9, 1.08]
    : isUpper
      ? [0.86, 0.75, 1.1]
      : role === 'bottom' || role === 'one_piece'
        ? [0.86, 0.75, 1.08]
        : [0.86, 1.08];
  const baseArea = Math.max(0.0001, baseP.w * baseP.h);
  for (const [dx, dy] of offsets) {
    const next = shifted(p, dx, dy);
    const areaRatio = (next.w * next.h) / baseArea;
    if (isUpper && areaRatio < 0.3) continue;
    push(next);
  }
  for (const scale of scaleOptions) {
    const next = scaledAround(p, scale);
    const areaRatio = (next.w * next.h) / baseArea;
    if (isUpper && areaRatio < 0.28) continue;
    if (isUpper && areaRatio > 1.18) continue;
    if (role === 'shoes' && areaRatio > 1.18) continue;
    if ((role === 'bottom' || role === 'one_piece') && areaRatio > 1.18) continue;
    push(next);
  }
  // Back outermost layers can be slightly enlarged behind front layers.
  if (isUpper && state.ctx.orderedUpper[0] === index) {
    const next = scaledAround(p, 1.06);
    push(next);
  }
  return candidates;
}

function scalePlacementGroup(
  placements: readonly CollagePlacement[],
  indices: readonly number[],
  factor: number,
): CollagePlacement[] {
  let minX = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const idx of indices) {
    const p = placements[idx];
    if (!p) continue;
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x + p.w);
    maxY = Math.max(maxY, p.y + p.h);
  }
  if (![minX, maxX, maxY].every(Number.isFinite)) return placements.map((p) => ({ ...p }));
  const anchorX = (minX + maxX) / 2;
  const anchorY = maxY;
  const next = placements.map((p) => ({ ...p }));
  for (const idx of indices) {
    const p = placements[idx];
    if (!p) continue;
    const c = centerOf(p);
    const nx = anchorX + (c.x - anchorX) * factor;
    const ny = anchorY + (c.y - anchorY) * factor;
    next[idx] = withCenter(p, nx, ny, p.w * factor, p.h * factor);
  }
  return next;
}

function refineSeed(
  items: readonly LayoutItem[],
  seed: CollagePlacement[],
  state: SemanticState,
  evaluations: { count: number },
): { placements: CollagePlacement[]; score: Score } {
  let current = clonePlacements(seed);
  let currentScore = evaluateScore(items, current, state, evaluations);
  const ctx = state.ctx;
  const movable = new Set<number>();
  for (let i = 0; i < current.length; i += 1) {
    const role = ctx.roles[i]!;
    if (['bag', 'outer', 'top', 'one_piece', 'bottom', 'shoes', 'accessory', 'hat', 'other'].includes(role)) movable.add(i);
  }
  // Move order: inner uppers first (to uncover outer layers), then other
  // garments, bag, shoes, then accessories.
  const innerToOuter = [...ctx.orderedUpper].reverse();
  const restMain = [...movable].filter((i) => !ctx.orderedUpper.includes(i) && ctx.roles[i] !== 'bag' && !['accessory', 'hat', 'other'].includes(ctx.roles[i]!));
  const bags = [...ctx.bagIndices];
  const accessories = [...movable].filter((i) => ['accessory', 'hat', 'other'].includes(ctx.roles[i]!));
  const moveOrder = [...innerToOuter, ...restMain, ...bags, ...accessories];
  for (let sweep = 0; sweep < 5; sweep += 1) {
    let changed = false;
    for (const index of moveOrder) {
      const candidates = candidatePlacementsFor(current, index, state);
      let bestPlacement: CollagePlacement | null = null;
      let bestScore = currentScore;
      for (const candidate of candidates) {
        const trial = [...current];
        trial[index] = candidate;
        const score = evaluateScore(items, trial, state, evaluations);
        if (betterScore(score, bestScore)) {
          bestScore = score;
          bestPlacement = candidate;
        }
      }
      if (bestPlacement) {
        current[index] = bestPlacement;
        currentScore = bestScore;
        changed = true;
      }
    }
    if (ctx.orderedLower.length >= 2) {
      for (const factor of [0.94, 0.86, 0.78, 1.06, 1.12]) {
        const trial = scalePlacementGroup(current, ctx.orderedLower, factor);
        const score = evaluateScore(items, trial, state, evaluations);
        if (betterScore(score, currentScore)) {
          current = trial;
          currentScore = score;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  return { placements: current, score: currentScore };
}

/**
 * Optimize a completed collage layout using explicit alpha masks.
 * Returns the base placements unchanged when no explicit masks exist, for
 * ordinary non-complex scenes that already meet hard visibility targets, or
 * when no candidate improves the deterministic score tuple.
 */
export function optimizeCollageLayout(
  items: readonly LayoutItem[],
  placements: readonly CollagePlacement[],
  ctx: CollageOptimizerContext,
): OptimizedCollageResult {
  const base = clonePlacements(placements);
  if (base.length !== items.length || placements.some((p) => !p)) {
    return {
      placements: base, optimized: false, minMainVisibility: 1, minBagVisibility: 1,
      minAccessoryVisibility: 1, worstKeyVisibility: 1, hardViolations: 0, seed: 'invalid', evaluations: 0,
    };
  }
  const evaluations = { count: 0 };
  const state: SemanticState = { base, ctx };
  const explicitMasks = hasExplicitMasks(items);
  if (!explicitMasks) {
    return {
      placements: base, optimized: false, minMainVisibility: 1, minBagVisibility: 1,
      minAccessoryVisibility: 1, worstKeyVisibility: 1, hardViolations: 0,
      seed: 'no-mask', evaluations: 0,
    };
  }
  const baseScore = evaluateScore(items, base, state, evaluations);
  const complex = isComplexScene(items, ctx);
  if (!complex && isRegularBaselineComposition(ctx, items.length) && baseScore.hardViolations === 0 && baseScore.vis.clipped.length === 0) {
    return {
      placements: base, optimized: false,
      minMainVisibility: baseScore.minMain, minBagVisibility: baseScore.minBag,
      minAccessoryVisibility: baseScore.minAccessory, worstKeyVisibility: baseScore.worstKey,
      hardViolations: 0, seed: 'baseline-ok', evaluations: evaluations.count,
    };
  }
  const seeds = buildGeneralSeeds(base, ctx);
  let best: { placements: CollagePlacement[]; score: Score; seed: string } = {
    placements: base,
    score: baseScore,
    seed: 'base',
  };
  const seedScores: Array<{ name: string; placements: CollagePlacement[]; score: Score }> = [];
  for (const seed of seeds) {
    const score = seed.name === 'base' ? baseScore : evaluateScore(items, seed.placements, state, evaluations);
    seedScores.push({ name: seed.name, placements: seed.placements, score });
    if (betterScore(score, best.score)) best = { placements: seed.placements, score, seed: seed.name };
  }
  // Refine the best two distinct seeds (deterministic order).
  seedScores.sort((a, b) => {
    const idxA = seeds.findIndex((s) => s.name === a.name);
    const idxB = seeds.findIndex((s) => s.name === b.name);
    if (betterScore(a.score, b.score)) return -1;
    if (betterScore(b.score, a.score)) return 1;
    return idxA - idxB;
  });
  const seedsToRefine = seedScores.slice(0, 2);
  for (const seed of seedsToRefine) {
    const refined = refineSeed(items, seed.placements, state, evaluations);
    if (betterScore(refined.score, best.score)) {
      best = { placements: refined.placements, score: refined.score, seed: seed.name };
    }
  }
  // Round final coordinates and keep the base when no strict improvement.
  const optimized = best.placements !== base && betterScore(best.score, baseScore);
  const finalPlacements = optimized
    ? best.placements.map((p) => ({ ...p, x: round2(p.x), y: round2(p.y), w: round2(p.w), h: round2(p.h) }))
    : base;
  return {
    placements: finalPlacements,
    optimized,
    minMainVisibility: best.score.minMain,
    minBagVisibility: best.score.minBag,
    minAccessoryVisibility: best.score.minAccessory,
    worstKeyVisibility: best.score.worstKey,
    hardViolations: best.score.hardViolations,
    seed: optimized ? best.seed : 'base',
    evaluations: evaluations.count,
  };
}
